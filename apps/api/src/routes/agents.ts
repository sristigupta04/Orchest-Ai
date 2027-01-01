import type { FastifyInstance } from 'fastify';
import {
  createAgentSchema,
  idParamSchema,
  updateAgentSchema,
} from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import type { SessionUser } from '../auth/token.js';
import {
  currentWorkspace,
  recordAudit,
  requirePlatformAdmin,
  requireWorkspace,
  visibleAgents,
} from '../services/access.js';
import { assertAssignableSkills } from '../services/skills.js';
import { assertKnownTools } from '../services/tools.js';
import { agentInclude, shapeAgent } from '../serializers.js';
import { conflict, notFound } from '../errors.js';

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  /** Built-in agents are readable by everyone and writable only by the platform admin. */
  async function findAgent(user: SessionUser, id: string, forWrite = false) {
    const agent = await app.prisma.agentProfile.findUnique({ where: { id }, include: agentInclude });
    if (!agent) throw notFound('Agent');
    if (agent.workspaceId) {
      await requireWorkspace(app, user.id, agent.workspaceId, forWrite ? 'agents.write' : 'workspace.read', 'Agent');
    } else if (forWrite) {
      requirePlatformAdmin(user);
    }
    return agent;
  }

  app.get('/agents', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const agents = await app.prisma.agentProfile.findMany({ where: visibleAgents(workspace.id), orderBy: { createdAt: 'asc' }, include: agentInclude });
    return { agents: agents.map(shapeAgent) };
  });

  app.get('/agents/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const agent = await findAgent(request.user!, id);
    return { agent: shapeAgent(agent) };
  });

  app.post('/agents', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createAgentSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'agents.write');
    await assertKnownTools(app, body.tools, { workspaceId: workspace.id, userId: request.user!.id });
    await assertAssignableSkills(app.prisma, workspace.id, body.tools, body.skills);
    try {
      const agent = await app.prisma.agentProfile.create({
        data: {
          workspaceId: workspace.id,
          fallbacks: body.fallbacks,
          name: body.name,
          description: body.description,
          systemPrompt: body.systemPrompt,
          provider: body.provider,
          model: body.model,
          temperature: body.temperature ?? null,
          tools: body.tools,
          useMemory: body.useMemory,
          enabled: body.enabled,
          skills: { create: body.skills },
        },
        include: agentInclude,
      });
      app.appLog.info('Agent profile created', { agentId: agent.id });
      return reply.code(201).send({ agent: shapeAgent(agent) });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && (error as { code?: string }).code === 'P2002') {
        throw conflict('AGENT_NAME_TAKEN', 'An agent with this name already exists');
      }
      throw error;
    }
  });

  app.patch('/agents/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateAgentSchema, request.body);
    const existing = await findAgent(request.user!, id, true);
    if (body.tools !== undefined) {
      await assertKnownTools(app, body.tools, {
        workspaceId: existing.workspaceId,
        userId: request.user!.id,
        current: existing.tools,
      });
    }
    if (body.tools !== undefined || body.skills !== undefined) {
      await assertAssignableSkills(app.prisma, existing.workspaceId, body.tools ?? existing.tools, body.skills ?? existing.skills);
    }
    const agent = await app.prisma.agentProfile.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.systemPrompt !== undefined ? { systemPrompt: body.systemPrompt } : {}),
        ...(body.provider !== undefined ? { provider: body.provider } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
        ...(body.tools !== undefined ? { tools: body.tools } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        useMemory: body.useMemory,
        ...(body.skills !== undefined ? { skills: { deleteMany: {}, create: body.skills } } : {}),
      },
      include: agentInclude,
    });
    return { agent: shapeAgent(agent) };
  });

  app.delete('/agents/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const existing = await findAgent(request.user!, id, true);
    const taskCount = await app.prisma.task.count({ where: { agentId: id } });
    if (taskCount > 0) {
      throw conflict(
        'AGENT_IN_USE',
        `This agent is used by ${taskCount} task(s). Disable it instead of deleting it.`,
      );
    }
    await app.prisma.agentProfile.delete({ where: { id } });
    await recordAudit(app.prisma, request.user!, {
      workspaceId: existing.workspaceId,
      action: 'agent.deleted',
      targetType: 'agent',
      targetId: id,
      data: { name: existing.name },
    });
    return { deleted: true, id };
  });
}
