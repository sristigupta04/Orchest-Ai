import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  acceptInvitationSchema,
  canAssignRole,
  idParamSchema,
  inviteMemberSchema,
  retentionSchema,
  updateMemberSchema,
  webAccessSchema,
  WORKSPACE_PERMISSIONS,
  roleHasPermission,
  workspaceNameSchema,
} from '@orchestai/shared';
import { countExpired } from '@orchestai/shared/node';
import { parseInput } from '../lib/parse.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { createPersonalWorkspace, recordAudit, requireWorkspace, type WorkspaceAccess } from '../services/access.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const memberParams = z.object({ id: z.string().min(1).max(64), userId: z.string().min(1).max(64) });
const invitationParams = z.object({ id: z.string().min(1).max(64), invitationId: z.string().min(1).max(64) });
const auditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Tool calls are listed apart from changes, because there are many more of them. */
  kind: z.enum(['changes', 'permissions', 'tool_calls']).default('changes'),
  before: z.string().max(64).optional(),
});

const retentionQuery = z.object({ runDays: z.coerce.number().int().min(7).max(3650).optional(), auditDays: z.coerce.number().int().min(7).max(3650).optional() });
/** Changes to who may do what, and to what agents may use or spend. */
const PERMISSION_ACTIONS = ['member.', 'invitation.', 'tool.', 'web_access.', 'api_key.', 'plugin.', 'mcp', 'models.budget', 'models.limits', 'workspace.retention', 'workflow.webhook_secret', 'workflow.turned'];

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function shape(workspace: WorkspaceAccess) {
  return {
    ...workspace,
    permissions: WORKSPACE_PERMISSIONS.filter((permission) => roleHasPermission(workspace.role, permission)),
  };
}

