import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idParamSchema, isTerminalRunStatus, runListQuerySchema, type RunStatus } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { conflict, notFound } from '../errors.js';
import { currentWorkspace, requireProject, requireRun } from '../services/access.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';

const logsQuerySchema = z.object({
  after: z.string().datetime().optional(),
});

async function findOwnedRun(app: FastifyInstance, userId: string, runId: string) {
  return app.prisma.agentRun.findFirst({
    where: { id: runId, project: { workspace: { members: { some: { userId } } } } },
    include: {
      ...runSummaryInclude,
      task: { select: { id: true, title: true } },
    },
  });
}

export async function runRoutes(app: FastifyInstance): Promise<void> {
  app.get('/runs', { preHandler: app.authenticate }, async (request) => {
    const query = parseInput(runListQuerySchema, request.query);
    if (query.projectId) await requireProject(app, request.user!.id, query.projectId);
    const scope = query.projectId
      ? { projectId: query.projectId }
      : { project: { workspaceId: (await currentWorkspace(app, request)).id } };

    const runs = await app.prisma.agentRun.findMany({
      where: {
        ...scope,
        parentRunId: null,
        ...(query.status && query.status !== 'all' ? { status: query.status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      include: runSummaryInclude,
    });
    return { runs: runs.map((run) => shapeRun(run)) };
  });

  app.get('/runs/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const run = await app.prisma.agentRun.findFirst({
      where: { id, project: { workspace: { members: { some: { userId: request.user!.id } } } } },
      include: {
        task: { select: { id: true, title: true } },
        project: { select: { id: true, name: true } },
        agent: { select: { id: true, name: true, provider: true, model: true } },
        logs: { orderBy: { createdAt: 'asc' }, take: 500 },
        toolExecutions: { orderBy: { createdAt: 'asc' }, include: { approval: true } },
        approvals: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!run) throw notFound('Run');
    return { run: shapeRun(run) };
  });

  app.get('/runs/:id/logs', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const query = parseInput(logsQuerySchema, request.query);
    const run = await app.prisma.agentRun.findFirst({
      where: { id, project: { workspace: { members: { some: { userId: request.user!.id } } } } },
      select: { id: true, status: true },
    });
    if (!run) throw notFound('Run');
    const logs = await app.prisma.executionLog.findMany({
      where: {
        runId: id,
        ...(query.after ? { createdAt: { gt: new Date(query.after) } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return { runId: id, status: run.status, logs };
  });

  app.post('/runs/:id/cancel', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const userId = request.user!.id;
    await requireRun(app, userId, id, 'runs.cancel');
    const run = await findOwnedRun(app, userId, id);
    if (!run) throw notFound('Run');
    const status = run.status as RunStatus;
    if (isTerminalRunStatus(status)) {
      throw conflict('RUN_ALREADY_FINISHED', `This run is already ${status} and cannot be cancelled`);
    }

    if (status === 'awaiting_approval' || status === 'queued') {
      const now = new Date();
      await app.prisma.$transaction([
        app.prisma.approvalRequest.updateMany({
          where: { runId: id, status: 'pending' },
          data: { status: 'cancelled', decidedAt: now, decisionNote: 'Run cancelled by user' },
        }),
        app.prisma.toolExecution.updateMany({
          where: { runId: id, status: 'awaiting_approval' },
          data: { status: 'cancelled', error: 'Run cancelled by user', finishedAt: now },
        }),
        app.prisma.agentRun.update({
          where: { id },
          data: { status: 'cancelled', cancelRequested: true, finishedAt: now },
        }),
        app.prisma.task.update({ where: { id: run.taskId }, data: { status: 'cancelled' } }),
        app.prisma.executionLog.create({
          data: {
            runId: id,
            level: 'warn',
            message: `Run cancelled by ${request.user!.email}.`,
            data: { previousStatus: status },
          },
        }),
      ]);
    } else {
      // Running: request cancellation; the worker stops at the next safe checkpoint.
      await app.prisma.$transaction([
        app.prisma.agentRun.update({ where: { id }, data: { cancelRequested: true } }),
        app.prisma.executionLog.create({
          data: {
            runId: id,
            level: 'warn',
            message: `Cancellation requested by ${request.user!.email}. The worker will stop at the next safe checkpoint.`,
          },
        }),
      ]);
    }

    const updated = await findOwnedRun(app, userId, id);
    return { run: updated ? shapeRun(updated) : null };
  });
}
