import type { FastifyInstance } from 'fastify';
import {
  createAgentSchema,
  defaultToolRegistry,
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
import { badRequest, conflict, notFound } from '../errors.js';

function assertKnownTools(tools: string[]): void {
  const unknown = tools.filter((name) => !defaultToolRegistry.has(name));
  if (unknown.length > 0) {
    throw badRequest('UNKNOWN_TOOL', `Unknown tool(s): ${unknown.join(', ')}`);
  }
}

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  /** Built-in agents are readable by everyone and writable only by the platform admin. */
  async function findAgent(user: SessionUser, id: string, forWrite = false) {
    const agent = await app.prisma.agentProfile.findUnique({ where: { id } });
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
    const agents = await app.prisma.agentProfile.findMany({ where: visibleAgents(workspace.id), orderBy: { createdAt: 'asc' } });
    return { agents };
  });

  app.get('/agents/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const agent = await findAgent(request.user!, id);
    return { agent };
  });

  app.post('/agents', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createAgentSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'agents.write');
    assertKnownTools(body.tools);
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
          enabled: body.enabled,
        },
      });
      app.appLog.info('Agent profile created', { agentId: agent.id });
      return reply.code(201).send({ agent });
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
    await findAgent(request.user!, id, true);
    if (body.tools !== undefined) assertKnownTools(body.tools);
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
      },
    });
    return { agent };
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
