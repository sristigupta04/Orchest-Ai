import type { FastifyInstance } from 'fastify';
import { defaultToolRegistry, type OrchestTool } from '@orchestai/shared';
import { integrationTools, type ToolSource } from '@orchestai/shared/node';
import { badRequest } from '../errors.js';

export interface CatalogTool {
  tool: OrchestTool;
  source: ToolSource | null;
}

/** Everything an agent of this person could use in this workspace: built-in tools, plugins and MCP servers. */
export async function toolCatalog(app: FastifyInstance, workspaceId: string, userId: string): Promise<Map<string, CatalogTool>> {
  const extra = await integrationTools(app.integrations, workspaceId, userId);
  return new Map<string, CatalogTool>([
    ...defaultToolRegistry.list().map((tool) => [tool.name, { tool, source: null }] as const),
    ...extra.map((entry) => [entry.tool.name, entry] as const),
  ]);
}

/** workspaceId is null for built-in agents, which every workspace uses. `current` are names that were saved before. */
export async function assertKnownTools(
  app: FastifyInstance,
  tools: string[],
  scope: { workspaceId: string | null; userId: string; current?: string[] },
): Promise<void> {
  const unknown = tools.filter((name) => !defaultToolRegistry.has(name) && !scope.current?.includes(name));
  if (unknown.length === 0) return;
  const catalog = scope.workspaceId ? await toolCatalog(app, scope.workspaceId, scope.userId) : new Map<string, CatalogTool>();
  const missing = unknown.filter((name) => !catalog.has(name));
  if (missing.length > 0) throw badRequest('UNKNOWN_TOOL', `Unknown tool(s): ${missing.join(', ')}`);
}
