import type { ZodTypeAny } from 'zod';
import { ToolError, type OrchestTool, type ToolEnv } from '../tools/types.js';

export type PluginConfig = Record<string, string>;

export interface PluginContext {
  config: PluginConfig;
  env: ToolEnv;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
}

export type PluginTool = Pick<
  OrchestTool,
  'name' | 'version' | 'access' | 'description' | 'inputSchema' | 'inputValidator' | 'outputValidator' | 'permissions'
> & { run(input: never, context: PluginContext): Promise<{ output: unknown; summary: string }> };

/** Describes a plugin completely. Plugins are part of the code of OrchestAI: nothing is downloaded at run time. */
export interface PluginManifest {
  id: string;
  name: string;
  /** Raise it when permissions or behaviour change. Workspaces must accept the new version before it runs. */
  version: string;
  description: string;
  category: 'communication' | 'documents' | 'productivity';
  website: string;
  /** What to do before connecting. */
  setup: string[];
  fields: Array<{ key: string; label: string; hint?: string; secret: boolean; validator: ZodTypeAny }>;
  /** Sign-in through the service instead of a pasted key. Needs an app that the operator registered. */
  oauth?: {
    authorizeUrl: string;
    tokenUrl: string;
    scopes: string[];
    params: Record<string, string>;
    clientIdEnv: string;
    clientSecretEnv: string;
  };
  tools: PluginTool[];
  /** Calls the real service and returns the name of the connected account. */
  check(context: PluginContext): Promise<string>;
}

export async function callJson<T>(
  context: PluginContext,
  service: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await context.fetchImpl(url, {
      method: init.method ?? 'GET',
      headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
      ...(init.body ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) } : {}),
      signal: context.signal ?? AbortSignal.timeout(20000),
    });
  } catch (error) {
    throw new ToolError('TOOL_PROVIDER_ERROR', `${service} could not be reached: ${error instanceof Error ? error.message : String(error)}`, {
      retryable: true,
      cause: error,
    });
  }
  const text = await response.text();
  if (!response.ok) {
    const code = response.status === 401 || response.status === 403 ? 'PLUGIN_AUTH_FAILED' : 'TOOL_PROVIDER_ERROR';
    throw new ToolError(code, `${service} answered with HTTP ${response.status}: ${text.slice(0, 300)}`, {
      retryable: response.status >= 500 || response.status === 429,
    });
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    return text as T;
  }
}

/** Binds a plugin tool to the settings of one workspace, so that the tool gateway can run it. */
export function toPluginTool(plugin: PluginManifest, tool: PluginTool, config: PluginConfig, fetchImpl: typeof fetch): OrchestTool {
  const { run, ...rest } = tool;
  return {
    ...rest,
    owner: plugin.name,
    timeoutMs: 30000,
    maxPerHour: tool.access === 'write' ? 60 : 300,
    requiresApproval: tool.access === 'write',
    enabled: true,
    requiredEnv: [],
    isConfigured: () => true,
    execute: (input, context) => run(input as never, { config, env: context.env, fetchImpl, signal: context.signal }),
  };
}
