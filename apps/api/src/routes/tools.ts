import type { FastifyInstance } from 'fastify';
import type { ToolDefinition, WorkspaceToolPolicy } from '@prisma/client';
import { z } from 'zod';
import { defaultToolRegistry, toolPolicySchema, updateToolSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { notFound } from '../errors.js';
import { currentWorkspace, recordAudit, requirePlatformAdmin } from '../services/access.js';

const toolNameParamSchema = z.object({ name: z.string().min(1).max(64) });

/** `enabled` and `requiresApproval` are the effective values: a workspace can only be stricter. */
function shapeTool(definition: ToolDefinition, policy?: WorkspaceToolPolicy | null) {
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    permissions: definition.permissions,
    requiresApproval: definition.requiresApproval || Boolean(policy?.requireApproval),
    enabled: definition.enabled && !policy?.blocked,
    platform: { enabled: definition.enabled, requiresApproval: definition.requiresApproval },
    policy: { blocked: policy?.blocked ?? false, requireApproval: policy?.requireApproval ?? false },
    configured: defaultToolRegistry.get(definition.name)?.isConfigured(process.env) ?? false,
    missingConfig: defaultToolRegistry.missingConfig(definition.name, process.env),
  };
}

export async function toolRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tools', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const [definitions, policies] = await Promise.all([
      app.prisma.toolDefinition.findMany({ orderBy: { name: 'asc' } }),
      app.prisma.workspaceToolPolicy.findMany({ where: { workspaceId: workspace.id } }),
    ]);
    const byName = new Map(policies.map((policy) => [policy.toolName, policy]));
    return { tools: definitions.map((definition) => shapeTool(definition, byName.get(definition.name))) };
  });

  // Platform-wide rules affect every workspace.
  app.patch('/tools/:name', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(updateToolSchema, request.body);
    requirePlatformAdmin(request.user!);
    const existing = await app.prisma.toolDefinition.findUnique({ where: { name } });
    if (!existing) throw notFound('Tool');
    const definition = await app.prisma.$transaction(async (tx) => {
      const updated = await tx.toolDefinition.update({ where: { name }, data: body });
      await recordAudit(tx, request.user!, {
        workspaceId: null,
        action: 'tool.platform_rule_changed',
        targetType: 'tool',
        targetId: name,
        data: body,
      });
      return updated;
    });
    return { tool: shapeTool(definition) };
  });

  app.patch('/tools/:name/policy', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(toolPolicySchema, request.body);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const definition = await app.prisma.toolDefinition.findUnique({ where: { name } });
    if (!definition) throw notFound('Tool');
    const policy = await app.prisma.$transaction(async (tx) => {
      const saved = await tx.workspaceToolPolicy.upsert({
        where: { workspaceId_toolName: { workspaceId: workspace.id, toolName: name } },
        create: { workspaceId: workspace.id, toolName: name, ...body },
        update: body,
      });
      await recordAudit(tx, request.user!, {
        workspaceId: workspace.id,
        action: 'tool.policy_changed',
        targetType: 'tool',
        targetId: name,
        data: body,
      });
      return saved;
    });
    return { tool: shapeTool(definition, policy) };
  });
}
