import type { FastifyInstance } from 'fastify';
import type { ToolDefinition, WorkspaceToolPolicy } from '@prisma/client';
import { z } from 'zod';
import { effectiveToolRules, defaultToolRegistry, toolPolicySchema, updateToolSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, notFound } from '../errors.js';
import { currentWorkspace, recordAudit, requirePlatformAdmin } from '../services/access.js';
import { toolCatalog, type CatalogTool } from '../services/tools.js';

const toolNameParamSchema = z.object({ name: z.string().min(1).max(64) });

/** `enabled`, `requiresApproval` and `maxPerHour` are the effective values: a workspace can only be stricter. */
function shapeTool(
  { tool, source }: CatalogTool,
  definition?: ToolDefinition | null,
  policy?: WorkspaceToolPolicy | null,
  usedLastHour = 0,
) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    permissions: tool.permissions,
    version: tool.version,
    owner: tool.owner,
    access: tool.access,
    timeoutMs: tool.timeoutMs,
    /** Null for built-in tools. Otherwise the plugin or MCP server it comes from. */
    source,
    ...effectiveToolRules(tool, definition, policy),
    usedLastHour,
    platform: effectiveToolRules(tool, definition),
    policy: {
      blocked: policy?.blocked ?? false,
      requireApproval: policy?.requireApproval ?? false,
      maxPerHour: policy?.maxPerHour ?? null,
    },
    configured: tool.isConfigured(process.env),
    missingConfig: source ? [] : defaultToolRegistry.missingConfig(tool.name, process.env),
  };
}

export async function toolRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tools', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const [catalog, definitions, policies, used] = await Promise.all([
      toolCatalog(app, workspace.id, request.user!.id),
      app.prisma.toolDefinition.findMany(),
      app.prisma.workspaceToolPolicy.findMany({ where: { workspaceId: workspace.id } }),
      app.prisma.toolExecution.groupBy({
        by: ['toolName'],
        where: { startedAt: { gt: new Date(Date.now() - 3600000) }, run: { project: { workspaceId: workspace.id } } },
        _count: true,
      }),
    ]);
    const definitionByName = new Map(definitions.map((definition) => [definition.name, definition]));
    const byName = new Map(policies.map((policy) => [policy.toolName, policy]));
    const usedByName = new Map(used.map((row) => [row.toolName, row._count]));
    return {
      tools: [...catalog.values()]
        .map((entry) => {
          const { name } = entry.tool;
          return shapeTool(entry, definitionByName.get(name), byName.get(name), usedByName.get(name));
        })
        .sort((a, b) => Number(Boolean(a.source)) - Number(Boolean(b.source)) || a.name.localeCompare(b.name)),
    };
  });

  // Platform-wide rules affect every workspace.
  app.patch('/tools/:name', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(updateToolSchema, request.body);
    requirePlatformAdmin(request.user!);
    const tool = defaultToolRegistry.get(name);
    if (!tool) throw notFound('Tool');
    if (body.requiresApproval === false && tool.access === 'write') {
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
    return { tool: shapeTool({ tool, source: null }, definition) };
  });

  app.patch('/tools/:name/policy', { preHandler: app.authenticate }, async (request) => {
    const { name } = parseInput(toolNameParamSchema, request.params);
    const body = parseInput(toolPolicySchema, request.body);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const entry = (await toolCatalog(app, workspace.id, request.user!.id)).get(name);
    if (!entry) throw notFound('Tool');
    const definition = await app.prisma.toolDefinition.findUnique({ where: { name } });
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
    return { tool: shapeTool(entry, definition, policy) };
  });
}
