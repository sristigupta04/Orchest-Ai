import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { embedDocument } from '@orchestai/shared/node';
import { createTestApp, type Person, type TestApp } from './helpers.js';

const WORDS = ['refund', 'money', 'ship', 'parcel'];
/** A tiny stand-in for the embedding model: "money" is close to "refund", "parcel" is close to "ship". */
function vector(text: string): number[] {
  const has = WORDS.map((word) => (text.toLowerCase().includes(word) ? 1 : 0));
  const money = has[0]! + has[1]!;
  const shipping = has[2]! + has[3]!;
  return Array.from({ length: 16 }, (_, index) => (index < 8 ? money : shipping) * 2 - 1 + index / 100);
}
const embeddings = (async (url: string | URL, init?: RequestInit) => {
  if (!String(url).includes('/embeddings')) return new Response('<title>Handbook</title><main><h1>Holidays</h1><p>Everyone has 30 days.</p></main>', { headers: { 'content-type': 'text/html' } });
  const { input } = JSON.parse(String(init?.body)) as { input: string[] };
  return new Response(JSON.stringify({ data: input.map((text) => ({ embedding: vector(text) })), usage: { prompt_tokens: 7 } }));
}) as typeof fetch;

describe('memory and knowledge', () => {
  let test: TestApp;
  let owner: Person;
  let member: Person;
  let viewer: Person;
  let outsider: Person;
  let workspaceId: string;

  beforeAll(async () => {
    test = await createTestApp({ fetchImpl: embeddings });
    [owner, member, viewer, outsider] = [await test.person('owner'), await test.person('member'), await test.person('viewer'), await test.person('outsider')];
    workspaceId = ((await owner.call('POST', '/workspaces', { name: 'Team' })).body as { workspace: { id: string } }).workspace.id;
    await test.prisma.workspaceMember.createMany({
      data: [
        { workspaceId, userId: member.id, role: 'member' },
        { workspaceId, userId: viewer.id, role: 'viewer' },
      ],
    });
  });
  afterAll(() => test.close());

  const call = <T = Record<string, never>>(person: Person, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) =>
    person.call(method, url, body, workspaceId) as Promise<{ status: number; body: T }>;
  type Memories = { memories: Array<{ id: string; content: string }> };
  const contents = async (person: Person) => (await call<Memories>(person, 'GET', '/memories')).body.memories.map(({ content }) => content);

  it('shows notes about a person only to that person, and lets only admins write for everyone', async () => {
    const own = await call<{ memory: { id: string } }>(member, 'POST', '/memories', { scope: 'user', content: 'Prefers short answers' });
    expect(own.status).toBe(201);
    expect(await contents(owner)).toEqual([]);
    const { id } = own.body.memory;
    expect((await call(owner, 'PATCH', `/memories/${id}`, { content: 'Prefers long answers' })).status).toBe(404);
    expect((await call(owner, 'DELETE', `/memories/${id}`)).status).toBe(404);
    expect(await test.prisma.auditEvent.count({ where: { workspaceId, targetType: 'memory' } })).toBe(0);

    expect((await call(member, 'POST', '/memories', { scope: 'workspace', content: 'We write in euros' })).status).toBe(403);
    expect((await call(owner, 'POST', '/memories', { scope: 'workspace', content: 'We write in euros' })).status).toBe(201);
    expect((await call(viewer, 'POST', '/memories', { scope: 'user', content: 'Reads only' })).status).toBe(201);
    expect(await contents(member)).toEqual(['We write in euros', 'Prefers short answers']);
    expect((await outsider.call('GET', '/memories', undefined, workspaceId)).status).toBe(404);
  });

  it('does not accept a project of another workspace for a note or a document', async () => {
    const foreign = ((await outsider.call('POST', '/projects', { name: 'Secret' })).body as { project: { id: string } }).project.id;
    expect((await call(owner, 'POST', '/memories', { scope: 'project', projectId: foreign, content: 'abc' })).status).toBe(404);
    expect((await call(owner, 'POST', '/knowledge/documents', { name: 'A', text: 'abc def', projectId: foreign })).status).toBe(404);
  });

  it('stores, searches, changes and deletes documents', async () => {
    type Document = { document: { id: string; status: string; name: string; chunkCount: number } };
    const text = '# Returns\n\nYou get a refund within 14 days.\n\n# Delivery\n\nWe ship on Mondays.';
    expect((await call(viewer, 'POST', '/knowledge/documents', { name: 'Rules', text })).status).toBe(403);
    const { body, status } = await call<Document>(member, 'POST', '/knowledge/documents', { name: 'Rules', text, tags: ['Policy'] });
    expect([status, body.document.status]).toEqual([201, 'indexing']);
    expect(test.jobs.at(-1)).toMatchObject({ runId: body.document.id, kind: 'index' });
    expect((await call(member, 'POST', '/knowledge/documents', { name: 'Copy', text })).status).toBe(409);

    type Search = { hits: Array<{ heading: string; foundBy: string[] }>; byMeaning: boolean };
    const search = async (query: string, more: object = {}) => (await call<Search>(viewer, 'POST', '/knowledge/search', { query, ...more })).body;
    // Words work at once. Meaning works after the worker has prepared the document.
    expect(await search('refund')).toMatchObject({ byMeaning: false, hits: [{ heading: 'Returns', foundBy: ['words'] }] });
    const context = { prisma: test.prisma, key: null, fetchImpl: embeddings, env: { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'x' } };
    const before = test.app.integrations.env;
    test.app.integrations.env = context.env;
    expect(await embedDocument(context, body.document.id)).toBe('done');
    expect((await call<Document>(viewer, 'GET', `/knowledge/documents/${body.document.id}`)).body.document.status).toBe('ready');
    expect(await search('When do I see my money again?')).toMatchObject({ byMeaning: true, hits: [{ heading: 'Returns', foundBy: ['meaning'] }] });
    expect((await search('refund', { tags: ['policy'] })).hits).toHaveLength(1);
    expect((await search('refund', { tags: ['other'] })).hits).toHaveLength(0);
    expect(await test.prisma.usageRecord.findFirst({ where: { workspaceId, purpose: 'embedding' } })).toMatchObject({ runId: null, inputTokens: 7, userId: member.id });
    test.app.integrations.env = before;

    expect((await outsider.call('GET', `/knowledge/documents/${body.document.id}`)).status).toBe(404);
    const foreign = (await outsider.call('POST', '/knowledge/search', { query: 'refund' })).body as Search;
    expect(foreign.hits).toEqual([]);

    const byOwner = await call<Document>(owner, 'POST', '/knowledge/documents', { url: 'https://example.com/handbook' });
    expect(byOwner.body.document.name).toBe('Handbook');
    expect((await call(member, 'DELETE', `/knowledge/documents/${byOwner.body.document.id}`)).status).toBe(403);
    expect((await call(member, 'DELETE', `/knowledge/documents/${body.document.id}`)).status).toBe(200);
    expect(await test.prisma.knowledgeChunk.count({ where: { documentId: body.document.id } })).toBe(0);
  });

  it('follows the site rules of the workspace and explains files it cannot read', async () => {
    await test.prisma.workspace.update({ where: { id: workspaceId }, data: { webBlockedDomains: ['example.com'] } });
    expect((await call(owner, 'POST', '/knowledge/documents', { url: 'https://example.com/other' })).body).toMatchObject({ error: { code: 'PAGE_NOT_ALLOWED' } });
    const file = { mimeType: 'application/zip', base64: 'AAAA' };
    expect((await call(owner, 'POST', '/knowledge/documents', { name: 'x.zip', file })).body).toMatchObject({ error: { code: 'DOCUMENT_UNREADABLE' } });
  });
});
