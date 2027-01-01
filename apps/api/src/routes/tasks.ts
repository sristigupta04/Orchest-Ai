import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createTaskSchema, idParamSchema, RUN_STATUSES, type ProjectConfig } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, notFound } from '../errors.js';
import { findTestVersion } from '../services/skills.js';
import { currentWorkspace, readableTask, requireProject, visibleAgents } from '../services/access.js';
import { NOT_A_CHAT, rerunTask, startTask } from '../services/tasks.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';

const taskListQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  status: z.enum(RUN_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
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

    const { task, run } = await startTask(app, project, {
      agentId: agent.id,
      title: body.title,
      description: body.description,
      input: body.input,
      userId,
      testSkillVersionId,
      ...(body.mode === 'team' ? { teamAgentIds } : {}),
    });

    return reply.code(201).send({
      task: { ...task, projectName: project.name, agentName: agent.name, latestRun: run },
      run,
    });
  });

  app.post('/tasks/:id/runs', { preHandler: app.authenticate }, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const userId = request.user!.id;
    const task = await app.prisma.task.findFirst({ where: { id, ...NOT_A_CHAT }, select: { projectId: true } });
    if (!task) throw notFound('Task');
    await requireProject(app, userId, task.projectId, 'tasks.create');
    return reply.code(201).send({ run: await rerunTask(app, id, userId) });
  });

  app.get('/tasks', { preHandler: app.authenticate }, async (request) => {
    const query = parseInput(taskListQuerySchema, request.query);
    if (query.projectId) await requireProject(app, request.user!.id, query.projectId);
    const scope = query.projectId
      ? { projectId: query.projectId }
      : { project: { workspaceId: (await currentWorkspace(app, request)).id } };

    const tasks = await app.prisma.task.findMany({
      where: {
        ...scope,
        ...NOT_A_CHAT,
        ...(query.status ? { status: query.status } : {}),
        ...(query.q ? { OR: [{ title: { contains: query.q, mode: 'insensitive' as const } }, { description: { contains: query.q, mode: 'insensitive' as const } }] } : {}),
      },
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
      where: { id, ...readableTask(request.user!.id) },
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
