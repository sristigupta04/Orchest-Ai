import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { MockProvider, type LlmRequest } from '@orchestai/shared';
import { OrchestrationEngine } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase } from './helpers.js';

describe('chat and notifications (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let userId: string;
  let deciderId: string;
  let workspaceId: string;
  let projectId: string;
  let agentId: string;
  const env = { TAVILY_API_KEY: 'tvly-test-key' };

  beforeAll(() => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });
  afterAll(() => prisma.$disconnect());
  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetDatabase(prisma);
    const person = async (name: string) => (await prisma.user.create({ data: { email: `${name}@example.com`, name, passwordHash: 'x' } })).id;
    [userId, deciderId] = [await person('ana'), await person('ben')];
    const viewerId = await person('cara');
    workspaceId = (
      await prisma.workspace.create({
        data: { name: 'W', members: { create: [{ userId, role: 'owner' }, { userId: deciderId, role: 'admin' }, { userId: viewerId, role: 'viewer' }] } },
      })
    ).id;
    projectId = (await prisma.project.create({ data: { name: 'P', userId, workspaceId } })).id;
    agentId = (await prisma.agentProfile.create({ data: { workspaceId, name: 'Helper', systemPrompt: 'x', provider: 'mock', model: 'm', tools: ['web_search'] } })).id;
    await prisma.toolDefinition.create({ data: { name: 'web_search', description: 'x', inputSchema: {}, permissions: [], requiresApproval: true, enabled: true, requiredEnv: [] } });
  });

  const run = async (description: string, conversationId: string | null = null) => {
    const task = await prisma.task.create({ data: { projectId, agentId, title: description, description, conversationId, createdById: userId } });
    const { id } = await prisma.agentRun.create({ data: { taskId: task.id, projectId, agentId, input: {}, createdById: userId } });
    await new OrchestrationEngine({ prisma, env }).processJob({ runId: id, kind: 'start' });
    return id;
  };
  const told = async (who: string) => (await prisma.notification.findMany({ where: { userId: who }, orderBy: { createdAt: 'asc' } })).map(({ kind, title }) => [kind, title]);

  it('gives the model the earlier turns of the same chat only', async () => {
    const requests: LlmRequest[] = [];
    const complete = MockProvider.prototype.complete;
    vi.spyOn(MockProvider.prototype, 'complete').mockImplementation(function (this: MockProvider, request, options) {
      requests.push(structuredClone(request));
      return complete.call(this, request, options);
    });
    const chat = () => prisma.conversation.create({ data: { workspaceId, projectId, agentId, userId, title: 'T' } });
    const [first, second] = [await chat(), await chat()];
    await run('My name is Ana', first.id);
    await run('Other chat', second.id);
    await run('What is my name?', first.id);
    expect(requests[2]!.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(requests[2]!.messages[0]!.content).toBe('My name is Ana');
    expect(requests[2]!.messages[2]!.content).toBe('What is my name?');
    expect(JSON.stringify(requests[2])).not.toContain('Other chat');
    // The person watches the chat, so a finished answer is no news.
    expect(await told(userId)).toEqual([]);
  });

  it('ends a running model call when a person stops the run', async () => {
    const call = vi.spyOn(MockProvider.prototype, 'complete').mockImplementation(
      (_request, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason))),
    );
    const working = run('A very long story');
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    await prisma.agentRun.updateMany({ data: { cancelRequested: true } });
    const id = await working;
    expect(await prisma.agentRun.findUnique({ where: { id }, include: { task: true } })).toMatchObject({ status: 'cancelled', task: { status: 'cancelled' } });
    expect(await prisma.usageRecord.findMany()).toMatchObject([{ ok: false, errorCode: 'STOPPED' }]);
  });

  it('tells the starter about the end, and the right people about approvals', async () => {
    await run('Write a line');
    expect(await told(userId)).toEqual([['run_completed', 'Finished: Write a line']]);
    expect(await told(deciderId)).toEqual([]);

    await run('Search: tea');
    expect(await told(deciderId)).toEqual([['approval', 'Approval needed: Search: tea']]);
    expect((await prisma.notification.findMany({ where: { kind: 'approval' } })).length).toBe(2);

    const chat = await prisma.conversation.create({ data: { workspaceId, projectId, agentId, userId, title: 'T' } });
    await run('Search: coffee', chat.id);
    expect((await told(deciderId)).length).toBe(2);
    expect((await told(userId)).length).toBe(2);
  });
});
