import type { FastifyInstance } from 'fastify';
import type { ToolDefinition, WorkspaceToolPolicy } from '@prisma/client';
import { z } from 'zod';
import { defaultToolRegistry, effectiveToolRules, toolPolicySchema, updateToolSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, notFound } from '../errors.js';
import { currentWorkspace, recordAudit, requirePlatformAdmin } from '../services/access.js';

const toolNameParamSchema = z.object({ name: z.string().min(1).max(64) });

/** `enabled`, `requiresApproval` and `maxPerHour` are the effective values: a workspace can only be stricter. */
function shapeTool(definition: ToolDefinition, policy?: WorkspaceToolPolicy | null, usedLastHour = 0) {
  const tool = defaultToolRegistry.get(definition.name);
  const rules = tool && effectiveToolRules(tool, definition, policy);
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    permissions: definition.permissions,
    version: tool?.version ?? '',
    owner: tool?.owner ?? '',
    access: tool?.access ?? 'read',
    timeoutMs: tool?.timeoutMs ?? 0,
    // A tool that is no longer in the code cannot run.
    enabled: rules?.enabled ?? false,
    requiresApproval: rules?.requiresApproval ?? true,
    maxPerHour: rules?.maxPerHour ?? 0,
    usedLastHour,
    platform: {
      enabled: definition.enabled,
      requiresApproval: definition.requiresApproval || tool?.access === 'write',
      maxPerHour: definition.maxPerHour ?? tool?.maxPerHour ?? 0,
    },
    policy: {
      blocked: policy?.blocked ?? false,
      requireApproval: policy?.requireApproval ?? false,
      maxPerHour: policy?.maxPerHour ?? null,
    },
    configured: tool?.isConfigured(process.env) ?? false,
    missingConfig: defaultToolRegistry.missingConfig(definition.name, process.env),
  };
}

export async function toolRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tools', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const [definitions, policies, used] = await Promise.all([
      app.prisma.toolDefinition.findMany({ orderBy: { name: 'asc' } }),
      app.prisma.workspaceToolPolicy.findMany({ where: { workspaceId: workspace.id } }),
      app.prisma.toolExecution.groupBy({
        by: ['toolName'],
        where: { startedAt: { gt: new Date(Date.now() - 3600000) }, run: { project: { workspaceId: workspace.id } } },
        _count: true,
      }),
    ]);
    const byName = new Map(policies.map((policy) => [policy.toolName, policy]));
    const usedByName = new Map(used.map((row) => [row.toolName, row._count]));
    return {
      tools: definitions.map((definition) =>
        shapeTool(definition, byName.get(definition.name), usedByName.get(definition.name)),
      ),
    };
  });

  // Platform-wide rules affect every workspace.
  app.patch('/tools/:name', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(updateToolSchema, request.body);
    requirePlatformAdmin(request.user!);
    const existing = await app.prisma.toolDefinition.findUnique({ where: { name } });
    if (!existing) throw notFound('Tool');
    if (body.requiresApproval === false && defaultToolRegistry.get(name)?.access === 'write') {
      throw badRequest('APPROVAL_REQUIRED', 'This tool changes things outside OrchestAI, so it always needs approval.');
    }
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
