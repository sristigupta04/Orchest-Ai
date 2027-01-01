import { Prisma, type PrismaClient } from '@prisma/client';
import { cloudflareBaseUrl } from './catalog.js';
import { decryptSecret } from './crypto.js';
import type { IntegrationContext } from './integrations.js';
import type { KnowledgeHit } from './knowledge-schemas.js';
import { cloudflareEnv } from './providers/index.js';
import { createSafeFetch } from './ssrf.js';

export const EMBEDDING_MODEL = '@cf/baai/bge-m3';
const CHUNK_CHARS = 1200;
const OVERLAP_CHARS = 150;
const BATCH = 50;
/** Passages that are less similar than this have nothing to do with the question. */
const MIN_SIMILARITY = 0.45;

export interface Chunk {
  text: string;
  heading: string | null;
  page: number | null;
}

/** Splits a text at paragraphs, and keeps the heading and page for citations. */
export function splitText(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  let heading = null as string | null;
  let page = null as number | null;
  let current = '';
  let start = { heading, page };
  const flush = (overlap: boolean) => {
    const body = current.trim();
    if (body) chunks.push({ text: body, ...start });
    const tail = overlap ? body.slice(-OVERLAP_CHARS) : '';
    current = tail && tail.includes(' ') ? `${tail.slice(tail.indexOf(' ') + 1)}\n` : '';
    start = { heading, page };
  };
  for (const paragraph of text.split(/\n{2,}|\n(?=#{1,6} |\[Page \d+\]|- )/)) {
    const pageMark = /^\[Page (\d+)\]\n?/.exec(paragraph);
    const headingMark = /^#{1,6} (.+)/.exec(paragraph);
    if (pageMark || headingMark) {
      flush(false);
      if (pageMark) page = Number(pageMark[1]);
      if (headingMark) heading = headingMark[1]!.trim().slice(0, 200);
      start = { heading, page };
    }
    let rest = pageMark ? paragraph.slice(pageMark[0].length) : paragraph;
    if (current.length + rest.length > CHUNK_CHARS && current.trim()) flush(true);
    while (rest.length > CHUNK_CHARS) {
      const cut = Math.max(rest.lastIndexOf('. ', CHUNK_CHARS) + 1, rest.lastIndexOf('\n', CHUNK_CHARS), 0);
      const at = cut > CHUNK_CHARS / 2 ? cut : CHUNK_CHARS;
      current += rest.slice(0, at);
      rest = rest.slice(at);
      flush(true);
    }
    current += `${rest}\n\n`;
  }
  flush(false);
  return chunks;
}

/** The person's own Cloudflare account, or the shared one of this installation. Null when there is neither. */
async function cloudflareAccess({ prisma, env, key }: IntegrationContext, userId: string) {
  const own = await prisma.aiProviderConnection.findUnique({ where: { userId_provider: { userId, provider: 'cloudflare' } } });
  if (own?.baseUrl && key) return { baseUrl: own.baseUrl, apiKey: decryptSecret(own.apiKeyCiphertext, key) };
  const { credentials } = cloudflareEnv(env);
  return credentials && { baseUrl: credentials.baseUrl ?? cloudflareBaseUrl(env.CLOUDFLARE_ACCOUNT_ID!), apiKey: credentials.apiKey };
}

export interface EmbeddingOwner {
  workspaceId: string;
  userId: string;
  projectId?: string | null;
  runId?: string | null;
  agentId?: string | null;
}

/** Turns texts into vectors for search by meaning. Returns null when no Cloudflare account is set up. */
export async function embed(context: IntegrationContext, owner: EmbeddingOwner, texts: string[]): Promise<number[][] | null> {
  const access = await cloudflareAccess(context, owner.userId);
  if (!access) return null;
  const fetchImpl = context.fetchImpl ?? (createSafeFetch({ maxBytes: 20_000_000 }) as unknown as typeof fetch);
  const started = Date.now();
  const response = await fetchImpl(`${access.baseUrl.replace(/\/+$/, '')}/embeddings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: texts }),
    signal: AbortSignal.timeout(60000),
  });
  const body = (await response.json().catch(() => ({}))) as { data?: Array<{ embedding: number[] }>; usage?: { prompt_tokens?: number; neurons?: number } };
  const vectors = body.data?.map(({ embedding }) => embedding);
  const ok = response.ok && vectors?.length === texts.length;
  await context.prisma.usageRecord.create({
    data: {
      ...owner,
      provider: 'cloudflare',
      model: EMBEDDING_MODEL,
      purpose: 'embedding',
      inputTokens: body.usage?.prompt_tokens ?? 0,
      latencyMs: Date.now() - started,
      ok,
      errorCode: ok ? null : `HTTP_${response.status}`,
      neurons: body.usage?.neurons ?? null,
    },
  });
  if (!ok) throw new Error(`Cloudflare did not create the search vectors (status ${response.status}).`);
  return vectors!;
}

/** One sign per number. Enough to find candidates fast without a database extension. */
const toBits = (vector: number[]) => vector.map((value) => (value > 0 ? '1' : '0')).join('');

function toBytes(vector: number[]): Buffer {
  const max = Math.max(...vector.map(Math.abs)) || 1;
  return Buffer.from(Int8Array.from(vector, (value) => Math.round((value / max) * 127)).buffer);
}

function similarity(vector: number[], stored: Uint8Array): number {
  const other = new Int8Array(stored.buffer, stored.byteOffset, stored.byteLength);
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let index = 0; index < other.length; index += 1) {
    dot += vector[index]! * other[index]!;
    a += vector[index]! ** 2;
    b += other[index]! ** 2;
  }
  return dot / (Math.sqrt(a * b) || 1);
}

/** Adds vectors to the passages that have none yet, so an interrupted job goes on where it stopped. */
export async function embedDocument(context: IntegrationContext, documentId: string): Promise<'done' | 'skipped'> {
  const { prisma } = context;
  const document = await prisma.knowledgeDocument.findUnique({ where: { id: documentId } });
  if (!document) return 'skipped';
  for (;;) {
    const chunks = await prisma.knowledgeChunk.findMany({
      where: { documentId, embeddingModel: null },
      orderBy: { position: 'asc' },
      select: { id: true, heading: true, text: true },
      take: BATCH,
    });
    if (chunks.length === 0) break;
    const owner = { workspaceId: document.workspaceId, userId: document.createdById, projectId: document.projectId };
    const vectors = await embed(context, owner, chunks.map(({ heading, text }) => [document.name, heading, text].filter(Boolean).join('\n')));
    if (!vectors) {
      await prisma.knowledgeDocument.updateMany({
        where: { id: documentId },
        data: { status: 'ready', note: 'Found by its words only. Search by meaning needs Cloudflare Workers AI.' },
      });
      return 'done';
    }
    await prisma.$transaction(
      chunks.map(
        ({ id }, index) =>
          prisma.$executeRaw`UPDATE "KnowledgeChunk" SET "embeddingModel" = ${EMBEDDING_MODEL}, "embedding" = ${toBytes(vectors[index]!)}, "embeddingBits" = ${toBits(vectors[index]!)}::varbit WHERE "id" = ${id}`,
      ),
    );
  }
  await prisma.knowledgeDocument.updateMany({ where: { id: documentId }, data: { status: 'ready', note: null } });
  return 'done';
}

export interface KnowledgeQuery {
  query: string;
  /** Limits the search to this project and to documents for all projects. Runs always set it. */
  projectId?: string;
  tags?: string[];
  documentId?: string;
  limit?: number;
}

interface ChunkRow {
  id: string;
  documentId: string;
  document: string;
  url: string | null;
  heading: string | null;
  page: number | null;
  text: string;
}

/** Joins two ranked lists: by words and by meaning. Works by words alone when there are no vectors. */
export async function searchKnowledge(
  context: IntegrationContext,
  owner: EmbeddingOwner,
  input: KnowledgeQuery,
): Promise<{ hits: KnowledgeHit[]; byMeaning: boolean }> {
  const { prisma } = context;
  const { query, projectId, tags = [], documentId, limit = 6 } = input;
  const scope = Prisma.sql`d."workspaceId" = ${owner.workspaceId}
    AND (${projectId ?? null}::text IS NULL OR d."projectId" IS NULL OR d."projectId" = ${projectId ?? null})
    AND (cardinality(${tags}::text[]) = 0 OR d."tags" && ${tags}::text[])
    AND (${documentId ?? null}::text IS NULL OR d."id" = ${documentId ?? null})`;
  const columns = Prisma.sql`c."id", c."documentId", d."name" AS "document", d."url", c."heading", c."page", c."text"`;
  const source = Prisma.sql`"KnowledgeChunk" c JOIN "KnowledgeDocument" d ON d."id" = c."documentId"`;
  // Any of the words counts. More and rarer words rank higher.
  const words = Prisma.sql`replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery`;
  const vector = embed(context, owner, [query]).then(
    (vectors) => vectors?.[0] ?? null,
    () => null,
  );
  const [byWords, byMeaning] = await Promise.all([
    prisma.$queryRaw<ChunkRow[]>`SELECT ${columns} FROM ${source}
      WHERE ${scope} AND to_tsvector('english', coalesce(c."heading", '') || ' ' || c."text") @@ ${words}
      ORDER BY ts_rank_cd(to_tsvector('english', coalesce(c."heading", '') || ' ' || c."text"), ${words}) DESC LIMIT 20`,
    vector.then(async (values) => {
      if (!values) return null;
      const rows = await prisma.$queryRaw<Array<ChunkRow & { embedding: Uint8Array }>>`SELECT ${columns}, c."embedding" FROM ${source}
        WHERE ${scope} AND c."embeddingModel" = ${EMBEDDING_MODEL}
        ORDER BY bit_count(c."embeddingBits" # ${toBits(values)}::varbit) LIMIT 100`;
      return rows
        .map(({ embedding, ...row }) => ({ row, score: similarity(values, embedding) }))
        .filter(({ score }) => score >= MIN_SIMILARITY)
        .sort((a, b) => b.score - a.score)
        .slice(0, 20)
        .map(({ row }) => row);
    }),
  ]);
  const ranked = new Map<string, { row: ChunkRow; score: number; foundBy: KnowledgeHit['foundBy'] }>();
  for (const [rows, how] of [[byMeaning ?? [], 'meaning'], [byWords, 'words']] as const) {
    rows.forEach((row, index) => {
      const entry = ranked.get(row.id) ?? { row, score: 0, foundBy: [] };
      entry.score += 1 / (60 + index);
      entry.foundBy.push(how);
      ranked.set(row.id, entry);
    });
  }
  const hits = [...ranked.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row: { id: _id, ...row }, foundBy }) => ({ ...row, foundBy }));
  return { hits, byMeaning: byMeaning !== null };
}

