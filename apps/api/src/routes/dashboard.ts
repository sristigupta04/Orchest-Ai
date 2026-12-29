import type { FastifyInstance } from 'fastify';
import { runSummaryInclude, shapeRun } from '../serializers.js';

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get('/dashboard/stats', { preHandler: app.authenticate }, async (request) => {
    const userId = request.user!.id;
    const projects = await app.prisma.project.findMany({ where: { userId }, select: { id: true } });
    const projectIds = projects.map((project) => project.id);
    const inProjects = { projectId: { in: projectIds } };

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
    ] = await Promise.all([
      app.prisma.agentRun.count({ where: inProjects }),
      app.prisma.task.count({
        where: {
          projectId: { in: projectIds },
          status: { in: ['queued', 'running', 'awaiting_approval'] },
        },
      }),
      app.prisma.task.count({ where: { projectId: { in: projectIds }, status: 'completed' } }),
      app.prisma.task.count({ where: { projectId: { in: projectIds }, status: 'failed' } }),
      app.prisma.agentRun.count({ where: { ...inProjects, status: 'awaiting_approval' } }),
      app.prisma.approvalRequest.count({
        where: { status: 'pending', run: { projectId: { in: projectIds } } },
      }),
      app.prisma.agentProfile.count(),
      app.prisma.agentRun.findMany({
        where: inProjects,
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: runSummaryInclude,
      }),
      app.prisma.executionLog.findMany({
        where: { run: { projectId: { in: projectIds } } },
        orderBy: { createdAt: 'desc' },
        take: 12,
        select: { id: true, runId: true, level: true, message: true, createdAt: true },
      }),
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
    };
  });
}
