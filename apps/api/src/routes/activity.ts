import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, readableTask, requireProject } from '../services/access.js';

const notificationQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
const readSchema = z.object({ ids: z.array(z.string().max(64)).max(100).optional() });
const logQuery = z.object({
  level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  projectId: z.string().max(64).optional(),
  q: z.string().trim().max(100).optional(),
  /** Id of the last entry that the reader has. */
  before: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** What happened: notifications of one person, and the log of all runs of a workspace. */
export async function activityRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  /** From all workspaces of the person, so that nobody misses an approval in another one. */
  app.get('/notifications', auth, async (request) => {
    const { limit } = parseInput(notificationQuery, request.query);
    const where = { userId: request.user!.id, workspace: { members: { some: { userId: request.user!.id } } } };
    const [notifications, unread] = await Promise.all([
      app.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit, include: { workspace: { select: { name: true } } } }),
      app.prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return {
      unread,
      notifications: notifications.map(({ workspace, key: _key, userId: _userId, ...rest }) => ({ ...rest, workspaceName: workspace.name })),
    };
  });

  /** Without ids, all of them. */
  app.post('/notifications/read', auth, async (request) => {
    const { ids } = parseInput(readSchema, request.body ?? {});
    const { count } = await app.prisma.notification.updateMany({
      where: { userId: request.user!.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
      data: { readAt: new Date() },
    });
    return { read: count };
  });

  app.get('/logs', auth, async (request) => {
    const { level, projectId, q, before, limit } = parseInput(logQuery, request.query);
    const userId = request.user!.id;
    if (projectId) await requireProject(app, userId, projectId);
    const project = projectId ? { id: projectId } : { workspaceId: (await currentWorkspace(app, request)).id };
    const rows = await app.prisma.executionLog.findMany({
      where: {
        run: { project, task: readableTask(userId) },
        ...(level ? { level } : {}),
        ...(q ? { message: { contains: q, mode: 'insensitive' } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      take: limit + 1,
      select: { id: true, level: true, message: true, createdAt: true, runId: true, run: { select: { task: { select: { title: true } }, project: { select: { name: true } } } } },
    });
    return {
      more: rows.length > limit,
      logs: rows.slice(0, limit).map(({ run, ...entry }) => ({ ...entry, taskTitle: run.task.title, projectName: run.project.name })),
    };
  });
}
