import type { FastifyInstance } from 'fastify';
import { approvalDecisionSchema, approvalListQuerySchema, idParamSchema, TEAM_PLAN_APPROVAL } from '@orchestai/shared';
import { approvalKey, notify, WORKFLOW_APPROVAL } from '@orchestai/shared/node';
import { parseInput } from '../lib/parse.js';
import { conflict, notFound, serviceUnavailable } from '../errors.js';
import { currentWorkspace, readableTask, requireRun, taskOfMainRun } from '../services/access.js';
import { approvalRunInclude, shapeApproval } from '../serializers.js';

const describeAction = (name: string) =>
  name === TEAM_PLAN_APPROVAL ? 'Team plan' : name === WORKFLOW_APPROVAL ? 'Workflow step' : `Tool "${name}"`;

export async function approvalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/approvals', { preHandler: app.authenticate }, async (request) => {
    const query = parseInput(approvalListQuerySchema, request.query);
    const workspace = await currentWorkspace(app, request);
    const approvals = await app.prisma.approvalRequest.findMany({
      where: {
        ...(query.status !== 'all' ? { status: query.status } : {}),
        run: { project: { workspaceId: workspace.id }, task: readableTask(request.user!.id) },
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      include: approvalRunInclude,
    });
    return { approvals: approvals.map((approval) => shapeApproval(approval)) };
  });

  app.get('/approvals/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const approval = await app.prisma.approvalRequest.findFirst({
      where: { id, run: { task: readableTask(request.user!.id) } },
      include: approvalRunInclude,
    });
    if (!approval) throw notFound('Approval request');
    return { approval: shapeApproval(approval) };
  });

  app.post('/approvals/:id/approve', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(approvalDecisionSchema, request.body ?? {});
    const userId = request.user!.id;

    const approval = await app.prisma.approvalRequest.findFirst({
      where: { id, run: { task: readableTask(userId) } },
      include: { run: { include: { task: { select: { id: true, title: true, conversationId: true } }, project: { select: { workspaceId: true } } } } },
    });
    if (!approval) throw notFound('Approval request');
    await requireRun(app, userId, approval.runId, 'approvals.decide', 'Approval request');
    if (approval.status !== 'pending') {
      throw conflict('APPROVAL_ALREADY_DECIDED', `This approval request is already ${approval.status}`);
    }
    if (!['awaiting_approval', 'running'].includes(approval.run.status)) {
      throw conflict('RUN_NOT_AWAITING_APPROVAL', `The run is ${approval.run.status} and cannot be approved`);
    }

    const now = new Date();
    await app.prisma.$transaction(async (tx) => {
      const updated = await tx.approvalRequest.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: 'approved',
          decidedByUserId: userId,
          decidedAt: now,
          decisionNote: body.note || null,
        },
      });
      if (updated.count === 0) {
        throw conflict('APPROVAL_ALREADY_DECIDED', 'This approval request was already decided');
      }
      await tx.notification.updateMany({ where: { key: approvalKey(id), readAt: null }, data: { readAt: now } });
      await tx.agentRun.update({
        where: { id: approval.runId },
        data: { status: 'running', error: null },
      });
      await tx.task.updateMany({ where: taskOfMainRun(approval.run.taskId, approval.runId), data: { status: 'running' } });
      await tx.executionLog.create({
        data: {
          runId: approval.runId,
          level: 'info',
          message: `${describeAction(approval.toolName)} approved by ${request.user!.email}.`,
          data: { approvalId: approval.id, toolName: approval.toolName, note: body.note || null },
        },
      });
    });

    try {
      await app.publisher.publish({
        runId: approval.runId,
        kind: 'resume',
        approvalId: approval.id,
        attempt: 0,
        reason: 'approved',
      });
    } catch (error) {
      app.appLog.error('Failed to enqueue resume job after approval', {
        approvalId: approval.id,
        error: error instanceof Error ? error.message : String(error),
      });
      // Roll back so the user can retry the decision once the queue is back.
      await app.prisma.$transaction([
        app.prisma.approvalRequest.update({
          where: { id },
          data: { status: 'pending', decidedByUserId: null, decidedAt: null, decisionNote: null },
        }),
        app.prisma.agentRun.update({
          where: { id: approval.runId },
          data: { status: 'awaiting_approval' },
        }),
        app.prisma.task.updateMany({ where: taskOfMainRun(approval.run.taskId, approval.runId), data: { status: 'awaiting_approval' } }),
      ]);
      throw serviceUnavailable(
        'QUEUE_UNAVAILABLE',
        'The job queue is unavailable. The approval was not applied. Try again after RabbitMQ is back.',
      );
    }

    const updated = await app.prisma.approvalRequest.findUnique({
      where: { id },
      include: approvalRunInclude,
    });
    return { approval: updated ? shapeApproval(updated) : null };
  });

  app.post('/approvals/:id/reject', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(approvalDecisionSchema, request.body ?? {});
    const userId = request.user!.id;

    const approval = await app.prisma.approvalRequest.findFirst({
      where: { id, run: { task: readableTask(userId) } },
      include: { run: { include: { task: { select: { id: true, title: true, conversationId: true } }, project: { select: { workspaceId: true } } } } },
    });
    if (!approval) throw notFound('Approval request');
    await requireRun(app, userId, approval.runId, 'approvals.decide', 'Approval request');
    if (approval.status !== 'pending') {
      throw conflict('APPROVAL_ALREADY_DECIDED', `This approval request is already ${approval.status}`);
    }

    const now = new Date();
    await app.prisma.$transaction(async (tx) => {
      const updated = await tx.approvalRequest.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: 'rejected',
          decidedByUserId: userId,
          decidedAt: now,
          decisionNote: body.note || null,
        },
      });
      if (updated.count === 0) {
        throw conflict('APPROVAL_ALREADY_DECIDED', 'This approval request was already decided');
      }
      await tx.notification.updateMany({ where: { key: approvalKey(id), readAt: null }, data: { readAt: now } });
      if (approval.toolExecutionId) {
        await tx.toolExecution.updateMany({
          where: { id: approval.toolExecutionId, status: { in: ['awaiting_approval'] } },
          data: { status: 'rejected', error: 'Rejected by user. The tool was not executed.', finishedAt: now },
        });
      }
      await tx.agentRun.update({
        where: { id: approval.runId },
        data: {
          status: 'rejected',
          error: `${describeAction(approval.toolName)} was rejected by ${request.user!.email}. ${approval.toolName === WORKFLOW_APPROVAL ? body.note : 'It was not executed.'}`.trim(),
          finishedAt: now,
        },
      });
      await tx.task.updateMany({ where: taskOfMainRun(approval.run.taskId, approval.runId), data: { status: 'rejected' } });
      await tx.executionLog.create({
        data: {
          runId: approval.runId,
          level: 'warn',
          message: `${describeAction(approval.toolName)} rejected by ${request.user!.email}. It was not executed.`,
          data: { approvalId: approval.id, toolName: approval.toolName, note: body.note || null },
        },
      });
    });

    const { createdById, parentRunId, task, project } = approval.run;
    // In a team or workflow run, the worker tells the person when the whole run has ended.
    if (createdById && createdById !== userId && !parentRunId && !task.conversationId) {
      await notify(app.prisma, { userId: createdById }, {
        workspaceId: project.workspaceId,
        kind: 'run_failed',
        title: `Rejected: ${task.title}`,
        detail: `${describeAction(approval.toolName)} was rejected by ${request.user!.email}. ${body.note}`.trim(),
        href: `/runs/${approval.runId}`,
        key: `run:${approval.runId}:${now.getTime()}`,
      });
    }

    // The rejected run itself is never resumed. A team run must learn that its step has ended.
    // If the queue is down, the worker's recovery sweep wakes it later.
    if (approval.run.parentRunId) {
      await app.publisher
        .publish({ runId: approval.run.parentRunId, kind: 'resume', attempt: 0, reason: 'step-rejected' })
        .catch((error: unknown) => app.appLog.warn('Could not wake the team run', { runId: approval.runId, error: String(error) }));
    }
    const updated = await app.prisma.approvalRequest.findUnique({
      where: { id },
      include: approvalRunInclude,
    });
    return { approval: updated ? shapeApproval(updated) : null };
  });
}
