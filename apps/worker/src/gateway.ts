import type { AgentProfile, AgentRun, PrismaClient, Project, Task } from '@prisma/client';
import {
  activeRuntimeProvider,
  classifyTask,
  cloudflareEnv,
  createProvider,
  modelChoiceSchema,
  preferHealthy,
  ProviderError,
  routeCandidates,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LogLevel,
  type ModelChoice,
  type ProviderName,
} from '@orchestai/shared';
import {
  createSafeFetch,
  decryptSecret,
  isUsedUp,
  LIMIT_WARNING,
  limitAmount,
  limitStates,
  monthStart,
  notify,
  parseEncryptionKey,
  type LimitState,
} from '@orchestai/shared/node';

export type RunWithTaskAndAgent = AgentRun & { task: Task; agent: AgentProfile; project: Project };
export type GatewayRequest = Omit<LlmRequest, 'model' | 'purpose'> & { purpose: NonNullable<LlmRequest['purpose']> };

const HEALTH_WINDOW_MS = 5 * 60 * 1000;
const FAILURES_BEFORE_DEMOTION = 3;

export interface GatewayDeps {
  prisma: PrismaClient;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  log: (runId: string, level: LogLevel, message: string, data?: unknown) => Promise<void>;
}

/** Credentials belong to the person who started the run, never to another workspace member. */
export function credentialsUserId(run: RunWithTaskAndAgent): string {
  return run.createdById ?? run.project.userId;
}

