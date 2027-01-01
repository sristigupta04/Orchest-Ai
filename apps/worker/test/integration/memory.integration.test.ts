import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { OrchestrationEngine } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase } from './helpers.js';

interface Body { messages: Array<{ role: string; content: string }> }

describe('memory and knowledge in runs (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let workspaceId: string;
  let projectId: string;
  const requests: Body[] = [];
  let next: Array<{ name: string; input: object }> = [];

  /** Answers like Cloudflare: first the planned tool calls, then a final text. */
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('/embeddings')) return new Response('{}', { status: 500 });
    requests.push(JSON.parse(String(init?.body)) as Body);
    const call = next.shift();
    const message = call
      ? { role: 'assistant', content: '', tool_calls: [{ id: `c${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] }
      : { role: 'assistant', content: 'Done.' };
    return new Response(JSON.stringify({ choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const env = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'x' };

  let ana: string;
  let ben: string;
  let agentId: string;

  beforeAll(async () => {
    prepareTestDatabase();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    const user = (name: string) => prisma.user.create({ data: { email: `${name}@example.com`, name, passwordHash: 'x' } });
    [ana, ben] = [(await user('ana')).id, (await user('ben')).id];
    workspaceId = (await prisma.workspace.create({ data: { name: 'W', members: { create: [{ userId: ana, role: 'owner' }, { userId: ben, role: 'member' }] } } })).id;
    projectId = (await prisma.project.create({ data: { name: 'P', userId: ana, workspaceId } })).id;
    agentId = (
      await prisma.agentProfile.create({
        data: { name: 'A', systemPrompt: 'Be brief.', provider: 'cloudflare', model: 'm', workspaceId, tools: ['search_knowledge', 'search_past_results', 'remember'] },
      })
    ).id;
  });
  afterAll(() => prisma.$disconnect());

  async function run(userId: string, calls: typeof next = []) {
    const task = await prisma.task.create({ data: { projectId, agentId, title: 'Write the offer', description: 'Prices please', createdById: userId } });
    const { id } = await prisma.agentRun.create({ data: { taskId: task.id, projectId, agentId, createdById: userId, input: { title: 'Write the offer', description: 'Prices please', params: {} } } });
    requests.length = 0;
    next = [...calls];
    const engine = new OrchestrationEngine({ prisma, env, fetchImpl });
    expect((await engine.processJob({ runId: id, kind: 'start', attempt: 0 })).status).toBe('completed');
    return { id, system: requests[0]!.messages[0]!.content, tools: await prisma.toolExecution.findMany({ where: { runId: id }, orderBy: { createdAt: 'asc' } }) };
  }

  it('gives a run its own notes, and none that are proposed, expired, or about someone else', async () => {
    const other = await prisma.project.create({ data: { name: 'Other', userId: ana, workspaceId } });
    const note = (data: object) => ({ workspaceId, createdByEmail: 'x', scope: 'workspace', content: '', ...data });
    await prisma.memory.createMany({
      data: [
        note({ content: 'team-note' }),
        note({ content: 'ana-note', scope: 'user', userId: ana }),
        note({ content: 'ben-note', scope: 'user', userId: ben }),
        note({ content: 'project-note', scope: 'project', projectId }),
        note({ content: 'other-project-note', scope: 'project', projectId: other.id }),
        note({ content: 'proposed-note', status: 'proposed' }),
        note({ content: 'old-note', expiresAt: new Date(Date.now() - 1000) }),
      ],
    });
    const { system } = await run(ana);
    expect(system.match(/\S+-note/g)?.sort()).toEqual(['ana-note', 'project-note', 'team-note']);
    await prisma.agentProfile.update({ where: { id: agentId }, data: { useMemory: false } });
    expect((await run(ana)).system).not.toContain('note');
    await prisma.agentProfile.update({ where: { id: agentId }, data: { useMemory: true } });
  });

  it('only proposes what an agent wants to remember', async () => {
    const call = { name: 'remember', input: { content: 'Customers get offers in euros', about: 'project' } };
    const { id, tools } = await run(ana, [call, { ...call, input: { ...call.input, content: 'customers get offers in EUROS' } }]);
    expect(tools.map(({ output }) => output)).toEqual([{ status: 'proposed' }, { status: 'known' }]);
    expect(await prisma.memory.findMany({ where: { sourceRunId: id } })).toMatchObject([{ status: 'proposed', projectId, scope: 'project' }]);
    expect((await run(ana)).system).not.toContain('offers in euros');
  });

  it('searches only documents and results that the project may see', async () => {
    const hidden = await prisma.project.create({ data: { name: 'Hidden', userId: ana, workspaceId } });
    const document = (name: string, project: string | null) => ({
      workspaceId, projectId: project, name, mimeType: 'text/plain', size: 1, sha256: name, chunkCount: 1, createdById: ana, createdByEmail: 'x',
      chunks: { create: [{ position: 0, text: 'The price of a lamp is 40 euros.', heading: 'Lamps', page: 3 }] },
    });
    await prisma.knowledgeDocument.create({ data: document('Price list', null) });
    await prisma.knowledgeDocument.create({ data: document('Hidden list', hidden.id) });
    await prisma.agentRun.updateMany({ where: { projectId }, data: { output: { content: 'The lamp offer is ready.' } } });

    const { tools } = await run(ben, [
      { name: 'search_knowledge', input: { query: 'What does a lamp cost?' } },
      { name: 'search_past_results', input: { query: 'lamp offer' } },
    ]);
    // The embedding service is down here, so this also covers search by words alone.
    expect(tools[0]).toMatchObject({ status: 'succeeded', output: { passages: [{ source: 'Price list, page 3, Lamps' }] } });
    expect((tools[1]!.output as { results: unknown[] }).results.length).toBeGreaterThan(0);
  });
});
