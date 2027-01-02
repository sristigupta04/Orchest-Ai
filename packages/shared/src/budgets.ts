import type { Prisma, PrismaClient } from '@prisma/client';

export const LIMIT_WARNING = 0.8;

export interface LimitState {
  kind: 'workspace' | 'provider' | 'member';
  /** Name of the provider or id of the member. Empty for the workspace. */
  target: string;
  measure: 'tokens' | 'cost';
  used: number;
  limit: number;
}

/** Budgets and quotas follow calendar months in UTC. */
export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Tokens and cost of this month. An estimated cost counts only for calls without a reported cost. */
export async function monthUsage(prisma: PrismaClient, where: Prisma.UsageRecordWhereInput) {
  const month = { ...where, createdAt: { gte: monthStart() } };
  const [all, unreported] = await Promise.all([
    prisma.usageRecord.aggregate({ where: month, _sum: { inputTokens: true, outputTokens: true, reportedCostUsd: true } }),
    prisma.usageRecord.aggregate({ where: { ...month, reportedCostUsd: null }, _sum: { estimatedCostUsd: true } }),
  ]);
  return {
    tokens: (all._sum.inputTokens ?? 0) + (all._sum.outputTokens ?? 0),
    reportedCostUsd: all._sum.reportedCostUsd ?? 0,
    estimatedCostUsd: unreported._sum.estimatedCostUsd ?? 0,
  };
}

/** Every limit that applies, with what is used. `only` leaves out the limits of other members and providers. */
export async function limitStates(prisma: PrismaClient, workspaceId: string, only?: { userId: string; providers: string[] }): Promise<LimitState[]> {
  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: {
      monthlyTokenLimit: true,
      monthlyCostLimitUsd: true,
      usageLimits: {
        where: only ? { OR: [{ kind: 'member', target: only.userId }, { kind: 'provider', target: { in: only.providers } }] } : {},
        orderBy: [{ kind: 'asc' }, { target: 'asc' }],
      },
    },
  });
  const limits = [
    { kind: 'workspace', target: '', tokenLimit: workspace.monthlyTokenLimit, costLimitUsd: workspace.monthlyCostLimitUsd },
    ...workspace.usageLimits,
  ].filter(({ tokenLimit, costLimitUsd }) => tokenLimit !== null || costLimitUsd !== null);
  const states = await Promise.all(
    limits.map(async ({ kind, target, tokenLimit, costLimitUsd }) => {
      const used = await monthUsage(prisma, { workspaceId, ...(kind === 'provider' ? { provider: target } : kind === 'member' ? { userId: target } : {}) });
      const common = { kind: kind as LimitState['kind'], target };
      return [
        ...(tokenLimit === null ? [] : [{ ...common, measure: 'tokens' as const, used: used.tokens, limit: tokenLimit }]),
        ...(costLimitUsd === null ? [] : [{ ...common, measure: 'cost' as const, used: used.reportedCostUsd + used.estimatedCostUsd, limit: costLimitUsd }]),
      ];
    }),
  );
  return states.flat();
}

export const isUsedUp = ({ used, limit }: LimitState) => used >= limit;

export function limitAmount({ measure }: Pick<LimitState, 'measure'>, value: number): string {
  return measure === 'tokens' ? `${Math.round(value).toLocaleString('en-US')} tokens` : `$${value.toFixed(2)}`;
}
