import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { z } from 'zod';
import { ToolError, type OrchestTool, type ToolEnv } from './tools/types.js';
import { createSafeFetch } from './ssrf.js';

/** Node only. Connects to Model Context Protocol servers with the official SDK. */

const CONNECT_TIMEOUT_MS = 20000;
const CALL_TIMEOUT_MS = 60000;
const MAX_TOOLS = 200;
const MAX_TEXT_CHARS = 100_000;
/** Name of the extra tool that reads the resources of a server. MCP tool names cannot contain a space. */
export const MCP_READ_RESOURCE = 'read resource';

const localServersSchema = z.object({
  mcpServers: z.record(
    z.object({ command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string()).default({}) }),
  ),
});

/** Programs on this machine that the operator allows. People can pick one, but never enter a command themselves. */
export function localMcpServers(env: ToolEnv): z.infer<typeof localServersSchema>['mcpServers'] {
  const file = env.MCP_LOCAL_SERVERS_FILE?.trim();
  return file ? localServersSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).mcpServers : {};
}

export interface McpTarget {
  transport: 'http' | 'local';
  url?: string | null;
  localKey?: string | null;
  headers?: Record<string, string>;
  authProvider?: OAuthClientProvider;
}

export interface McpOptions {
  env: ToolEnv;
  signal?: AbortSignal;
}

export function createMcpFetch(env: ToolEnv): typeof fetch {
  return createSafeFetch({ allowLocal: env.ALLOW_LOCAL_MCP_SERVERS === 'true', stream: true }) as unknown as typeof fetch;
}

export function createMcpTransport(target: McpTarget, env: ToolEnv): Transport {
  if (target.transport === 'local') {
    const server = Object.entries(localMcpServers(env)).find(([key]) => key === target.localKey)?.[1];
    if (!server) throw new ToolError('MCP_UNREACHABLE', 'The operator no longer allows this local server.');
    // The program gets only PATH and similar basics plus its own settings, never the secrets of OrchestAI.
    return new StdioClientTransport({ ...server, stderr: 'ignore' });
  }
  return new StreamableHTTPClientTransport(new URL(target.url ?? ''), {
    fetch: createMcpFetch(env),
    requestInit: { headers: target.headers ?? {} },
    ...(target.authProvider ? { authProvider: target.authProvider } : {}),
  }) as Transport;
}

/** Opens a connection, runs the work and always closes the connection again. */
export async function withMcp<T>(target: McpTarget, options: McpOptions, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'OrchestAI', version: '2' });
  try {
    await client.connect(createMcpTransport(target, options.env), { timeout: CONNECT_TIMEOUT_MS, signal: options.signal });
    return await work(client);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    const status = (error as { code?: unknown }).code;
    if (error instanceof UnauthorizedError || status === 401 || status === 403) {
      throw new ToolError('MCP_AUTH_REQUIRED', 'The MCP server did not accept the sign-in. Connect it again.', { cause: error });
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new ToolError('MCP_UNREACHABLE', `The MCP server could not be used: ${message.slice(0, 300)}`, { cause: error, retryable: true });
  } finally {
    await client.close().catch(() => undefined);
  }
}

export interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the server claims. Shown to the admin, never trusted. */
  claimsReadOnly: boolean;
  version: string;
}

export interface McpDiscovery {
  server: { name: string; version: string };
  tools: DiscoveredTool[];
  resources: Array<{ uri: string; name: string; description: string }>;
}

const readResourceSchema = {
  type: 'object',
  properties: { uri: { type: 'string', description: 'Address of the resource.' } },
  required: ['uri'],
  additionalProperties: false,
};

/** Changes whenever the server changes what it says about a tool. */
function toolVersion(tool: object): string {
  return createHash('sha256').update(JSON.stringify(tool)).digest('hex').slice(0, 12);
}

