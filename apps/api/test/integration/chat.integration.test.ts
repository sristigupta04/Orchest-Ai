import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notify } from '@orchestai/shared/node';
import { createTestApp, type Person, type TestApp } from './helpers.js';

interface Chat {
  conversation: { id: string; title: string; agentId: string };
  runId: string;
  messages: Array<{ text: string; run: { id: string; status: string; answer: string | null; approvals: unknown[] } }>;
}

describe('chat, notifications, tasks and logs', () => {
  let test: TestApp;
  let owner: Person;
  let member: Person;
  let viewer: Person;
  let outsider: Person;
  let workspaceId: string;
  let projectId: string;
  let agentId: string;

  beforeAll(async () => {
    test = await createTestApp();
    [owner, member, viewer, outsider] = [await test.person('owner'), await test.person('member'), await test.person('viewer'), await test.person('outsider')];
    workspaceId = ((await owner.call('POST', '/workspaces', { name: 'Team' })).body as { workspace: { id: string } }).workspace.id;
    await test.prisma.workspaceMember.createMany({ data: [{ workspaceId, userId: member.id, role: 'member' }, { workspaceId, userId: viewer.id, role: 'viewer' }] });
    projectId = (await test.prisma.project.create({ data: { name: 'P', userId: owner.id, workspaceId } })).id;
    agentId = (await test.prisma.agentProfile.create({ data: { workspaceId, name: 'Helper', systemPrompt: 'x', provider: 'mock', model: 'm' } })).id;
  });
  afterAll(() => test.close());

  const call = async <T = Chat>(person: Person, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) => {
    const response = await test.app.inject({ method, url, headers: { authorization: `Bearer ${person.token}`, 'x-workspace-id': workspaceId }, ...(body ? { payload: body } : {}) });
    return { status: response.statusCode, body: (response.body ? response.json() : null) as T & { error?: { code: string } } };
  };
  const finish = async (runId: string, content = 'Answer') => {
    const run = await test.prisma.agentRun.update({ where: { id: runId }, data: { status: 'completed', output: { content }, finishedAt: new Date() } });
    await test.prisma.task.update({ where: { id: run.taskId }, data: { status: 'completed' } });
  };
  const chatOf = async (person: Person, message = 'My private question') => (await call(person, 'POST', '/conversations', { agentId, message })).body;

  it('keeps a chat private and out of every shared list', async () => {
    const { conversation, runId } = await chatOf(member);
    await finish(runId);
    expect((await call(member, 'GET', `/conversations/${conversation.id}`)).body.messages).toMatchObject([{ text: 'My private question', run: { status: 'completed', answer: 'Answer' } }]);
    for (const person of [owner, viewer, outsider]) {
      for (const url of [`/conversations/${conversation.id}`, `/runs/${runId}`, `/runs/${runId}/logs`]) {
        expect((await call(person, 'GET', url)).status).toBe(404);
      }
      expect((await call(person, 'DELETE', `/conversations/${conversation.id}`)).status).toBe(404);
      expect((await call(person, 'POST', `/conversations/${conversation.id}/messages`, { message: 'hi' })).status).toBe(404);
    }
    for (const url of ['/runs', '/tasks', '/dashboard/stats', `/projects/${projectId}`]) {
      const response = await call(member, 'GET', url);
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toMatch(/private question/);
    }
    expect(JSON.stringify((await call(owner, 'GET', '/logs')).body)).not.toContain(runId);
    expect(JSON.stringify((await call(member, 'GET', '/logs')).body)).toContain(runId);
    expect((await call<{ conversations: unknown[] }>(owner, 'GET', '/conversations')).body.conversations).toEqual([]);
  });

  it('lets people who decide approvals open only the chat run that waits for them', async () => {
    const { runId } = await chatOf(member, 'Needs a tool');
    await test.prisma.agentRun.update({ where: { id: runId }, data: { status: 'awaiting_approval' } });
    const execution = await test.prisma.toolExecution.create({ data: { runId, toolName: 'web_search', input: {}, status: 'awaiting_approval' } });
    await test.prisma.approvalRequest.create({ data: { runId, toolExecutionId: execution.id, toolName: 'web_search', toolInput: {}, reason: 'x' } });
    expect((await call(owner, 'GET', `/runs/${runId}`)).status).toBe(200);
    expect((await call(viewer, 'GET', `/runs/${runId}`)).status).toBe(404);
    expect(JSON.stringify((await call(viewer, 'GET', '/approvals')).body)).not.toContain(runId);
    expect(JSON.stringify((await call(owner, 'GET', '/approvals')).body)).toContain(runId);
  });

  it('answers one message at a time', async () => {
    const { conversation, runId } = await chatOf(member);
    const send = () => call(member, 'POST', `/conversations/${conversation.id}/messages`, { message: 'And then?' });
    expect((await send()).body.error?.code).toBe('CHAT_BUSY');
    expect((await call(member, 'DELETE', `/conversations/${conversation.id}`)).body.error?.code).toBe('CHAT_BUSY');
    await finish(runId);
    const both = await Promise.all([send(), send()]);
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    await finish(both.find(({ status }) => status === 201)!.body.runId);
    expect((await call(member, 'DELETE', `/conversations/${conversation.id}`)).status).toBe(204);
    expect(await test.prisma.agentRun.count({ where: { id: runId } })).toBe(0);
  });

  it('follows roles and refuses agents and projects of other workspaces', async () => {
    expect((await call(viewer, 'POST', '/conversations', { agentId, message: 'hi' })).status).toBe(403);
    const other = await test.prisma.workspace.create({ data: { name: 'Other', members: { create: { userId: member.id, role: 'owner' } } } });
    const foreignAgent = await test.prisma.agentProfile.create({ data: { workspaceId: other.id, name: 'Foreign', systemPrompt: 'x', provider: 'mock', model: 'm' } });
    const foreignProject = await test.prisma.project.create({ data: { name: 'F', userId: member.id, workspaceId: other.id } });
    expect((await call(member, 'POST', '/conversations', { agentId: foreignAgent.id, message: 'hi' })).status).toBe(400);
    expect((await call(member, 'POST', '/conversations', { agentId, projectId: foreignProject.id, message: 'hi' })).status).toBe(404);
  });

  it('shows notifications only to their person and clears them when the run is opened', async () => {
    const { task, run } = (await call<{ task: { id: string }; run: { id: string } }>(member, 'POST', '/tasks', { projectId, agentId, title: 'Report', description: 'x' })).body;
    await finish(run.id);
    const notification = { workspaceId, kind: 'run_completed' as const, title: 'Finished: Report', href: `/runs/${run.id}`, key: `run:${run.id}` };
    await notify(test.prisma, { userId: member.id }, notification);
    await notify(test.prisma, { userId: member.id }, notification);
    // Somebody outside the workspace is never told.
    await notify(test.prisma, { userId: outsider.id }, notification);
    const unread = async (person: Person) => (await call<{ unread: number }>(person, 'GET', '/notifications')).body.unread;
    expect([await unread(member), await unread(owner), await unread(outsider)]).toEqual([1, 0, 0]);
    await call(owner, 'POST', '/notifications/read');
    expect(await unread(member)).toBe(1);
    await call(member, 'GET', `/runs/${run.id}`);
    expect(await unread(member)).toBe(0);

    // Run again keeps the old run, and works once at a time.
    expect((await call(viewer, 'POST', `/tasks/${task.id}/runs`)).status).toBe(403);
    expect((await call(outsider, 'POST', `/tasks/${task.id}/runs`)).status).toBe(404);
    const again = await Promise.all([call(owner, 'POST', `/tasks/${task.id}/runs`), call(member, 'POST', `/tasks/${task.id}/runs`)]);
    expect(again.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await test.prisma.agentRun.count({ where: { taskId: task.id } })).toBe(2);
  });

  it('clears an approval for everybody as soon as one person decides', async () => {
    const { run } = (await call<{ run: { id: string } }>(member, 'POST', '/tasks', { projectId, agentId, title: 'Send', description: 'x' })).body;
    await test.prisma.agentRun.update({ where: { id: run.id }, data: { status: 'awaiting_approval' } });
    const execution = await test.prisma.toolExecution.create({ data: { runId: run.id, toolName: 'web_search', input: {}, status: 'awaiting_approval' } });
    const approval = await test.prisma.approvalRequest.create({ data: { runId: run.id, toolExecutionId: execution.id, toolName: 'web_search', toolInput: {}, reason: 'x' } });
    await notify(test.prisma, { permission: 'approvals.decide' }, { workspaceId, kind: 'approval', title: 'Approval needed', href: `/runs/${run.id}`, key: `approval:${approval.id}` });
    const open = () => test.prisma.notification.count({ where: { key: `approval:${approval.id}`, readAt: null } });
    const before = await open();
    expect(before).toBeGreaterThan(0);
    expect(await test.prisma.notification.count({ where: { key: `approval:${approval.id}`, userId: viewer.id } })).toBe(0);
    // Looking is not deciding.
    await call(owner, 'GET', `/runs/${run.id}`);
    expect(await open()).toBe(before);
    expect((await call(owner, 'POST', `/approvals/${approval.id}/reject`, { note: 'Wrong person' })).status).toBe(200);
    expect(await open()).toBe(0);
    expect(await test.prisma.notification.findMany({ where: { userId: member.id, kind: 'run_failed' } })).toMatchObject([{ title: 'Rejected: Send' }]);
  });

  it('filters tasks and pages through the log', async () => {
    const titles = async (query: string) => (await call<{ tasks: Array<{ title: string }> }>(viewer, 'GET', `/tasks?${query}`)).body.tasks.map(({ title }) => title);
    expect(await titles('q=sEnD')).toEqual(['Send']);
    expect(await titles('status=rejected')).toEqual(['Send']);
    const run = await test.prisma.agentRun.findFirstOrThrow({ where: { task: { title: 'Send' } } });
    const createdAt = new Date();
    await test.prisma.executionLog.createMany({ data: Array.from({ length: 5 }, (_, index) => ({ runId: run.id, level: 'error', message: `Problem ${index}`, createdAt })) });
    type Page = { more: boolean; logs: Array<{ id: string; message: string; taskTitle: string }> };
    const seen: string[] = [];
    for (let before = '', more = true; more; ) {
      const page: Page = (await call<Page>(viewer, 'GET', `/logs?level=error&q=problem&limit=2${before && `&before=${before}`}`)).body;
      seen.push(...page.logs.map(({ message }) => message));
      before = page.logs.at(-1)!.id;
      more = page.more;
    }
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4].map((index) => `Problem ${index}`));
    expect((await call(outsider, 'GET', '/logs')).status).toBe(404);
  });
});