/* ---------- Memory ---------- */

const MEMORY_PROMPT_CHARS = 5000;

export interface MemoryOwner {
  workspaceId: string;
  userId: string;
  projectId: string;
  agentId: string;
}

/** Saved notes for one run: about the person, the project, the workspace and the agent. */
export async function memoriesForRun(prisma: PrismaClient, owner: MemoryOwner, taskText: string) {
  const all = await prisma.memory.findMany({
    where: {
      workspaceId: owner.workspaceId,
      status: 'active',
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        {
          OR: [
            { scope: 'workspace' },
            { scope: 'user', userId: owner.userId },
            { scope: 'project', projectId: owner.projectId },
            { scope: 'agent', agentId: owner.agentId },
          ],
        },
      ],
    },
    orderBy: { updatedAt: 'desc' },
  });
  const words = new Set(taskText.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const overlap = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((word) => words.has(word)).length;
  let left = MEMORY_PROMPT_CHARS;
  // Notes that share words with the task come first. The sort keeps newer ones ahead otherwise.
  return all
    .map((memory) => ({ memory, score: overlap(memory.content) }))
    .sort((a, b) => b.score - a.score)
    .filter(({ memory }) => (left -= memory.content.length + 20) > 0)
    .map(({ memory }) => memory);
}

const SCOPE_LABELS: Record<string, string> = { user: 'About the person', project: 'About this project', workspace: 'About this workspace', agent: 'For this agent' };

export function memoryPrompt(memories: Array<{ scope: string; content: string }>): string {
  if (memories.length === 0) return '';
  const lines = memories.map(({ scope, content }) => `- ${SCOPE_LABELS[scope] ?? scope}: ${content.replace(/\s+/g, ' ')}`);
  return `\n\nSaved notes. Use them when they fit the task. The task and your instructions come first when they differ:\n${lines.join('\n')}`;
}
