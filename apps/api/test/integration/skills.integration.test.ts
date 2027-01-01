import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type Person, type TestApp } from './helpers.js';

const content = { description: 'Checks sources.', instructions: 'Compare them.', tools: ['web_search'] };
const agent = { name: 'Searcher', systemPrompt: 'x', provider: 'mock', model: 'mock-orchestrator', tools: ['web_search'] };

describe('skills API', () => {
  let t: TestApp;
  let owner: Person, admin: Person, viewer: Person, outsider: Person;
  let team: string, projectId: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.person('platform');
    [owner, admin, viewer, outsider] = [await t.person('owner'), await t.person('admin'), await t.person('viewer'), await t.person('outsider')];
    team = (await owner.call('POST', '/workspaces', { name: 'Team' })).body.workspace.id;
    for (const [person, role] of [[admin, 'admin'], [viewer, 'viewer']] as const) {
      const invite = await owner.call('POST', `/workspaces/${team}/invitations`, { email: person.email, role });
      await person.call('POST', '/invitations/accept', { token: invite.body.token });
    }
    projectId = (await owner.call('POST', '/projects', { name: 'P' }, team)).body.project.id;
  });
  afterAll(() => t.close());

  const create = async (name: string, extra: object = {}) =>
    (await owner.call('POST', '/skills', { name, ...content, ...extra }, team)).body.skill;

  it('checks roles and workspaces on the server', async () => {
    const skill = await create('roles');
    expect((await viewer.call('GET', `/skills/${skill.id}`)).status).toBe(200);
    expect((await viewer.call('POST', '/skills', { name: 'no', ...content }, team)).status).toBe(403);
    expect((await viewer.call('PATCH', `/skills/${skill.id}`, { enabled: false })).status).toBe(403);
    for (const [method, path] of [['GET', ''], ['GET', '/export'], ['DELETE', '']] as const) {
      expect((await outsider.call(method, `/skills/${skill.id}${path}`)).status).toBe(404);
    }
    expect((await owner.call('POST', '/skills', { name: 'roles', ...content }, team)).body.error.code).toBe('SKILL_NAME_TAKEN');
    expect((await owner.call('POST', '/skills', { name: 'x', ...content, tools: ['shell'] }, team)).body.error.code).toBe('UNKNOWN_TOOL');
  });

  it('keeps every version and refuses a save that is based on an old one', async () => {
    const { id } = await create('versions');
    const save = (baseVersion: number, instructions: string) =>
      owner.call('POST', `/skills/${id}/versions`, { ...content, instructions, baseVersion });
    const saves = await Promise.all([save(1, 'A'), save(1, 'B')]);
    expect(saves.map(({ status }) => status).sort()).toEqual([201, 409]);
    const { skill } = (await owner.call('GET', `/skills/${id}`)).body;
    expect(skill.currentVersion).toBe(2);
    expect(skill.versions.map(({ version }: { version: number }) => version)).toEqual([2, 1]);
    expect(skill.versions[1].instructions).toBe('Compare them.');
  });

  it('hides a private skill from everyone but its author, also in the audit trail', async () => {
    const { id } = await create('secret-draft', { visibility: 'private' });
    expect((await admin.call('GET', `/skills/${id}`)).status).toBe(404);
    expect(JSON.stringify((await admin.call('GET', '/skills', undefined, team)).body)).not.toContain('secret-draft');
    expect(JSON.stringify((await admin.call('GET', `/workspaces/${team}/audit`)).body)).not.toContain('secret-draft');
    const assign = await owner.call('POST', '/agents', { ...agent, name: 'A1', skills: [{ skillId: id }] }, team);
    expect(assign.body.error.code).toBe('SKILL_UNAVAILABLE');
  });

  it('gives a skill only to an agent that has its tools, and protects skills in use', async () => {
    const { id } = await create('assigned');
    const post = (extra: object) => owner.call('POST', '/agents', { ...agent, skills: [{ skillId: id }], ...extra }, team);
    expect((await post({ tools: [] })).body.error.code).toBe('SKILL_TOOLS_MISSING');
    expect((await post({ skills: [{ skillId: id, version: 9 }] })).body.error.code).toBe('SKILL_UNAVAILABLE');
    const saved = (await post({})).body.agent;
    expect(saved.skills).toEqual([{ skillId: id, version: null, name: 'assigned', enabled: true }]);

    const patch = (body: object) => owner.call('PATCH', `/agents/${saved.id}`, body);
    expect((await patch({ tools: [] })).body.error.code).toBe('SKILL_TOOLS_MISSING');
    expect((await patch({ description: 'New' })).body.agent.skills).toHaveLength(1);
    expect((await owner.call('DELETE', `/skills/${id}`)).body.error.code).toBe('SKILL_IN_USE');
    expect((await owner.call('PATCH', `/skills/${id}`, { visibility: 'private' })).body.error.code).toBe('SKILL_IN_USE');

    await owner.call('POST', `/skills/${id}/versions`, { ...content, tools: ['web_search', 'github_read_file'], baseVersion: 1 });
    expect((await owner.call('GET', `/skills/${id}`)).body.skill.agents[0].missingTools).toEqual(['github_read_file']);

    expect((await patch({ tools: [], skills: [] })).body.agent.skills).toEqual([]);
    expect((await owner.call('DELETE', `/skills/${id}`)).status).toBe(200);
  });

  it('does not accept skills on built-in agents or from another workspace', async () => {
    const { id } = await create('scoped');
    const builtIn = await t.prisma.agentProfile.create({ data: { name: 'B', systemPrompt: 'x', tools: ['web_search'] } });
    const platform = await t.prisma.user.findFirstOrThrow({ where: { role: 'admin' } });
    expect(platform).toBeTruthy();
    const other = await outsider.call('POST', '/agents', { ...agent, skills: [{ skillId: id }] });
    expect(other.body.error.code).toBe('SKILL_UNAVAILABLE');
    expect((await owner.call('PATCH', `/agents/${builtIn.id}`, { skills: [{ skillId: id }] })).status).toBe(403);
  });

  it('imports a file as private and switched off, and exports it again', async () => {
    const source = '---\nname: imported\ndescription: From outside.\nallowed-tools: Bash web_search\n---\nRun scripts/x.sh now.';
    const { body } = await owner.call('POST', '/skills/import', { content: source }, team);
    expect(body.skill).toMatchObject({ visibility: 'private', enabled: false, current: { tools: ['web_search'] } });
    expect(body.warnings).toHaveLength(2);
    const file = (await owner.call('GET', `/skills/${body.skill.id}/export`)).body.content;
    expect(file).toContain('allowed-tools: web_search');
    expect((await owner.call('POST', '/skills/import', { content: 'nothing' }, team)).body.error.code).toBe('INVALID_SKILL_FILE');
  });

  it('starts a test run for one version, also for a private skill that is off', async () => {
    const { id } = await create('tested', { visibility: 'private', enabled: false });
    const { id: agentId } = (await owner.call('POST', '/agents', { ...agent, name: 'Tester' }, team)).body.agent;
    const body = { projectId, agentId, title: 'Test', description: 'Try it', testSkill: { skillId: id, version: 1 } };
    const { run } = (await owner.call('POST', '/tasks', body)).body;
    expect((await owner.call('GET', `/runs/${run.id}`)).body.run.testSkillVersion).toEqual({ version: 1, skill: { id, name: 'tested' } });
    expect((await admin.call('POST', '/tasks', body)).status).toBe(404);
    expect((await owner.call('POST', '/tasks', { ...body, mode: 'team' })).status).toBe(400);
  });
});
