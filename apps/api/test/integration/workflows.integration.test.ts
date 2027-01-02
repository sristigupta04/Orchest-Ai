import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WORKFLOW_TEMPLATES, type WorkflowDefinition } from '@orchestai/shared';
import { createTestApp, type Person, type TestApp } from './helpers.js';

interface Detail {
  workflow: { id: string; revision: number; draft: WorkflowDefinition; problems: Array<{ message: string }>; publishedVersion: number | null; active: boolean; nextRunAt: string | null; changedSincePublish: boolean; versions: Array<{ version: number }> };
}

describe('workflows', () => {
  let test: TestApp;
  let owner: Person;
  let member: Person;
  let viewer: Person;
  let outsider: Person;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    test = await createTestApp();
    [owner, member, viewer, outsider] = [await test.person('owner'), await test.person('member'), await test.person('viewer'), await test.person('outsider')];
    workspaceId = ((await owner.call('POST', '/workspaces', { name: 'Team' })).body as { workspace: { id: string } }).workspace.id;
    await test.prisma.workspaceMember.createMany({ data: [{ workspaceId, userId: member.id, role: 'member' }, { workspaceId, userId: viewer.id, role: 'viewer' }] });
    projectId = (await test.prisma.project.create({ data: { name: 'P', userId: owner.id, workspaceId } })).id;
  });
  afterAll(() => test.close());

  const call = async <T = Detail>(person: Person, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, body?: object) => {
    const response = await test.app.inject({ method, url, headers: { authorization: `Bearer ${person.token}`, 'x-workspace-id': workspaceId }, ...(body ? { payload: body } : {}) });
    return { status: response.statusCode, body: (response.body ? response.json() : null) as T & { error?: { code: string; message: string } } };
  };
  const create = async (templateId?: string) => (await call(member, 'POST', '/workflows', { projectId, name: 'Flow', templateId })).body.workflow;
  const publish = (person: Person, { id, revision }: { id: string; revision: number }) => call(person, 'POST', `/workflows/${id}/publish`, { revision });
  const withTrigger = (definition: WorkflowDefinition, config: object): WorkflowDefinition => ({
    ...definition,
    nodes: definition.nodes.map((node) => (node.type === 'trigger' ? { ...node, config: { ...node.config, ...config } } : node)),
  });

  it('keeps workflows inside the workspace and follows roles', async () => {
    const { id, revision } = await create('table-analysis');
    for (const [person, read, write] of [[outsider, 404, 404], [viewer, 200, 403], [owner, 200, 200]] as const) {
      expect((await call(person, 'GET', `/workflows/${id}`)).status).toBe(read);
      expect((await call(person, 'PATCH', `/workflows/${id}`, { name: 'Flow', revision })).status).toBe(write);
    }
    expect((await call(viewer, 'POST', `/workflows/${id}/runs`, { draft: true, input: {} })).status).toBe(403);
    expect((await call(viewer, 'DELETE', `/workflows/${id}`)).status).toBe(403);
    expect((await call(outsider, 'POST', '/workflows', { projectId, name: 'X' })).status).toBe(404);
    // The hidden agent behind workflow runs is never listed.
    const { body } = await call<{ agents: Array<{ id: string }> }>(owner, 'GET', '/agents');
    expect(body.agents.map((agent) => agent.id)).not.toContain('system-workflow');
  });

  it('publishes only complete workflows, and keeps each version', async () => {
    const empty = await create();
    expect(empty.problems.length).toBeGreaterThan(0);
    expect((await publish(member, empty)).body.error?.code).toBe('WORKFLOW_INCOMPLETE');
    expect((await call(member, 'POST', `/workflows/${empty.id}/runs`, {})).body.error?.code).toBe('WORKFLOW_NOT_PUBLISHED');

    const flow = await create('table-analysis');
    expect((await publish(member, flow)).body.workflow).toMatchObject({ publishedVersion: 1, changedSincePublish: false });
    const renamed = structuredClone(flow.draft);
    renamed.nodes[1]!.name = 'New name';
    const saved = (await call(member, 'PATCH', `/workflows/${flow.id}`, { draft: renamed, revision: flow.revision })).body.workflow;
    expect(saved.changedSincePublish).toBe(true);
    // Someone with an old copy cannot overwrite the change.
    expect((await call(owner, 'PATCH', `/workflows/${flow.id}`, { name: 'Old', revision: flow.revision })).body.error?.code).toBe('WORKFLOW_CHANGED');
    expect((await publish(owner, saved)).body.workflow.versions.map(({ version }) => version)).toEqual([2, 1]);
    const restored = (await call(member, 'POST', `/workflows/${flow.id}/versions/1/restore`)).body.workflow;
    expect(restored).toMatchObject({ publishedVersion: 2, changedSincePublish: true });
    expect(restored.draft).toEqual(flow.draft);
  });

  it('finds deleted agents, unknown tools, missing keys and bad schedules', async () => {
    const flow = await create('research-brief');
    const draft = withTrigger(flow.draft, { kind: 'schedule', cron: '* * * * *', defaults: { question: 'x' } });
    draft.nodes = draft.nodes.map((node) => {
      if (node.id === 'web' && node.type === 'tool') return { ...node, config: { ...node.config, tool: 'no_such_tool' } };
      if (node.id === 'news') return { ...node, type: 'agent', config: { agentId: 'gone', instructions: 'x' } };
      if (node.id === 'brief') return { ...node, type: 'api', config: { method: 'GET', url: 'https://a.example.com', body: '', key: 'none' } };
      return node;
    }) as WorkflowDefinition['nodes'];
    const { problems } = (await call(member, 'PATCH', `/workflows/${flow.id}`, { draft, revision: flow.revision })).body.workflow;
    expect(problems.map(({ message }) => message).sort()).toEqual([
      'Leave at least 5 minutes between two starts.',
      'The agent was deleted or is disabled.',
      'The tool "no_such_tool" is not available.',
      'There is no API key named "none".',
    ]);
  });

  it('starts runs with checked input, lists them, and runs failed steps again', async () => {
    const flow = await create('table-analysis');
    await publish(member, flow);
    const start = (body: object) => call<{ runId: string }>(member, 'POST', `/workflows/${flow.id}/runs`, body);
    const other = await create('table-analysis');
    const both = await Promise.all([1, 2].map(() => call(member, 'POST', `/workflows/${other.id}/runs`, { draft: true, input: { table: 'a', question: 'b' } })));
    expect(both.map(({ status }) => status)).toEqual([201, 201]);
    expect((await start({ input: { table: 'a,b' } })).body.error?.message).toContain('Enter "Question"');
    const { runId } = (await start({ input: { table: 'a,b', question: 'Sum?' } })).body;
    expect(test.jobs.at(-1)).toMatchObject({ runId, kind: 'start' });
    const { runs } = (await call<{ runs: Array<{ id: string; version: number; trigger: string }> }>(viewer, 'GET', `/workflows/${flow.id}/runs`)).body;
    expect(runs).toMatchObject([{ id: runId, version: 1, trigger: 'manual' }]);

    expect((await call(member, 'POST', `/runs/${runId}/retry`)).body.error?.code).toBe('RUN_NOT_FINISHED');
    const set = (nodeId: string, status: string) => test.prisma.workflowStep.update({ where: { runId_nodeId: { runId, nodeId } }, data: { status } });
    await Promise.all([set('trigger', 'completed'), set('analysis', 'failed'), set('check', 'skipped'), set('end', 'skipped')]);
    await test.prisma.agentRun.update({ where: { id: runId }, data: { status: 'failed', error: 'x' } });
    expect((await call(viewer, 'POST', `/runs/${runId}/retry`)).status).toBe(403);
    expect((await call(member, 'POST', `/runs/${runId}/retry`)).status).toBe(200);
    const { run } = (await call<{ run: { status: string; workflowRun: { steps: Array<{ status: string }> } } }>(member, 'GET', `/runs/${runId}`)).body;
    expect([run.status, ...run.workflowRun.steps.map(({ status }) => status)]).toEqual(['queued', 'completed', 'pending', 'pending', 'pending']);
  });

  it('turns schedules on and off, and only when the published version has one', async () => {
    const flow = await create('competitor-news');
    const active = (on: boolean) => call(member, 'PUT', `/workflows/${flow.id}/active`, { active: on });
    expect((await active(true)).body.error?.code).toBe('WORKFLOW_NOT_PUBLISHED');
    const draft = withTrigger(flow.draft, { defaults: { company: 'Acme' } });
    await publish(member, (await call(member, 'PATCH', `/workflows/${flow.id}`, { draft, revision: flow.revision })).body.workflow);
    const on = (await active(true)).body.workflow;
    expect(on.active).toBe(true);
    expect(new Date(on.nextRunAt!).getUTCDay()).toBe(1);
    expect((await active(false)).body.workflow).toMatchObject({ active: false, nextRunAt: null });
  });

  it('starts a webhook only with a fresh, correct signature, and only once', async () => {
    const flow = await create('support-reply');
    const draft = withTrigger(flow.draft, { kind: 'webhook' });
    await publish(member, (await call(member, 'PATCH', `/workflows/${flow.id}`, { draft, revision: flow.revision })).body.workflow);
    expect((await call(member, 'PUT', `/workflows/${flow.id}/active`, { active: true })).body.error?.code).toBe('WEBHOOK_SECRET_MISSING');
    const { secret } = (await call<{ secret: string }>(member, 'POST', `/workflows/${flow.id}/webhook-secret`)).body;
    const send = async (body: string, { age = 0, key = secret, id = flow.id } = {}) => {
      const timestamp = String(Math.floor(Date.now() / 1000) - age);
      const signature = `sha256=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`;
      const response = await test.app.inject({
        method: 'POST',
        url: `/hooks/workflows/${id}`,
        headers: { 'content-type': 'application/json', 'x-orchestai-timestamp': timestamp, 'x-orchestai-signature': signature },
        payload: body,
      });
      return { status: response.statusCode, ...(response.json() as { runId?: string; duplicate?: boolean; error?: { message: string } }) };
    };
    const good = JSON.stringify({ message: 'Where is my parcel?', extra: 1 });
    expect((await send(good)).status).toBe(409);
    await call(member, 'PUT', `/workflows/${flow.id}/active`, { active: true });
    expect((await send(good, { key: 'wrong' })).status).toBe(401);
    expect((await send(good, { id: 'nobody' })).error).toEqual((await send(good, { key: 'wrong' })).error);
    expect((await send(good, { age: 400 })).status).toBe(401);
    expect((await send('{}')).status).toBe(400);
    expect((await send('[1]')).status).toBe(400);

    const before = test.jobs.length;
    const [first, second] = await Promise.all([send(good), send(good)]);
    expect([first.status, second.status].sort()).toEqual([200, 202]);
    expect(first.runId).toBe(second.runId);
    expect(test.jobs.length).toBe(before + 1);
    const run = await test.prisma.workflowRun.findUniqueOrThrow({ where: { runId: first.runId! } });
    expect(run).toMatchObject({ trigger: 'webhook', version: 1, input: { message: 'Where is my parcel?' } });
    expect(JSON.stringify((await call(owner, 'GET', `/workflows/${flow.id}`)).body)).not.toContain(secret);

    await test.prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: member.id } }, data: { role: 'viewer' } });
    expect((await send(JSON.stringify({ message: 'Hi again' }))).status).toBe(409);
    await test.prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: member.id } }, data: { role: 'member' } });
  });

  it('never shows a saved API key, and lets only admins save one', async () => {
    const body = { name: 'crm', host: 'api.example.com', value: 'Bearer very-secret-1234' };
    expect((await call(member, 'POST', '/api-keys', body)).status).toBe(403);
    expect((await call(owner, 'POST', '/api-keys', { ...body, host: 'https://api.example.com/x' })).status).toBe(400);
    expect((await call(owner, 'POST', '/api-keys', { ...body, header: 'Cookie' })).status).toBe(400);
    const saved = await call<{ apiKey: { id: string; hint: string } }>(owner, 'POST', '/api-keys', body);
    expect(saved).toMatchObject({ status: 201, body: { apiKey: { hint: '1234', header: 'Authorization' } } });
    expect((await call(owner, 'POST', '/api-keys', body)).status).toBe(409);
    expect(JSON.stringify((await call(member, 'GET', '/api-keys')).body)).not.toContain('secret');
    expect((await call(member, 'DELETE', `/api-keys/${saved.body.apiKey.id}`)).status).toBe(403);
    expect((await call(owner, 'DELETE', `/api-keys/${saved.body.apiKey.id}`)).status).toBe(204);
  });

  it('can start every template after the schedule fields are filled in', async () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const flow = await create(template.id);
      expect(flow.problems.filter(({ message }) => !message.startsWith('A schedule needs'))).toEqual([]);
    }
  });
});
