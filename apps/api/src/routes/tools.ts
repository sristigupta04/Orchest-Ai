import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { defaultToolRegistry, updateToolSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { notFound } from '../errors.js';

const toolNameParamSchema = z.object({ name: z.string().min(1).max(64) });

export async function toolRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tools', { preHandler: app.authenticate }, async () => {
    const definitions = await app.prisma.toolDefinition.findMany({ orderBy: { name: 'asc' } });
    const env = process.env;
    const tools = definitions.map((definition) => {
      const registered = defaultToolRegistry.get(definition.name);
      const missingConfig = registered ? defaultToolRegistry.missingConfig(definition.name, env) : [];
      return {
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
        permissions: definition.permissions,
        requiresApproval: definition.requiresApproval,
        enabled: definition.enabled,
        configured: registered ? registered.isConfigured(env) : false,
        missingConfig,
      };
    });
    return { tools };
  });

  app.patch('/tools/:name', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(updateToolSchema, request.body);
    const existing = await app.prisma.toolDefinition.findUnique({ where: { name } });
    if (!existing) throw notFound('Tool');
    const definition = await app.prisma.toolDefinition.update({
      where: { name },
      data: {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.requiresApproval !== undefined ? { requiresApproval: body.requiresApproval } : {}),
      },
    });
    app.appLog.info('Tool definition updated', { tool: name, ...body });
    return {
      tool: {
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
        permissions: definition.permissions,
        requiresApproval: definition.requiresApproval,
        enabled: definition.enabled,
        configured: defaultToolRegistry.get(name)?.isConfigured(process.env) ?? false,
        missingConfig: defaultToolRegistry.missingConfig(name, process.env),
      },
    };
  });
}