export function readFallbacks(value: unknown): ModelChoice[] {
  const parsed = modelChoiceSchema.array().safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** Models do not know the date and otherwise assume the last year of their training data. */
function withDate(system: string, now = new Date()): string {
  const date = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `${system}\n\nToday is ${date} (UTC). Your own knowledge ends before this date and may be out of date.`;
}

const STOP_CHECK_MS = 1000;

const budgetError = (state: LimitState) =>
  new ProviderError(
    'BUDGET_EXCEEDED',
    `BUDGET_EXCEEDED: ${state.kind === 'workspace' ? 'this workspace' : state.kind === 'provider' ? state.target : 'the person who started this run'} used ${limitAmount(state, state.used)} of ${limitAmount(state, state.limit)} this month.`,
  );

/** A person stopped the run while a model was answering. */
export class RunStoppedError extends Error {}

/** Every model call goes through here: budget check, routing, fallback and usage accounting. */
export class ModelGateway {
  constructor(private readonly deps: GatewayDeps) {}

  async complete(run: RunWithTaskAndAgent, request: GatewayRequest): Promise<LlmResponse> {
    const candidates = await this.withinLimits(run, await this.candidates(run));
    if (candidates.length === 0) {
      throw new ProviderError(
        'PROVIDER_NOT_CONFIGURED',
        'PROVIDER_NOT_CONFIGURED: this agent uses automatic routing, but the workspace has no route and the installation has no default model. Add a route on the Models page.',
      );
    }
    const errors: ProviderError[] = [];
    for (const [index, candidate] of candidates.entries()) {
      const started = Date.now();
      const stop = new AbortController();
      const timer = setInterval(() => {
        void this.deps.prisma.agentRun
          .findUnique({ where: { id: run.id }, select: { cancelRequested: true } })
          .then((current) => (!current || current.cancelRequested) && stop.abort())
          .catch(() => undefined);
      }, STOP_CHECK_MS);
      try {
        const provider = await this.provider(candidate.provider, credentialsUserId(run));
        const response = await provider.complete({ ...request, system: withDate(request.system), model: candidate.model }, { signal: stop.signal });
        await this.record(run, request.purpose, candidate, Date.now() - started, response);
        // The answer is there. A missing warning must not lose it.
        await this.warnAboutLimits(run, candidate.provider).catch(() => undefined);
        if (candidates.length > 1) {
          await this.deps.log(run.id, 'info', `Chose ${candidate.provider}/${candidate.model}: ${candidate.reason}.`, {
            tried: candidates.slice(0, index + 1).map(({ provider, model }) => `${provider}/${model}`),
          });
        }
        return response;
      } catch (error) {
        if (stop.signal.aborted) {
          await this.record(run, request.purpose, candidate, Date.now() - started, null, 'STOPPED');
          throw new RunStoppedError('Stopped while the model was answering.');
        }
        if (!(error instanceof ProviderError)) throw error;
        errors.push(error);
        // A missing connection is a settings problem, not a failed call.
        if (error.code !== 'PROVIDER_NOT_CONFIGURED') {
          await this.record(run, request.purpose, candidate, Date.now() - started, null, error.code);
        }
        const next = candidates[index + 1];
        if (next) {
          await this.deps.log(
            run.id,
            'warn',
            `${candidate.provider}/${candidate.model} failed: ${error.message.replace(/\.$/, '')}. Trying ${next.provider}/${next.model}.`,
            { code: error.code },
          );
        }
      } finally {
        clearInterval(timer);
      }
    }
    // Prefer an error worth retrying, so one bad fallback does not end a run that could recover.
    throw errors.find((error) => error.retryable) ?? errors[0];
  }

  private async candidates(run: RunWithTaskAndAgent) {
    const routes = await this.deps.prisma.modelRoute.findMany({ where: { workspaceId: run.project.workspaceId } });
    const candidates = routeCandidates({
      agent: { provider: run.agent.provider, model: run.agent.model, fallbacks: readFallbacks(run.agent.fallbacks) },
      routes: routes.map((route) => ({ ...route, provider: route.provider as ProviderName })),
      taskClass: classifyTask(run.workflowId ? JSON.stringify(run.input) : `${run.task.title}\n${run.task.description}`),
    });
    if (candidates.length === 0 && activeRuntimeProvider(this.deps.env) === 'cloudflare') {
      return [{ provider: 'cloudflare' as const, model: cloudflareEnv(this.deps.env).model, reason: 'default model of this installation' }];
    }
    if (candidates.length < 2) return candidates;
    const unhealthy = new Set<string>();
    for (const provider of new Set(candidates.map((candidate) => candidate.provider))) {
      const recent = await this.deps.prisma.usageRecord.findMany({
        where: { userId: credentialsUserId(run), provider, createdAt: { gt: new Date(Date.now() - HEALTH_WINDOW_MS) }, OR: [{ ok: true }, { errorCode: { not: 'STOPPED' } }] },
        orderBy: { createdAt: 'desc' },
        take: FAILURES_BEFORE_DEMOTION,
        select: { ok: true },
      });
      if (recent.length === FAILURES_BEFORE_DEMOTION && recent.every((record) => !record.ok)) unhealthy.add(provider);
    }
    return preferHealthy(candidates, unhealthy);
  }

  private async provider(name: ProviderName, userId: string): Promise<LlmProvider> {
    const { env } = this.deps;
    const allowLocal = env.ALLOW_LOCAL_AI_ENDPOINTS === 'true';
    const fetchImpl = this.deps.fetchImpl ?? (createSafeFetch({ allowLocal }) as unknown as typeof fetch);
    if (name === 'mock') return createProvider('mock', { env, fetchImpl });
    const connection = await this.deps.prisma.aiProviderConnection.findUnique({
      where: { userId_provider: { userId, provider: name } },
    });
    if (!connection) {
      if (name === 'cloudflare') {
        const { credentials, missing } = cloudflareEnv(env);
        if (credentials) return createProvider(name, { env, fetchImpl, ...credentials });
        throw new ProviderError(
          'PROVIDER_NOT_CONFIGURED',
          `PROVIDER_NOT_CONFIGURED: Cloudflare Workers AI is not set up. Set ${missing.join(' and ')} on the server, or connect your own account in Settings.`,
        );
      }
      throw new ProviderError(
        'PROVIDER_NOT_CONFIGURED',
        `PROVIDER_NOT_CONFIGURED: the person who started this task has no "${name}" AI connection. Add one in Settings.`,
      );
    }
    let apiKey: string;
    try {
      apiKey = decryptSecret(connection.apiKeyCiphertext, parseEncryptionKey(env.CONNECTION_ENCRYPTION_KEY));
    } catch {
      throw new ProviderError(
        'PROVIDER_NOT_CONFIGURED',
        `PROVIDER_NOT_CONFIGURED: the "${name}" AI connection could not be decrypted. Check CONNECTION_ENCRYPTION_KEY or save the key again.`,
      );
    }
    return createProvider(name, {
      env,
      fetchImpl,
      apiKey,
      baseUrl: connection.baseUrl ?? undefined,
      defaultModel: connection.defaultModel ?? undefined,
      allowLocalEndpoints: allowLocal,
    });
  }

  /** Checked before each call. Calls already running in parallel can go slightly over the limit. */
  /** Leaves out providers whose own limit is used up. Ends the run when the workspace or the person has no budget left. */
  private async withinLimits<T extends ModelChoice>(run: RunWithTaskAndAgent, candidates: T[]): Promise<T[]> {
    const states = await limitStates(this.deps.prisma, run.project.workspaceId, {
      userId: credentialsUserId(run),
      providers: [...new Set(candidates.map(({ provider }) => provider))],
    });
    const usedUp = states.filter(isUsedUp);
    const everything = usedUp.find(({ kind }) => kind !== 'provider');
    if (everything) throw budgetError(everything);
    const blocked = new Map(usedUp.map((state) => [state.target, state]));
    const left = candidates.filter(({ provider }) => !blocked.has(provider));
    if (left.length === 0 && candidates.length > 0) throw budgetError(blocked.get(candidates[0]!.provider)!);
    if (left.length < candidates.length) await this.deps.log(run.id, 'warn', `Skipped ${[...blocked.keys()].join(', ')}: the monthly limit for this provider is used up.`);
    return left;
  }

  /** Once per month for each limit, at 80% and when it is used up. */
  private async warnAboutLimits(run: RunWithTaskAndAgent, provider: string): Promise<void> {
    const { prisma } = this.deps;
    const { workspaceId } = run.project;
    const userId = credentialsUserId(run);
    const month = monthStart().toISOString().slice(0, 7);
    for (const state of await limitStates(prisma, workspaceId, { userId, providers: [provider] })) {
      const share = state.used / state.limit;
      if (share < LIMIT_WARNING) continue;
      const used = isUsedUp(state);
      const whose = state.kind === 'workspace' ? 'The workspace budget' : state.kind === 'provider' ? `The limit for ${state.target}` : 'The limit for one member';
      const message = {
        workspaceId,
        kind: 'budget' as const,
        title: used ? `${whose} is used up` : `${whose} is at ${Math.floor(share * 100)}%`,
        detail: `${limitAmount(state, state.used)} of ${limitAmount(state, state.limit)} this month.${used ? ' New model calls are refused until the next month or until the limit is raised.' : ''}`,
        href: '/usage',
        key: `budget:${workspaceId}:${state.kind}:${state.target}:${state.measure}:${month}:${used ? 100 : 80}`,
      };
      await notify(prisma, { permission: 'models.manage' }, message);
      if (state.kind === 'member') await notify(prisma, { userId: state.target }, { ...message, title: message.title.replace('The limit for one member', 'Your limit') });
    }
  }

  private async record(
    run: RunWithTaskAndAgent,
    purpose: string,
    choice: ModelChoice,
    latencyMs: number,
    response: LlmResponse | null,
    errorCode?: string,
  ): Promise<void> {
    const { workspaceId } = run.project;
    const inputTokens = response?.usage?.inputTokens ?? 0;
    const outputTokens = response?.usage?.outputTokens ?? 0;
    const price = await this.deps.prisma.modelPrice.findUnique({
      where: { workspaceId_provider_model: { workspaceId, provider: choice.provider, model: choice.model } },
    });
    await this.deps.prisma.usageRecord.create({
      data: {
        workspaceId,
        userId: credentialsUserId(run),
        projectId: run.projectId,
        agentId: run.agentId,
        runId: run.id,
        workflowId: run.workflowId,
        provider: choice.provider,
        model: choice.model,
        purpose,
        inputTokens,
        outputTokens,
        latencyMs,
        ok: response !== null,
        errorCode: errorCode ?? null,
        neurons: response?.usage?.neurons ?? null,
        reportedCostUsd: response?.usage?.costUsd ?? null,
        estimatedCostUsd:
          response && price
            ? (inputTokens * price.inputUsdPerMillion + outputTokens * price.outputUsdPerMillion) / 1_000_000
            : null,
      },
    });
  }
}