export async function workspaceRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  app.get('/workspaces', auth, async (request) => {
    const memberships = await app.prisma.workspaceMember.findMany({
      where: { userId: request.user!.id },
      orderBy: { createdAt: 'asc' },
      include: { workspace: true },
    });
    const workspaces = memberships.map(({ workspace, role }) =>
      shape({ id: workspace.id, name: workspace.name, kind: workspace.kind, role }),
    );
    if (!workspaces.some((workspace) => workspace.kind === 'personal')) {
      workspaces.unshift(shape(await createPersonalWorkspace(app.prisma, request.user!)));
    }
    return { workspaces };
  });

  app.post('/workspaces', auth, async (request, reply) => {
    const body = parseInput(workspaceNameSchema, request.body);
    const user = request.user!;
    const workspace = await app.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: { name: body.name, kind: 'team', members: { create: { userId: user.id, role: 'owner' } } },
      });
      await recordAudit(tx, user, {
        workspaceId: created.id,
        action: 'workspace.created',
        targetType: 'workspace',
        targetId: created.id,
        data: { name: created.name },
      });
      return created;
    });
    return reply
      .code(201)
      .send({ workspace: shape({ id: workspace.id, name: workspace.name, kind: workspace.kind, role: 'owner' }) });
  });

  app.patch('/workspaces/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(workspaceNameSchema, request.body);
    const access = await requireWorkspace(app, request.user!.id, id, 'workspace.manage');
    await app.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id }, data: { name: body.name } });
      await recordAudit(tx, request.user!, {
        workspaceId: id,
        action: 'workspace.renamed',
        targetType: 'workspace',
        targetId: id,
        data: { from: access.name, to: body.name },
      });
    });
    return { workspace: shape({ ...access, name: body.name }) };
  });

  const webAccess = { webAllowedDomains: true, webBlockedDomains: true } as const;
  const shapeWebAccess = (row: { webAllowedDomains: string[]; webBlockedDomains: string[] }) => ({
    webAccess: { allowedDomains: row.webAllowedDomains, blockedDomains: row.webBlockedDomains },
  });

  /** Sites that agents may open. */
  app.get('/workspaces/:id/web-access', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    await requireWorkspace(app, request.user!.id, id, 'workspace.read');
    return shapeWebAccess(await app.prisma.workspace.findUniqueOrThrow({ where: { id }, select: webAccess }));
  });

  app.put('/workspaces/:id/web-access', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(webAccessSchema, request.body);
    await requireWorkspace(app, request.user!.id, id, 'tools.manage');
    const data = { webAllowedDomains: [...new Set(body.allowedDomains)], webBlockedDomains: [...new Set(body.blockedDomains)] };
    await app.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id }, data });
      await recordAudit(tx, request.user!, { workspaceId: id, action: 'web_access.changed', targetType: 'workspace', targetId: id, data });
    });
    return shapeWebAccess(data);
  });

  app.delete('/workspaces/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const access = await requireWorkspace(app, request.user!.id, id, 'workspace.delete');
    if (access.kind === 'personal') throw badRequest('PERSONAL_WORKSPACE', 'Your personal workspace cannot be deleted');
    await app.prisma.$transaction(async (tx) => {
      // Projects first: tasks hold a restricting reference to agents.
      await tx.project.deleteMany({ where: { workspaceId: id } });
      await tx.workspace.delete({ where: { id } });
      await recordAudit(tx, request.user!, {
        workspaceId: null,
        action: 'workspace.deleted',
        targetType: 'workspace',
        targetId: id,
        data: { name: access.name },
      });
    });
    return { deleted: true, id };
  });

  app.get('/workspaces/:id/members', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const access = await requireWorkspace(app, request.user!.id, id);
    const canManage = roleHasPermission(access.role, 'members.manage');
    const [members, invitations] = await Promise.all([
      app.prisma.workspaceMember.findMany({
        where: { workspaceId: id },
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { id: true, name: true, email: true } } },
      }),
      canManage
        ? app.prisma.workspaceInvitation.findMany({
            where: { workspaceId: id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
          })
        : [],
    ]);
    return {
      members: members.map(({ user, role, createdAt }) => ({ userId: user.id, name: user.name, email: user.email, role, createdAt })),
      invitations,
    };
  });

  // No email service is configured, so the link token is returned once to the person who invites.
  app.post('/workspaces/:id/invitations', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(inviteMemberSchema, request.body);
    const access = await requireWorkspace(app, request.user!.id, id, 'members.manage');
    if (access.kind === 'personal') {
      throw badRequest('PERSONAL_WORKSPACE', 'Create a team workspace to invite people');
    }
    if (!canAssignRole(access.role, null, body.role)) throw forbidden('Only an owner can invite another owner');
    const member = await app.prisma.workspaceMember.findFirst({ where: { workspaceId: id, user: { email: body.email } } });
    if (member) throw conflict('ALREADY_A_MEMBER', 'This person is already in the workspace');
    const token = randomBytes(32).toString('base64url');
    const invitation = await app.prisma.$transaction(async (tx) => {
      // A new invitation replaces any earlier open one for the same address.
      await tx.workspaceInvitation.updateMany({
        where: { workspaceId: id, email: body.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const created = await tx.workspaceInvitation.create({
        data: {
          workspaceId: id,
          email: body.email,
          role: body.role,
          tokenHash: hashToken(token),
          invitedById: request.user!.id,
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        },
        select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      });
      await recordAudit(tx, request.user!, {
        workspaceId: id,
        action: 'member.invited',
        targetType: 'invitation',
        targetId: created.id,
        data: { email: body.email, role: body.role },
      });
      return created;
    });
    return reply.code(201).send({ invitation, token });
  });

  app.delete('/workspaces/:id/invitations/:invitationId', auth, async (request) => {
    const { id, invitationId } = parseInput(invitationParams, request.params);
    await requireWorkspace(app, request.user!.id, id, 'members.manage');
    const result = await app.prisma.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId: id, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw notFound('Invitation');
    await recordAudit(app.prisma, request.user!, {
      workspaceId: id,
      action: 'invitation.revoked',
      targetType: 'invitation',
      targetId: invitationId,
    });
    return { revoked: true, id: invitationId };
  });

  app.post('/invitations/accept', auth, async (request) => {
    const { token } = parseInput(acceptInvitationSchema, request.body);
    const user = request.user!;
    const invitation = await app.prisma.workspaceInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { workspace: true },
    });
    if (!invitation || invitation.revokedAt || invitation.acceptedAt || invitation.expiresAt < new Date()) {
      throw notFound('Open invitation');
    }
    if (invitation.email !== user.email) throw forbidden('This invitation was sent to a different email address');
    await app.prisma.$transaction(async (tx) => {
      const claimed = await tx.workspaceInvitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) throw notFound('Open invitation');
      await tx.workspaceMember.upsert({
        where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: user.id } },
        create: { workspaceId: invitation.workspaceId, userId: user.id, role: invitation.role },
        update: {},
      });
      await recordAudit(tx, user, {
        workspaceId: invitation.workspaceId,
        action: 'member.joined',
        targetType: 'user',
        targetId: user.id,
        data: { role: invitation.role },
      });
    });
    return { workspace: shape(await requireWorkspace(app, user.id, invitation.workspaceId)) };
  });

  app.patch('/workspaces/:id/members/:userId', auth, async (request) => {
    const { id, userId } = parseInput(memberParams, request.params);
    const body = parseInput(updateMemberSchema, request.body);
    await changeMember(request.user!, id, userId, body.role);
    return { userId, role: body.role };
  });

  // Managers remove other people. Anyone can leave.
  app.delete('/workspaces/:id/members/:userId', auth, async (request) => {
    const { id, userId } = parseInput(memberParams, request.params);
    await changeMember(request.user!, id, userId, null);
    return { removed: true, userId };
  });

  async function changeMember(
    actor: NonNullable<Parameters<typeof recordAudit>[1]>,
    workspaceId: string,
    userId: string,
    nextRole: WorkspaceAccess['role'] | null,
  ): Promise<void> {
    const leaving = actor.id === userId && nextRole === null;
    const access = await requireWorkspace(app, actor.id, workspaceId, leaving ? 'workspace.read' : 'members.manage');
    if (access.kind === 'personal') throw badRequest('PERSONAL_WORKSPACE', 'A personal workspace has one member');
    await app.prisma.$transaction(async (tx) => {
      // Lock the workspace so two owners cannot step down at the same moment.
      await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
      const key = { workspaceId_userId: { workspaceId, userId } };
      const target = await tx.workspaceMember.findUnique({ where: key });
      if (!target) throw notFound('Member');
      if (!leaving && !canAssignRole(access.role, target.role, nextRole)) {
        throw forbidden('Only an owner can change another owner');
      }
      if (target.role === 'owner' && nextRole !== 'owner') {
        const owners = await tx.workspaceMember.count({ where: { workspaceId, role: 'owner' } });
        if (owners <= 1) throw conflict('LAST_OWNER', 'A workspace needs at least one owner. Make someone else an owner first.');
      }
      if (nextRole) await tx.workspaceMember.update({ where: key, data: { role: nextRole } });
      else await tx.workspaceMember.delete({ where: key });
      await recordAudit(tx, actor, {
        workspaceId,
        action: nextRole ? 'member.role_changed' : leaving ? 'member.left' : 'member.removed',
        targetType: 'user',
        targetId: userId,
        data: { from: target.role, to: nextRole },
      });
    });
  }

  app.get('/workspaces/:id/audit', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { limit, kind, before } = parseInput(auditQuery, request.query);
    await requireWorkspace(app, request.user!.id, id, 'audit.read');
    const events = await app.prisma.auditEvent.findMany({
      where: {
        workspaceId: id,
        ...(kind === 'tool_calls'
          ? { action: { startsWith: 'tool_call.' } }
          : kind === 'permissions'
            ? { OR: PERMISSION_ACTIONS.map((prefix) => ({ action: { startsWith: prefix } })) }
            : { NOT: { action: { startsWith: 'tool_call.' } } }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      take: limit + 1,
    });
    return { more: events.length > limit, events: events.slice(0, limit) };
  });

  app.get('/workspaces/:id/retention', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const query = parseInput(retentionQuery, request.query);
    await requireWorkspace(app, request.user!.id, id, 'workspace.delete');
    const { runRetentionDays, auditRetentionDays } = await app.prisma.workspace.findUniqueOrThrow({ where: { id } });
    const saved = { runDays: runRetentionDays, auditDays: auditRetentionDays };
    return { retention: saved, expired: await countExpired(app.prisma, id, { runDays: query.runDays ?? null, auditDays: query.auditDays ?? null }) };
  });

  /** Only owners: a shorter time deletes history, also the history of what admins did. */
  app.put('/workspaces/:id/retention', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const retention = parseInput(retentionSchema, request.body);
    await requireWorkspace(app, request.user!.id, id, 'workspace.delete');
    await app.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id }, data: { runRetentionDays: retention.runDays, auditRetentionDays: retention.auditDays } });
      await recordAudit(tx, request.user!, { workspaceId: id, action: 'workspace.retention_changed', targetType: 'workspace', targetId: id, data: { ...retention } });
    });
    return { retention };
  });
}
