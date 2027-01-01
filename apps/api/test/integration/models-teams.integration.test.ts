import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type Person, type TestApp } from './helpers.js';

describe('models, usage and team runs API', () => {
  let t: TestApp;
  let owner: Person, outsider: Person;
  let projectId: string, agentId: string, userWorkspace: string;

  beforeAll(async () => {
    t = await createTestApp({
      fetchImpl: (async () => Response.json({ data: [{ id: 'model-a' }, { id: 'model-b' }] })) as unknown as typeof fetch,
    });
    owner = await t.person('owner');
    outsider = await t.person('outsider');
    userWorkspace = (await owner.call('GET', '/workspaces')).body.workspaces[0].id;
    projectId = (await owner.call('POST', '/projects', { name: 'P' })).body.project.id;
    agentId = (
      await owner.call('POST', '/agents', {
        name: 'Lead',
        systemPrompt: 'x',
        provider: 'auto',
        model: 'auto',
        fallbacks: [{ provider: 'gemini', model: 'g' }],
      })
    ).body.agent.id;
  });
  afterAll(() => t.close());

  it('lets browsers send every method and header the web app uses', async () => {
    const response = await t.app.inject({
      method: 'OPTIONS',
      url: '/models/routes',
      headers: { origin: 'http://127.0.0.1:3000', 'access-control-request-method': 'PUT' },
    });
    expect(response.headers['access-control-allow-methods']).toMatch(/PUT.*PATCH.*DELETE/);
    expect(response.headers['access-control-allow-headers']).toMatch(/x-workspace-id/i);
  });

  it('stores routes, prices and budget per workspace', async () => {
    const routes = [{ taskClass: 'coding', choices: [{ provider: 'openai', model: 'b' }, { provider: 'gemini', model: 'a' }] }];
    expect((await owner.call('PUT', '/models/routes', { routes })).status).toBe(200);
    const price = { provider: 'openai', model: 'b', inputUsdPerMillion: 1, outputUsdPerMillion: 2 };
    expect((await owner.call('PUT', '/models/prices', { prices: [price] })).status).toBe(200);
    expect((await owner.call('PUT', '/models/prices', { prices: [price, price] })).status).toBe(400);
    const budget = { monthlyTokenLimit: 5000, monthlyCostLimitUsd: null };
    expect((await owner.call('PUT', '/models/budget', budget)).status).toBe(200);
    expect((await owner.call('GET', '/models')).body).toMatchObject({ routes, prices: [price], budget });
    expect((await outsider.call('GET', '/models')).body).toMatchObject({ routes: [], prices: [] });
    expect((await outsider.call('PUT', '/models/budget', budget, userWorkspace)).status).toBe(404);
  });

  it('reports usage for this workspace only, with reported and estimated cost kept apart', async () => {
    const user = owner.id;
    const base = { workspaceId: userWorkspace, userId: user, projectId, agentId, provider: 'openai', model: 'b', purpose: 'agent', latencyMs: 10 };
    await t.prisma.usageRecord.createMany({
      data: [
        { ...base, runId: 'r1', ok: true, inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0.5 },
        { ...base, runId: 'r1', ok: false },
      ],
    });
    const { body } = await owner.call('GET', '/usage?days=7');
    expect(body.daily).toHaveLength(7);
    expect(body.daily.at(-1)).toMatchObject({ tokens: 15, calls: 2 });
    expect(body.byModel).toMatchObject([{ calls: 2, failedCalls: 1, estimatedCostUsd: 0.5, reportedCostUsd: null }]);
    expect(body.byAgent[0].agentName).toBe('Lead');
    expect((await outsider.call('GET', '/usage')).body.byModel).toEqual([]);
  });

  it('saves the models a provider returned, never the key, and needs a URL for custom services', async () => {
    const saved = await owner.call('POST', '/ai-connections', { provider: 'gemini', apiKey: 'secret-key-1234' });
    expect(saved.status).toBe(201);
    const tested = await owner.call('POST', `/ai-connections/${saved.body.connection.id}/test`);
    expect(tested.body.connection).toMatchObject({ status: 'ok', models: ['model-a', 'model-b'] });
    expect(JSON.stringify(tested.body)).not.toContain('secret-key');
    const custom = await owner.call('POST', '/ai-connections', { provider: 'custom', apiKey: 'secret-key-1234' });
    expect(custom.body.error.code).toBe('BASE_URL_REQUIRED');
  });

  async function teamWithStep() {
    const created = await owner.call('POST', '/tasks', { projectId, agentId, title: 'T', description: 'D', mode: 'team', teamAgentIds: [agentId] });
    expect(created.status).toBe(201);
    const runId = created.body.run.id as string;
    await t.prisma.agentRun.update({ where: { id: runId }, data: { status: 'running' } });
    const step = await t.prisma.agentRun.create({
      data: { taskId: created.body.task.id, projectId, agentId, parentRunId: runId, status: 'awaiting_approval' },
    });
    await t.prisma.executionPlan.create({
      data: { runId, objective: 'O', steps: { create: { position: 0, key: 'a', title: 'A', instructions: 'i', agentId, agentName: 'Lead', status: 'running', childRunId: step.id } } },
    });
    t.jobs.length = 0;
    return { runId, stepId: step.id, taskId: created.body.task.id as string };
  }

  it('shows the plan on the team run and hides steps from lists', async () => {
    const { runId, stepId } = await teamWithStep();
    const { run } = (await owner.call('GET', `/runs/${runId}`)).body;
    expect(run.kind).toBe('team');
    expect(run.teamPlan.steps[0]).toMatchObject({ title: 'A', childRun: { id: stepId } });
    const ids = (await owner.call('GET', '/runs')).body.runs.map((item: { id: string }) => item.id);
    expect(ids).toContain(runId);
    expect(ids).not.toContain(stepId);
    expect((await owner.call('GET', `/runs/${stepId}`)).body.run.parentRun.id).toBe(runId);
  });

  it('wakes the team when a step is rejected, without marking the task rejected', async () => {
    const { runId, stepId, taskId } = await teamWithStep();
    const approval = await t.prisma.approvalRequest.create({
      data: { runId: stepId, toolName: 'web_search', toolInput: {}, reason: 'r' },
    });
    expect((await owner.call('POST', `/approvals/${approval.id}/reject`, {})).status).toBe(200);
    expect(t.jobs).toMatchObject([{ runId, kind: 'resume' }]);
    expect((await t.prisma.task.findUniqueOrThrow({ where: { id: taskId } })).status).not.toBe('rejected');
  });

  it('cancels through the team run, not through one step', async () => {
    const { runId, stepId } = await teamWithStep();
    expect((await owner.call('POST', `/runs/${stepId}/cancel`)).body.error.code).toBe('STEP_OF_TEAM_RUN');
    expect((await owner.call('POST', `/runs/${runId}/cancel`)).status).toBe(200);
    expect(t.jobs).toMatchObject([{ runId, kind: 'resume' }]);
  });

  it('rejects team agents from another workspace', async () => {
    const foreign = (await outsider.call('POST', '/agents', { name: 'Foreign', systemPrompt: 'x', provider: 'mock', model: 'mock-orchestrator' })).body.agent.id;
    const result = await owner.call('POST', '/tasks', { projectId, agentId, title: 'T', description: 'D', mode: 'team', teamAgentIds: [foreign] });
    expect(result.body.error.code).toBe('TEAM_AGENT_UNAVAILABLE');
  });
});
