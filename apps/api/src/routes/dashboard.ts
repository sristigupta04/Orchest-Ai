import type { FastifyInstance } from 'fastify';
import { cloudflareEnv } from '@orchestai/shared';
import { currentWorkspace, readableTask, visibleAgents } from '../services/access.js';
import { NOT_A_CHAT } from '../services/tasks.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';

const CHART_DAYS = 14;

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get('/dashboard/stats', { preHandler: app.authenticate }, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const projects = await app.prisma.project.findMany({ where: { workspaceId: workspace.id }, select: { id: true } });
    const projectIds = projects.map((project) => project.id);
    const inProjects = { projectId: { in: projectIds }, parentRunId: null, task: NOT_A_CHAT };
    const userId = request.user!.id;
    const since = new Date(new Date().setUTCHours(0, 0, 0, 0) - (CHART_DAYS - 1) * 86_400_000);

    const [
      totalRuns,
      runningTasks,
      completedTasks,
      failedTasks,
      awaitingApprovalRuns,
      pendingApprovals,
      agentCount,
      recentRuns,
      recentActivity,
      days,
      connections,
      ownAgents,
      workflows,
      documents,
    ] = await Promise.all([
      app.prisma.agentRun.count({ where: inProjects }),
      app.prisma.task.count({
        where: {
          projectId: { in: projectIds },
          ...NOT_A_CHAT,
          status: { in: ['queued', 'running', 'awaiting_approval'] },
        },
      }),
      app.prisma.task.count({ where: { projectId: { in: projectIds }, ...NOT_A_CHAT, status: 'completed' } }),
      app.prisma.task.count({ where: { projectId: { in: projectIds }, ...NOT_A_CHAT, status: 'failed' } }),
      app.prisma.agentRun.count({ where: { ...inProjects, status: 'awaiting_approval' } }),
      app.prisma.approvalRequest.count({
        where: { status: 'pending', run: { projectId: { in: projectIds }, task: readableTask(userId) } },
      }),
      app.prisma.agentProfile.count({ where: visibleAgents(workspace.id) }),
      app.prisma.agentRun.findMany({
        where: inProjects,
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: runSummaryInclude,
      }),
      app.prisma.executionLog.findMany({
        where: { run: { projectId: { in: projectIds }, task: NOT_A_CHAT } },
        orderBy: { createdAt: 'desc' },
        take: 12,
        select: { id: true, runId: true, level: true, message: true, createdAt: true },
      }),
      app.prisma.$queryRaw<Array<{ day: string; completed: number; failed: number }>>`
        SELECT to_char(r."createdAt", 'YYYY-MM-DD') AS day,
               COUNT(*) FILTER (WHERE r."status" = 'completed')::int AS completed,
               COUNT(*) FILTER (WHERE r."status" IN ('failed', 'rejected', 'cancelled'))::int AS failed
        FROM "AgentRun" r JOIN "Project" p ON p."id" = r."projectId" JOIN "Task" t ON t."id" = r."taskId"
        WHERE p."workspaceId" = ${workspace.id} AND r."parentRunId" IS NULL AND t."conversationId" IS NULL AND r."createdAt" >= ${since}
        GROUP BY 1`,
      app.prisma.aiProviderConnection.count({ where: { userId } }),
      app.prisma.agentProfile.count({ where: { workspaceId: workspace.id, system: false } }),
      app.prisma.workflow.count({ where: { workspaceId: workspace.id } }),
      app.prisma.knowledgeDocument.count({ where: { workspaceId: workspace.id } }),
    ]);

    return {
      projects: projects.length,
      agents: agentCount,
      totalRuns,
      runningTasks,
      completedTasks,
      failedTasks,
      awaitingApprovalRuns,
      pendingApprovals,
      recentRuns: recentRuns.map((run) => shapeRun(run)),
      recentActivity,
      daily: Array.from({ length: CHART_DAYS }, (_, index) => {
        const day = new Date(since.getTime() + index * 86_400_000).toISOString().slice(0, 10);
        return days.find((row) => row.day === day) ?? { day, completed: 0, failed: 0 };
      }),
      /** First steps that the workspace has done. */
      setup: {
        model: connections > 0 || cloudflareEnv(process.env).credentials !== null,
        agent: ownAgents > 0,
        task: totalRuns > 0,
        document: documents > 0,
        workflow: workflows > 0,
      },
    };
  });
}
