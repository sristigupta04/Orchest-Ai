import { createHash, randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { McpServer, PluginInstallation, PrismaClient } from '@prisma/client';
import { decryptSecret, encryptSecret } from './crypto.js';
import { createMcpFetch, discoverMcp, mcpToolName, toMcpTool, type McpTarget } from './mcp.js';
import { callJson, findPlugin, toPluginTool, type PluginConfig, type PluginManifest } from './plugins/index.js';
import { createSafeFetch } from './ssrf.js';
import { ToolError, type OrchestTool, type ToolEnv } from './tools/types.js';

/**
 * Stored connections to MCP servers and plugins. Used by the API (to connect and check them) and by the
 * worker (to run their tools). Node only.
 */
export interface IntegrationContext {
  prisma: PrismaClient;
  env: ToolEnv;
  /** Null when CONNECTION_ENCRYPTION_KEY is missing. Connections with secrets then cannot be used. */
  key: Buffer | null;
  /** Replaces the network in tests. */
  fetchImpl?: typeof fetch;
}

export interface McpSecret {
  headers?: Record<string, string>;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

const SIGN_IN_MINUTES = 15;

function requireKey(context: IntegrationContext): Buffer {
  if (!context.key) throw new ToolError('INTEGRATION_KEY_MISSING', 'CONNECTION_ENCRYPTION_KEY is not set on this server.');
  return context.key;
}

export function sealJson(context: IntegrationContext, value: object): string {
  return encryptSecret(JSON.stringify(value), requireKey(context));
}

function openJson<T>(context: IntegrationContext, payload: string | null): T {
  if (!payload) return {} as T;
  try {
    return JSON.parse(decryptSecret(payload, requireKey(context))) as T;
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError('INTEGRATION_SECRET_UNREADABLE', 'The saved sign-in cannot be read. Connect it again.');
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

/* ---------- Sign-in at another service ---------- */

interface SignInRequest {
  userId: string;
  workspaceId: string;
  kind: 'mcp' | 'plugin';
  targetId: string;
}

/** Only a hash of the state is stored, and only the same person can finish the sign-in. */
async function startSignIn(context: IntegrationContext, request: SignInRequest, state: string, verifier: string): Promise<void> {
  await context.prisma.integrationSignIn.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await context.prisma.integrationSignIn.create({
    data: {
      ...request,
      stateHash: hash(state),
      verifierCiphertext: encryptSecret(verifier, requireKey(context)),
      expiresAt: new Date(Date.now() + SIGN_IN_MINUTES * 60000),
    },
  });
}

export async function takeSignIn(context: IntegrationContext, userId: string, state: string) {
  const row = await context.prisma.integrationSignIn.findFirst({
    where: { stateHash: hash(state), userId, expiresAt: { gt: new Date() } },
  });
  if (!row) return null;
  // Whoever deletes the row owns the sign-in, so a state works once.
  const { count } = await context.prisma.integrationSignIn.deleteMany({ where: { id: row.id } });
  return count === 1 ? { ...row, verifier: decryptSecret(row.verifierCiphertext, requireKey(context)) } : null;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/* ---------- MCP servers ---------- */

interface McpSignIn {
  userId: string;
  redirectUrl: string;
  /** Filled when the server wants the person to sign in. */
  authorizationUrl?: string;
  /** Set when the person comes back. */
  verifier?: string;
}

/** Connects the SDK's OAuth flow to the database. Without a sign-in it can only use and renew saved tokens. */
function mcpOAuth(context: IntegrationContext, server: McpServer, signIn?: McpSignIn): OAuthClientProvider {
  const { prisma } = context;
  const state = randomBytes(24).toString('base64url');
  const secret = async () =>
    openJson<McpSecret>(
      context,
      (await prisma.mcpServer.findUniqueOrThrow({ where: { id: server.id }, select: { secretCiphertext: true } })).secretCiphertext,
    );
  const save = async (changes: Partial<McpSecret>, data: object = {}) => {
    const secretCiphertext = sealJson(context, { ...(await secret()), ...changes });
    await prisma.mcpServer.update({ where: { id: server.id }, data: { secretCiphertext, ...data } });
  };
  let verifier = signIn?.verifier ?? '';
  return {
    redirectUrl: signIn?.redirectUrl ?? 'http://127.0.0.1/unused',
    clientMetadata: {
      client_name: 'OrchestAI',
      redirect_uris: [signIn?.redirectUrl ?? 'http://127.0.0.1/unused'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => state,
    clientInformation: async () => (await secret()).client,
    saveClientInformation: (client) => save({ client }),
    tokens: async () => (await secret()).tokens,
    saveTokens: (tokens) => save({ tokens }, { authenticatedAt: new Date() }),
    saveCodeVerifier: (value) => void (verifier = value),
    codeVerifier: () => verifier,
    redirectToAuthorization: async (url) => {
      if (!signIn) return;
      await startSignIn(context, { userId: signIn.userId, workspaceId: server.workspaceId, kind: 'mcp', targetId: server.id }, state, verifier);
      signIn.authorizationUrl = url.toString();
    },
    invalidateCredentials: async (scope) => {
      if (scope === 'all' || scope === 'client') await save({ client: undefined, tokens: undefined }, { authenticatedAt: null });
      else if (scope === 'tokens') await save({ tokens: undefined }, { authenticatedAt: null });
    },
  };
}

function mcpTarget(context: IntegrationContext, server: McpServer, signIn?: McpSignIn): McpTarget {
  return {
    transport: server.transport === 'local' ? 'local' : 'http',
    url: server.url,
    localKey: server.localKey,
    headers: server.auth === 'header' ? openJson<McpSecret>(context, server.secretCiphertext).headers : {},
    ...(server.auth === 'oauth' ? { authProvider: mcpOAuth(context, server, signIn) } : {}),
  };
}

/**
 * Connects to the server, and saves its tools and what really happened. Returns an address when the person
 * has to sign in first.
 */
export async function refreshMcpServer(
  context: IntegrationContext,
  serverId: string,
  signIn?: McpSignIn,
): Promise<{ authorizationUrl?: string }> {
  const { prisma, env } = context;
  const server = await prisma.mcpServer.findUniqueOrThrow({ where: { id: serverId } });
  const now = new Date();
  try {
    const found = await discoverMcp(mcpTarget(context, server, signIn), { env });
    const existing = new Map((await prisma.mcpTool.findMany({ where: { serverId } })).map((tool) => [tool.name, tool]));
    await prisma.$transaction([
      prisma.mcpTool.updateMany({ where: { serverId, name: { notIn: found.tools.map(({ name }) => name) } }, data: { available: false, readOnly: false } }),
      ...found.tools.map(({ inputSchema, ...tool }) => {
        const data = { ...tool, inputSchema: inputSchema as object, toolName: mcpToolName(server.slug, tool.name), available: true };
        const previous = existing.get(tool.name);
        return prisma.mcpTool.upsert({
          where: { serverId_name: { serverId, name: tool.name } },
          create: { ...data, serverId },
          // A server could describe a tool as harmless, wait for trust, and then change it.
          update: { ...data, ...(previous?.version === tool.version ? {} : { readOnly: false }) },
        });
      }),
      prisma.mcpServer.update({
        where: { id: serverId },
        data: {
          connectedAt: now,
          lastCheckedAt: now,
          lastError: null,
          ...(server.auth === 'header' ? { authenticatedAt: now } : {}),
          serverVersion: `${found.server.name} ${found.server.version}`.trim().slice(0, 200),
          resources: found.resources,
        },
      }),
    ]);
  } catch (error) {
    const url = signIn?.authorizationUrl;
    await prisma.mcpServer.update({
      where: { id: serverId },
      data: { connectedAt: null, lastCheckedAt: now, lastError: url ? 'Waiting for the sign-in.' : errorText(error) },
    });
    if (url) return { authorizationUrl: url };
  }
  return {};
}

export async function finishMcpSignIn(context: IntegrationContext, serverId: string, signIn: McpSignIn, code: string): Promise<void> {
  const server = await context.prisma.mcpServer.findUniqueOrThrow({ where: { id: serverId } });
  try {
    await auth(mcpOAuth(context, server, signIn), {
      serverUrl: server.url ?? '',
      authorizationCode: code,
      fetchFn: createMcpFetch(context.env),
    });
  } catch (error) {
    throw new ToolError('MCP_SIGN_IN_FAILED', `The server did not accept the sign-in: ${errorText(error)}`, { cause: error });
  }
  await refreshMcpServer(context, serverId);
}

/* ---------- Plugins ---------- */

const pluginFetch = (context: IntegrationContext) => context.fetchImpl ?? (createSafeFetch({ maxBytes: 5_000_000 }) as unknown as typeof fetch);

/** Calls the real service with these settings. The account name that comes back is the proof. */
export function checkPluginConfig(context: IntegrationContext, plugin: PluginManifest, config: PluginConfig): Promise<string> {
  return plugin.check({ config, env: context.env, fetchImpl: pluginFetch(context), signal: AbortSignal.timeout(20000) });
}

export async function checkPlugin(context: IntegrationContext, installation: PluginInstallation): Promise<PluginInstallation> {
  const plugin = findPlugin(installation.pluginId);
  const result = { account: null as string | null, lastError: null as string | null };
  try {
    if (!plugin) throw new Error('This plugin is no longer part of OrchestAI.');
    result.account = await checkPluginConfig(context, plugin, openJson(context, installation.secretCiphertext));
  } catch (error) {
    result.lastError = errorText(error);
  }
  return context.prisma.pluginInstallation.update({
    where: { id: installation.id },
    data: { ...result, lastCheckedAt: new Date() },
  });
}

export async function pluginSignInUrl(
  context: IntegrationContext,
  plugin: PluginManifest,
  request: Omit<SignInRequest, 'kind' | 'targetId'>,
  redirectUrl: string,
): Promise<string> {
  const { oauth } = plugin;
  const clientId = oauth && context.env[oauth.clientIdEnv]?.trim();
  if (!oauth || !clientId || !context.env[oauth.clientSecretEnv]?.trim()) {
    throw new ToolError('PLUGIN_NOT_CONFIGURED', `The operator must set ${oauth?.clientIdEnv} and ${oauth?.clientSecretEnv} first.`);
  }
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  await startSignIn(context, { ...request, kind: 'plugin', targetId: plugin.id }, state, verifier);
  const url = new URL(oauth.authorizeUrl);
  url.search = new URLSearchParams({
    ...oauth.params,
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUrl,
    scope: oauth.scopes.join(' '),
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/** Exchanges the code for a refresh token. Short-lived tokens are not stored. */
export async function finishPluginSignIn(
  context: IntegrationContext,
  plugin: PluginManifest,
  code: string,
  verifier: string,
  redirectUrl: string,
): Promise<PluginConfig> {
  const { oauth } = plugin;
  if (!oauth) throw new ToolError('PLUGIN_NOT_CONFIGURED', `${plugin.name} does not use a sign-in.`);
  const tokens = await callJson<{ refresh_token?: string }>(
    { config: {}, env: context.env, fetchImpl: pluginFetch(context) },
    plugin.name,
    oauth.tokenUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirectUrl,
        client_id: context.env[oauth.clientIdEnv] ?? '',
        client_secret: context.env[oauth.clientSecretEnv] ?? '',
      }).toString(),
    },
  );
  if (!tokens.refresh_token) throw new ToolError('PLUGIN_AUTH_FAILED', `${plugin.name} did not return a lasting sign-in. Try again.`);
  return { refreshToken: tokens.refresh_token };
}

/**
 * Checks a few connections that nobody has looked at for an hour, so that the shown state stays true.
 * Failed ones are tried again. Servers that wait for a person or were disconnected by one are left alone.
 */
export async function checkIntegrations(context: IntegrationContext, maxAgeMs = 60 * 60 * 1000): Promise<number> {
  const { prisma } = context;
  const due = { enabled: true, lastCheckedAt: { lt: new Date(Date.now() - maxAgeMs) } };
  const [servers, plugins] = await Promise.all([
    prisma.mcpServer.findMany({
      where: {
        ...due,
        OR: [{ connectedAt: { not: null } }, { AND: [{ lastError: { not: null } }, { lastError: { not: 'Waiting for the sign-in.' } }] }],
      },
      orderBy: { lastCheckedAt: 'asc' },
      select: { id: true },
      take: 5,
    }),
    prisma.pluginInstallation.findMany({ where: due, orderBy: { lastCheckedAt: 'asc' }, take: 5 }),
  ]);
  await Promise.all([...servers.map(({ id }) => refreshMcpServer(context, id)), ...plugins.map((plugin) => checkPlugin(context, plugin))]);
  return servers.length + plugins.length;
}

/* ---------- Tools for the gateway ---------- */

export interface ToolSource {
  kind: 'plugin' | 'mcp';
  name: string;
  /** Only runs started by this person may use it. */
  personal: boolean;
}

/** All extra tools one person can use in one workspace right now. */
export async function integrationTools(
  context: IntegrationContext,
  workspaceId: string,
  userId: string,
  only?: string,
): Promise<Array<{ tool: OrchestTool; source: ToolSource }>> {
  const { prisma } = context;
  const [installations, mcpTools] = await Promise.all([
    prisma.pluginInstallation.findMany({ where: { workspaceId, enabled: true, account: { not: null } } }),
    prisma.mcpTool.findMany({
      where: {
        ...(only ? { toolName: only } : {}),
        available: true,
        server: { workspaceId, enabled: true, connectedAt: { not: null }, OR: [{ userId: null }, { userId }] },
      },
      include: { server: true },
      orderBy: { toolName: 'asc' },
    }),
  ]);
  const result: Array<{ tool: OrchestTool; source: ToolSource }> = [];
  for (const installation of installations) {
    const plugin = findPlugin(installation.pluginId);
    // A new plugin version can ask for more, so an admin has to accept it first.
    if (!plugin || plugin.version !== installation.version) continue;
    for (const tool of plugin.tools.filter(({ name }) => !only || name === only)) {
      const bound = toPluginTool(plugin, tool, {}, pluginFetch(context));
      result.push({
        source: { kind: 'plugin', name: plugin.name, personal: false },
        tool: {
          ...bound,
          // Secrets are opened when the tool runs, not when it is listed.
          execute: (input, call) =>
            toPluginTool(plugin, tool, openJson(context, installation.secretCiphertext), pluginFetch(context)).execute(input, call),
        },
      });
    }
  }
  for (const { server, ...tool } of mcpTools) {
    result.push({
      source: { kind: 'mcp', name: server.name, personal: server.userId !== null },
      tool: toMcpTool(
        server,
        tool,
        async () => mcpTarget(context, server),
        async () => void (await prisma.mcpServer.update({ where: { id: server.id }, data: { testedAt: new Date() } })),
      ),
    });
  }
  return result;
}
