import type { FastifyInstance } from 'fastify';
import { Prisma, type McpServer, type McpTool, type PluginInstallation } from '@prisma/client';
import { z } from 'zod';
import {
  createMcpServerSchema,
  finishSignInSchema,
  idParamSchema,
  installPluginSchema,
  tryToolSchema,
  updateMcpServerSchema,
  updateMcpToolSchema,
  updatePluginSchema,
  effectiveToolRules,
  redactValue,
  roleHasPermission,
  ToolError,
  type McpAuthInput,
} from '@orchestai/shared';
import {
  checkPlugin,
  checkPluginConfig,
  findPlugin,
  finishMcpSignIn,
  finishPluginSignIn,
  integrationTools,
  localMcpServers,
  PLUGINS,
  pluginSignInUrl,
  refreshMcpServer,
  sealJson,
  takeSignIn,
  type PluginManifest,
} from '@orchestai/shared/node';
import type { SessionUser } from '../auth/token.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit, requireWorkspace } from '../services/access.js';

const mcpToolParams = idParamSchema.extend({ toolId: z.string().min(1).max(64) });
const pluginParams = z.object({ pluginId: z.string().min(1).max(40) });

export async function integrationRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };
  const context = app.integrations;
  const redirectUrl = `${app.config.webUrl}/integrations/callback`;

  /* ---------- MCP servers ---------- */

  function shapeServer(server: McpServer & { tools: McpTool[] }) {
    const { secretCiphertext, tools, ...rest } = server;
    return {
      ...rest,
      hasSecret: secretCiphertext !== null,
      tools: tools.map(({ id, name, toolName, description, inputSchema, version, claimsReadOnly, readOnly, available }) => ({
        id, name, toolName, description, inputSchema, version, claimsReadOnly, readOnly, available,
      })),
    };
  }

  /** Personal connections are visible to their owner only, also not to admins. */
  async function findServer(user: SessionUser, id: string, forWrite = false) {
    const server = await app.prisma.mcpServer.findUnique({ where: { id }, include: { tools: { orderBy: { name: 'asc' } } } });
    if (!server || (server.userId && server.userId !== user.id)) throw notFound('MCP server');
    const permission = !forWrite ? 'workspace.read' : server.userId ? 'agents.write' : 'tools.manage';
    const workspace = await requireWorkspace(app, user.id, server.workspaceId, permission, 'MCP server');
    return { server, workspace };
  }
  const reloadServer = async (user: SessionUser, id: string) => ({ server: shapeServer((await findServer(user, id)).server) });

  function secretFor(input: McpAuthInput) {
    if (input.type === 'bearer') return { auth: 'header', secretCiphertext: sealJson(context, { headers: { authorization: `Bearer ${input.token}` } }) };
    if (input.type === 'header') return { auth: 'header', secretCiphertext: sealJson(context, { headers: { [input.name.toLowerCase()]: input.value } }) };
    return { auth: input.type, secretCiphertext: null };
  }

  const audit = (user: SessionUser, workspaceId: string, action: string, targetType: string, targetId: string, data: Prisma.InputJsonObject = {}) =>
    recordAudit(app.prisma, user, { workspaceId, action, targetType, targetId, data });

  app.get('/mcp/servers', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const servers = await app.prisma.mcpServer.findMany({
      where: { workspaceId: workspace.id, OR: [{ userId: null }, { userId: request.user!.id }] },
      include: { tools: { orderBy: { name: 'asc' } } },
      orderBy: { name: 'asc' },
    });
    return { servers: servers.map(shapeServer), localServers: Object.keys(localMcpServers(context.env)), redirectUrl };
  });

  app.post('/mcp/servers', auth, async (request, reply) => {
    const body = parseInput(createMcpServerSchema, request.body);
    const user = request.user!;
    const personal = body.scope === 'personal';
    // Local servers run on this machine, so only people who manage tools may connect one.
    const workspace = await currentWorkspace(app, request, personal && body.transport === 'http' ? 'agents.write' : 'tools.manage');
    if (body.transport === 'local' && !(body.localKey! in localMcpServers(context.env))) {
      throw badRequest('MCP_LOCAL_NOT_ALLOWED', 'The operator has not allowed this local server.');
    }
    let id: string;
    try {
      const created = await app.prisma.mcpServer.create({
        data: {
          workspaceId: workspace.id,
          userId: personal ? user.id : null,
          name: body.name,
          slug: body.slug,
          transport: body.transport,
          url: body.transport === 'http' ? body.url : null,
          localKey: body.transport === 'local' ? body.localKey : null,
          createdById: user.id,
          ...secretFor(body.auth),
        },
      });
      id = created.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('MCP_SLUG_TAKEN', 'This short name is already used in this workspace.');
      }
      throw error;
    }
    await audit(user, workspace.id, 'mcp_server.added', 'mcp_server', id, { name: body.name, scope: body.scope, transport: body.transport, auth: body.auth.type });
    return reply.code(201).send(await reloadServer(user, id));
  });

  app.patch('/mcp/servers/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { auth: newAuth, ...body } = parseInput(updateMcpServerSchema, request.body);
    const user = request.user!;
    const { server } = await findServer(user, id, true);
    if (newAuth && newAuth.type !== 'none' && server.transport === 'local') {
      throw badRequest('MCP_LOCAL_AUTH', 'The operator configures the settings of local servers.');
    }
    await app.prisma.mcpServer.update({
      where: { id },
      // A new sign-in has proven nothing yet.
      data: { ...body, ...(newAuth ? { ...secretFor(newAuth), authenticatedAt: null, connectedAt: null, lastError: null } : {}) },
    });
    await audit(user, server.workspaceId, 'mcp_server.changed', 'mcp_server', id, { ...body, ...(newAuth ? { auth: newAuth.type } : {}) });
    return reloadServer(user, id);
  });

  app.delete('/mcp/servers/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const { server } = await findServer(user, id, true);
    await app.prisma.mcpServer.delete({ where: { id } });
    await audit(user, server.workspaceId, 'mcp_server.removed', 'mcp_server', id, { name: server.name });
    return { ok: true };
  });

  app.post('/mcp/servers/:id/connect', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const { server } = await findServer(user, id, true);
    const { authorizationUrl } = await refreshMcpServer(context, id, { userId: user.id, redirectUrl });
    await audit(user, server.workspaceId, 'mcp_server.connect', 'mcp_server', id);
    return { ...(await reloadServer(user, id)), authorizationUrl: authorizationUrl ?? null };
  });

  /** Forgets the sign-in. The configuration stays, and its tools stop working. */
  app.post('/mcp/servers/:id/disconnect', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const { server } = await findServer(user, id, true);
    await app.prisma.mcpServer.update({
      where: { id },
      data: { secretCiphertext: null, authenticatedAt: null, connectedAt: null, testedAt: null, lastError: null },
    });
    await audit(user, server.workspaceId, 'mcp_server.disconnected', 'mcp_server', id);
    return reloadServer(user, id);
  });

  /** Trusting a tool as read-only lets agents call it without approval, so it needs the right to manage tools. */
  app.patch('/mcp/servers/:id/tools/:toolId', auth, async (request) => {
    const { id, toolId } = parseInput(mcpToolParams, request.params);
    const { readOnly } = parseInput(updateMcpToolSchema, request.body);
    const user = request.user!;
    const { server } = await findServer(user, id, true);
    await requireWorkspace(app, user.id, server.workspaceId, 'tools.manage');
    const tool = server.tools.find((candidate) => candidate.id === toolId);
    if (!tool) throw notFound('Tool');
    await app.prisma.mcpTool.update({ where: { id: toolId }, data: { readOnly } });
    await audit(user, server.workspaceId, 'mcp_tool.trust_changed', 'tool', tool.toolName, { readOnly, version: tool.version });
    return reloadServer(user, id);
  });

  /* ---------- Trying a plugin or MCP tool by hand ---------- */

  app.post('/tools/:name/try', auth, async (request) => {
    const { name } = parseInput(z.object({ name: z.string().min(1).max(64) }), request.params);
    const { input } = parseInput(tryToolSchema, request.body);
    const user = request.user!;
    const workspace = await currentWorkspace(app, request, 'tasks.create');
    const [entry] = await integrationTools(context, workspace.id, user.id, name);
    if (!entry) throw notFound('Tool');
    const { tool } = entry;
    const policy = await app.prisma.workspaceToolPolicy.findUnique({
      where: { workspaceId_toolName: { workspaceId: workspace.id, toolName: name } },
    });
    const rules = effectiveToolRules(tool, null, policy);
    if (!rules.enabled) throw conflict('TOOL_DISABLED', 'This tool is blocked in this workspace.');
    // Pressing the button is the approval, so it needs the same right as approving.
    if (rules.requiresApproval && !roleHasPermission(workspace.role, 'approvals.decide')) {
      throw forbidden('This tool can change things. Ask someone who can approve actions to try it.');
    }
    const checked = tool.inputValidator.safeParse(input);
    if (!checked.success) throw badRequest('TOOL_INVALID_INPUT', checked.error.issues.map((issue) => issue.message).join('; '));
    const started = Date.now();
    const record = (outcome: 'succeeded' | 'failed', code?: string) =>
      audit(user, workspace.id, `tool_call.${outcome}`, 'tool', name, {
        agent: 'Tried by hand',
        version: tool.version,
        access: tool.access,
        durationMs: Date.now() - started,
        ...(code ? { code } : {}),
      });
    try {
      const result = await tool.execute(checked.data, { env: context.env, signal: AbortSignal.timeout(tool.timeoutMs) });
      await record('succeeded');
      return { output: redactValue(result.output, context.env), summary: result.summary };
    } catch (error) {
      await record('failed', error instanceof ToolError ? error.code : 'TOOL_ERROR');
      throw error;
    }
  });

  /* ---------- Plugins ---------- */

  const PLUGIN_RUNS = 10;

  async function shapePlugin(plugin: PluginManifest, workspaceId: string, installation?: PluginInstallation | null) {
    const { secretCiphertext, ...installed } = installation ?? { secretCiphertext: null };
    const missing = plugin.oauth ? [plugin.oauth.clientIdEnv, plugin.oauth.clientSecretEnv].filter((name) => !context.env[name]?.trim()) : [];
    const history = installation
      ? await app.prisma.toolExecution.findMany({
          where: { toolName: { in: plugin.tools.map(({ name }) => name) }, run: { project: { workspaceId } } },
          orderBy: { createdAt: 'desc' },
          take: PLUGIN_RUNS,
          select: { id: true, runId: true, toolName: true, status: true, errorCode: true, createdAt: true },
        })
      : [];
    return {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      category: plugin.category,
      website: plugin.website,
      setup: plugin.setup,
      fields: plugin.fields.map(({ key, label, hint, secret }) => ({ key, label, hint: hint ?? null, secret })),
      signIn: Boolean(plugin.oauth),
      redirectUrl: plugin.oauth ? redirectUrl : null,
      missingConfig: missing,
      tools: plugin.tools.map(({ name, access, description, permissions }) => ({ name, access, description, permissions })),
      installation: installation ? { ...installed, hasSecret: secretCiphertext !== null, needsUpdate: installation.version !== plugin.version } : null,
      history,
    };
  }

  function requirePlugin(id: string): PluginManifest {
    const plugin = findPlugin(id);
    if (!plugin) throw notFound('Plugin');
    return plugin;
  }
  const findInstallation = (workspaceId: string, pluginId: string) =>
    app.prisma.pluginInstallation.findUnique({ where: { workspaceId_pluginId: { workspaceId, pluginId } } });

  async function saveInstallation(user: SessionUser, workspaceId: string, plugin: PluginManifest, config: Record<string, string>) {
    // Checked against the real service before anything is stored as connected.
    const account = await checkPluginConfig(context, plugin, config);
    const data = {
      version: plugin.version,
      secretCiphertext: sealJson(context, config),
      account,
      lastCheckedAt: new Date(),
      lastError: null,
      installedByEmail: user.email,
    };
    const installation = await app.prisma.pluginInstallation.upsert({
      where: { workspaceId_pluginId: { workspaceId, pluginId: plugin.id } },
      create: { workspaceId, pluginId: plugin.id, ...data },
      update: data,
    });
    await audit(user, workspaceId, 'plugin.connected', 'plugin', plugin.id, { version: plugin.version, account });
    return shapePlugin(plugin, workspaceId, installation);
  }

  app.get('/plugins', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const installations = await app.prisma.pluginInstallation.findMany({ where: { workspaceId: workspace.id } });
    const byId = new Map(installations.map((installation) => [installation.pluginId, installation]));
    return { plugins: await Promise.all(PLUGINS.map((plugin) => shapePlugin(plugin, workspace.id, byId.get(plugin.id)))) };
  });

  app.put('/plugins/:pluginId', auth, async (request) => {
    const plugin = requirePlugin(parseInput(pluginParams, request.params).pluginId);
    const { config } = parseInput(installPluginSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    if (plugin.oauth) throw badRequest('PLUGIN_NEEDS_SIGN_IN', `${plugin.name} is connected by signing in.`);
    const checked = z
      .object(Object.fromEntries(plugin.fields.map(({ key, validator }) => [key, validator])))
      .strict()
      .safeParse(config);
    if (!checked.success) throw badRequest('PLUGIN_INVALID_CONFIG', checked.error.issues.map((issue) => issue.message).join('. '));
    return { plugin: await saveInstallation(request.user!, workspace.id, plugin, checked.data as Record<string, string>) };
  });

  app.post('/plugins/:pluginId/sign-in', auth, async (request) => {
    const plugin = requirePlugin(parseInput(pluginParams, request.params).pluginId);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const authorizationUrl = await pluginSignInUrl(context, plugin, { userId: request.user!.id, workspaceId: workspace.id }, redirectUrl);
    return { authorizationUrl };
  });

  app.patch('/plugins/:pluginId', auth, async (request) => {
    const plugin = requirePlugin(parseInput(pluginParams, request.params).pluginId);
    const { enabled, acceptVersion } = parseInput(updatePluginSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    if (!(await findInstallation(workspace.id, plugin.id))) throw notFound('Plugin installation');
    if (acceptVersion && acceptVersion !== plugin.version) {
      throw conflict('PLUGIN_VERSION_CHANGED', 'A newer version was released. Reload and read its permissions first.');
    }
    const installation = await app.prisma.pluginInstallation.update({
      where: { workspaceId_pluginId: { workspaceId: workspace.id, pluginId: plugin.id } },
      data: { enabled, ...(acceptVersion ? { version: acceptVersion } : {}) },
    });
    await audit(request.user!, workspace.id, 'plugin.changed', 'plugin', plugin.id, {
      ...(enabled === undefined ? {} : { enabled }),
      ...(acceptVersion ? { version: acceptVersion } : {}),
    });
    return { plugin: await shapePlugin(plugin, workspace.id, installation) };
  });

  app.post('/plugins/:pluginId/check', auth, async (request) => {
    const plugin = requirePlugin(parseInput(pluginParams, request.params).pluginId);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const installation = await findInstallation(workspace.id, plugin.id);
    if (!installation) throw notFound('Plugin installation');
    return { plugin: await shapePlugin(plugin, workspace.id, await checkPlugin(context, installation)) };
  });

  app.delete('/plugins/:pluginId', auth, async (request) => {
    const plugin = requirePlugin(parseInput(pluginParams, request.params).pluginId);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const { count } = await app.prisma.pluginInstallation.deleteMany({ where: { workspaceId: workspace.id, pluginId: plugin.id } });
    if (count === 0) throw notFound('Plugin installation');
    await audit(request.user!, workspace.id, 'plugin.removed', 'plugin', plugin.id);
    return { plugin: await shapePlugin(plugin, workspace.id) };
  });

  /* ---------- Coming back from a sign-in ---------- */

  app.post('/integrations/callback', auth, async (request) => {
    const { state, code } = parseInput(finishSignInSchema, request.body);
    const user = request.user!;
    const signIn = await takeSignIn(context, user.id, state);
    if (!signIn) throw badRequest('SIGN_IN_EXPIRED', 'This sign-in is too old, was already used, or belongs to another person. Start again.');
    const { workspaceId, verifier, targetId } = signIn;
    if (signIn.kind === 'mcp') {
      await findServer(user, targetId, true);
      await finishMcpSignIn(context, targetId, { userId: user.id, redirectUrl, verifier }, code);
      await audit(user, workspaceId, 'mcp_server.signed_in', 'mcp_server', targetId);
      const { server } = await reloadServer(user, targetId);
      return { kind: 'mcp', name: server.name, connected: server.connectedAt !== null, error: server.lastError, workspaceId };
    }
    await requireWorkspace(app, user.id, workspaceId, 'tools.manage');
    const plugin = requirePlugin(targetId);
    await saveInstallation(user, workspaceId, plugin, await finishPluginSignIn(context, plugin, code, verifier, redirectUrl));
    return { kind: 'plugin', name: plugin.name, connected: true, error: null, workspaceId };
  });
}
