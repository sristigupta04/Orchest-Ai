import { Prisma, type PrismaClient } from '@prisma/client';
import {
  effectiveToolRules,
  redactSecrets,
  redactValue,
  roleHasPermission,
  ToolError,
  type EffectiveToolRules,
  type GitHubToolAccess,
  type LogLevel,
  type OrchestTool,
  type ToolExecutionContext,
  type ToolRegistry,
  type WebAccess,
  type WorkspaceData,
} from '@orchestai/shared';
import { decryptSecret, integrationTools, searchKnowledge, type IntegrationContext } from '@orchestai/shared/node';
import { credentialsUserId, type RunWithTaskAndAgent } from './gateway.js';

const RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_OUTPUT_CHARS = 1_000_000;
const MAX_FILE_BYTES = 5_000_000;

/** The agent is told about these problems and can adjust. All other refusals end the run. */
const AGENT_CAN_ADJUST = new Set([
  'TOOL_INVALID_INPUT',
  'TOOL_RATE_LIMITED',
  'HTTP_FAILED',
  'PAGE_UNREADABLE',
  'PAGE_NOT_ALLOWED',
  'PAGE_NOT_SENT',
  'MCP_TOOL_ERROR',
]);
/** A tool that failed with one of these did not start to change anything. */
const NOTHING_CHANGED = new Set(['TOOL_RATE_LIMITED', 'TOOL_INVALID_INPUT', 'TOOL_NOT_CONFIGURED', 'PAGE_NOT_ALLOWED', 'PAGE_NOT_SENT']);
export const agentCanAdjust = (code: string | null | undefined): boolean => AGENT_CAN_ADJUST.has(code ?? '');

export interface AllowedCall {
  tool: OrchestTool;
  rules: EffectiveToolRules;
  /** The checked input. Exactly this is approved and executed. */
  input: Prisma.InputJsonValue;
}

export interface ToolCallResult {
  status: 'succeeded' | 'failed';
  error?: string;
  code?: string;
  retryable?: boolean;
}

interface ToolGatewayDeps {
  prisma: PrismaClient;
  registry: ToolRegistry;
  /** Connections to plugins and MCP servers. */
  integrations: IntegrationContext;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  log: (runId: string, level: LogLevel, message: string, data?: unknown) => Promise<void>;
}

/** Turns a value into plain JSON that PostgreSQL accepts (it cannot store null characters). */
function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value ?? null, (_key, item: unknown) => (typeof item === 'string' ? item.replaceAll('\0', '') : item)),
  ) as Prisma.InputJsonValue;
}

/**
 * Every tool call goes through this class. It reads the rules from the database for each call, so a change
 * applies to runs that are already in progress or waiting for approval.
 */
export class ToolGateway {
  constructor(private readonly deps: ToolGatewayDeps) {}

  /** Tools to offer to the model. */
  async offered(run: RunWithTaskAndAgent): Promise<OrchestTool[]> {
    const tools = await Promise.all(
      run.agent.tools.map(async (name) => {
        const tool = await this.find(run, name);
        return tool && (await this.rules(tool, run)).enabled ? tool : null;
      }),
    );
    return tools.filter((tool) => tool !== null);
  }

