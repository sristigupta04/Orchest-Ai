import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type Person, type TestApp } from './helpers.js';

const agentBody = { name: 'Writer', systemPrompt: 'Write.', provider: 'mock', model: 'mock-orchestrator', tools: [] };

describe('workspaces and roles', () => {
  let t: TestApp;
  let owner: Person, admin: Person, member: Person, approver: Person, viewer: Person, outsider: Person;
  let team: string;
  let projectId: string;
  let agentId: string;

  async function join(person: Person, role: string) {
    const invite = await owner.call('POST', `/workspaces/${team}/invitations`, { email: person.email, role });
    expect(invite.status).toBe(201);
    expect((await person.call('POST', '/invitations/accept', { token: invite.body.token })).status).toBe(200);
  }

  beforeAll(async () => {
    t = await createTestApp();
    await t.person('platform'); // the first account is the platform admin
    owner = await t.person('owner');
    admin = await t.person('admin');
    member = await t.person('member');
    approver = await t.person('approver');
    viewer = await t.person('viewer');
    outsider = await t.person('outsider');
    team = (await owner.call('POST', '/workspaces', { name: 'Team' })).body.workspace.id;
    await join(admin, 'admin');
    await join(member, 'member');
    await join(approver, 'approver');
    await join(viewer, 'viewer');
    projectId = (await owner.call('POST', '/projects', { name: 'Shared' }, team)).body.project.id;
    agentId = (await owner.call('POST', '/agents', agentBody, team)).body.agent.id;
    await t.prisma.toolDefinition.create({
      data: { name: 'web_search', description: '', inputSchema: {}, requiresApproval: false },
    });
  });
  afterAll(() => t.close());

  it('gives every new account a personal workspace', async () => {
    const { body } = await outsider.call('GET', '/workspaces');
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]).toMatchObject({ kind: 'personal', role: 'owner' });
  });

  it('hides everything in a workspace from outsiders', async () => {
    for (const [method, url, payload] of [
      ['GET', `/projects/${projectId}`],
      ['GET', `/agents/${agentId}`],
      ['PATCH', `/agents/${agentId}`, { name: 'Hijacked' }],
      ['DELETE', `/agents/${agentId}`],
      ['GET', `/workspaces/${team}/members`],
      ['GET', `/workspaces/${team}/audit`],
      ['GET', `/runs?projectId=${projectId}`],
      ['GET', `/tasks?projectId=${projectId}`],
    ] as const) {
      expect((await outsider.call(method, url, payload)).status, `${method} ${url}`).toBe(404);
    }
    for (const url of ['/projects', '/agents', '/runs', '/tasks', '/approvals', '/tools', '/dashboard/stats']) {
      expect((await outsider.call('GET', url, undefined, team)).status, url).toBe(404);
    }
    expect((await outsider.call('GET', '/agents')).body.agents).toEqual([]);
  });

  it('does not let a task use an agent from another workspace', async () => {
    const own = (await outsider.call('POST', '/projects', { name: 'Mine' })).body.project.id;
    const task = { projectId: own, title: 'x', description: 'x', agentId };
    expect((await outsider.call('POST', '/tasks', task)).body.error.code).toBe('AGENT_REQUIRED');
    expect((await outsider.call('PATCH', `/projects/${own}`, { config: { defaultAgentId: agentId } })).status).toBe(404);
  });

  it('enforces each role on the server', async () => {
    const task = { projectId, title: 'T', description: 'D', agentId };
    expect((await member.call('POST', '/tasks', task)).status).toBe(201);
    expect((await approver.call('POST', '/tasks', task)).status).toBe(403);
    expect((await viewer.call('POST', '/tasks', task)).status).toBe(403);
    expect((await viewer.call('GET', `/projects/${projectId}`)).status).toBe(200);
    expect((await viewer.call('PATCH', `/projects/${projectId}`, { name: 'No' })).status).toBe(403);
    expect((await member.call('DELETE', `/projects/${projectId}`)).status).toBe(403);
    expect((await member.call('POST', `/workspaces/${team}/invitations`, { email: 'x@example.com' })).status).toBe(403);
    expect((await member.call('PATCH', `/workspaces/${team}/members/${member.id}`, { role: 'owner' })).status).toBe(403);
    expect((await admin.call('DELETE', `/workspaces/${team}`)).status).toBe(403);
  });

  it('lets an approver decide, but not the member who started the work', async () => {
    const task = await t.prisma.task.create({
      data: { projectId, agentId, title: 'A', description: 'A', createdById: member.id, status: 'awaiting_approval' },
    });
    const run = await t.prisma.agentRun.create({
      data: { taskId: task.id, projectId, agentId, createdById: member.id, status: 'awaiting_approval' },
    });
    const approval = await t.prisma.approvalRequest.create({
      data: { runId: run.id, toolName: 'web_search', toolInput: {}, reason: 'r' },
    });
    expect((await member.call('POST', `/approvals/${approval.id}/approve`, {})).status).toBe(403);
    expect((await member.call('POST', `/approvals/${approval.id}/reject`, {})).status).toBe(403);
    expect((await approver.call('POST', `/approvals/${approval.id}/approve`, {})).status).toBe(200);
  });

  it('stops admins from creating or removing owners, and keeps the last owner', async () => {
    const members = `/workspaces/${team}/members`;
    expect((await admin.call('PATCH', `${members}/${admin.id}`, { role: 'owner' })).status).toBe(403);
    expect((await admin.call('DELETE', `${members}/${owner.id}`)).status).toBe(403);
    expect((await admin.call('POST', `/workspaces/${team}/invitations`, { email: 'n@example.com', role: 'owner' })).status).toBe(403);
    expect((await owner.call('DELETE', `${members}/${owner.id}`)).body.error.code).toBe('LAST_OWNER');
    expect((await owner.call('PATCH', `${members}/${owner.id}`, { role: 'viewer' })).body.error.code).toBe('LAST_OWNER');
  });

  it('accepts an invitation once, only from the invited address, and never stores the token', async () => {
    const invite = await owner.call('POST', `/workspaces/${team}/invitations`, { email: 'late@example.com' });
    const { token } = invite.body;
    const stored = await t.prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: invite.body.invitation.id } });
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((await outsider.call('POST', '/invitations/accept', { token })).status).toBe(403);
    const late = await t.person('late');
    expect((await late.call('POST', '/invitations/accept', { token })).status).toBe(200);
    expect((await late.call('POST', '/invitations/accept', { token })).status).toBe(404);
    expect((await owner.call('DELETE', `/workspaces/${team}/members/${late.id}`)).status).toBe(200);
    expect((await late.call('GET', `/projects/${projectId}`)).status).toBe(404);

    const revoked = await owner.call('POST', `/workspaces/${team}/invitations`, { email: late.email });
    await owner.call('DELETE', `/workspaces/${team}/invitations/${revoked.body.invitation.id}`);
    expect((await late.call('POST', '/invitations/accept', { token: revoked.body.token })).status).toBe(404);
  });

  it('keeps platform tool rules for the platform admin; workspaces can only be stricter', async () => {
    expect((await owner.call('PATCH', '/tools/web_search', { requiresApproval: false })).status).toBe(403);
    expect((await member.call('PATCH', '/tools/web_search/policy', { blocked: true }, team)).status).toBe(403);
    const strict = await admin.call('PATCH', '/tools/web_search/policy', { requireApproval: true }, team);
    expect(strict.body.tool.requiresApproval).toBe(true);
    await t.prisma.toolDefinition.update({ where: { name: 'web_search' }, data: { requiresApproval: true } });
    const relaxed = await admin.call('PATCH', '/tools/web_search/policy', { requireApproval: false }, team);
    expect(relaxed.body.tool.requiresApproval).toBe(true);

    const limit = (maxPerHour: number | null) => admin.call('PATCH', '/tools/web_search/policy', { maxPerHour }, team);
    expect((await limit(5)).body.tool.maxPerHour).toBe(5);
    expect((await limit(9999)).body.tool.maxPerHour).toBe(30);
    expect((await limit(0)).status).toBe(400);
    expect((await limit(null)).body.tool).toMatchObject({ maxPerHour: 30, policy: { maxPerHour: null } });
  });

  it('lets only owners set how long history stays, and says first what would be deleted', async () => {
    const path = `/workspaces/${team}/retention`;
    await t.prisma.auditEvent.create({
      data: { workspaceId: team, actorUserId: owner.id, actorEmail: 'o', action: 'x.old', targetType: 't', targetId: 'x', createdAt: new Date(Date.now() - 100 * 86_400_000) },
    });
    expect((await admin.call('GET', path)).status).toBe(403);
    expect((await admin.call('PUT', path, { runDays: 30, auditDays: null })).status).toBe(403);
    expect((await owner.call('PUT', path, { runDays: 1, auditDays: null })).status).toBe(400);
    expect((await owner.call('GET', `${path}?auditDays=90`)).body).toEqual({ retention: { runDays: null, auditDays: null }, expired: { tasks: 0, chats: 0, auditEvents: 1 } });
    expect((await owner.call('PUT', path, { runDays: 30, auditDays: 90 })).status).toBe(200);
    expect((await owner.call('GET', path)).body.retention).toEqual({ runDays: 30, auditDays: 90 });
    const first = (await owner.call('GET', `/workspaces/${team}/audit?kind=permissions&limit=1`)).body;
    expect(first).toMatchObject({ more: true, events: [{ action: 'workspace.retention_changed' }] });
    const second = (await owner.call('GET', `/workspaces/${team}/audit?kind=permissions&limit=1&before=${first.events[0].id}`)).body;
    expect(second.events[0].id).not.toBe(first.events[0].id);
  });

  it('lists tool calls apart from changes, and only for people who may read the audit trail', async () => {
    await t.prisma.auditEvent.create({
      data: {
        workspaceId: team,
        actorUserId: 'u',
        actorEmail: 'u@example.com',
        action: 'tool_call.succeeded',
        targetType: 'tool',
        targetId: 'web_search',
      },
    });
    const actions = async (query: string) =>
      (await admin.call('GET', `/workspaces/${team}/audit${query}`)).body.events.map((event: { action: string }) => event.action);
    expect(await actions('?kind=tool_calls')).toEqual(['tool_call.succeeded']);
    expect(await actions('')).not.toContain('tool_call.succeeded');
    expect((await member.call('GET', `/workspaces/${team}/audit?kind=tool_calls`)).status).toBe(403);
  });

  it('makes built-in agents readable by all and writable only by the platform admin', async () => {
    const builtIn = await t.prisma.agentProfile.create({ data: { name: 'Built-in', systemPrompt: 'x' } });
    expect((await outsider.call('GET', `/agents/${builtIn.id}`)).status).toBe(200);
    expect((await owner.call('PATCH', `/agents/${builtIn.id}`, { name: 'Mine' })).status).toBe(403);
    expect((await owner.call('DELETE', `/agents/${builtIn.id}`)).status).toBe(403);
  });

  it('applies a deleted account immediately and records changes in the audit trail', async () => {
    const gone = await t.person('gone');
    await t.prisma.user.delete({ where: { id: gone.id } });
    expect((await gone.call('GET', '/projects')).status).toBe(401);
    expect((await viewer.call('GET', `/workspaces/${team}/audit`)).status).toBe(403);
    const { body } = await owner.call('GET', `/workspaces/${team}/audit`);
    const actions = body.events.map((event: { action: string }) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining(['workspace.created', 'member.invited', 'member.joined', 'member.removed', 'tool.policy_changed']),
    );
  });

  it('deletes a team workspace with its work, but never a personal one', async () => {
    const personal = (await owner.call('GET', '/workspaces')).body.workspaces.find((w: { kind: string }) => w.kind === 'personal');
    expect((await owner.call('DELETE', `/workspaces/${personal.id}`)).body.error.code).toBe('PERSONAL_WORKSPACE');
    expect((await owner.call('DELETE', `/workspaces/${team}`)).status).toBe(200);
    expect(await t.prisma.project.count({ where: { workspaceId: team } })).toBe(0);
  });
});
