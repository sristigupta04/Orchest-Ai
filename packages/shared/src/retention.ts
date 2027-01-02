import type { Prisma, PrismaClient } from '@prisma/client';

const BATCH = 200;
const before = (days: number) => new Date(Date.now() - days * 86_400_000);

/** Tasks whose last run ended before the limit. A task that still runs or waits is never old. */
function oldTasks(workspaceId: string, days: number): Prisma.TaskWhereInput {
  return {
    project: { workspaceId },
    conversationId: null,
    updatedAt: { lt: before(days) },
    status: { in: ['completed', 'failed', 'rejected', 'cancelled'] },
    runs: { none: { OR: [{ status: { in: ['queued', 'running', 'awaiting_approval'] } }, { finishedAt: { gte: before(days) } }] } },
  };
}
function oldChats(workspaceId: string, days: number): Prisma.ConversationWhereInput {
  return {
    workspaceId,
    updatedAt: { lt: before(days) },
    tasks: { none: { runs: { some: { OR: [{ status: { in: ['queued', 'running', 'awaiting_approval'] } }, { finishedAt: { gte: before(days) } }] } } } },
  };
}
const oldEvents = (workspaceId: string, days: number): Prisma.AuditEventWhereInput => ({ workspaceId, createdAt: { lt: before(days) } });

export interface Retention {
  runDays: number | null;
  auditDays: number | null;
}

/** What these settings would delete now. */
export async function countExpired(prisma: PrismaClient, workspaceId: string, { runDays, auditDays }: Retention) {
  const [tasks, chats, auditEvents] = await Promise.all([
    runDays === null ? 0 : prisma.task.count({ where: oldTasks(workspaceId, runDays) }),
    runDays === null ? 0 : prisma.conversation.count({ where: oldChats(workspaceId, runDays) }),
    auditDays === null ? 0 : prisma.auditEvent.count({ where: oldEvents(workspaceId, auditDays) }),
  ]);
  return { tasks, chats, auditEvents };
}

/** Deletes one batch for each workspace that set a limit. Usage records stay, because budgets and reports need them. */
export async function deleteExpired(prisma: PrismaClient): Promise<number> {
  const workspaces = await prisma.workspace.findMany({
    where: { OR: [{ runRetentionDays: { not: null } }, { auditRetentionDays: { not: null } }] },
    select: { id: true, runRetentionDays: true, auditRetentionDays: true },
  });
  let count = 0;
  const pick = { select: { id: true }, take: BATCH } as const;
  for (const { id, runRetentionDays: runDays, auditRetentionDays: auditDays } of workspaces) {
    if (runDays !== null) {
      const tasks = await prisma.task.findMany({ where: oldTasks(id, runDays), ...pick });
      const chats = await prisma.conversation.findMany({ where: oldChats(id, runDays), ...pick });
      // The condition is checked again, in case someone started the task or the chat in the meantime.
      count += (await prisma.task.deleteMany({ where: { AND: [{ id: { in: tasks.map((task) => task.id) } }, oldTasks(id, runDays)] } })).count;
      count += (await prisma.conversation.deleteMany({ where: { AND: [{ id: { in: chats.map((chat) => chat.id) } }, oldChats(id, runDays)] } })).count;
    }
    if (auditDays !== null) count += (await prisma.auditEvent.deleteMany({ where: oldEvents(id, auditDays) })).count;
  }
  // Notifications are news, not history.
  count += (await prisma.notification.deleteMany({ where: { createdAt: { lt: before(90) } } })).count;
  return count;
}
