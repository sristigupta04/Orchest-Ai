import type { Prisma, PrismaClient } from '@prisma/client';
import {
  createProvider,
  defaultToolRegistry,
  isTerminalRunStatus,
  ProviderError,
  redactSecrets,
  redactValue,
  ToolError,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type LlmToolCall,
  type Logger,
  type LogLevel,
  type OrchestTool,
  type ProviderName,
  type RunJobPayload,
  type RunStatus,
} from '@orchestai/shared';
import type { AgentProfile, AgentRun, Task, ToolExecution } from '@prisma/client';

export interface RunPlan {
  assistantContent: string;
  toolCalls: LlmToolCall[];
  provider: string;
  model: string;
}

export type JobOutcomeStatus =
  | 'completed'
  | 'awaiting_approval'
  | 'cancelled'
  | 'rejected'
  | 'failed'
  | 'skipped';

export interface JobOutcome {
  status: JobOutcomeStatus;
  reason?: string;
}

/** The job should be retried later (transient provider error). */
export class RetryableJobError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RetryableJobError';
  }
}

/** The job failed and must not be retried (goes to the dead-letter queue). */
export class NonRetryableJobError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NonRetryableJobError';
  }
}

interface EffectiveTool {
  tool: OrchestTool;
  enabled: boolean;
  requiresApproval: boolean;
}

type RunWithTaskAndAgent = AgentRun & { task: Task; agent: AgentProfile };
type ExecutionWithApproval = ToolExecution & {
  approval: { id: string; status: string } | null;
};

export interface EngineDeps {
  prisma: PrismaClient;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The orchestration engine. It is independent of RabbitMQ so it can be tested
 * directly and reused by the queue consumer.
 *
 * Safety invariants:
 * - A tool that requires approval is never executed before an approval record
 *   is in status "approved".
 * - A rejected approval never triggers tool execution; the run is finalized as
 *   rejected without publishing a new job.
 * - Cancellation is checked at safe checkpoints (before each tool call).
 */
export class OrchestrationEngine {
  private readonly prisma: PrismaClient;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl?: typeof fetch;
  private readonly logger?: Logger;
  currentRunId: string | null = null;

