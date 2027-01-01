import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { encryptSecret, parseEncryptionKey } from '@orchestai/shared/node';
import { OrchestrationEngine } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase, TEST_ENCRYPTION_KEY } from './helpers.js';

interface ChatBody {
  messages: Array<{ role: string; content: string }>;
  tools?: Array<{ function: { name: string } }>;
}

describe('skills in runs (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let requests: ChatBody[];

  beforeAll(() => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });
  afterAll(() => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase(prisma);
    requests = [];
  });

  /** The fake model loads `asks` in its first answer and then finishes. */
  async function start(options: { asks?: string; skill?: object; version?: number | null; tools?: string[]; test?: boolean } = {}) {
    const user = await prisma.user.create({ data: { email: 'u@example.com', name: 'U', passwordHash: 'x' } });
    const workspace = await prisma.workspace.create({ data: { name: 'W', members: { create: { userId: user.id, role: 'owner' } } } });
    const project = await prisma.project.create({ data: { name: 'P', userId: user.id, workspaceId: workspace.id } });
    const text = (version: number, tools: string[] = []) => ({
      version,
      tools,
      description: `Description ${version}`,
      instructions: `Instructions ${version}`,
      outputContract: 'A table',
      createdByEmail: 'u@example.com',
    });
    const skill = await prisma.skill.create({
      data: {
        workspaceId: workspace.id,
        name: 'check',
        createdById: user.id,
        currentVersion: 2,
        versions: { create: [text(1), text(2, options.tools)] },
        ...options.skill,
      },
      include: { versions: { orderBy: { version: 'asc' } } },
    });
    const agent = await prisma.agentProfile.create({
      data: {
        workspaceId: workspace.id,
        name: 'A',
        systemPrompt: 'You are A.',
        provider: 'openai',
        model: 'm',
        ...(options.test ? {} : { skills: { create: { skillId: skill.id, version: options.version ?? null } } }),
      },
    });
    await prisma.aiProviderConnection.create({
      data: {
        userId: user.id,
        provider: 'openai',
        baseUrl: 'https://openai.test/v1',
        apiKeyCiphertext: encryptSecret('k', parseEncryptionKey(TEST_ENCRYPTION_KEY)),
        apiKeyLast4: 'k',
      },
    });
    const task = await prisma.task.create({ data: { projectId: project.id, agentId: agent.id, title: 'T', description: 'D' } });
    const run = await prisma.agentRun.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        agentId: agent.id,
        createdById: user.id,
        input: { title: 'T', description: 'D', params: {} },
        testSkillVersionId: options.test ? skill.versions[0]!.id : null,
      },
    });
    const engine = new OrchestrationEngine({
      prisma,
      env: { CONNECTION_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY },
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)) as ChatBody);
        const call = {
          id: 'c1',
          type: 'function',
          function: { name: 'use_skill', arguments: JSON.stringify({ name: options.asks ?? 'check' }) },
        };
        const first = requests.length === 1 && options.asks !== '';
        const message = first ? { role: 'assistant', content: null, tool_calls: [call] } : { role: 'assistant', content: 'Done' };
        return new Response(JSON.stringify({ model: 'm', choices: [{ message, finish_reason: first ? 'tool_calls' : 'stop' }] }));
      }) as typeof fetch,
    });
    const outcome = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    return { outcome, execution: await prisma.toolExecution.findFirst({ where: { runId: run.id } }) };
  }
  const system = () => requests[0]!.messages[0]!.content;

  it('offers only the description, then loads the newest version and records it', async () => {
    const { outcome, execution } = await start();
    expect(outcome.status).toBe('completed');
    expect(system()).toContain('- check: Description 2');
    expect(system()).not.toContain('Instructions 2');
    expect(requests[1]!.messages.at(-1)!.content).toContain('Instructions 2');
    expect(requests[1]!.messages.at(-1)!.content).toContain('A table');
    expect(execution).toMatchObject({ toolName: 'use_skill', status: 'succeeded', toolVersion: '2' });
    expect(JSON.stringify(execution!.output)).not.toContain('Instructions');
  });

  it('keeps an agent on a fixed version', async () => {
    await start({ version: 1 });
    expect(requests[1]!.messages.at(-1)!.content).toContain('Instructions 1');
  });

  it.each([
    ['is switched off', { skill: { enabled: false } }],
    ['became private', { skill: { visibility: 'private' } }],
    ['needs a tool the agent lacks', { tools: ['web_search'] }],
  ])('does not offer a skill that %s, and the run goes on', async (_name, options) => {
    const { outcome, execution } = await start(options);
    expect(system()).not.toContain('Description');
    expect(requests[0]!.tools ?? []).toEqual([]);
    // The fake model asks for it anyway.
    expect(execution).toMatchObject({ status: 'failed', errorCode: 'TOOL_INVALID_INPUT' });
    expect(outcome.status).toBe('completed');
  });

  it('tests exactly the chosen version, even when the skill is off and private', async () => {
    const { execution } = await start({ test: true, skill: { enabled: false, visibility: 'private' } });
    expect(system()).toContain('Description 1');
    expect(execution).toMatchObject({ status: 'succeeded', toolVersion: '1' });
  });
});