export function discoverMcp(target: McpTarget, options: McpOptions): Promise<McpDiscovery> {
  return withMcp(target, options, async (client) => {
    const capabilities = client.getServerCapabilities() ?? {};
    const info = client.getServerVersion();
    const tools: DiscoveredTool[] = [];
    if (capabilities.tools) {
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, { timeout: CONNECT_TIMEOUT_MS, signal: options.signal });
        for (const { name, description = '', inputSchema, annotations } of page.tools) {
          const shown = { name, description: description.slice(0, 2000), inputSchema: inputSchema as Record<string, unknown> };
          tools.push({ ...shown, claimsReadOnly: annotations?.readOnlyHint === true, version: toolVersion(shown) });
        }
        cursor = page.nextCursor;
      } while (cursor && tools.length < MAX_TOOLS);
    }
    const resources = capabilities.resources
      ? (await client.listResources({}, { timeout: CONNECT_TIMEOUT_MS, signal: options.signal })).resources
          .slice(0, 100)
          .map(({ uri, name, description = '' }) => ({ uri, name, description: description.slice(0, 300) }))
      : [];
    if (resources.length > 0) {
      const list = resources.slice(0, 20).map(({ uri, name }) => `${uri} (${name})`).join(', ');
      const shown = { name: MCP_READ_RESOURCE, description: `Read a resource of this server. Resources: ${list}`, inputSchema: readResourceSchema };
      tools.push({ ...shown, claimsReadOnly: true, version: toolVersion(shown) });
    }
    return { server: { name: info?.name ?? 'unknown', version: info?.version ?? '' }, tools: tools.slice(0, MAX_TOOLS), resources };
  });
}

/** Model providers accept letters, numbers, _ and - in tool names, up to 64 characters. */
export function mcpToolName(slug: string, name: string): string {
  const full = `mcp_${slug}_${name.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const changed = !full.endsWith(`_${name}`) && name !== MCP_READ_RESOURCE;
  if (full.length <= 64 && !changed) return full;
  return `${full.slice(0, 55)}_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

/** Checks values against a JSON schema that came from outside. */
export function jsonSchemaValidator(schema: Record<string, unknown>): z.ZodTypeAny {
  const validate = new AjvJsonSchemaValidator().getValidator(schema);
  return z.unknown().superRefine((value, context) => {
    const result = validate(value);
    if (!result.valid) context.addIssue({ code: 'custom', message: result.errorMessage });
  });
}

export async function callMcpTool(
  target: McpTarget,
  options: McpOptions,
  name: string,
  input: Record<string, unknown>,
): Promise<{ text: string; structured?: unknown }> {
  const request = { timeout: CALL_TIMEOUT_MS, signal: options.signal };
  const result = await withMcp(target, options, async (client) => {
    if (name === MCP_READ_RESOURCE) {
      const { contents } = await client.readResource({ uri: String(input.uri) }, request);
      return { content: contents.map((item) => ('text' in item ? { type: 'text', text: item.text } : { type: 'binary data' })) };
    }
    return client.callTool({ name, arguments: input }, undefined, request);
  });
  const content = (Array.isArray(result.content) ? result.content : []) as Array<Record<string, unknown>>;
  const text = content
    .map((item) => {
      if (typeof item.text === 'string') return item.text;
      const resource = item.resource as { text?: unknown } | undefined;
      if (typeof resource?.text === 'string') return resource.text;
      if (typeof item.uri === 'string') return item.uri;
      return `[${String(item.type)} not shown]`;
    })
    .join('\n')
    .slice(0, MAX_TEXT_CHARS);
  if ('isError' in result && result.isError) throw new ToolError('MCP_TOOL_ERROR', text || 'The tool reported an error without details.');
  const structured = 'structuredContent' in result ? result.structuredContent : undefined;
  return { text, ...(structured ? { structured } : {}) };
}

/** Turns a stored MCP tool into one the tool gateway can run. The access comes from the admin, not from the server. */
export function toMcpTool(
  server: { name: string },
  tool: {
    name: string;
    toolName: string;
    description: string;
    inputSchema: unknown;
    version: string;
    readOnly: boolean;
  },
  target: () => Promise<McpTarget>,
  onSuccess: () => Promise<void> = async () => undefined,
): OrchestTool {
  const inputSchema = tool.inputSchema as Record<string, unknown>;
  return {
    name: tool.toolName,
    version: tool.version,
    owner: server.name,
    access: tool.readOnly ? 'read' : 'write',
    timeoutMs: CALL_TIMEOUT_MS + CONNECT_TIMEOUT_MS,
    maxPerHour: 120,
    description: tool.description || tool.name,
    inputSchema,
    inputValidator: jsonSchemaValidator(inputSchema),
    outputValidator: z.object({ text: z.string(), structured: z.unknown().optional() }),
    permissions: ['mcp'],
    requiresApproval: !tool.readOnly,
    enabled: true,
    requiredEnv: [],
    isConfigured: () => true,
    async execute(input, { env, signal }) {
      const output = await callMcpTool(await target(), { env, signal }, tool.name, input as Record<string, unknown>);
      await onSuccess();
      return { output, summary: `${server.name} answered "${tool.name}".` };
    },
  };
}