  constructor(deps: EngineDeps) {
    this.prisma = deps.prisma;
    this.env = deps.env ?? process.env;
    this.fetchImpl = deps.fetchImpl;
    this.logger = deps.logger;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  async processJob(job: RunJobPayload): Promise<JobOutcome> {
    const run = await this.prisma.agentRun.findUnique({
      where: { id: job.runId },
      include: { task: true, agent: true },
    });
    if (!run) {
      this.logger?.warn('Job ignored: run does not exist', { runId: job.runId });
      return { status: 'skipped', reason: 'run-not-found' };
    }
    if (isTerminalRunStatus(run.status as RunStatus)) {
      this.logger?.info('Job ignored: run is already finished', { runId: run.id, status: run.status });
      return { status: 'skipped', reason: 'run-already-finished' };
    }

    this.currentRunId = run.id;
    try {
      if (run.cancelRequested) {
        return await this.finalizeCancelled(run, 'Cancellation requested before processing started.');
      }
      return await this.runPlan(run, job);
    } finally {
      this.currentRunId = null;
    }
  }

  /** Marks a run as failed unless it is already in a terminal state. */
  async markRunFailed(runId: string, error: string): Promise<void> {
    try {
      const run = await this.prisma.agentRun.findUnique({
        where: { id: runId },
        select: { id: true, taskId: true, status: true },
      });
      if (!run) return;
      if (isTerminalRunStatus(run.status as RunStatus)) return;
      await this.failRun(run.id, run.taskId, error);
    } catch (dbError) {
      this.logger?.error('Could not mark run as failed', {
        runId,
        error: dbError instanceof Error ? dbError.message : String(dbError),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Main execution flow
  // ---------------------------------------------------------------------------

  private async runPlan(run: RunWithTaskAndAgent, job: RunJobPayload): Promise<JobOutcome> {
    const attempt = job.attempt ?? 0;
    const agent = run.agent;
    const log = this.logger?.child({ runId: run.id });

    const now = new Date();
    await this.prisma.agentRun.update({
      where: { id: run.id },
      data: {
        status: 'running',
        startedAt: run.startedAt ?? now,
        error: null,
        attempt,
      },
    });
    await this.prisma.task.update({ where: { id: run.taskId }, data: { status: 'running' } });
    await this.log(
      run.id,
      'info',
      `Worker picked up the ${job.kind} job (attempt ${attempt + 1}/${run.maxAttempts}).`,
      { kind: job.kind, reason: job.reason ?? null, attempt },
    );
    log?.info('Processing run', { kind: job.kind, attempt, attemptMax: run.maxAttempts });

    const providerName = this.toProviderName(agent.provider);
    if (!providerName) {
      await this.failRun(run.id, run.taskId, `Unknown provider "${agent.provider}" on agent profile.`);
      return { status: 'failed' };
    }
    const provider = this.createProvider(providerName);
    if (!provider.isConfigured()) {
      const summary = provider.configSummary();
      await this.failRun(
        run.id,
        run.taskId,
        `Provider "${providerName}" is not configured. Missing: ${summary.missing.join(', ') || 'credentials'}.`,
      );
      return { status: 'failed' };
    }

    const effectiveTools = await this.loadEffectiveTools(agent.tools);
    const toolSpecs = [...effectiveTools.values()]
      .filter((entry) => entry.enabled)
      .map((entry) => ({
        name: entry.tool.name,
        description: entry.tool.description,
        inputSchema: entry.tool.inputSchema,
      }));
    const userMessage = this.buildUserMessage(run);

    // Step 1: plan (first LLM call) unless a plan from a previous attempt exists.
    let plan = this.readPlan(run.plan);
    if (!plan) {
      let response: LlmResponse;
      try {
        response = await provider.complete({
          system: agent.systemPrompt,
          messages: [{ role: 'user', content: userMessage }],
          tools: toolSpecs,
          model: agent.model,
          temperature: agent.temperature,
          maxTokens: 1024,
        });
      } catch (error) {
        return await this.handleProviderError(run, attempt, error);
      }
      await this.log(
        run.id,
        'info',
        `Model "${response.model}" responded (${response.stopReason}). Tool calls requested: ${response.toolCalls.length}.`,
        {
          provider: response.provider,
          model: response.model,
          stopReason: response.stopReason,
          toolCalls: response.toolCalls.map((call) => call.name),
          usage: response.usage ?? null,
        },
      );

      if (response.toolCalls.length === 0) {
        await this.completeRun(run, {
          content: response.content,
          provider: response.provider,
          model: response.model,
          usage: response.usage ?? null,
        });
        return { status: 'completed' };
      }

      plan = {
        assistantContent: response.content,
        toolCalls: response.toolCalls,
        provider: response.provider,
        model: response.model,
      };
      await this.prisma.agentRun.update({
        where: { id: run.id },
        data: { plan: plan as unknown as Prisma.InputJsonValue },
      });
    }

    // Step 2: walk through the planned tool calls in order.
    for (const call of plan.toolCalls) {
      const fresh = await this.prisma.agentRun.findUnique({
        where: { id: run.id },
        select: { cancelRequested: true, status: true },
      });
      if (!fresh) return { status: 'skipped', reason: 'run-deleted' };
      if (isTerminalRunStatus(fresh.status as RunStatus)) {
        return { status: 'skipped', reason: 'run-already-finished' };
      }
      if (fresh.cancelRequested) {
        return await this.finalizeCancelled(run, 'Cancellation requested by the user.');
      }

      const existing = await this.prisma.toolExecution.findFirst({
        where: { runId: run.id, callId: call.id },
        include: { approval: true },
      });

      if (existing) {
        const outcome = await this.handleExistingExecution(run, call, existing, effectiveTools);
        if (outcome) return outcome;
        continue;
      }

      const effective = effectiveTools.get(call.name);
      if (!effective || !effective.enabled) {
        const reason = effective
          ? `Tool "${call.name}" is disabled in the tool registry.`
          : `Tool "${call.name}" is not available to agent "${agent.name}".`;
        await this.prisma.toolExecution.create({
          data: {
            runId: run.id,
            callId: call.id,
            toolName: call.name,
            input: (call.input ?? {}) as Prisma.InputJsonValue,
            status: 'failed',
            error: reason,
            startedAt: new Date(),
            finishedAt: new Date(),
          },
        });
        await this.log(run.id, 'warn', `Tool request blocked: ${reason}`, { toolName: call.name });
        await this.failRun(run.id, run.taskId, reason);
        return { status: 'failed' };
      }

      if (effective.requiresApproval) {
        await this.createApprovalRequest(run, call, effective.tool);
        return { status: 'awaiting_approval' };
      }

      // Tool does not require approval: execute immediately.
      const created = await this.prisma.toolExecution.create({
        data: {
          runId: run.id,
          callId: call.id,
          toolName: call.name,
          input: (call.input ?? {}) as Prisma.InputJsonValue,
          status: 'running',
          startedAt: new Date(),
        },
      });
      const result = await this.executeTool(run, call, created, effective.tool);
      if (result.status === 'failed') {
        const message = result.error ?? `Tool "${call.name}" failed.`;
        await this.failRun(run.id, run.taskId, message);
        return { status: 'failed' };
      }
    }

    // Step 3: all tool calls resolved — final LLM call with tool results.
    const finalExecutions = await this.prisma.toolExecution.findMany({
      where: { runId: run.id },
      include: { approval: true },
    });
    const byCallId = new Map<string, ExecutionWithApproval>();
    for (const execution of finalExecutions) {
      if (execution.callId) byCallId.set(execution.callId, execution);
    }
    const toolMessages: LlmMessage[] = plan.toolCalls.map((call) => {
      const execution = byCallId.get(call.id);
      let content: string;
      if (execution?.status === 'succeeded') {
        content = this.stringifyOutput(execution.output);
      } else {
        content = `Tool failed: ${execution?.error ?? 'unknown error'}`;
      }
      return { role: 'tool', toolCallId: call.id, name: call.name, content };
    });

    const messages: LlmMessage[] = [
      { role: 'user', content: userMessage },
      { role: 'assistant', content: plan.assistantContent, toolCalls: plan.toolCalls },
      ...toolMessages,
    ];

    let finalResponse: LlmResponse;
    try {
      finalResponse = await provider.complete({
        system: agent.systemPrompt,
        messages,
        tools: toolSpecs,
        model: agent.model,
        temperature: agent.temperature,
        maxTokens: 1024,
      });
    } catch (error) {
      return await this.handleProviderError(run, attempt, error);
    }

    await this.log(
      run.id,
      'info',
      `Model "${finalResponse.model}" produced the final response.`,
      {
        provider: finalResponse.provider,
        model: finalResponse.model,
        stopReason: finalResponse.stopReason,
        usage: finalResponse.usage ?? null,
      },
    );
    await this.completeRun(run, {
      content: finalResponse.content,
      provider: finalResponse.provider,
      model: finalResponse.model,
      usage: finalResponse.usage ?? null,
      toolCalls: plan.toolCalls.map((call) => ({ id: call.id, name: call.name, input: call.input })),
    });
    return { status: 'completed' };
  }

  /**
   * Handles a tool call that already has an execution record.
   * Returns an outcome when processing must stop, or null to continue with the next call.
   */
  private async handleExistingExecution(
    run: RunWithTaskAndAgent,
    call: LlmToolCall,
    execution: ExecutionWithApproval,
    effectiveTools: Map<string, EffectiveTool>,
  ): Promise<JobOutcome | null> {
    switch (execution.status) {
      case 'succeeded':
        return null;
      case 'failed': {
        const message = execution.error ?? `Tool "${call.name}" failed.`;
        await this.failRun(run.id, run.taskId, message);
        return { status: 'failed' };
      }
      case 'rejected':
        return await this.finalizeRejected(run, execution.toolName);
      case 'cancelled':
        return await this.finalizeCancelled(run, 'The approval for this tool action was cancelled.');
      case 'running': {
        // A previous worker stopped while the tool was running. Do not repeat side effects.
        const message = `Tool "${call.name}" was interrupted by a worker restart and was not repeated automatically.`;
        await this.prisma.toolExecution.update({
          where: { id: execution.id },
          data: { status: 'failed', error: message, finishedAt: new Date() },
        });
        await this.log(run.id, 'warn', message, { executionId: execution.id, toolName: call.name });
        await this.failRun(run.id, run.taskId, message);
        return { status: 'failed' };
      }
      case 'awaiting_approval': {
        const approval = execution.approval;
        if (!approval) {
          await this.failRun(run.id, run.taskId, 'Approval record is missing for a pending tool execution.');
          return { status: 'failed' };
        }
        if (approval.status === 'pending') {
          await this.markAwaitingApproval(run.id, run.taskId);
          return { status: 'awaiting_approval' };
        }
        if (approval.status === 'rejected') {
          return await this.finalizeRejected(run, execution.toolName);
        }
        if (approval.status === 'cancelled') {
          return await this.finalizeCancelled(run, 'The approval for this tool action was cancelled.');
        }
        // approval.status === 'approved' -> execute the real tool now.
        const tool = effectiveTools.get(call.name)?.tool ?? defaultToolRegistry.get(call.name);
        if (!tool) {
          await this.failRun(run.id, run.taskId, `Tool "${call.name}" is no longer registered.`);
          return { status: 'failed' };
        }
        const result = await this.executeTool(run, call, execution, tool);
        if (result.status === 'failed') {
          await this.failRun(run.id, run.taskId, result.error ?? `Tool "${call.name}" failed.`);
          return { status: 'failed' };
        }
        return null;
      }
      default: {
        await this.failRun(run.id, run.taskId, `Unknown tool execution status "${String(execution.status)}".`);
        return { status: 'failed' };
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Tool handling
  // ---------------------------------------------------------------------------

  private async loadEffectiveTools(toolNames: string[]): Promise<Map<string, EffectiveTool>> {
    const map = new Map<string, EffectiveTool>();
    if (toolNames.length === 0) return map;
    const definitions = await this.prisma.toolDefinition.findMany({ where: { name: { in: toolNames } } });
    const byName = new Map(definitions.map((definition) => [definition.name, definition]));
    for (const name of toolNames) {
      const tool = defaultToolRegistry.get(name);
      if (!tool) continue;
      const definition = byName.get(name);
      map.set(name, {
        tool,
        enabled: definition?.enabled ?? tool.enabled,
        requiresApproval: definition?.requiresApproval ?? tool.requiresApproval,
      });
    }
    return map;
  }

  private async createApprovalRequest(
    run: RunWithTaskAndAgent,
    call: LlmToolCall,
    tool: OrchestTool,
  ): Promise<void> {
    const reason = `Agent "${run.agent.name}" requests "${tool.name}" (${tool.permissions.join(', ') || 'no special permissions'}). Human approval is required before execution.`;
    await this.prisma.$transaction(async (tx) => {
      const execution = await tx.toolExecution.create({
        data: {
          runId: run.id,
          callId: call.id,
          toolName: call.name,
          input: (call.input ?? {}) as Prisma.InputJsonValue,
          status: 'awaiting_approval',
        },
      });
      await tx.approvalRequest.create({
        data: {
          runId: run.id,
          toolExecutionId: execution.id,
          toolName: call.name,
          toolInput: (call.input ?? {}) as Prisma.InputJsonValue,
          reason,
          status: 'pending',
        },
      });
      await tx.agentRun.update({ where: { id: run.id }, data: { status: 'awaiting_approval' } });
      await tx.task.update({ where: { id: run.taskId }, data: { status: 'awaiting_approval' } });
      await tx.executionLog.create({
        data: {
          runId: run.id,
          level: 'info',
          message: `Approval requested for tool "${call.name}". The run is paused until a human approves or rejects the action.`,
          data: {
            toolName: call.name,
            input: redactValue(call.input ?? {}, this.env) as Prisma.InputJsonValue,
            permissions: tool.permissions,
          },
        },
      });
    });
    this.logger?.info('Approval requested', { runId: run.id, tool: call.name });
  }

  private async executeTool(
    run: RunWithTaskAndAgent,
    call: LlmToolCall,
    execution: Pick<ToolExecution, 'id'>,
    tool: OrchestTool,
  ): Promise<{ status: 'succeeded' | 'failed'; error?: string }> {
    const startedAt = new Date();
    await this.prisma.toolExecution.update({
      where: { id: execution.id },
      data: { status: 'running', startedAt },
    });
    await this.log(run.id, 'info', `Executing tool "${call.name}".`, {
      executionId: execution.id,
      toolName: call.name,
      input: call.input ?? {},
    });

    try {
      const result = await tool.execute(call.input, { env: this.env, fetchImpl: this.fetchImpl });
      const finishedAt = new Date();
      await this.prisma.toolExecution.update({
        where: { id: execution.id },
        data: {
          status: 'succeeded',
          output: redactValue(result.output, this.env) as Prisma.InputJsonValue,
          error: null,
          finishedAt,
        },
      });
      await this.log(run.id, 'info', result.summary, {
        executionId: execution.id,
        toolName: call.name,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      });
      return { status: 'succeeded' };
    } catch (error) {
      const finishedAt = new Date();
      const code = error instanceof ToolError ? error.code : 'TOOL_ERROR';
      const message = error instanceof Error ? error.message : String(error);
      const errorText = `${code}: ${message}`;
      await this.prisma.toolExecution.update({
        where: { id: execution.id },
        data: { status: 'failed', error: errorText, finishedAt },
      });
      await this.log(run.id, 'error', `Tool "${call.name}" failed: ${message}`, {
        executionId: execution.id,
        toolName: call.name,
        code,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      });
      return { status: 'failed', error: `Tool "${call.name}" failed. ${errorText}` };
    }
  }

  // ---------------------------------------------------------------------------
  // State transitions
  // ---------------------------------------------------------------------------

  private async completeRun(
    run: Pick<AgentRun, 'id' | 'taskId'>,
    output: {
      content: string;
      provider: string;
      model: string;
      usage: { inputTokens?: number; outputTokens?: number } | null;
      toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
    },
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.agentRun.update({
        where: { id: run.id },
        data: {
          status: 'completed',
          output: output as unknown as Prisma.InputJsonValue,
          error: null,
          finishedAt: now,
        },
      }),
      this.prisma.task.update({ where: { id: run.taskId }, data: { status: 'completed' } }),
      this.prisma.executionLog.create({
        data: {
          runId: run.id,
          level: 'info',
          message: 'Run completed successfully.',
          data: { provider: output.provider, model: output.model },
        },
      }),
    ]);
  }

  private async failRun(runId: string, taskId: string, error: string): Promise<void> {
    const run = await this.prisma.agentRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (!run || isTerminalRunStatus(run.status as RunStatus)) return;
    const safeError = redactSecrets(error, this.env);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.agentRun.update({
        where: { id: runId },
        data: { status: 'failed', error: safeError, finishedAt: now },
      }),
      this.prisma.task.update({ where: { id: taskId }, data: { status: 'failed' } }),
      this.prisma.executionLog.create({
        data: { runId, level: 'error', message: `Run failed: ${safeError}` },
      }),
    ]);
  }

  private async markAwaitingApproval(runId: string, taskId: string): Promise<void> {
    const run = await this.prisma.agentRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (!run || isTerminalRunStatus(run.status as RunStatus)) return;
    if (run.status !== 'awaiting_approval') {
      await this.prisma.$transaction([
        this.prisma.agentRun.update({ where: { id: runId }, data: { status: 'awaiting_approval' } }),
        this.prisma.task.update({ where: { id: taskId }, data: { status: 'awaiting_approval' } }),
      ]);
    }
  }

  private async finalizeCancelled(run: Pick<AgentRun, 'id' | 'taskId'>, reason: string): Promise<JobOutcome> {
    const current = await this.prisma.agentRun.findUnique({ where: { id: run.id }, select: { status: true } });
    if (!current) return { status: 'skipped', reason: 'run-deleted' };
    if (isTerminalRunStatus(current.status as RunStatus)) {
      return { status: 'skipped', reason: 'run-already-finished' };
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.approvalRequest.updateMany({
        where: { runId: run.id, status: 'pending' },
        data: { status: 'cancelled', decidedAt: now, decisionNote: 'Run cancelled' },
      }),
      this.prisma.toolExecution.updateMany({
        where: { runId: run.id, status: 'awaiting_approval' },
        data: { status: 'cancelled', error: 'Run cancelled', finishedAt: now },
      }),
      this.prisma.agentRun.update({
        where: { id: run.id },
        data: { status: 'cancelled', cancelRequested: true, finishedAt: now },
      }),
      this.prisma.task.update({ where: { id: run.taskId }, data: { status: 'cancelled' } }),
      this.prisma.executionLog.create({
        data: { runId: run.id, level: 'warn', message: `Run cancelled: ${reason}` },
      }),
    ]);
    return { status: 'cancelled' };
  }

  private async finalizeRejected(run: Pick<AgentRun, 'id' | 'taskId'>, toolName: string): Promise<JobOutcome> {
    const current = await this.prisma.agentRun.findUnique({ where: { id: run.id }, select: { status: true } });
    if (!current) return { status: 'skipped', reason: 'run-deleted' };
    if (isTerminalRunStatus(current.status as RunStatus)) {
      return { status: 'skipped', reason: 'run-already-finished' };
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.toolExecution.updateMany({
        where: { runId: run.id, status: 'awaiting_approval' },
        data: { status: 'rejected', error: 'Rejected by user. The tool was not executed.', finishedAt: now },
      }),
      this.prisma.agentRun.update({
        where: { id: run.id },
        data: {
          status: 'rejected',
          error: `Tool action "${toolName}" was rejected. The tool was not executed.`,
          finishedAt: now,
        },
      }),
      this.prisma.task.update({ where: { id: run.taskId }, data: { status: 'rejected' } }),
      this.prisma.executionLog.create({
        data: {
          runId: run.id,
          level: 'warn',
          message: `Run rejected: tool "${toolName}" was not executed.`,
        },
      }),
    ]);
    return { status: 'rejected' };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async handleProviderError(
    run: Pick<AgentRun, 'id' | 'taskId' | 'maxAttempts'>,
    attempt: number,
    error: unknown,
  ): Promise<JobOutcome> {
    if (error instanceof ProviderError) {
      if (error.retryable) {
        if (attempt + 1 < run.maxAttempts) {
          await this.log(
            run.id,
            'warn',
            `Provider error on attempt ${attempt + 1}/${run.maxAttempts}: ${error.message}. The job will be retried.`,
            { code: error.code, attempt },
          );
          throw new RetryableJobError(error.message, { cause: error });
        }
        const message = `Provider error after ${run.maxAttempts} attempts: ${error.message}`;
        await this.failRun(run.id, run.taskId, message);
        throw new NonRetryableJobError(message, { cause: error });
      }
      await this.failRun(run.id, run.taskId, `Provider error: ${error.message}`);
      return { status: 'failed' };
    }
    throw error;
  }

  private async log(runId: string, level: LogLevel, message: string, data?: unknown): Promise<void> {
    try {
      await this.prisma.executionLog.create({
        data: {
          runId,
          level,
          message: redactSecrets(message, this.env),
          ...(data !== undefined
            ? { data: redactValue(data, this.env) as Prisma.InputJsonValue }
            : {}),
        },
      });
    } catch (error) {
      this.logger?.warn('Failed to write execution log', {
        runId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private createProvider(provider: ProviderName): LlmProvider {
    return createProvider(provider, { env: this.env, fetchImpl: this.fetchImpl });
  }

  private toProviderName(value: string): ProviderName | null {
    return value === 'mock' || value === 'anthropic' ? value : null;
  }

  private readPlan(value: unknown): RunPlan | null {
    if (!isRecord(value)) return null;
    if (typeof value.assistantContent !== 'string') return null;
    if (!Array.isArray(value.toolCalls)) return null;
    const toolCalls: LlmToolCall[] = [];
    for (const item of value.toolCalls) {
      if (!isRecord(item)) return null;
      if (typeof item.id !== 'string' || typeof item.name !== 'string') return null;
      toolCalls.push({
        id: item.id,
        name: item.name,
        input: isRecord(item.input) ? item.input : {},
      });
    }
    if (toolCalls.length === 0) return null;
    return {
      assistantContent: value.assistantContent,
      toolCalls,
      provider: typeof value.provider === 'string' ? value.provider : 'unknown',
      model: typeof value.model === 'string' ? value.model : 'unknown',
    };
  }

  private buildUserMessage(run: RunWithTaskAndAgent): string {
    const input = isRecord(run.input) ? run.input : {};
    const title = typeof input.title === 'string' ? input.title : run.task.title;
    const description = typeof input.description === 'string' ? input.description : run.task.description;
    const params = isRecord(input.params) ? input.params : {};
    const lines = [`Task: ${title}`, '', description];
    if (Object.keys(params).length > 0) {
      lines.push('', `Parameters: ${JSON.stringify(params)}`);
    }
    return lines.join('\n');
  }

  private stringifyOutput(output: unknown): string {
    let text: string;
    try {
      text = JSON.stringify(output ?? null);
    } catch {
      text = String(output);
    }
    return text.length > 6000 ? `${text.slice(0, 6000)}...` : text;
  }
}
