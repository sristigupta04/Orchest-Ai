import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { budgetSchema, CLOUDFLARE_FREE_NEURONS, CONNECTABLE_PROVIDERS, modelPricesSchema, modelRoutesSchema, roleHasPermission, usageLimitsSchema } from '@orchestai/shared';
import { limitStates, monthUsage } from '@orchestai/shared/node';
import { badRequest } from '../errors.js';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit } from '../services/access.js';

const usageQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

/** Model routing, prices, budgets and usage of one workspace. */
export async function modelRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  app.get('/models', auth, async (request) => {
    const { id: workspaceId } = await currentWorkspace(app, request);
    const [workspace, routes, prices, month, states, limits] = await Promise.all([
      app.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }),
      app.prisma.modelRoute.findMany({ where: { workspaceId }, orderBy: [{ taskClass: 'asc' }, { position: 'asc' }] }),
      app.prisma.modelPrice.findMany({ where: { workspaceId }, orderBy: [{ provider: 'asc' }, { model: 'asc' }] }),
      monthUsage(app.prisma, { workspaceId }),
      limitStates(app.prisma, workspaceId),
      app.prisma.usageLimit.findMany({ where: { workspaceId }, orderBy: [{ kind: 'asc' }, { target: 'asc' }] }),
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
      month,
      states,
      limits: limits.map(({ workspaceId: _workspaceId, ...limit }) => limit),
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

  app.put('/models/limits', auth, async (request) => {
    const { limits } = parseInput(usageLimitsSchema, request.body);
    const { id: workspaceId } = await currentWorkspace(app, request, 'models.manage');
    const members = limits.filter(({ kind }) => kind === 'member').map(({ target }) => target);
    if (members.length !== (await app.prisma.workspaceMember.count({ where: { workspaceId, userId: { in: members } } }))) {
      throw badRequest('MEMBER_NOT_FOUND', 'A limit is for a person who is not in this workspace');
    }
    if (limits.some(({ kind, target }) => kind === 'provider' && !(CONNECTABLE_PROVIDERS as readonly string[]).includes(target))) {
      throw badRequest('PROVIDER_NOT_FOUND', 'A limit is for an unknown provider');
    }
    await app.prisma.$transaction(async (tx) => {
      await tx.usageLimit.deleteMany({ where: { workspaceId } });
      await tx.usageLimit.createMany({ data: limits.map((limit) => ({ workspaceId, ...limit })) });
      await recordAudit(tx, request.user!, { workspaceId, action: 'models.limits_changed', targetType: 'workspace', targetId: workspaceId, data: { limits } });
    });
    return { limits };
  });

  app.get('/usage', auth, async (request) => {
    const { days } = parseInput(usageQuery, request.query);
    const workspace = await currentWorkspace(app, request);
    const workspaceId = workspace.id;
    const userId = request.user!.id;
    const today = new Date(new Date().setUTCHours(0, 0, 0, 0));
    const since = new Date(today.getTime() - (days - 1) * 86_400_000);
    // How much one person used is for that person and for people who manage budgets.
    const seesMembers = roleHasPermission(workspace.role, 'models.manage');

    const rows = await app.prisma.$queryRaw<UsageRow[]>`
      SELECT "provider", "model", "purpose", "agentId", "projectId", "workflowId", "userId",
             COUNT(*)::int AS "calls",
             COUNT(*) FILTER (WHERE NOT "ok" AND "errorCode" IS DISTINCT FROM 'STOPPED')::int AS "failedCalls",
             SUM("inputTokens")::float8 AS "inputTokens",
             SUM("outputTokens")::float8 AS "outputTokens",
             SUM("latencyMs")::float8 AS "latencyMs",
             SUM("reportedCostUsd") AS "reportedCostUsd",
             SUM("estimatedCostUsd") AS "estimatedCostUsd"
      FROM "UsageRecord" WHERE "workspaceId" = ${workspaceId} AND "createdAt" >= ${since}
      GROUP BY 1, 2, 3, 4, 5, 6, 7`;
    const ids = (field: 'agentId' | 'projectId' | 'workflowId' | 'userId') => ({ id: { in: [...new Set(rows.flatMap((row) => row[field] ?? []))] } });
    const [agents, projects, workflows, users, daily, cloudflare, states] = await Promise.all([
      app.prisma.agentProfile.findMany({ where: { ...ids('agentId'), system: false }, select: { id: true, name: true } }),
      app.prisma.project.findMany({ where: ids('projectId'), select: { id: true, name: true } }),
      app.prisma.workflow.findMany({ where: ids('workflowId'), select: { id: true, name: true } }),
      seesMembers ? app.prisma.user.findMany({ where: ids('userId'), select: { id: true, name: true } }) : [],
      app.prisma.$queryRaw<Array<{ day: string; inputTokens: number; outputTokens: number; calls: number }>>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS day,
               SUM("inputTokens")::float8 AS "inputTokens",
               SUM("outputTokens")::float8 AS "outputTokens",
               COUNT(*)::int AS calls
        FROM "UsageRecord" WHERE "workspaceId" = ${workspaceId} AND "createdAt" >= ${since}
        GROUP BY 1`,
      app.prisma.usageRecord.aggregate({ where: { workspaceId, provider: 'cloudflare', createdAt: { gte: today } }, _sum: { neurons: true }, _count: { _all: true } }),
      limitStates(app.prisma, workspaceId, seesMembers ? undefined : { userId, providers: [...CONNECTABLE_PROVIDERS] }),
    ]);
    const names = new Map([...agents, ...projects, ...workflows, ...users].map(({ id, name }) => [id, name]));
    const named = (id: string | null, none: string) => (id === null ? none : (names.get(id) ?? 'Deleted'));
    const group = (key: (row: UsageRow) => string, name: (row: UsageRow) => string, from = rows) => {
      const groups = new Map<string, UsageGroup>();
      for (const row of from) {
        const total = groups.get(key(row)) ?? { key: key(row), name: name(row), calls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, latencyMs: 0, reportedCostUsd: null, estimatedCostUsd: null };
        for (const field of ['calls', 'failedCalls', 'inputTokens', 'outputTokens', 'latencyMs'] as const) total[field] += row[field];
        // An unknown cost stays unknown. It is not zero.
        for (const field of ['reportedCostUsd', 'estimatedCostUsd'] as const) if (row[field] !== null) total[field] = (total[field] ?? 0) + row[field];
        groups.set(total.key, total);
      }
      return [...groups.values()].sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) || b.calls - a.calls);
    };
    const dayRows = new Map(daily.map((row) => [row.day, row]));
    return {
      days,
      cloudflareToday: cloudflare._count._all > 0 ? { neurons: cloudflare._sum.neurons ?? 0, freePerDay: CLOUDFLARE_FREE_NEURONS } : null,
      daily: Array.from({ length: days }, (_, index) => {
        const day = new Date(since.getTime() + index * 86_400_000).toISOString().slice(0, 10);
        return dayRows.get(day) ?? { day, inputTokens: 0, outputTokens: 0, calls: 0 };
      }),
      total: group(() => 'total', () => 'Total')[0] ?? null,
      limits: states.map((state) => ({ ...state, name: state.kind === 'member' ? (state.target === userId ? 'You' : (names.get(state.target) ?? 'Member')) : state.target })),
      groups: {
        model: group((row) => `${row.provider}/${row.model}`, (row) => `${row.provider}/${row.model}`),
        provider: group((row) => row.provider, (row) => row.provider),
        agent: group((row) => row.agentId ?? '', (row) => (row.agentId === 'system-workflow' ? 'Workflow steps' : named(row.agentId, 'Document search'))),
        workflow: group((row) => row.workflowId!, (row) => named(row.workflowId, ''), rows.filter((row) => row.workflowId !== null)),
        project: group((row) => row.projectId ?? '', (row) => named(row.projectId, 'No project')),
        purpose: group((row) => row.purpose, (row) => row.purpose),
        member: group((row) => row.userId, (row) => (row.userId === userId ? 'You' : named(row.userId, '')), seesMembers ? rows : rows.filter((row) => row.userId === userId)),
      },
    };
  });
}

interface UsageSums {
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  reportedCostUsd: number | null;
  estimatedCostUsd: number | null;
}
type UsageRow = UsageSums & { provider: string; model: string; purpose: string; agentId: string | null; projectId: string | null; workflowId: string | null; userId: string };
type UsageGroup = UsageSums & { key: string; name: string };
