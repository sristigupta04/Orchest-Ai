import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import {
  createTaskSchema,
  idParamSchema,
  maxJobAttempts,
  type ProjectConfig,
} from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, notFound, serviceUnavailable } from '../errors.js';
import { findTestVersion } from '../services/skills.js';
import { currentWorkspace, requireProject, visibleAgents } from '../services/access.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';

const taskListQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  app.post('/tasks', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createTaskSchema, request.body);
    const userId = request.user!.id;

    const project = await requireProject(app, userId, body.projectId, 'tasks.create');

    const projectConfig = (project.config ?? {}) as ProjectConfig;
    const requestedAgentId = body.agentId ?? projectConfig.defaultAgentId ?? null;
    const agent = requestedAgentId
      ? await app.prisma.agentProfile.findFirst({
          where: { id: requestedAgentId, ...visibleAgents(project.workspaceId) },
        })
      : await app.prisma.agentProfile.findFirst({
          where: { enabled: true, ...visibleAgents(project.workspaceId) },
          orderBy: { createdAt: 'asc' },
        });
    if (!agent) {
      throw badRequest('AGENT_REQUIRED', 'No enabled agent is available for this task');
    }
    if (!agent.enabled) {
      throw badRequest('AGENT_DISABLED', 'The selected agent is disabled');
    }

    const testSkillVersionId = body.testSkill
      ? await findTestVersion(app.prisma, userId, project.workspaceId, agent.tools, body.testSkill)
      : null;
    if (testSkillVersionId && body.mode === 'team') {
      throw badRequest('SKILL_TEST_SINGLE_AGENT', 'Test a skill with one agent, not with a team');
    }

    const teamAgentIds = body.mode === 'team' ? [...new Set(body.teamAgentIds)] : [];
    if (teamAgentIds.length > 0) {
      const usable = await app.prisma.agentProfile.count({
        where: { id: { in: teamAgentIds }, enabled: true, ...visibleAgents(project.workspaceId) },
      });
      if (usable !== teamAgentIds.length) {
        throw badRequest('TEAM_AGENT_UNAVAILABLE', 'A selected team agent does not exist or is disabled');
      }
    }

    const configuredAttempts = Number(projectConfig.maxAttempts ?? maxJobAttempts());
    const maxAttempts = Number.isFinite(configuredAttempts)
      ? Math.min(5, Math.max(1, Math.trunc(configuredAttempts)))
      : maxJobAttempts();

    const { task, run } = await app.prisma.$transaction(async (tx) => {
      const createdTask = await tx.task.create({
        data: {
          projectId: project.id,
          agentId: agent.id,
          title: body.title,
          description: body.description,
          input: (body.input ?? {}) as Prisma.InputJsonValue,
          status: 'queued',
          createdById: userId,
        },
      });
      const createdRun = await tx.agentRun.create({
        data: {
          taskId: createdTask.id,
          projectId: project.id,
          agentId: agent.id,
          kind: body.mode === 'team' ? 'team' : 'agent',
          testSkillVersionId,
          status: 'queued',
          input: {
            description: body.description,
            params: body.input ?? {},
            title: body.title,
            ...(body.mode === 'team' ? { teamAgentIds } : {}),
          } as Prisma.InputJsonValue,
          attempt: 0,
          maxAttempts,
          createdById: userId,
        },
      });
      await tx.executionLog.create({
        data: {
          runId: createdRun.id,
          level: 'info',
          message: 'Run queued. Waiting for a worker to pick up the job.',
        },
      });
      return { task: createdTask, run: createdRun };
    });

    try {
      await app.publisher.publish({ runId: run.id, kind: 'start', attempt: 0, reason: 'task-submitted' });
    } catch (error) {
      app.appLog.error('Failed to publish run job', {
        runId: run.id,
        error: error instanceof Error ? error.message : String(error),
      });
      await app.prisma.$transaction([
        app.prisma.agentRun.update({
          where: { id: run.id },
          data: {
            status: 'failed',
            error: 'The job queue is unavailable. The task was not processed.',
            finishedAt: new Date(),
          },
        }),
        app.prisma.task.update({ where: { id: task.id }, data: { status: 'failed' } }),
      ]);
      throw serviceUnavailable(
        'QUEUE_UNAVAILABLE',
        'The job queue is unavailable. The task was saved, but it could not be queued. Start RabbitMQ and try again.',
      );
    }

    return reply.code(201).send({
      task: { ...task, projectName: project.name, agentName: agent.name, latestRun: run },
      run,
    });
  });

  app.get('/tasks', { preHandler: app.authenticate }, async (request) => {
    const query = parseInput(taskListQuerySchema, request.query);
    if (query.projectId) await requireProject(app, request.user!.id, query.projectId);
    const scope = query.projectId
      ? { projectId: query.projectId }
      : { project: { workspaceId: (await currentWorkspace(app, request)).id } };

    const tasks = await app.prisma.task.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      include: {
        project: { select: { id: true, name: true } },
        agent: { select: { id: true, name: true } },
        runs: { where: { parentRunId: null }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });

    return {
      tasks: tasks.map(({ project, agent, runs, ...task }) => ({
        ...task,
        projectName: project.name,
        agentName: agent.name,
        latestRun: runs[0] ?? null,
      })),
    };
  });

  app.get('/tasks/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const task = await app.prisma.task.findFirst({
      where: { id, project: { workspace: { members: { some: { userId: request.user!.id } } } } },
      include: {
        project: { select: { id: true, name: true } },
        agent: { select: { id: true, name: true, provider: true, model: true } },
        runs: { where: { parentRunId: null }, orderBy: { createdAt: 'desc' }, include: runSummaryInclude },
      },
    });
    if (!task) throw notFound('Task');
    const { project, agent, runs, ...rest } = task;
    return {
      task: {
        ...rest,
        projectName: project.name,
        agentName: agent.name,
        runs: runs.map((run) => shapeRun(run)),
      },
    };
  });
}
