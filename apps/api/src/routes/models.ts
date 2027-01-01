import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { budgetSchema, CLOUDFLARE_FREE_NEURONS, modelPricesSchema, modelRoutesSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit } from '../services/access.js';

const usageQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Model routing, prices, budgets and usage of one workspace. */
export async function modelRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  app.get('/models', auth, async (request) => {
    const { id: workspaceId } = await currentWorkspace(app, request);
    const [workspace, routes, prices, month, estimated] = await Promise.all([
      app.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }),
      app.prisma.modelRoute.findMany({ where: { workspaceId }, orderBy: [{ taskClass: 'asc' }, { position: 'asc' }] }),
      app.prisma.modelPrice.findMany({ where: { workspaceId }, orderBy: [{ provider: 'asc' }, { model: 'asc' }] }),
      app.prisma.usageRecord.aggregate({
        where: { workspaceId, createdAt: { gte: monthStart() } },
        _sum: { inputTokens: true, outputTokens: true, reportedCostUsd: true },
      }),
      app.prisma.usageRecord.aggregate({
        where: { workspaceId, createdAt: { gte: monthStart() }, reportedCostUsd: null },
        _sum: { estimatedCostUsd: true },
      }),
    ]);
    const byClass = new Map<string, Array<{ provider: string; model: string }>>();
    for (const { taskClass, provider, model } of routes) {
      byClass.set(taskClass, [...(byClass.get(taskClass) ?? []), { provider, model }]);
    }
    return {
      routes: [...byClass].map(([taskClass, choices]) => ({ taskClass, choices })),
      prices: prices.map(({ workspaceId: _workspaceId, ...price }) => price),
      budget: {
        monthlyTokenLimit: workspace.monthlyTokenLimit,
        monthlyCostLimitUsd: workspace.monthlyCostLimitUsd,
      },
      month: {
        tokens: (month._sum.inputTokens ?? 0) + (month._sum.outputTokens ?? 0),
        reportedCostUsd: month._sum.reportedCostUsd ?? 0,
        estimatedCostUsd: estimated._sum.estimatedCostUsd ?? 0,
      },
    };
  });

  app.put('/models/routes', auth, async (request) => {
    const { routes } = parseInput(modelRoutesSchema, request.body);
    const { id: workspaceId } = await currentWorkspace(app, request, 'models.manage');
    await app.prisma.$transaction(async (tx) => {
      await tx.modelRoute.deleteMany({ where: { workspaceId } });
      await tx.modelRoute.createMany({
        data: routes.flatMap(({ taskClass, choices }) =>
          choices.map((choice, position) => ({ workspaceId, taskClass, position, ...choice })),
        ),
      });
      await recordAudit(tx, request.user!, {
        workspaceId,
        action: 'models.routes_changed',
        targetType: 'workspace',
        targetId: workspaceId,
        data: { routes },
      });
    });
    return { routes };
  });

  app.put('/models/prices', auth, async (request) => {
    const { prices } = parseInput(modelPricesSchema, request.body);
    const { id: workspaceId } = await currentWorkspace(app, request, 'models.manage');
    await app.prisma.$transaction(async (tx) => {
      await tx.modelPrice.deleteMany({ where: { workspaceId } });
      await tx.modelPrice.createMany({ data: prices.map((price) => ({ workspaceId, ...price })) });
      await recordAudit(tx, request.user!, {
        workspaceId,
        action: 'models.prices_changed',
        targetType: 'workspace',
        targetId: workspaceId,
        data: { count: prices.length },
      });
    });
    return { prices };
  });

  app.put('/models/budget', auth, async (request) => {
    const budget = parseInput(budgetSchema, request.body);
    const { id: workspaceId } = await currentWorkspace(app, request, 'models.manage');
    await app.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id: workspaceId }, data: budget });
      await recordAudit(tx, request.user!, {
        workspaceId,
        action: 'models.budget_changed',
        targetType: 'workspace',
        targetId: workspaceId,
        data: budget,
      });
    });
    return { budget };
  });

  app.get('/usage', auth, async (request) => {
    const { days } = parseInput(usageQuery, request.query);
    const { id: workspaceId } = await currentWorkspace(app, request);
    const today = new Date();
    const since = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days + 1));
    const where = { workspaceId, createdAt: { gte: since } };
    const sums = { inputTokens: true, outputTokens: true, reportedCostUsd: true, estimatedCostUsd: true } as const;
    const [byModel, failures, byAgent, agents, daily, cloudflare] = await Promise.all([
      app.prisma.usageRecord.groupBy({
        by: ['provider', 'model'],
        where,
        _sum: sums,
        _avg: { latencyMs: true },
        _count: { _all: true },
      }),
      app.prisma.usageRecord.groupBy({
        by: ['provider', 'model'],
        where: { ...where, ok: false, OR: [{ errorCode: null }, { errorCode: { not: 'STOPPED' } }] },
        _count: { _all: true },
      }),
      app.prisma.usageRecord.groupBy({ by: ['agentId'], where, _sum: sums, _count: { _all: true } }),
      app.prisma.agentProfile.findMany({ select: { id: true, name: true }, where: { system: false, OR: [{ workspaceId }, { workspaceId: null }] } }),
      app.prisma.$queryRaw<Array<{ day: string; tokens: number; calls: number }>>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS day,
               SUM("inputTokens" + "outputTokens")::float8 AS tokens,
               COUNT(*)::int AS calls
        FROM "UsageRecord"
        WHERE "workspaceId" = ${workspaceId} AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`,
      app.prisma.usageRecord.aggregate({
        where: { workspaceId, provider: 'cloudflare', createdAt: { gte: new Date(new Date().setUTCHours(0, 0, 0, 0)) } },
        _sum: { neurons: true },
        _count: { _all: true },
      }),
    ]);
    const failed = new Map(failures.map((row) => [`${row.provider}/${row.model}`, row._count._all]));
    const names = new Map(agents.map((agent) => [agent.id, agent.name]));
    const dayRows = new Map(daily.map((row) => [row.day, row]));
    return {
      days,
      cloudflareToday: cloudflare._count._all > 0 ? { neurons: cloudflare._sum.neurons ?? 0, freePerDay: CLOUDFLARE_FREE_NEURONS } : null,
      daily: Array.from({ length: days }, (_, index) => {
        const day = new Date(since.getTime() + index * 86_400_000).toISOString().slice(0, 10);
        return dayRows.get(day) ?? { day, tokens: 0, calls: 0 };
      }),
      byModel: byModel
        .map((row) => ({
          provider: row.provider,
          model: row.model,
          calls: row._count._all,
          failedCalls: failed.get(`${row.provider}/${row.model}`) ?? 0,
          averageLatencyMs: Math.round(row._avg.latencyMs ?? 0),
          ...row._sum,
        }))
        .sort((a, b) => b.calls - a.calls),
      byAgent: byAgent
        .map((row) => ({
          agentId: row.agentId,
          agentName: row.agentId === null ? 'Document search' : (names.get(row.agentId) ?? 'Deleted agent'),
          calls: row._count._all, ...row._sum }))
        .sort((a, b) => b.calls - a.calls),
    };
  });
}
