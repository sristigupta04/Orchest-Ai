import type { FastifyInstance } from 'fastify';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  createProjectSchema,
  idParamSchema,
  updateProjectSchema,
  type ProjectConfig,
} from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { notFound } from '../errors.js';
import { shapeRun } from '../serializers.js';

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

async function getOwnedProject(prisma: PrismaClient, userId: string, projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    include: { _count: { select: { tasks: true, runs: true } } },
  });
  if (!project) throw notFound('Project');
  return project;
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  app.get('/projects', { preHandler: app.authenticate }, async (request) => {
    const projects = await app.prisma.project.findMany({
      where: { userId: request.user!.id },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { tasks: true, runs: true } } },
    });
    return { projects: projects.map(shapeProject) };
  });

  app.post('/projects', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createProjectSchema, request.body);
    const project = await app.prisma.project.create({
      data: {
        name: body.name,
        description: body.description,
        config: (body.config ?? {}) as Prisma.InputJsonValue,
        userId: request.user!.id,
      },
      include: { _count: { select: { tasks: true, runs: true } } },
    });
    app.appLog.info('Project created', { projectId: project.id, userId: request.user!.id });
    return reply.code(201).send({ project: shapeProject(project) });
  });

  app.get('/projects/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const project = await getOwnedProject(app.prisma, request.user!.id, id);
    const tasks = await app.prisma.task.findMany({
      where: { projectId: id },
      orderBy: { createdAt: 'desc' },
      take: 25,
      include: {
        agent: { select: { id: true, name: true } },
        runs: { orderBy: { createdAt: 'desc' }, take: 1 },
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
    const existing = await getOwnedProject(app.prisma, request.user!.id, id);
    const data: Prisma.ProjectUpdateInput = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.description !== undefined) data.description = body.description;
    if (body.config !== undefined) {
      data.config = { ...(existing.config as ProjectConfig), ...body.config } as Prisma.InputJsonValue;
    }
    const project = await app.prisma.project.update({
      where: { id },
      data,
      include: { _count: { select: { tasks: true, runs: true } } },
    });
    return { project: shapeProject(project) };
  });

  app.delete('/projects/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    await getOwnedProject(app.prisma, request.user!.id, id);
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
    app.appLog.info('Project deleted', { projectId: id, userId: request.user!.id });
    return { deleted: true, id };
  });
}

