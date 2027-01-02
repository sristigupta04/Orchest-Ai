import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import {
  createProjectSchema,
  idParamSchema,
  updateProjectSchema,
  type ProjectConfig,
} from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { notFound } from '../errors.js';
import { currentWorkspace, recordAudit, requireProject, visibleAgents } from '../services/access.js';
import { shapeRun } from '../serializers.js';
import { NOT_A_CHAT } from '../services/tasks.js';

const LISTED = { tasks: { where: NOT_A_CHAT }, runs: { where: { parentRunId: null, task: NOT_A_CHAT } } } as const;

type ProjectWithCounts = {
  _count?: { tasks: number; runs: number };
  [key: string]: unknown;
};

function shapeProject(project: ProjectWithCounts) {
  const { _count, ...rest } = project;
  return {
    ...rest,
    config: (rest.config ?? {}) as ProjectConfig,
    ...( _count ? { taskCount: _count.tasks, runCount: _count.runs } : {}),
  };
}

/** A project may only default to an agent its workspace can use. */
async function assertDefaultAgent(app: FastifyInstance, workspaceId: string, config?: ProjectConfig): Promise<void> {
  if (!config?.defaultAgentId) return;
  const agent = await app.prisma.agentProfile.findFirst({
    where: { id: config.defaultAgentId, ...visibleAgents(workspaceId) },
  });
  if (!agent) throw notFound('Agent');
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  app.get('/projects', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const projects = await app.prisma.project.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: LISTED } },
    });
    return { projects: projects.map(shapeProject) };
  });

  app.post('/projects', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createProjectSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'projects.write');
    await assertDefaultAgent(app, workspace.id, body.config);
    const project = await app.prisma.project.create({
      data: {
        name: body.name,
        description: body.description,
        config: (body.config ?? {}) as Prisma.InputJsonValue,
        userId: request.user!.id,
        workspaceId: workspace.id,
      },
      include: { _count: { select: LISTED } },
    });
    app.appLog.info('Project created', { projectId: project.id, userId: request.user!.id });
    return reply.code(201).send({ project: shapeProject(project) });
  });

  app.get('/projects/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const project = await requireProject(app, request.user!.id, id);
    const tasks = await app.prisma.task.findMany({
      where: { projectId: id, ...NOT_A_CHAT },
      orderBy: { createdAt: 'desc' },
      take: 25,
      include: {
        agent: { select: { id: true, name: true } },
        runs: { where: { parentRunId: null }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    return {
      project: shapeProject(project),
      tasks: tasks.map(({ agent, runs, ...task }) => ({
        ...task,
        agentName: agent.name,
        latestRun: runs[0] ? shapeRun(runs[0]) : null,
      })),
    };
  });

  app.patch('/projects/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateProjectSchema, request.body);
    const existing = await requireProject(app, request.user!.id, id, 'projects.write');
    await assertDefaultAgent(app, existing.workspaceId, body.config);
    const data: Prisma.ProjectUpdateInput = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.description !== undefined) data.description = body.description;
    if (body.config !== undefined) {
      data.config = { ...(existing.config as ProjectConfig), ...body.config } as Prisma.InputJsonValue;
    }
    const project = await app.prisma.project.update({
      where: { id },
      data,
      include: { _count: { select: LISTED } },
    });
    return { project: shapeProject(project) };
  });

  app.delete('/projects/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const project = await requireProject(app, request.user!.id, id, 'projects.delete');
    await app.prisma.$transaction([
      app.prisma.agentRun.updateMany({
        where: {
          projectId: id,
          status: { in: ['queued', 'running', 'awaiting_approval'] },
        },
        data: { cancelRequested: true },
      }),
      app.prisma.project.delete({ where: { id } }),
    ]);
    await recordAudit(app.prisma, request.user!, {
      workspaceId: project.workspaceId,
      action: 'project.deleted',
      targetType: 'project',
      targetId: id,
      data: { name: project.name },
    });
    app.appLog.info('Project deleted', { projectId: id, userId: request.user!.id });
    return { deleted: true, id };
  });
}

