import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { RunJobPayload } from '@orchestai/shared';
import { encryptSecret, parseEncryptionKey } from '@orchestai/shared/node';
import { OrchestrationEngine } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase, TEST_ENCRYPTION_KEY } from './helpers.js';

interface ChatBody {
  model: string;
  messages: Array<{ role: string; content: string }>;
}
type Reply = string | { status: number } | { text: string; cost: number };

describe('model gateway and team runs (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let requests: ChatBody[];
  let jobs: RunJobPayload[];

  beforeAll(() => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });
  afterAll(() => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase(prisma);
    requests = [];
    jobs = [];
  });

  async function setup(options: {
    reply?: (body: ChatBody) => Reply;
    provider?: string;
    model?: string;
    fallbacks?: object[];
    kind?: string;
    agents?: string[];
    description?: string;
    env?: Record<string, string>;
  }) {
    const user = await prisma.user.create({ data: { email: 'u@example.com', name: 'U', passwordHash: 'x' } });
    const project = await prisma.project.create({
      data: {
        name: 'P',
        user: { connect: { id: user.id } },
        workspace: { create: { name: 'W', members: { create: { userId: user.id, role: 'owner' } } } },
      },
    });
    const agents = [];
    for (const name of options.agents ?? ['Lead']) {
      agents.push(
        await prisma.agentProfile.create({
          data: {
            workspaceId: project.workspaceId,
            name,
            systemPrompt: `You are ${name}.`,
            provider: options.provider ?? 'openai',
            model: options.model ?? 'main-model',
            fallbacks: options.fallbacks ?? [],
          },
        }),
      );
    }
    for (const provider of ['openai', 'gemini']) {
      await prisma.aiProviderConnection.create({
        data: {
          userId: user.id,
          provider,
          baseUrl: `https://${provider}.test/v1`,
          apiKeyCiphertext: encryptSecret('k', parseEncryptionKey(TEST_ENCRYPTION_KEY)),
          apiKeyLast4: 'k',
        },
      });
    }
    const description = options.description ?? 'Do the work';
    const task = await prisma.task.create({
      data: { projectId: project.id, agentId: agents[0].id, title: 'Job', description },
    });
    const run = await prisma.agentRun.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        agentId: agents[0].id,
        createdById: user.id,
        kind: options.kind ?? 'agent',
        input: { title: 'Job', description, params: {} },
      },
    });
    const engine = new OrchestrationEngine({
      prisma,
      env: { CONNECTION_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY, ...options.env },
      enqueue: async (job) => void jobs.push(job),
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as ChatBody;
        requests.push(body);
        const reply = options.reply?.(body) ?? 'ok';
        if (typeof reply === 'object' && 'status' in reply) return new Response('{"error":{"message":"down"}}', reply);
        const text = typeof reply === 'string' ? reply : reply.text;
        return Response.json({
          choices: [{ message: { content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50, ...(typeof reply === 'object' ? { cost: reply.cost } : {}) },
        });
      }) as unknown as typeof fetch,
    });
    const read = () => prisma.agentRun.findUniqueOrThrow({ where: { id: run.id }, include: { task: true } });
    /** Processes queued jobs until none are left, like a worker would. */
    const drain = async () => {
      while (jobs.length > 0) await engine.processJob(jobs.shift()!);
    };
    const start = () => engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
    const approvePlan = async () => {
      await prisma.approvalRequest.updateMany({ where: { runId: run.id }, data: { status: 'approved' } });
      await prisma.agentRun.update({ where: { id: run.id }, data: { status: 'running' } });
      jobs.push({ runId: run.id, kind: 'resume', attempt: 0 });
      await drain();
    };
    return { user, project, agents, run, task, engine, read, drain, start, approvePlan };
  }

  const plan = (steps: Array<[key: string, agent: string, dependsOn?: string[]]>) =>
    JSON.stringify({
      objective: 'Goal',
      steps: steps.map(([key, agent, dependsOn = []]) => ({ key, title: key, instructions: `DO-${key}`, agent, dependsOn })),
    });
  const isPlanning = (body: ChatBody) => body.messages[0].content.startsWith('You plan work');
  const isSummary = (body: ChatBody) => body.messages[0].content.includes('You lead a team');
  const lastText = (body: ChatBody) => body.messages.at(-1)!.content;

  describe('gateway', () => {
    it('tells every model what day it is', async () => {
      const t = await setup({});
      await t.start();
      expect(requests[0].messages[0].content).toMatch(new RegExp(`Today is \\w+, \\d+ \\w+ ${new Date().getUTCFullYear()}`));
    });

    it('falls back to the next model and records both calls with reported and estimated cost', async () => {
      const t = await setup({
        fallbacks: [{ provider: 'gemini', model: 'backup' }],
        reply: (body) => (body.model === 'main-model' ? { status: 503 } : { text: 'done', cost: 0.02 }),
      });
      await prisma.modelPrice.create({
        data: {
          workspaceId: t.project.workspaceId,
          provider: 'gemini',
          model: 'backup',
          inputUsdPerMillion: 10,
          outputUsdPerMillion: 20,
        },
      });
      expect((await t.start()).status).toBe('completed');
      const usage = await prisma.usageRecord.findMany({ orderBy: { createdAt: 'asc' } });
      expect(usage).toMatchObject([
        { provider: 'openai', ok: false, inputTokens: 0, estimatedCostUsd: null },
        { provider: 'gemini', ok: true, inputTokens: 100, outputTokens: 50, reportedCostUsd: 0.02 },
      ]);
      expect(usage[1].estimatedCostUsd).toBeCloseTo(0.002);
      expect((await t.read()).output).toMatchObject({ provider: 'gemini', model: 'backup' });
    });

    it('routes automatic agents by kind of task', async () => {
      const t = await setup({ provider: 'auto', model: 'auto', description: 'Fix the bug in this Python function' });
      await prisma.modelRoute.createMany({
        data: [
          { workspaceId: t.project.workspaceId, taskClass: 'general', position: 0, provider: 'openai', model: 'small' },
          { workspaceId: t.project.workspaceId, taskClass: 'coding', position: 0, provider: 'gemini', model: 'coder' },
        ],
      });
      expect((await t.start()).status).toBe('completed');
      expect(requests.map((request) => request.model)).toEqual(['coder']);
    });

    it('uses the shared Cloudflare account and default model when an automatic agent has no route', async () => {
      const t = await setup({
        provider: 'auto',
        model: 'auto',
        env: { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'token', CLOUDFLARE_MODEL: '@cf/test/model' },
      });
      expect((await t.start()).status).toBe('completed');
      expect(requests.map((request) => request.model)).toEqual(['@cf/test/model']);
      expect(await prisma.usageRecord.findMany({ select: { provider: true, ok: true } })).toEqual([{ provider: 'cloudflare', ok: true }]);
    });

    it('fails clearly when Cloudflare is not set up, and never uses the mock provider', async () => {
      const t = await setup({ provider: 'auto', model: 'auto' });
      expect((await t.start()).status).toBe('failed');
      expect((await t.read()).error).toContain('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
      expect(requests).toHaveLength(0);
    });

    it('stops before the call when the monthly budget is used up', async () => {
      const t = await setup({});
      await prisma.workspace.update({ where: { id: t.project.workspaceId }, data: { monthlyTokenLimit: 100 } });
      await prisma.usageRecord.create({
        data: {
          workspaceId: t.project.workspaceId, userId: t.user.id, projectId: t.project.id, agentId: t.agents[0].id,
          runId: 'old', provider: 'openai', model: 'm', purpose: 'agent', inputTokens: 100, latencyMs: 1, ok: true,
        },
      });
      expect((await t.start()).status).toBe('failed');
      expect((await t.read()).error).toContain('BUDGET_EXCEEDED');
      expect(requests).toHaveLength(0);
    });

    it('skips a provider whose limit is used up, and stops a member whose limit is used up', async () => {
      const t = await setup({ fallbacks: [{ provider: 'gemini', model: 'backup' }] });
      const { workspaceId } = t.project;
      await prisma.usageLimit.create({ data: { workspaceId, kind: 'provider', target: 'openai', tokenLimit: 100 } });
      await prisma.usageRecord.create({
        data: { workspaceId, userId: t.user.id, provider: 'openai', model: 'm', purpose: 'agent', inputTokens: 100, latencyMs: 1, ok: true },
      });
      await t.start();
      expect((await prisma.usageRecord.findMany({ where: { runId: t.run.id } })).map(({ provider }) => provider)).toEqual(['gemini']);
      expect((await prisma.executionLog.findMany({ where: { runId: t.run.id } })).map(({ message }) => message).join()).toContain('Skipped openai');

      await prisma.usageLimit.create({ data: { workspaceId, kind: 'member', target: t.user.id, tokenLimit: 100 } });
      const second = await prisma.agentRun.create({
        data: { projectId: t.project.id, taskId: t.task.id, agentId: t.agents[0].id, createdById: t.user.id, attempt: 2, input: {} },
      });
      const before = requests.length;
      await t.engine.processJob({ runId: second.id, kind: 'start', attempt: 0 });
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: second.id } })).error).toContain('the person who started this run');
      expect(requests).toHaveLength(before);
    });

    it('warns once at 80% and once when a budget is used up', async () => {
      const t = await setup({});
      const { workspaceId } = t.project;
      await prisma.workspace.update({ where: { id: workspaceId }, data: { monthlyTokenLimit: 1000 } });
      await prisma.usageRecord.create({
        data: { workspaceId, userId: t.user.id, provider: 'openai', model: 'm', purpose: 'agent', inputTokens: 700, latencyMs: 1, ok: true },
      });
      // Each call uses 150 tokens: 85%, then 100%, and the third run is refused before the call.
      const again = async (attempt: number) => {
        const run = await prisma.agentRun.create({ data: { projectId: t.project.id, taskId: t.task.id, agentId: t.agents[0].id, createdById: t.user.id, attempt, input: {} } });
        await t.engine.processJob({ runId: run.id, kind: 'start', attempt: 0 });
      };
      const titles = async () => (await prisma.notification.findMany({ where: { kind: 'budget' }, orderBy: { createdAt: 'asc' } })).map(({ title }) => title);
      await t.start();
      expect(await titles()).toEqual(['The workspace budget is at 85%']);
      await again(2);
      await again(3);
      expect(await titles()).toEqual(['The workspace budget is at 85%', 'The workspace budget is used up']);
      expect(requests).toHaveLength(2);
    });
  });

  describe('team runs', () => {
    const agents = ['Lead', 'Researcher', 'Writer'];

    it('plans, waits for approval, runs steps in order, passes results on and combines them', async () => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => {
          if (isPlanning(body)) return plan([['facts', 'Researcher'], ['prices', 'Researcher'], ['report', 'Writer', ['facts', 'prices']]]);
          if (isSummary(body)) return 'FINAL';
          return `RESULT-${/DO-(\w+)/.exec(lastText(body))![1]}`;
        },
      });
      expect((await t.start()).status).toBe('awaiting_approval');
      expect(jobs).toEqual([]);
      expect(await prisma.agentRun.count({ where: { parentRunId: t.run.id } })).toBe(0);
      expect((await t.read()).task.status).toBe('awaiting_approval');

      await t.approvePlan();
      const done = await t.read();
      expect(done.status).toBe('completed');
      expect(done.task.status).toBe('completed');
      expect(done.output).toMatchObject({ content: 'FINAL' });
      const report = requests.find((request) => !isSummary(request) && lastText(request).includes('DO-report'))!;
      expect(lastText(report)).toContain('RESULT-facts');
      expect(lastText(report)).toContain('RESULT-prices');
      expect(report.messages[0].content).toContain('You are Writer.');
      // One plan call, three steps, one check without a clear outcome, one summary: nothing ran twice.
      expect(requests).toHaveLength(6);
      expect(await prisma.usageRecord.groupBy({ by: ['purpose'], _count: true, orderBy: { purpose: 'asc' } })).toMatchObject([
        { purpose: 'agent', _count: 3 },
        { purpose: 'plan', _count: 1 },
        { purpose: 'summary', _count: 2 },
      ]);
    });

    it.each([
      ['**USE RESULT 2**', { status: 'completed', content: 'RESULT-report with https://source.example' }],
      ['USE RESULT 7', { status: 'failed', content: undefined }],
    ])('gives the person a finished result word for word when the lead answers %s', async (answer, expected) => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => {
          if (isPlanning(body)) return plan([['facts', 'Researcher'], ['report', 'Writer', ['facts']]]);
          if (isSummary(body)) return answer;
          return lastText(body).includes('DO-report') ? 'RESULT-report with https://source.example' : 'RESULT-facts';
        },
      });
      await t.start();
      await t.approvePlan();
      const done = await t.read();
      expect(done.status).toBe(expected.status);
      expect((done.output as { content?: string } | null)?.content).toBe(expected.content);
    });

    it('checks a result that uses all others, and writes again only with the problem found', async () => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => {
          if (isPlanning(body)) return plan([['facts', 'Researcher'], ['prices', 'Researcher', ['facts']], ['report', 'Writer', ['prices']]]);
          if (isSummary(body)) return body.messages[0].content.includes('Your job is to check it') ? 'price 4, price 21, different\nREWRITE: The price is 4, not 21.' : 'CORRECTED';
          return 'RESULT '.repeat(3000);
        },
      });
      await t.start();
      await t.approvePlan();
      expect(await t.read()).toMatchObject({ status: 'completed', output: { content: 'CORRECTED' } });
      const [check, answer, ...more] = requests.filter(isSummary);
      expect(more).toEqual([]);
      expect(check!.messages[0].content).toContain('USE RESULT 3');
      // A shortened text would look cut off, so the checked result is sent whole.
      expect(lastText(check!).split('[shortened]')).toHaveLength(3);
      expect(answer!.messages[0].content).toContain('The price is 4, not 21.');
    });

    it('does not check first when no result uses all others', async () => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => (isPlanning(body) ? plan([['facts', 'Researcher'], ['prices', 'Researcher']]) : isSummary(body) ? 'FINAL' : 'RESULT'),
      });
      await t.start();
      await t.approvePlan();
      expect(await t.read()).toMatchObject({ status: 'completed', output: { content: 'FINAL' } });
      expect(requests.filter(isSummary)).toHaveLength(1);
    });

    it('works end to end with the built-in mock provider', async () => {
      const t = await setup({ kind: 'team', agents, provider: 'mock', model: 'mock-orchestrator' });
      await t.start();
      await t.approvePlan();
      expect((await t.read()).status).toBe('completed');
      expect(requests).toHaveLength(0);
    });

    it('ignores duplicate jobs', async () => {
      const t = await setup({ kind: 'team', agents, reply: (body) => (isPlanning(body) ? plan([['one', 'Writer']]) : 'x') });
      await t.start();
      await t.start();
      expect(await prisma.approvalRequest.count()).toBe(1);
      jobs.push({ runId: t.run.id, kind: 'resume' }, { runId: t.run.id, kind: 'resume' });
      await t.approvePlan();
      expect(await prisma.agentRun.count({ where: { parentRunId: t.run.id } })).toBe(1);
      expect(requests).toHaveLength(3);
    });

    it('asks once for a corrected plan, then gives up', async () => {
      const t = await setup({ kind: 'team', agents, reply: () => plan([['one', 'Nobody']]) });
      expect((await t.start()).status).toBe('failed');
      expect(requests).toHaveLength(2);
      expect(lastText(requests[1])).toContain('unknown agent');
      expect((await t.read()).task.status).toBe('failed');
    });

    it('skips steps that need a failed step, keeps the others, and reports the failure', async () => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => {
          if (isPlanning(body)) return plan([['bad', 'Researcher'], ['good', 'Writer'], ['after', 'Writer', ['bad']]]);
          return lastText(body).includes('DO-bad') ? { status: 400 } : 'fine';
        },
      });
      await t.start();
      await t.approvePlan();
      const steps = await prisma.planStep.findMany({ orderBy: { position: 'asc' } });
      expect(steps.map((step) => step.status)).toEqual(['failed', 'completed', 'skipped']);
      const run = await t.read();
      expect(run.status).toBe('failed');
      expect(run.error).toContain('2 of 3 steps did not finish');
    });

    it('starts at most three steps at a time', async () => {
      const t = await setup({
        kind: 'team',
        agents,
        reply: (body) => (isPlanning(body) ? plan(['a', 'b', 'c', 'd', 'e'].map((key) => [key, 'Writer'])) : 'x'),
      });
      await t.start();
      await prisma.approvalRequest.updateMany({ data: { status: 'approved' } });
      await prisma.agentRun.update({ where: { id: t.run.id }, data: { status: 'running' } });
      await t.engine.processJob({ runId: t.run.id, kind: 'resume' });
      expect(await prisma.agentRun.count({ where: { parentRunId: t.run.id } })).toBe(3);
      await t.drain();
      expect((await t.read()).status).toBe('completed');
    });

    it('cancels queued steps with the team run', async () => {
      const t = await setup({ kind: 'team', agents, reply: (body) => (isPlanning(body) ? plan([['a', 'Writer'], ['b', 'Writer']]) : 'x') });
      await t.start();
      await prisma.approvalRequest.updateMany({ data: { status: 'approved' } });
      await prisma.agentRun.update({ where: { id: t.run.id }, data: { status: 'running' } });
      await t.engine.processJob({ runId: t.run.id, kind: 'resume' });
      await prisma.agentRun.update({ where: { id: t.run.id }, data: { cancelRequested: true } });
      jobs = [{ runId: t.run.id, kind: 'resume' }, ...jobs];
      await t.drain();
      const runs = await prisma.agentRun.findMany();
      expect(runs.map((run) => run.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
      expect(requests).toHaveLength(1);
    });

    it('recovers a team run whose wake-up job was lost', async () => {
      const t = await setup({ kind: 'team', agents, reply: (body) => (isPlanning(body) ? plan([['a', 'Writer']]) : 'x') });
      await t.start();
      await prisma.approvalRequest.updateMany({ data: { status: 'approved' } });
      await prisma.agentRun.update({ where: { id: t.run.id }, data: { status: 'running' } });
      expect(await t.engine.wakeQuietRuns()).toBe(0);
      expect(await t.engine.wakeQuietRuns(-1000)).toBe(1);
      await t.drain();
      expect((await t.read()).status).toBe('completed');
    });
  });
});
