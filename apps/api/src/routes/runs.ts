import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idParamSchema, isTerminalRunStatus, runListQuerySchema, type RunStatus } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { conflict, notFound } from '../errors.js';
import { currentWorkspace, readableTask, requireProject, requireRun } from '../services/access.js';
import { NOT_A_CHAT } from '../services/tasks.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';

const logsQuerySchema = z.object({
  after: z.string().datetime().optional(),
});

const fileParamsSchema = z.object({ id: z.string().min(1).max(64), fileId: z.string().min(1).max(64) });

function stepName(definition: unknown, nodeId: string): string {
  const { nodes } = definition as { nodes: Array<{ id: string; name: string }> };
  return nodes.find(({ id }) => id === nodeId)?.name ?? nodeId;
}

async function findOwnedRun(app: FastifyInstance, userId: string, runId: string) {
  return app.prisma.agentRun.findFirst({
    where: { id: runId, task: readableTask(userId) },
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
        task: NOT_A_CHAT,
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
      where: { id, task: readableTask(request.user!.id) },
      include: {
        task: { select: { id: true, title: true } },
        project: { select: { id: true, name: true } },
        agent: { select: { id: true, name: true, provider: true, model: true } },
        logs: { orderBy: { createdAt: 'asc' }, take: 500 },
        toolExecutions: { orderBy: { createdAt: 'asc' }, include: { approval: true } },
        approvals: { orderBy: { createdAt: 'asc' } },
        files: { select: { id: true, name: true, mimeType: true, size: true }, orderBy: { createdAt: 'asc' } },
        parentRun: { select: { id: true, task: { select: { title: true } } } },
        planStep: { select: { title: true } },
        workflow: { select: { id: true, name: true } },
        workflowStep: { select: { nodeId: true, run: { select: { definition: true } } } },
        workflowRun: {
          include: { steps: { orderBy: { position: 'asc' }, include: { childRun: { select: { id: true, status: true } } } } },
        },
        testSkillVersion: { select: { version: true, skill: { select: { id: true, name: true } } } },
        teamPlan: {
          include: {
            steps: {
              orderBy: { position: 'asc' },
              include: { childRun: { select: { id: true, status: true, startedAt: true, finishedAt: true, output: true } } },
            },
          },
        },
      },
    });
    if (!run) throw notFound('Run');
    // Somebody who looks at the run does not need the news any more. Approvals stay until they are decided.
    await app.prisma.notification.updateMany({
      where: { userId: request.user!.id, readAt: null, href: `/runs/${id}`, kind: { not: 'approval' } },
      data: { readAt: new Date() },
    });
    // A workflow can start a team, and a team starts agents.
    const runIds = [id];
    for (let parents = [id]; parents.length > 0; ) {
      parents = (await app.prisma.agentRun.findMany({ where: { parentRunId: { in: parents } }, select: { id: true } })).map((child) => child.id);
      runIds.push(...parents);
    }
    // The saved plan holds the messages for the model, which can include earlier parts of a private chat.
    const { workflowStep, plan: _plan, ...rest } = run;
    const usage = await app.prisma.usageRecord.groupBy({
      by: ['provider', 'model'],
      where: { runId: { in: runIds } },
      _sum: { inputTokens: true, outputTokens: true, reportedCostUsd: true, estimatedCostUsd: true },
      _count: { _all: true },
    });
    return {
      run: {
        ...shapeRun(rest),
        ...(workflowStep ? { workflowStepName: stepName(workflowStep.run.definition, workflowStep.nodeId) } : {}),
        modelUsage: usage.map((row) => ({ provider: row.provider, model: row.model, calls: row._count._all, ...row._sum })),
      },
    };
  });

  app.get('/runs/:id/files/:fileId', { preHandler: app.authenticate }, async (request, reply) => {
    const { id, fileId } = parseInput(fileParamsSchema, request.params);
    const file = await app.prisma.runFile.findFirst({
      where: { id: fileId, runId: id, run: { task: readableTask(request.user!.id) } },
    });
    if (!file) throw notFound('File');
    // Made by a page on the internet, so the browser must never run it.
    return reply
      .header('content-type', file.mimeType)
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(Buffer.from(file.data));
  });

  app.get('/runs/:id/logs', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const query = parseInput(logsQuerySchema, request.query);
    const run = await app.prisma.agentRun.findFirst({
      where: { id, task: readableTask(request.user!.id) },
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
    if (run.parentRunId) {
      throw conflict('STEP_OF_TEAM_RUN', 'This is one step of a larger run. Cancel the larger run instead.');
    }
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
        app.prisma.notification.updateMany({ where: { href: `/runs/${id}`, kind: 'approval', readAt: null }, data: { readAt: now } }),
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
      // A team or workflow run has no job while it waits for its steps, so wake it. If the queue is down,
      // the worker's recovery sweep picks the cancellation up later.
      if (run.kind === 'team' || run.kind === 'workflow') {
        await app.publisher
          .publish({ runId: id, kind: 'resume', attempt: 0, reason: 'cancel-requested' })
          .catch((error: unknown) => app.appLog.warn('Could not wake a cancelled team run', { runId: id, error: String(error) }));
      }
    }

    const updated = await findOwnedRun(app, userId, id);
    return { run: updated ? shapeRun(updated) : null };
  });
}