  /** Decides whether this call is allowed. Throws a ToolError with the reason when it is not. */
  async check(run: RunWithTaskAndAgent, toolName: string, rawInput: unknown, approvedVersion?: string | null): Promise<AllowedCall> {
    const { prisma } = this.deps;
    const userId = credentialsUserId(run);
    const [agent, member] = await Promise.all([
      prisma.agentProfile.findUnique({ where: { id: run.agentId }, select: { tools: true } }),
      prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: run.project.workspaceId, userId } },
        select: { role: true },
      }),
    ]);

    const tool = await this.find(run, toolName);
    // The engine writes the input of a tool step from the saved workflow. It names the only tool of that run.
    const allowed = run.kind === 'tool' ? [(run.input as { tool?: string }).tool] : (agent?.tools ?? []);
    if (!tool || !allowed.includes(toolName)) {
      throw new ToolError('TOOL_NOT_ALLOWED', `Tool "${toolName}" is not available to agent "${run.agent.name}".`);
    }
    const rules = await this.rules(tool, run);
    if (!rules.enabled) {
      throw new ToolError('TOOL_DISABLED', `Tool "${toolName}" is disabled in the tool registry.`);
    }
    if (!member || !roleHasPermission(member.role, 'tasks.create')) {
      throw new ToolError('TOOL_NOT_PERMITTED', 'The person who started this run may no longer run tools in this workspace.');
    }
    if (approvedVersion && approvedVersion !== tool.version) {
      throw new ToolError('TOOL_CHANGED', `Tool "${toolName}" changed after this action was approved. Start the task again.`);
    }

    const parsed = tool.inputValidator.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
      throw new ToolError('TOOL_INVALID_INPUT', `Invalid input for ${toolName}: ${details}`);
    }
    tool.authorize?.(parsed.data, await this.webAccess(run));
    if ((await this.callsInLastHour(prisma, toolName, run.project.workspaceId)) >= rules.maxPerHour) {
      throw this.rateLimited(toolName, rules.maxPerHour);
    }
    return { tool, rules, input: toJson(parsed.data) };
  }

  /** Runs an allowed call and stores its result. The execution record must exist already. */
  async execute(
    run: RunWithTaskAndAgent,
    executionId: string,
    { tool, rules, input }: AllowedCall,
    options: { github?: GitHubToolAccess; approvedBy?: string | null } = {},
  ): Promise<ToolCallResult> {
    const { prisma, env, fetchImpl, log } = this.deps;
    const startedAt = new Date();
    try {
      await this.claim(run, executionId, tool, rules.maxPerHour, startedAt);
      await log(run.id, 'info', `Executing tool "${tool.name}".`, { executionId, toolName: tool.name, input });

      const context: ToolExecutionContext = {
        env,
        fetchImpl,
        ...(options.github ? { github: options.github } : {}),
        workspace: this.workspaceData(run),
        ...(tool.authorize ? { web: await this.webAccess(run), saveFile: (file) => this.saveFile(run, file) } : {}),
      };
      const result = await this.withTimeout(tool, (signal) => tool.execute(input, { ...context, signal }));
      const checked = tool.outputValidator.safeParse(result.output);
      if (!checked.success) {
        const fields = checked.error.issues.map((issue) => issue.path.join('.') || 'result').join(', ');
        throw new ToolError('TOOL_INVALID_OUTPUT', `${tool.name} returned a result in an unexpected form (${fields}).`);
      }
      const output = toJson(redactValue(checked.data, env));
      if (JSON.stringify(output).length > MAX_OUTPUT_CHARS) {
        throw new ToolError('TOOL_OUTPUT_TOO_LARGE', `${tool.name} returned more data than allowed.`);
      }

      const finishedAt = new Date();
      await prisma.toolExecution.update({
        where: { id: executionId },
        data: { status: 'succeeded', output, error: null, errorCode: null, finishedAt },
      });
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      await log(run.id, 'info', result.summary, { executionId, toolName: tool.name, durationMs });
      await this.audit(run, tool.name, 'succeeded', { executionId, durationMs, approvedBy: options.approvedBy });
      return { status: 'succeeded' };
    } catch (error) {
      const finishedAt = new Date();
      const code = error instanceof ToolError ? error.code : 'TOOL_ERROR';
      let message = error instanceof Error ? error.message : String(error);
      if (tool.access === 'write' && !NOTHING_CHANGED.has(code)) {
        message += ' The change may or may not have happened. Check it before you try again.';
      }
      const errorText = redactSecrets(`${code}: ${message}`, env);
      await prisma.toolExecution.update({
        where: { id: executionId },
        data: { status: 'failed', error: errorText, errorCode: code, finishedAt },
      });
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      await log(run.id, 'error', `Tool "${tool.name}" failed: ${redactSecrets(message, env)}`, {
        executionId,
        toolName: tool.name,
        code,
        durationMs,
      });
      await this.audit(run, tool.name, 'failed', { executionId, durationMs, code, approvedBy: options.approvedBy });
      return {
        status: 'failed',
        code,
        error: `Tool "${tool.name}" failed. ${errorText}`,
        // Repeating a write could do the same thing twice.
        retryable: tool.access === 'read' && error instanceof ToolError && error.retryable,
      };
    }
  }

  /** One audit event per call. Inputs and results stay on the run. */
  async audit(
    run: RunWithTaskAndAgent,
    toolName: string,
    outcome: 'succeeded' | 'failed' | 'refused',
    data: { executionId?: string; durationMs?: number; code?: string; approvedBy?: string | null },
  ): Promise<void> {
    const actorUserId = credentialsUserId(run);
    const user = await this.deps.prisma.user.findUnique({ where: { id: actorUserId }, select: { email: true } });
    const tool = await this.find(run, toolName);
    await this.deps.prisma.auditEvent.create({
      data: {
        workspaceId: run.project.workspaceId,
        actorUserId,
        actorEmail: user?.email ?? 'deleted user',
        action: `tool_call.${outcome}`,
        targetType: 'tool',
        targetId: toolName,
        data: toJson({ runId: run.id, agent: run.agent.name, version: tool?.version, access: tool?.access, ...data }),
      },
    });
  }

  /** Built-in tools first, then the connections of the workspace and of the person who started the run. */
  private async find(run: RunWithTaskAndAgent, name: string): Promise<OrchestTool | undefined> {
    const builtIn = this.deps.registry.get(name);
    if (builtIn) return builtIn;
    const [extra] = await integrationTools(this.deps.integrations, run.project.workspaceId, credentialsUserId(run), name);
    return extra?.tool;
  }

  /** Site rules of the workspace, and the texts in which the agent may have found an address. */
  private async webAccess(run: RunWithTaskAndAgent): Promise<WebAccess> {
    const [workspace, calls] = await Promise.all([
      this.deps.prisma.workspace.findUniqueOrThrow({
        where: { id: run.project.workspaceId },
        select: { webAllowedDomains: true, webBlockedDomains: true },
      }),
      this.deps.prisma.toolExecution.findMany({ where: { runId: run.id, status: 'succeeded' }, select: { output: true } }),
    ]);
    const { title, description, input } = run.task;
    return {
      allowedDomains: workspace.webAllowedDomains,
      blockedDomains: workspace.webBlockedDomains,
      trustedText: [title, description, JSON.stringify(input), run.agent.systemPrompt].join('\n'),
      // The input of a team step holds the results of other agents.
      seenText: [run.input, ...calls.map(({ output }) => output)].map((value) => JSON.stringify(value)).join('\n'),
    };
  }

  /** Everything here is limited to the workspace and project of the run. */
  private workspaceData(run: RunWithTaskAndAgent): WorkspaceData {
    const { prisma, integrations } = this.deps;
    const { workspaceId } = run.project;
    const userId = credentialsUserId(run);
    return {
      searchKnowledge: (input) =>
        searchKnowledge(integrations, { workspaceId, userId, projectId: run.projectId, runId: run.id, agentId: run.agentId }, { ...input, projectId: run.projectId }),
      proposeMemory: async ({ content, about }) => {
        const scope = about === 'person' ? { scope: 'user', userId } : { scope: 'project', projectId: run.projectId };
        const same = { workspaceId, ...scope, content: { equals: content, mode: 'insensitive' as const } };
        if (await prisma.memory.findFirst({ where: same, select: { id: true } })) return 'known';
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
        await prisma.memory.create({
          data: { workspaceId, ...scope, content, status: 'proposed', sourceRunId: run.id, createdByEmail: user?.email ?? 'deleted user' },
        });
        return 'proposed';
      },
      apiKey: async (name) => {
        const key = await prisma.apiKey.findUnique({ where: { workspaceId_name: { workspaceId, name } } });
        if (!key || !integrations.key) return null;
        return { host: key.host, header: key.header, value: decryptSecret(key.valueCiphertext, integrations.key) };
      },
      searchResults: async (query) => {
        const rows = await prisma.$queryRaw<Array<{ runId: string; title: string; finishedAt: Date; text: string }>>`
          SELECT r."id" AS "runId", t."title", r."finishedAt", left(r."output"->>'content', 2000) AS "text"
          FROM "AgentRun" r JOIN "Task" t ON t."id" = r."taskId",
               LATERAL to_tsvector('english', t."title" || ' ' || coalesce(r."output"->>'content', '')) AS document,
               LATERAL (SELECT replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery AS q) AS search
          WHERE r."projectId" = ${run.projectId} AND r."status" = 'completed' AND r."parentRunId" IS NULL AND t."conversationId" IS NULL AND r."id" <> ${run.id}
            AND r."output"->>'content' IS NOT NULL AND document @@ search.q
          ORDER BY ts_rank_cd(document, search.q) DESC, r."finishedAt" DESC LIMIT 5`;
        return rows.map((row) => ({ ...row, finishedAt: row.finishedAt.toISOString() }));
      },
    };
  }

  private async saveFile(run: RunWithTaskAndAgent, file: { name: string; mimeType: string; data: Buffer }): Promise<string> {
    if (file.data.length > MAX_FILE_BYTES) throw new ToolError('TOOL_OUTPUT_TOO_LARGE', 'The file is too large to keep.');
    const { id } = await this.deps.prisma.runFile.create({
      data: { runId: run.id, name: file.name.slice(0, 200), mimeType: file.mimeType, size: file.data.length, data: new Uint8Array(file.data) },
      select: { id: true },
    });
    return id;
  }

  private async rules(tool: OrchestTool, run: RunWithTaskAndAgent): Promise<EffectiveToolRules> {
    const [platform, workspace] = await Promise.all([
      this.deps.prisma.toolDefinition.findUnique({ where: { name: tool.name } }),
      this.deps.prisma.workspaceToolPolicy.findUnique({
        where: { workspaceId_toolName: { workspaceId: run.project.workspaceId, toolName: tool.name } },
      }),
    ]);
    return effectiveToolRules(tool, platform, workspace);
  }

  /** Counts and starts the call in one step, so that parallel workers cannot pass the limit together. */
  private async claim(run: RunWithTaskAndAgent, executionId: string, tool: OrchestTool, limit: number, startedAt: Date) {
    const { workspaceId } = run.project;
    await this.deps.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tool:${workspaceId}:${tool.name}`}))`;
      if ((await this.callsInLastHour(tx, tool.name, workspaceId)) >= limit) throw this.rateLimited(tool.name, limit);
      await tx.toolExecution.update({ where: { id: executionId }, data: { status: 'running', startedAt } });
    });
  }

  private callsInLastHour(db: Prisma.TransactionClient, toolName: string, workspaceId: string): Promise<number> {
    return db.toolExecution.count({
      where: { toolName, startedAt: { gt: new Date(Date.now() - RATE_WINDOW_MS) }, run: { project: { workspaceId } } },
    });
  }

  private rateLimited(toolName: string, limit: number): ToolError {
    return new ToolError(
      'TOOL_RATE_LIMITED',
      `This workspace used all ${limit} calls per hour for "${toolName}". Do not call it again in this run. Say in your answer what you could not check.`,
    );
  }

  private async withTimeout<T>(tool: OrchestTool, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ToolError('TOOL_TIMEOUT', `${tool.name} took longer than ${tool.timeoutMs / 1000} seconds.`, { retryable: true }));
        controller.abort();
      }, tool.timeoutMs);
    });
    try {
      return await Promise.race([work(controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
