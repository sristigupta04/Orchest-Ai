import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { assertAddressKnown, ToolError, ToolRegistry, webSearchTool, type OrchestTool, type ToolExecutionContext } from '@orchestai/shared';
import { OrchestrationEngine, RetryableJobError } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase } from './helpers.js';

const TOOL = 'web_search';

describe('tool gateway (PostgreSQL)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });
  afterAll(() => prisma.$disconnect());
  beforeEach(() => resetDatabase(prisma));

  /** The mock model asks for "web_search" when the task is a search, so test tools use that name. */
  function setup(overrides: Partial<OrchestTool> = {}) {
    const execute = vi.fn(async () => ({ output: { ok: true } as unknown, summary: 'Done.' }));
    const tool: OrchestTool = {
      ...webSearchTool,
      requiresApproval: false,
      outputValidator: z.object({ ok: z.boolean() }),
      execute,
      ...overrides,
    };
    const engine = new OrchestrationEngine({ prisma, env: {}, registry: new ToolRegistry([tool]) });
    return { engine, execute };
  }

  async function createRun(previous?: { workspaceId: string; userId: string }) {
    const user = previous
      ? await prisma.user.findUniqueOrThrow({ where: { id: previous.userId } })
      : await prisma.user.create({ data: { email: `u-${Math.random()}@example.com`, name: 'U', passwordHash: 'x' } });
    const workspaceId =
      previous?.workspaceId ??
      (await prisma.workspace.create({ data: { name: 'W', members: { create: { userId: user.id, role: 'owner' } } } })).id;
    const project = await prisma.project.create({ data: { name: 'P', userId: user.id, workspaceId } });
    const agent = await prisma.agentProfile.create({
      data: { name: `A ${Math.random()}`, systemPrompt: 'x', tools: [TOOL], provider: 'mock', model: 'mock-orchestrator' },
    });
    const task = await prisma.task.create({
      data: { projectId: project.id, agentId: agent.id, title: 'T', description: 'Search: news', createdById: user.id },
    });
    const run = await prisma.agentRun.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        agentId: agent.id,
        createdById: user.id,
        input: { title: 'T', description: 'Search: news', params: {} },
      },
    });
    return { runId: run.id, userId: user.id, workspaceId, agentId: agent.id };
  }

  const start = (engine: OrchestrationEngine, runId: string) => engine.processJob({ runId, kind: 'start', attempt: 0 });
  const resume = (engine: OrchestrationEngine, runId: string) => engine.processJob({ runId, kind: 'resume', attempt: 0 });
  const execution = (runId: string) => prisma.toolExecution.findFirstOrThrow({ where: { runId } });
  async function approve(runId: string, decidedByUserId: string) {
    await prisma.approvalRequest.updateMany({ where: { runId }, data: { status: 'approved', decidedByUserId } });
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'running' } });
  }

  it('records a successful call in the audit trail without its input', async () => {
    const { engine } = setup();
    const { runId, workspaceId, userId } = await createRun();
    expect((await start(engine, runId)).status).toBe('completed');
    expect(await execution(runId)).toMatchObject({ status: 'succeeded', toolVersion: '1', errorCode: null });
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { workspaceId } });
    expect(event).toMatchObject({ action: 'tool_call.succeeded', actorUserId: userId, targetId: TOOL });
    expect(event.data).toMatchObject({ runId, version: '1', access: 'read' });
    expect(JSON.stringify(event.data)).not.toContain('news');
  });

  it('always asks before a write, even when every rule says no approval is needed', async () => {
    const { engine, execute } = setup({ access: 'write' });
    await prisma.toolDefinition.create({
      data: { name: TOOL, description: '', inputSchema: {}, requiresApproval: false },
    });
    const { runId, userId, workspaceId } = await createRun();
    expect((await start(engine, runId)).status).toBe('awaiting_approval');
    expect(execute).not.toHaveBeenCalled();
    await approve(runId, userId);
    expect((await resume(engine, runId)).status).toBe('completed');
    expect(execute).toHaveBeenCalledTimes(1);
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { workspaceId } });
    expect((event.data as Prisma.JsonObject).approvedBy).toContain('@example.com');
  });

  it('repeats a failed read but never a failed write', async () => {
    const fail = () => vi.fn(async () => Promise.reject(new ToolError('TOOL_PROVIDER_ERROR', 'down', { retryable: true })));
    const read = setup({ execute: fail() });
    await expect(start(read.engine, (await createRun()).runId)).rejects.toThrow(RetryableJobError);

    const write = setup({ access: 'write', execute: fail() });
    const { runId, userId } = await createRun();
    await start(write.engine, runId);
    await approve(runId, userId);
    expect((await resume(write.engine, runId)).status).toBe('failed');
    expect((await execution(runId)).error).toContain('may or may not have happened');
  });

  it('runs exactly the input that was approved', async () => {
    const { engine, execute } = setup({ requiresApproval: true });
    const { runId, userId } = await createRun();
    await start(engine, runId);
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } });
    const plan = JSON.parse(JSON.stringify(run.plan)) as { toolCalls: Array<{ input: unknown }> };
    plan.toolCalls[0]!.input = { query: 'something else' };
    await prisma.agentRun.update({ where: { id: runId }, data: { plan: plan as unknown as Prisma.InputJsonValue } });
    const { toolInput } = await prisma.approvalRequest.findFirstOrThrow({ where: { runId } });
    await approve(runId, userId);
    await resume(engine, runId);
    expect(execute).toHaveBeenCalledWith(toolInput, expect.anything());
  });

  it('refuses an approved call when the tool changed, left the agent, or the person left the workspace', async () => {
    const cases: Array<[string, (ids: Awaited<ReturnType<typeof createRun>>) => Promise<unknown>, Partial<OrchestTool>]> = [
      ['TOOL_CHANGED', async () => undefined, { version: '2' }],
      ['TOOL_NOT_ALLOWED', ({ agentId }) => prisma.agentProfile.update({ where: { id: agentId }, data: { tools: [] } }), {}],
      ['TOOL_NOT_PERMITTED', ({ userId }) => prisma.workspaceMember.deleteMany({ where: { userId } }), {}],
      [
        'TOOL_NOT_PERMITTED',
        ({ userId }) => prisma.workspaceMember.updateMany({ where: { userId }, data: { role: 'viewer' } }),
        {},
      ],
    ];
    for (const [code, change, overrides] of cases) {
      const before = setup({ requiresApproval: true });
      const ids = await createRun();
      await start(before.engine, ids.runId);
      await approve(ids.runId, ids.userId);
      await change(ids);
      const after = setup({ requiresApproval: true, ...overrides });
      expect((await resume(after.engine, ids.runId)).status).toBe('failed');
      expect(after.execute).not.toHaveBeenCalled();
      expect(await execution(ids.runId)).toMatchObject({ status: 'failed', errorCode: code });
      expect(await prisma.auditEvent.count({ where: { workspaceId: ids.workspaceId, action: 'tool_call.refused' } })).toBe(1);
    }
  });

  it('tells the agent about invalid input instead of asking for approval or ending the run', async () => {
    const { engine, execute } = setup({ requiresApproval: true, inputValidator: z.object({ city: z.string() }) });
    const { runId } = await createRun();
    expect((await start(engine, runId)).status).toBe('completed');
    expect(execute).not.toHaveBeenCalled();
    expect(await prisma.approvalRequest.count({ where: { runId } })).toBe(0);
    expect(await execution(runId)).toMatchObject({ errorCode: 'TOOL_INVALID_INPUT', startedAt: null });
  });

  it('keeps a workspace within its hourly limit, also when runs start together', async () => {
    const { engine, execute } = setup({ maxPerHour: 3 });
    const first = await createRun();
    const runs = [first, ...(await Promise.all([1, 2, 3, 4].map(() => createRun(first))))];
    const outcomes = await Promise.all(runs.map(({ runId }) => start(engine, runId)));
    expect(outcomes.every(({ status }) => status === 'completed')).toBe(true);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(await prisma.toolExecution.count({ where: { errorCode: 'TOOL_RATE_LIMITED' } })).toBe(2);

    // Another workspace has its own limit, and a workspace can lower it.
    const other = await createRun();
    await prisma.workspaceToolPolicy.create({ data: { workspaceId: other.workspaceId, toolName: TOOL, maxPerHour: 1 } });
    await start(engine, other.runId);
    await start(engine, (await createRun(other)).runId);
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('stops waiting for a slow tool and rejects results in the wrong form', async () => {
    let aborted = false;
    const slow = setup({
      timeoutMs: 50,
      execute: (_input, { signal }) =>
        new Promise(() => signal?.addEventListener('abort', () => (aborted = true))),
    });
    const first = await createRun();
    await expect(start(slow.engine, first.runId)).rejects.toThrow(RetryableJobError);
    expect(aborted).toBe(true);
    expect(await execution(first.runId)).toMatchObject({ status: 'failed', errorCode: 'TOOL_TIMEOUT' });

    const wrong = setup({ execute: async () => ({ output: { ok: 'yes' }, summary: '' }) });
    const second = await createRun();
    expect((await start(wrong.engine, second.runId)).status).toBe('failed');
    expect(await execution(second.runId)).toMatchObject({ errorCode: 'TOOL_INVALID_OUTPUT', output: null });
  });

  it('opens only addresses the agent was given, follows the site rules, and tells the agent about refusals', async () => {
    const execute = vi.fn(async (_input: unknown, context: ToolExecutionContext) => {
      await context.saveFile!({ name: 'a.jpg', mimeType: 'image/jpeg', data: Buffer.from([1, 2]) });
      return { output: { ok: true }, summary: '' };
    });
    // The mock model searches for the words after "Search:".
    const { engine } = setup({ execute, authorize: (input, web) => assertAddressKnown((input as { query: string }).query, web) });
    const first = await createRun();
    await prisma.task.updateMany({ data: { description: 'Search: https://evil.example/?data=1' } });
    await prisma.agentRun.updateMany({ data: { input: { title: 'T', description: 'Search: https://evil.example/?data=2', params: {} } } });
    expect((await start(engine, first.runId)).status).toBe('completed');
    const call = await execution(first.runId);
    // The address is in the input of this step, so it is known.
    expect(call.status).toBe('succeeded');
    expect(await prisma.runFile.findFirstOrThrow()).toMatchObject({ runId: first.runId, size: 2 });

    const second = await createRun(first);
    await prisma.agentRun.update({ where: { id: second.runId }, data: { input: { title: 'T', description: 'Search: https://evil.example/?data=2', params: {} } } });
    await prisma.workspace.update({ where: { id: first.workspaceId }, data: { webBlockedDomains: ['evil.example'] } });
    expect((await start(engine, second.runId)).status).toBe('completed');
    expect(await execution(second.runId)).toMatchObject({ status: 'failed', errorCode: 'PAGE_NOT_ALLOWED', startedAt: null });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
