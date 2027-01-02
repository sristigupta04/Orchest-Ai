import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFirstAgent } from '../../src/services/first-agent.js';
import { createTestApp, type Person, type TestApp } from './helpers.js';

describe('accounts', () => {
  let t: TestApp;
  let owner: Person;
  const post = async (url: string, payload: object) => {
    const response = await t.app.inject({ method: 'POST', url, payload });
    return { status: response.statusCode, body: response.json() };
  };
  const options = async () => (await t.app.inject({ url: '/auth/options' })).json();
  const me = async (token: string) => (await t.app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${token}` } })).statusCode;

  beforeAll(async () => {
    t = await createTestApp({ openSignUp: false });
    await createFirstAgent(t.prisma);
    expect(await options()).toEqual({ firstAccount: true, openSignUp: true, demoAccount: false });
    owner = await t.person('owner');
  });
  afterAll(() => t.close());

  it('gives a new installation one agent, and only before the first account', async () => {
    const mine = { where: { workspaceId: null, system: false } };
    expect(await t.prisma.agentProfile.count(mine)).toBe(1);
    await t.prisma.agentProfile.deleteMany(mine);
    await createFirstAgent(t.prisma);
    expect(await t.prisma.agentProfile.count(mine)).toBe(0);
  });

  it('makes the first account the admin, then lets only invited people sign up', async () => {
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).role).toBe('admin');
    expect(await options()).toMatchObject({ firstAccount: false, openSignUp: false });
    const person = { name: 'New person', email: 'new@example.com', password: 'password-123' };
    expect((await post('/auth/register', person)).status).toBe(403);

    const { body } = await owner.call('POST', '/workspaces', { name: 'Team' });
    const invite = (await owner.call('POST', `/workspaces/${body.workspace.id}/invitations`, { email: person.email })).body;
    expect((await post('/auth/register', { ...person, email: 'other@example.com', inviteToken: invite.token })).status).toBe(403);
    const registered = await post('/auth/register', { ...person, inviteToken: invite.token });
    expect(registered).toMatchObject({ status: 201, body: { user: { role: 'member' } } });
    const accepted = await t.app.inject({
      method: 'POST',
      url: '/invitations/accept',
      headers: { authorization: `Bearer ${registered.body.token}` },
      payload: { token: invite.token },
    });
    expect(accepted.statusCode).toBe(200);
    // A used invitation opens nothing.
    expect((await post('/auth/register', { ...person, inviteToken: invite.token })).status).toBe(403);
  });

  it('ends all other sessions when the password changes', async () => {
    const login = { email: owner.email, password: 'password-123' };
    const other = (await post('/auth/login', login)).body.token;
    expect((await owner.call('POST', '/auth/password', { currentPassword: 'wrong', newPassword: 'password-456' })).status).toBe(400);
    expect(await me(other)).toBe(200);
    const changed = await owner.call('POST', '/auth/password', { currentPassword: login.password, newPassword: 'password-456' });
    expect(changed.status).toBe(200);
    expect([await me(other), await me(owner.token), await me(changed.body.token)]).toEqual([401, 401, 200]);
    expect((await post('/auth/login', login)).status).toBe(401);
    expect((await post('/auth/login', { ...login, password: 'password-456' })).status).toBe(200);
  });

  it('sends headers that stop browsers from running or framing an answer', async () => {
    const { headers } = await t.app.inject({ url: '/health' });
    expect(headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'cache-control': 'no-store' });
  });
});
