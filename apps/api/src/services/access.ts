import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import { roleHasPermission, WORKSPACE_ROLES, type WorkspacePermission, type WorkspaceRoleName } from '@orchestai/shared';
import { forbidden, notFound } from '../errors.js';
import type { SessionUser } from '../auth/token.js';

export const WORKSPACE_HEADER = 'x-workspace-id';

export interface WorkspaceAccess {
  id: string;
  name: string;
  kind: 'personal' | 'team';
  role: WorkspaceRoleName;
}

type Db = PrismaClient | Prisma.TransactionClient;

export async function createPersonalWorkspace(db: Db, user: { id: string; name: string }): Promise<WorkspaceAccess> {
  const workspace = await db.workspace.create({
    data: {
      name: `${user.name.slice(0, 80)}'s workspace`,
      kind: 'personal',
      members: { create: { userId: user.id, role: 'owner' } },
    },
  });
  return { id: workspace.id, name: workspace.name, kind: workspace.kind, role: 'owner' };
}

/** Throws 404 when the user is not a member (existence is not revealed) and 403 when the role is too low. */
export async function requireWorkspace(
  app: FastifyInstance,
  userId: string,
  workspaceId: string,
  permission: WorkspacePermission = 'workspace.read',
  resource = 'Workspace',
): Promise<WorkspaceAccess> {
  const membership = await app.prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { workspace: true },
  });
  if (!membership) throw notFound(resource);
  if (!roleHasPermission(membership.role, permission)) {
    throw forbidden(`Your role (${membership.role}) does not allow this action in this workspace`);
  }
  const { workspace } = membership;
  return { id: workspace.id, name: workspace.name, kind: workspace.kind, role: membership.role };
}

/** Workspace selected by the request header. Falls back to the user's own workspace. */
export async function currentWorkspace(
  app: FastifyInstance,
  request: FastifyRequest,
  permission: WorkspacePermission = 'workspace.read',
): Promise<WorkspaceAccess> {
  const user = request.user!;
  const header = request.headers[WORKSPACE_HEADER];
  if (typeof header === 'string' && header.trim()) {
    return requireWorkspace(app, user.id, header.trim(), permission);
  }
  const own = await app.prisma.workspaceMember.findFirst({
    where: { userId: user.id, workspace: { kind: 'personal' } },
    orderBy: { createdAt: 'asc' },
  });
  return own ? requireWorkspace(app, user.id, own.workspaceId, permission) : createPersonalWorkspace(app.prisma, user);
}

export async function requireProject(
  app: FastifyInstance,
  userId: string,
  projectId: string,
  permission: WorkspacePermission = 'workspace.read',
) {
  const project = await app.prisma.project.findUnique({
    where: { id: projectId },
    include: { _count: { select: { tasks: { where: { conversationId: null } }, runs: { where: { parentRunId: null, task: { conversationId: null } } } } } },
  });
  if (!project) throw notFound('Project');
  await requireWorkspace(app, userId, project.workspaceId, permission, 'Project');
  return project;
}

/** Checks the workspace that owns a run, whatever workspace the request has selected. */
export async function requireRun(
  app: FastifyInstance,
  userId: string,
  runId: string,
  permission: WorkspacePermission = 'workspace.read',
  resource = 'Run',
) {
  const run = await app.prisma.agentRun.findFirst({
    where: { id: runId, task: readableTask(userId) },
    include: { project: { select: { workspaceId: true } } },
  });
  if (!run) throw notFound(resource);
  await requireWorkspace(app, userId, run.project.workspaceId, permission, resource);
  return run;
}

/** Tasks of workspaces that the person is in. A chat is private, but people who decide approvals can open its runs. */
export function readableTask(userId: string): Prisma.TaskWhereInput {
  const roles = WORKSPACE_ROLES.filter((role) => roleHasPermission(role, 'approvals.decide'));
  return {
    project: { workspace: { members: { some: { userId } } } },
    OR: [
      { conversationId: null },
      { conversation: { userId } },
      { project: { workspace: { members: { some: { userId, role: { in: roles } } } } }, runs: { some: { approvals: { some: {} } } } },
    ],
  };
}

/** Agents a workspace can use: its own plus the built-in ones. */
export function visibleAgents(workspaceId: string): Prisma.AgentProfileWhereInput {
  return { system: false, OR: [{ workspaceId }, { workspaceId: null }] };
}

export function requirePlatformAdmin(user: SessionUser): void {
  if (user.role !== 'admin') throw forbidden('Only the platform admin can change this');
}

export async function recordAudit(
  db: Db,
  actor: SessionUser,
  event: {
    workspaceId: string | null;
    action: string;
    targetType: string;
    targetId: string;
    data?: Prisma.InputJsonObject;
  },
): Promise<void> {
  await db.auditEvent.create({
    data: {
      workspaceId: event.workspaceId,
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      data: event.data ?? {},
    },
  });
}

/** Selects the task only when the run is its main run. Steps of a team run never change the task. */
export function taskOfMainRun(taskId: string, runId: string): Prisma.TaskWhereInput {
  return { id: taskId, runs: { some: { id: runId, parentRunId: null } } };
}
