import type { Prisma, PrismaClient } from '@prisma/client';
import { roleHasPermission, WORKSPACE_ROLES, type WorkspacePermission } from './rbac.js';

export type NotificationKind = 'approval' | 'run_completed' | 'run_failed' | 'workflow_off' | 'connection' | 'budget';

export interface NewNotification {
  workspaceId: string;
  kind: NotificationKind;
  title: string;
  detail?: string;
  href: string;
  /** The same key is stored once per person. */
  key: string;
}

/** Tells one person, or everybody in the workspace whose role has a permission. */
export async function notify(
  prisma: PrismaClient | Prisma.TransactionClient,
  to: { userId: string } | { permission: WorkspacePermission; except?: string | null },
  { detail = '', title, ...notification }: NewNotification,
): Promise<void> {
  const members = await prisma.workspaceMember.findMany({
    where: {
      workspaceId: notification.workspaceId,
      ...('userId' in to ? { userId: to.userId } : { role: { in: WORKSPACE_ROLES.filter((role) => roleHasPermission(role, to.permission)) } }),
    },
    select: { userId: true },
  });
  await prisma.notification.createMany({
    data: members
      .filter(({ userId }) => !('except' in to) || userId !== to.except)
      .map(({ userId }) => ({ ...notification, title: title.slice(0, 200), detail: detail.slice(0, 500), userId })),
    skipDuplicates: true,
  });
}

/** An approval needs attention until one person has decided it. */
export const approvalKey = (approvalId: string) => `approval:${approvalId}`;
