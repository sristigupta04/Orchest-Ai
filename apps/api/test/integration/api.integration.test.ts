import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { RunJobPayload } from '@orchestai/shared';
import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/config.js';
import type { JobPublisher } from '../../src/rabbit.js';
import {
  TEST_AUTH_SECRET,
  createTestPrisma,
  getTestDatabaseUrl,
  prepareTestDatabase,
  resetDatabase,
} from './helpers.js';

class FakePublisher {
  jobs: RunJobPayload[] = [];
  failNext = false;

  async publish(job: RunJobPayload): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('queue unavailable');
    }
    this.jobs.push(job);
  }

  async check() {
    return { ok: true, detail: 'Fake queue is reachable', messages: 0, consumers: 1 };
  }

  async close(): Promise<void> {
    // nothing to close
  }
}

describe('OrchestAI API integration', () => {
  let prisma: PrismaClient;
  let app: FastifyInstance;
  const publisher = new FakePublisher();

  let tokenA = '';
  let tokenB = '';
  let projectAId = '';
  let agentId = '';

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prepareTestDatabase();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await prisma.toolDefinition.create({
      data: {
        name: 'web_search',
        description: 'Search the public web',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        permissions: ['network:outbound', 'provider:tavily'],
        requiresApproval: true,
        enabled: true,
        requiredEnv: ['TAVILY_API_KEY'],
      },
    });
    await prisma.providerSetting.create({
      data: { provider: 'mock', label: 'Mock provider', baseUrl: null, model: 'mock-orchestrator', apiKeyEnv: null },
    });

    const databaseUrl = getTestDatabaseUrl();
    const config: ApiConfig = {
      nodeEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      webOrigins: ['http://localhost:3000'],
      databaseUrl,
      authSecret: TEST_AUTH_SECRET,
      tokenTtlSeconds: 3600,
      rabbitmqUrl: 'amqp://unused',
      encryptionKey: Buffer.alloc(32, 5).toString('base64'),
      allowLocalAiEndpoints: false,
      openSignUp: true,
      trustProxy: false,
      github: null,
    };
    app = await buildApp({
      config,
      prisma,
      publisher: publisher as unknown as JobPublisher,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('health', () => {
    it('reports liveness and readiness', async () => {
      const health = await app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ status: 'ok', service: 'orchestai-api' });

      const ready = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toMatchObject({
        status: 'ready',
        checks: { database: { ok: true }, queue: { ok: true } },
      });
    });

    it('returns a structured 404 for unknown routes', async () => {
      const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('ROUTE_NOT_FOUND');
    });
  });

  describe('authentication', () => {
    it('registers the first user as admin and rejects duplicate emails', async () => {
      const register = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { name: 'Ada Admin', email: 'ada@example.com', password: 'password-123' },
      });
      expect(register.statusCode).toBe(201);
      const body = register.json();
      expect(body.token).toBeTruthy();
      expect(body.user).toMatchObject({ email: 'ada@example.com', role: 'admin' });
      expect(body.user.passwordHash).toBeUndefined();
      tokenA = body.token;

      const duplicate = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { name: 'Ada Again', email: 'ADA@example.com', password: 'password-123' },
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('EMAIL_IN_USE');
    });

    it('rejects invalid registration input', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { name: 'A', email: 'not-an-email', password: 'short' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
      expect(response.json().error.details.issues.length).toBeGreaterThan(0);
    });

    it('logs in with valid credentials only', async () => {
      const wrong = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'ada@example.com', password: 'wrong-password' },
      });
      expect(wrong.statusCode).toBe(401);

      const ok = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'ada@example.com', password: 'password-123' },
      });
      expect(ok.statusCode).toBe(200);
      tokenA = ok.json().token;
      expect(ok.json().user.email).toBe('ada@example.com');
    });

    it('protects authenticated routes', async () => {
      const missing = await app.inject({ method: 'GET', url: '/auth/me' });
      expect(missing.statusCode).toBe(401);
      const bad = await app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: 'Bearer nope' } });
      expect(bad.statusCode).toBe(401);
      const mine = await app.inject({ method: 'GET', url: '/auth/me', headers: auth(tokenA) });
      expect(mine.statusCode).toBe(200);
      expect(mine.json().user.email).toBe('ada@example.com');
    });
  });

  describe('projects, agents and tasks', () => {
    it('creates, lists, updates and validates projects', async () => {
      const invalid = await app.inject({
        method: 'POST',
        url: '/projects',
        headers: auth(tokenA),
        payload: { name: '' },
      });
      expect(invalid.statusCode).toBe(400);

      const created = await app.inject({
        method: 'POST',
        url: '/projects',
        headers: auth(tokenA),
        payload: { name: 'Research', description: 'Research project' },
      });
      expect(created.statusCode).toBe(201);
      projectAId = created.json().project.id;

      const list = await app.inject({ method: 'GET', url: '/projects', headers: auth(tokenA) });
      expect(list.json().projects.map((project: { id: string }) => project.id)).toContain(projectAId);

      const patched = await app.inject({
        method: 'PATCH',
        url: `/projects/${projectAId}`,
        headers: auth(tokenA),
        payload: { description: 'Updated description' },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json().project.description).toBe('Updated description');

      const emptyPatch = await app.inject({
        method: 'PATCH',
        url: `/projects/${projectAId}`,
        headers: auth(tokenA),
        payload: {},
      });
      expect(emptyPatch.statusCode).toBe(400);
    });

    it('keeps projects private to their owner', async () => {
      const registerB = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { name: 'Bob Member', email: 'bob@example.com', password: 'password-456' },
      });
      expect(registerB.statusCode).toBe(201);
      expect(registerB.json().user.role).toBe('member');
      tokenB = registerB.json().token;

      const listB = await app.inject({ method: 'GET', url: '/projects', headers: auth(tokenB) });
      expect(listB.json().projects).toEqual([]);

      const readB = await app.inject({ method: 'GET', url: `/projects/${projectAId}`, headers: auth(tokenB) });
      expect(readB.statusCode).toBe(404);

      const patchB = await app.inject({
        method: 'PATCH',
        url: `/projects/${projectAId}`,
        headers: auth(tokenB),
        payload: { name: 'Stolen' },
      });
      expect(patchB.statusCode).toBe(404);
    });

    it('creates and lists agent profiles', async () => {
      const created = await app.inject({
        method: 'POST',
        url: '/agents',
        headers: auth(tokenA),
        payload: {
          name: 'Research Assistant',
          description: 'Searches the web',
          systemPrompt: 'You are a careful research assistant.',
          provider: 'mock',
          model: 'mock-orchestrator',
          tools: ['web_search'],
        },
      });
      expect(created.statusCode).toBe(201);
      agentId = created.json().agent.id;
      expect(created.json().agent.tools).toEqual(['web_search']);

      const unknownTool = await app.inject({
        method: 'POST',
        url: '/agents',
        headers: auth(tokenA),
        payload: {
          name: 'Bad Agent',
          systemPrompt: 'x',
          provider: 'mock',
          model: 'mock-orchestrator',
          tools: ['drop_database'],
        },
      });
      expect(unknownTool.statusCode).toBe(400);
      expect(unknownTool.json().error.code).toBe('UNKNOWN_TOOL');

      const listed = await app.inject({ method: 'GET', url: '/agents', headers: auth(tokenA) });
      expect(listed.json().agents).toHaveLength(1);
    });

    it('creates a task, creates a queued run and publishes a start job', async () => {
      publisher.jobs.length = 0;
      const created = await app.inject({
        method: 'POST',
        url: '/tasks',
        headers: auth(tokenA),
        payload: {
          projectId: projectAId,
          title: 'Search AI news',
          description: 'Search: recent AI orchestration news',
          agentId,
        },
      });
      expect(created.statusCode).toBe(201);
      const body = created.json();
      expect(body.task.status).toBe('queued');
      expect(body.run).toMatchObject({
        status: 'queued',
        taskId: body.task.id,
        projectId: projectAId,
        agentId,
      });
      expect(body.task).toMatchObject({
        projectName: 'Research',
        agentName: 'Research Assistant',
      });
      expect(publisher.jobs).toEqual([
        expect.objectContaining({ runId: body.run.id, kind: 'start', attempt: 0, reason: 'task-submitted' }),
      ]);

      const runs = await app.inject({ method: 'GET', url: '/runs', headers: auth(tokenA) });
      expect(runs.statusCode).toBe(200);
      expect(runs.json().runs.map((run: { id: string }) => run.id)).toContain(body.run.id);

      const runsB = await app.inject({ method: 'GET', url: '/runs', headers: auth(tokenB) });
      expect(runsB.json().runs).toEqual([]);
    });

    it('rejects tasks for projects the user does not own', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/tasks',
        headers: auth(tokenB),
        payload: { projectId: projectAId, title: 'Hijack', description: 'Nope' },
      });
      expect(response.statusCode).toBe(404);
    });

    it('rolls back the task status when the queue is unavailable', async () => {
      publisher.failNext = true;
      const response = await app.inject({
        method: 'POST',
        url: '/tasks',
        headers: auth(tokenA),
        payload: { projectId: projectAId, title: 'Queue down', description: 'This should fail', agentId },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('QUEUE_UNAVAILABLE');
      const failedTask = await prisma.task.findFirst({ where: { title: 'Queue down' }, include: { runs: true } });
      expect(failedTask?.status).toBe('failed');
      expect(failedTask?.runs[0].status).toBe('failed');
    });
  });

  describe('tool registry', () => {
    it('reports configuration state and allows updating permissions', async () => {
      const list = await app.inject({ method: 'GET', url: '/tools', headers: auth(tokenA) });
      expect(list.statusCode).toBe(200);
      const tool = list.json().tools.find((item: { name: string }) => item.name === 'web_search');
      expect(tool).toMatchObject({
        requiresApproval: true,
        enabled: true,
        configured: false,
        missingConfig: ['TAVILY_API_KEY'],
      });

      const updated = await app.inject({
        method: 'PATCH',
        url: '/tools/web_search',
        headers: auth(tokenA),
        payload: { requiresApproval: false },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json().tool.requiresApproval).toBe(false);

      // Restore the safe default for any later tests.
      await app.inject({
        method: 'PATCH',
        url: '/tools/web_search',
        headers: auth(tokenA),
        payload: { requiresApproval: true },
      });

      const missing = await app.inject({
        method: 'PATCH',
        url: '/tools/unknown_tool',
        headers: auth(tokenA),
        payload: { enabled: false },
      });
      expect(missing.statusCode).toBe(404);

      const empty = await app.inject({
        method: 'PATCH',
        url: '/tools/web_search',
        headers: auth(tokenA),
        payload: {},
      });
      expect(empty.statusCode).toBe(400);
    });
  });

  describe('approval workflow', () => {
    async function createAwaitingApprovalRun(title: string) {
      const task = await prisma.task.create({
        data: { projectId: projectAId, agentId, title, description: 'Search: something', status: 'awaiting_approval' },
      });
      const run = await prisma.agentRun.create({
        data: { taskId: task.id, projectId: projectAId, agentId, status: 'awaiting_approval', attempt: 0 },
      });
      const execution = await prisma.toolExecution.create({
        data: {
          runId: run.id,
          callId: 'mock_call_1',
          toolName: 'web_search',
          input: { query: 'something' },
          status: 'awaiting_approval',
        },
      });
      const approval = await prisma.approvalRequest.create({
        data: {
          runId: run.id,
          toolExecutionId: execution.id,
          toolName: 'web_search',
          toolInput: { query: 'something' },
          reason: 'Agent requests web_search. Human approval is required.',
          status: 'pending',
        },
      });
      return { task, run, execution, approval };
    }

    it('lists pending approvals only for the owner', async () => {
      const { approval } = await createAwaitingApprovalRun('Approve me');
      const list = await app.inject({ method: 'GET', url: '/approvals?status=pending', headers: auth(tokenA) });
      expect(list.statusCode).toBe(200);
      expect(list.json().approvals.map((item: { id: string }) => item.id)).toContain(approval.id);
      expect(list.json().approvals[0].run).toMatchObject({ taskTitle: 'Approve me' });

      const listB = await app.inject({ method: 'GET', url: '/approvals', headers: auth(tokenB) });
      expect(listB.json().approvals).toEqual([]);

      const decisionB = await app.inject({
        method: 'POST',
        url: `/approvals/${approval.id}/approve`,
        headers: auth(tokenB),
        payload: {},
      });
      expect(decisionB.statusCode).toBe(404);
    });

    it('approves a request and publishes exactly one resume job', async () => {
      const { run, approval } = await createAwaitingApprovalRun('Approve and resume');
      publisher.jobs.length = 0;

      const response = await app.inject({
        method: 'POST',
        url: `/approvals/${approval.id}/approve`,
        headers: auth(tokenA),
        payload: { note: 'Looks safe' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().approval).toMatchObject({ status: 'approved', decisionNote: 'Looks safe' });
      expect(publisher.jobs).toHaveLength(1);
      expect(publisher.jobs[0]).toMatchObject({
        runId: run.id,
        kind: 'resume',
        approvalId: approval.id,
        reason: 'approved',
      });

      const updatedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(updatedRun.status).toBe('running');

      const second = await app.inject({
        method: 'POST',
        url: `/approvals/${approval.id}/approve`,
        headers: auth(tokenA),
        payload: {},
      });
      expect(second.statusCode).toBe(409);
      expect(second.json().error.code).toBe('APPROVAL_ALREADY_DECIDED');
      expect(publisher.jobs).toHaveLength(1);
    });

    it('rejects a request without publishing a job and never marks the tool as executed', async () => {
      const { run, task, execution, approval } = await createAwaitingApprovalRun('Reject me');
      publisher.jobs.length = 0;

      const response = await app.inject({
        method: 'POST',
        url: `/approvals/${approval.id}/reject`,
        headers: auth(tokenA),
        payload: { note: 'Not allowed' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().approval).toMatchObject({ status: 'rejected', decisionNote: 'Not allowed' });
      expect(publisher.jobs).toHaveLength(0);

      const updatedRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(updatedRun.status).toBe('rejected');
      expect(updatedRun.error).toContain('not executed');
      expect(updatedRun.finishedAt).not.toBeNull();
      const updatedTask = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      expect(updatedTask.status).toBe('rejected');
      const updatedExecution = await prisma.toolExecution.findUniqueOrThrow({ where: { id: execution.id } });
      expect(updatedExecution.status).toBe('rejected');
      expect(updatedExecution.output).toBeNull();
      expect(updatedExecution.startedAt).toBeNull();

      const second = await app.inject({
        method: 'POST',
        url: `/approvals/${approval.id}/reject`,
        headers: auth(tokenA),
        payload: {},
      });
      expect(second.statusCode).toBe(409);
    });

    it('shows run details with logs, tool executions and approvals', async () => {
      const { run, approval } = await createAwaitingApprovalRun('Inspect me');
      await prisma.executionLog.create({
        data: { runId: run.id, level: 'info', message: 'Approval requested' },
      });
      const detail = await app.inject({ method: 'GET', url: `/runs/${run.id}`, headers: auth(tokenA) });
      expect(detail.statusCode).toBe(200);
      const body = detail.json().run;
      expect(body).toMatchObject({ id: run.id, status: 'awaiting_approval', taskTitle: 'Inspect me' });
      expect(body.approvals.map((item: { id: string }) => item.id)).toContain(approval.id);
      expect(body.toolExecutions).toHaveLength(1);
      expect(body.logs).toHaveLength(1);
      expect(body.agent).toMatchObject({ provider: 'mock', model: 'mock-orchestrator' });

      const logs = await app.inject({ method: 'GET', url: `/runs/${run.id}/logs`, headers: auth(tokenA) });
      expect(logs.statusCode).toBe(200);
      expect(logs.json().logs).toHaveLength(1);

      const detailB = await app.inject({ method: 'GET', url: `/runs/${run.id}`, headers: auth(tokenB) });
      expect(detailB.statusCode).toBe(404);
    });

    it('cancels a run that waits for approval and cancels its pending approval', async () => {
      const { run, approval } = await createAwaitingApprovalRun('Cancel me');
      const response = await app.inject({
        method: 'POST',
        url: `/runs/${run.id}/cancel`,
        headers: auth(tokenA),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().run.status).toBe('cancelled');
      const updatedApproval = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
      expect(updatedApproval.status).toBe('cancelled');

      const again = await app.inject({ method: 'POST', url: `/runs/${run.id}/cancel`, headers: auth(tokenA) });
      expect(again.statusCode).toBe(409);
    });
  });

  describe('dashboard, providers and system status', () => {
    it('returns dashboard statistics scoped to the user', async () => {
      const response = await app.inject({ method: 'GET', url: '/dashboard/stats', headers: auth(tokenA) });
      expect(response.statusCode).toBe(200);
      const stats = response.json();
      expect(stats.projects).toBe(1);
      expect(stats.agents).toBe(1);
      expect(stats.totalRuns).toBeGreaterThan(0);
      expect(Array.isArray(stats.recentRuns)).toBe(true);

      const statsB = await app.inject({ method: 'GET', url: '/dashboard/stats', headers: auth(tokenB) });
      expect(statsB.json()).toMatchObject({ projects: 0, totalRuns: 0 });
    });

    it('reports provider status without exposing secrets', async () => {
      const response = await app.inject({ method: 'GET', url: '/providers', headers: auth(tokenA) });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.activeRuntimeProvider).toBe('cloudflare');
      expect(body.providers.map((provider: { name: string }) => provider.name)).toEqual(['cloudflare', 'mock', 'anthropic', 'openai']);
      expect(body.providers.find((provider: { name: string }) => provider.name === 'anthropic').configured).toBe(
        false,
      );
      expect(body.settings).toHaveLength(1);
    });

    it('returns system service status', async () => {
      const response = await app.inject({ method: 'GET', url: '/system/services', headers: auth(tokenA) });
      expect(response.statusCode).toBe(200);
      const names = response.json().services.map((service: { name: string }) => service.name);
      expect(names).toEqual(expect.arrayContaining(['postgresql', 'rabbitmq', 'worker', 'llm-provider']));
      const db = response.json().services.find((service: { name: string }) => service.name === 'postgresql');
      expect(db.status).toBe('ok');
    });
  });
});
