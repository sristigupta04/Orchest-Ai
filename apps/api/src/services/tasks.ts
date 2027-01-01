import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { maxJobAttempts, TERMINAL_RUN_STATUSES, type ProjectConfig } from '@orchestai/shared';
import { conflict, serviceUnavailable } from '../errors.js';

/** Lists of tasks and runs leave out chats, which belong to one person. */
export const NOT_A_CHAT = { conversationId: null } as const;

/** Creates a task with its first run and puts it in the queue. */
export async function startTask(
  app: FastifyInstance,
  project: { id: string; config: Prisma.JsonValue },
  data: {
    agentId: string;
    title: string;
    description: string;
    userId: string;
    input?: Record<string, unknown>;
    teamAgentIds?: string[];
    testSkillVersionId?: string | null;
    conversationId?: string;
  },
) {
  const maxAttempts = attemptsOf(project.config);
  const params = (data.input ?? {}) as Prisma.InputJsonObject;
  const { task, run } = await app.prisma.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: {
        projectId: project.id,
        agentId: data.agentId,
        title: data.title,
        description: data.description,
        input: params,
        status: 'queued',
        createdById: data.userId,
        conversationId: data.conversationId ?? null,
      },
    });
    const run = await tx.agentRun.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        agentId: data.agentId,
        kind: data.teamAgentIds ? 'team' : 'agent',
        testSkillVersionId: data.testSkillVersionId ?? null,
        status: 'queued',
        input: { description: data.description, params, title: data.title, ...(data.teamAgentIds ? { teamAgentIds: data.teamAgentIds } : {}) },
        attempt: 0,
        maxAttempts,
        createdById: data.userId,
      },
    });
    await tx.executionLog.create({ data: { runId: run.id, level: 'info', message: 'Run queued. Waiting for a worker to pick up the job.' } });
    return { task, run };
  });

  await queueRun(app, run.id, task.id, 'task-submitted');
  return { task, run };
}

/** Runs the same task again. The old run stays as it is. */
export async function rerunTask(app: FastifyInstance, taskId: string, userId: string) {
  const { project, runs } = await app.prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    include: { project: { select: { config: true } }, runs: { where: { parentRunId: null }, orderBy: { createdAt: 'desc' }, take: 1, include: { agent: { select: { enabled: true } } } } },
  });
  const last = runs[0];
  if (!last || last.kind === 'workflow') throw conflict('TASK_OF_WORKFLOW', 'This run belongs to a workflow. Start the workflow again instead.');
  if (!last.agent?.enabled) throw conflict('AGENT_DISABLED', 'The agent of this task is turned off');
  const run = await app.prisma.$transaction(async (tx) => {
    // Only one person can move a finished task back to the queue.
    const claimed = await tx.task.updateMany({ where: { id: taskId, status: { in: [...TERMINAL_RUN_STATUSES] } }, data: { status: 'queued' } });
    if (claimed.count === 0) throw conflict('TASK_ACTIVE', 'This task is still running');
    const created = await tx.agentRun.create({
      data: {
        taskId,
        projectId: last.projectId,
        agentId: last.agentId,
        kind: last.kind,
        testSkillVersionId: last.testSkillVersionId,
        status: 'queued',
        input: last.input as Prisma.InputJsonValue,
        maxAttempts: attemptsOf(project.config),
        createdById: userId,
      },
    });
    await tx.executionLog.create({ data: { runId: created.id, level: 'info', message: 'Run queued again. Waiting for a worker to pick up the job.' } });
    return created;
  });
  await queueRun(app, run.id, taskId, 'task-rerun');
  return run;
}

function attemptsOf(config: Prisma.JsonValue): number {
  const attempts = Number(((config ?? {}) as ProjectConfig).maxAttempts ?? maxJobAttempts());
  return Number.isFinite(attempts) ? Math.min(5, Math.max(1, Math.trunc(attempts))) : maxJobAttempts();
}

async function queueRun(app: FastifyInstance, runId: string, taskId: string, reason: string): Promise<void> {
  try {
    await app.publisher.publish({ runId, kind: 'start', attempt: 0, reason });
  } catch (error) {
    app.appLog.error('Failed to publish run job', { runId, error: error instanceof Error ? error.message : String(error) });
    await app.prisma.$transaction([
      app.prisma.agentRun.update({
        where: { id: runId },
        data: { status: 'failed', error: 'The job queue is unavailable. The task was not processed.', finishedAt: new Date() },
      }),
      app.prisma.task.update({ where: { id: taskId }, data: { status: 'failed' } }),
    ]);
    throw serviceUnavailable(
      'QUEUE_UNAVAILABLE',
      'The job queue is unavailable. The task was saved, but it could not be queued. Start RabbitMQ and try again.',
    );
  }
}
