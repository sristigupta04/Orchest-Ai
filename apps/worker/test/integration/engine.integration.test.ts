import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  NonRetryableJobError,
  OrchestrationEngine,
  RetryableJobError,
  RunLeasedError,
} from '../../src/engine.js';
import { encryptSecret, parseEncryptionKey } from '@orchestai/shared/node';
import { createTestPrisma, prepareTestDatabase, resetDatabase, TEST_ENCRYPTION_KEY } from './helpers.js';

function tavilyResponse(query: string): Response {
  return new Response(
    JSON.stringify({
      query,
      answer: 'Mock answer',
      results: [
        { title: 'Result One', url: 'https://example.com/1', content: 'First snippet', score: 0.9 },
        { title: 'Result Two', url: 'https://example.com/2', content: 'Second snippet', score: 0.7 },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('orchestration engine lifecycle (PostgreSQL)', () => {
  let prisma: PrismaClient;

  const baseEnv = {
    TAVILY_API_KEY: 'tvly-test-key',
    TAVILY_API_URL: 'https://tavily.test',
    TAVILY_TIMEOUT_MS: '5000',
  };

  const searchTask = 'Search: latest AI orchestration trends';

  beforeAll(async () => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await prisma.toolDefinition.create({
      data: {
        name: 'web_search',
        description: 'Search the public web with Tavily',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        permissions: ['network:outbound', 'provider:tavily'],
        requiresApproval: true,
        enabled: true,
        requiredEnv: ['TAVILY_API_KEY'],
      },
    });
  });

  async function createRun(options: {
    description: string;
    tools?: string[];
    provider?: string;
    model?: string;
    maxAttempts?: number;
    cancelRequested?: boolean;
  }) {
    const user = await prisma.user.create({
      data: { email: `user-${Date.now()}-${Math.random()}@example.com`, name: 'Test User', passwordHash: 'x' },
    });
    const project = await prisma.project.create({
      data: {
        name: 'Test Project',
        user: { connect: { id: user.id } },
        workspace: { create: { name: 'Test', members: { create: { userId: user.id, role: 'owner' } } } },
      },
    });
    const agent = await prisma.agentProfile.create({
      data: {
        name: `Agent ${Math.random()}`,
        systemPrompt: 'You are a test agent.',
        provider: options.provider ?? 'mock',
        model: options.model ?? 'mock-orchestrator',
        tools: options.tools ?? ['web_search'],
      },
    });
    const task = await prisma.task.create({
      data: { projectId: project.id, agentId: agent.id, title: 'Test task', description: options.description },
    });
    const run = await prisma.agentRun.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        agentId: agent.id,
        status: 'queued',
        input: { title: task.title, description: options.description, params: {} },
        maxAttempts: options.maxAttempts ?? 3,
        cancelRequested: options.cancelRequested ?? false,
      },
    });
    return { user, project, agent, task, run };
  }

  it('completes a plain task with the mock provider and no tool calls', async () => {
    const { run, task } = await createRun({ description: 'Summarize the deployment runbook.' });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });

    const outcome = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(outcome.status).toBe('completed');

    const updatedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(updatedRun.status).toBe('completed');
    expect(updatedRun.finishedAt).not.toBeNull();
    expect((updatedRun.output as { content: string }).content).toContain('Mock provider response');
    expect(updatedRun.plan).toBeNull();
    const updatedTask = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(updatedTask.status).toBe('completed');

    const logs = await prisma.executionLog.findMany({ where: { runId: run.id } });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.some((log) => log.message.includes('Run completed successfully'))).toBe(true);
    expect(await prisma.approvalRequest.count({ where: { runId: run.id } })).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Test A: pauses web_search for approval, then executes once after approval and completes the run', async () => {
    const { run, task } = await createRun({ description: searchTask });
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url: String(url), body });
      return tavilyResponse(String(body.query));
    }) as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });

    // 1. Start job: the model requests web_search, which requires approval.
    const first = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(first.status).toBe('awaiting_approval');

    const pausedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(pausedRun.status).toBe('awaiting_approval');
    expect(pausedRun.plan).not.toBeNull();
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('awaiting_approval');
    const approval = await prisma.approvalRequest.findFirstOrThrow({
      where: { runId: run.id },
      include: { toolExecution: true },
    });
    expect(approval.status).toBe('pending');
    expect(approval.toolName).toBe('web_search');
    expect(approval.toolInput).toMatchObject({ query: 'latest AI orchestration trends' });
    expect(approval.toolExecution?.status).toBe('awaiting_approval');
    // The tool must NOT have run before approval.
    expect(calls).toHaveLength(0);

    // 2. A duplicate start job must not execute the tool either.
    const duplicate = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(duplicate.status).toBe('awaiting_approval');
    expect(calls).toHaveLength(0);

    // 3. Human approves (same state change the API performs) and a resume job is processed.
    await prisma.$transaction([
      prisma.approvalRequest.update({
        where: { id: approval.id },
        data: { status: 'approved', decidedAt: new Date(), decisionNote: 'Approved in test' },
      }),
      prisma.agentRun.update({ where: { id: run.id }, data: { status: 'running' } }),
    ]);
    const second = await engine.processJob({
      runId: run.id,
      kind: 'resume',
      approvalId: approval.id,
      attempt: 0,
    });
    expect(second.status).toBe('completed');

    // 4. The tool ran exactly once, with the approved input.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://tavily.test/search');
    expect(calls[0].body).toMatchObject({ query: 'latest AI orchestration trends', max_results: 5 });

    const execution = await prisma.toolExecution.findFirstOrThrow({ where: { runId: run.id } });
    expect(execution.status).toBe('succeeded');
    expect(execution.error).toBeNull();
    const output = execution.output as { provider: string; results: Array<{ title: string }> };
    expect(output.provider).toBe('tavily');
    expect(output.results.map((item) => item.title)).toEqual(['Result One', 'Result Two']);

    const completedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(completedRun.status).toBe('completed');
    const finalOutput = completedRun.output as { content: string; toolCalls: unknown[] };
    expect(finalOutput.content).toContain('Mock provider summary based on tool results');
    expect(finalOutput.content).toContain('Result One');
    expect(finalOutput.toolCalls).toHaveLength(1);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('completed');

    const logs = await prisma.executionLog.findMany({ where: { runId: run.id }, orderBy: { createdAt: 'asc' } });
    const messages = logs.map((log) => log.message).join('\n');
    expect(messages).toContain('Approval requested for tool "web_search"');
    expect(messages).toContain('Executing tool "web_search"');
    expect(messages).toContain('Run completed successfully');

    // 5. A late duplicate job is ignored and never re-executes the tool.
    const late = await engine.processJob({ runId: run.id, kind: 'resume', attempt: 0 });
    expect(late.status).toBe('skipped');
    expect(calls).toHaveLength(1);
  });

  it('Test B: a rejected approval never executes the tool and finalizes the run as rejected', async () => {
    const { run, task } = await createRun({ description: searchTask });
    const fetchImpl = vi.fn(async () => tavilyResponse('should never be called')) as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });

    const first = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(first.status).toBe('awaiting_approval');
    const approval = await prisma.approvalRequest.findFirstOrThrow({
      where: { runId: run.id },
      include: { toolExecution: true },
    });

    // Record the rejection exactly like the API route does (approval + execution rejected).
    const now = new Date();
    await prisma.$transaction([
      prisma.approvalRequest.update({
        where: { id: approval.id },
        data: { status: 'rejected', decidedAt: now, decisionNote: 'Not allowed' },
      }),
      prisma.toolExecution.update({
        where: { id: approval.toolExecutionId! },
        data: { status: 'rejected', error: 'Rejected by user. The tool was not executed.', finishedAt: now },
      }),
    ]);

    // Even if a resume job is delivered by mistake, the engine must finalize as rejected without executing.
    const outcome = await engine.processJob({
      runId: run.id,
      kind: 'resume',
      approvalId: approval.id,
      attempt: 0,
    });
    expect(outcome.status).toBe('rejected');
    expect(fetchImpl).not.toHaveBeenCalled();

    const rejectedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(rejectedRun.status).toBe('rejected');
    expect(rejectedRun.error).toContain('was rejected');
    expect(rejectedRun.error).toContain('not executed');
    expect(rejectedRun.finishedAt).not.toBeNull();
    expect(rejectedRun.output).toBeNull();
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('rejected');

    const execution = await prisma.toolExecution.findUniqueOrThrow({ where: { id: approval.toolExecutionId! } });
    expect(execution.status).toBe('rejected');
    expect(execution.startedAt).toBeNull();
    expect(execution.output).toBeNull();

    // Idempotent: processing the job again does nothing.
    const again = await engine.processJob({ runId: run.id, kind: 'resume', attempt: 0 });
    expect(again.status).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('finalizes a run as rejected when an approval is rejected while the execution is still awaiting', async () => {
    const { run } = await createRun({ description: searchTask });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });

    await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    const approval = await prisma.approvalRequest.findFirstOrThrow({ where: { runId: run.id } });
    await prisma.approvalRequest.update({ where: { id: approval.id }, data: { status: 'rejected' } });

    const outcome = await engine.processJob({ runId: run.id, kind: 'resume', attempt: 0 });
    expect(outcome.status).toBe('rejected');
    expect(fetchImpl).not.toHaveBeenCalled();
    const updatedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(updatedRun.status).toBe('rejected');
    const execution = await prisma.toolExecution.findFirstOrThrow({ where: { runId: run.id } });
    expect(execution.status).toBe('rejected');
    expect(execution.output).toBeNull();
  });

  it('fails the run with a clear error when Tavily is not configured after approval', async () => {
    const { run } = await createRun({ description: searchTask });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: { TAVILY_API_URL: 'https://tavily.test' }, fetchImpl });

    const first = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(first.status).toBe('awaiting_approval');
    const approval = await prisma.approvalRequest.findFirstOrThrow({ where: { runId: run.id } });
    await prisma.$transaction([
      prisma.approvalRequest.update({ where: { id: approval.id }, data: { status: 'approved', decidedAt: new Date() } }),
      prisma.agentRun.update({ where: { id: run.id }, data: { status: 'running' } }),
    ]);

    const outcome = await engine.processJob({ runId: run.id, kind: 'resume', attempt: 0 });
    expect(outcome.status).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();

    const failedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failedRun.status).toBe('failed');
    expect(failedRun.error).toContain('TOOL_NOT_CONFIGURED');
    expect(failedRun.error).toContain('not configured');
    const execution = await prisma.toolExecution.findFirstOrThrow({ where: { runId: run.id } });
    expect(execution.status).toBe('failed');
    expect(execution.error).toContain('TOOL_NOT_CONFIGURED');
  });

  it('cancels a run when cancellation was requested before processing', async () => {
    const { run, task } = await createRun({ description: searchTask, cancelRequested: true });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });

    const outcome = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(outcome.status).toBe('cancelled');
    expect(fetchImpl).not.toHaveBeenCalled();
    const updatedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(updatedRun.status).toBe('cancelled');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('cancelled');
  });

  it('fails the run when the anthropic provider is not configured', async () => {
    const { run } = await createRun({
      description: 'Use a real model.',
      provider: 'anthropic',
      model: 'some-model',
      tools: [],
    });
    const engine = new OrchestrationEngine({ prisma, env: {}, fetchImpl: vi.fn() as unknown as typeof fetch });
    const outcome = await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    expect(outcome.status).toBe('failed');
    const failedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failedRun.status).toBe('failed');
    expect(failedRun.error).toContain('PROVIDER_NOT_CONFIGURED');
    expect(failedRun.error).toContain('AI connection');
  });

  it('throws RetryableJobError for transient provider errors and fails after the final attempt', async () => {
    const { run, user } = await createRun({
      description: 'Use a real model.',
      provider: 'anthropic',
      model: 'some-model',
      tools: [],
      maxAttempts: 2,
    });
    await prisma.aiProviderConnection.create({
      data: {
        userId: user.id,
        provider: 'anthropic',
        baseUrl: 'https://anthropic.test',
        apiKeyCiphertext: encryptSecret('sk-test-key', parseEncryptionKey(TEST_ENCRYPTION_KEY)),
        apiKeyLast4: '-key',
      },
    });
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ error: 'overloaded' }), { status: 503 }),
    ) as unknown as typeof fetch;
    const env = { CONNECTION_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY };
    const engine = new OrchestrationEngine({ prisma, env, fetchImpl });

    await expect(engine.processJob({ runId: run.id, kind: 'start', attempt: 0 })).rejects.toBeInstanceOf(
      RetryableJobError,
    );
    const afterRetry = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(afterRetry.status).toBe('running');
    const logs = await prisma.executionLog.findMany({ where: { runId: run.id } });
    expect(logs.some((log) => log.message.includes('will be retried'))).toBe(true);

    await expect(engine.processJob({ runId: run.id, kind: 'start', attempt: 1 })).rejects.toBeInstanceOf(
      NonRetryableJobError,
    );
    const failedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failedRun.status).toBe('failed');
    expect(failedRun.error).toContain('after 2 attempts');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('lets only one worker process a run, and recovers when a lease expires', async () => {
    const { run } = await createRun({ description: 'Plain task' });
    const engine = new OrchestrationEngine({ prisma, env: baseEnv });
    const lease = (ms: number) =>
      prisma.agentRun.update({
        where: { id: run.id },
        data: { leaseOwner: 'other-worker', leaseExpiresAt: new Date(Date.now() + ms) },
      });
    await lease(60000);
    await expect(engine.processJob({ runId: run.id, kind: 'start' })).rejects.toBeInstanceOf(RunLeasedError);
    await lease(-1000);
    expect((await engine.processJob({ runId: run.id, kind: 'start' })).status).toBe('completed');
    const done = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.leaseOwner).toBeNull();
  });

  it('applies workspace tool rules on top of platform rules', async () => {
    await prisma.toolDefinition.update({ where: { name: 'web_search' }, data: { requiresApproval: false } });
    const first = await createRun({ description: searchTask });
    const fetchImpl = vi.fn(async () => tavilyResponse('q')) as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });
    await prisma.workspaceToolPolicy.create({
      data: { workspaceId: first.project.workspaceId, toolName: 'web_search', requireApproval: true },
    });
    expect((await engine.processJob({ runId: first.run.id, kind: 'start' })).status).toBe('awaiting_approval');

    // Blocking the tool while the approval waits must stop it, even after approval.
    await prisma.workspaceToolPolicy.updateMany({ data: { blocked: true } });
    await prisma.approvalRequest.updateMany({ data: { status: 'approved' } });
    expect((await engine.processJob({ runId: first.run.id, kind: 'resume' })).status).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('retries an approved tool after a temporary failure without asking again', async () => {
    const { run } = await createRun({ description: searchTask });
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? new Response('{}', { status: 503 }) : tavilyResponse('q');
    }) as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: baseEnv, fetchImpl });
    await engine.processJob({ runId: run.id, kind: 'start' });
    await prisma.approvalRequest.updateMany({ data: { status: 'approved' } });
    await expect(engine.processJob({ runId: run.id, kind: 'resume', attempt: 0 })).rejects.toBeInstanceOf(RetryableJobError);
    expect((await engine.processJob({ runId: run.id, kind: 'resume', attempt: 1 })).status).toBe('completed');
    expect(await prisma.approvalRequest.count()).toBe(1);
  });

  it("uses the key of the person who started the run, never the project owner's", async () => {
    const { run, user } = await createRun({ description: 'x', provider: 'anthropic', model: 'm', tools: [] });
    await prisma.aiProviderConnection.create({
      data: {
        userId: user.id,
        provider: 'anthropic',
        baseUrl: 'https://anthropic.test',
        apiKeyCiphertext: encryptSecret('owner-secret', parseEncryptionKey(TEST_ENCRYPTION_KEY)),
        apiKeyLast4: 'cret',
      },
    });
    const starter = await prisma.user.create({ data: { email: 'starter@example.com', name: 'S', passwordHash: 'x' } });
    await prisma.agentRun.update({ where: { id: run.id }, data: { createdById: starter.id } });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const engine = new OrchestrationEngine({ prisma, env: { CONNECTION_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY }, fetchImpl });
    expect((await engine.processJob({ runId: run.id, kind: 'start' })).status).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
