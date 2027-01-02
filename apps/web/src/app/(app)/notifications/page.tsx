'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { api, setWorkspaceId } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { NotificationDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { Button, Card, cx, EmptyState, ErrorBanner, LoadingBlock, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

const KINDS: Record<string, string> = {
  approval: 'Approval',
  run_completed: 'Finished run',
  run_failed: 'Failed run',
  workflow_off: 'Schedule turned off',
  connection: 'Connection problem',
  budget: 'Budget',
};

export default function NotificationsPage() {
  const { workspace, select } = useWorkspace();
  const { data, error, reload } = useResource<{ unread: number; notifications: NotificationDto[] }>('/notifications?limit=100');
  const action = useAction();
  useEffect(() => {
    const timer = setInterval(() => void reload(), 10000);
    return () => clearInterval(timer);
  }, [reload]);
  const read = (ids?: string[]) => action.run(async () => {
    await api('/notifications/read', { method: 'POST', body: ids ? { ids } : {} });
    await reload();
  });
  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Approvals that wait, runs you started, and schedules or connections that stopped working. From all your workspaces."
        actions={
          <Button variant="secondary" disabled={!data?.unread} loading={action.busy} onClick={() => void read()}>
            Mark all as read
          </Button>
        }
      />
      {(error || action.error) && <div className="mb-5"><ErrorBanner message={(error ?? action.error)!} onRetry={() => void reload()} /></div>}
      {!data && !error && <LoadingBlock />}
      {data && (
        <Card>
          {data.notifications.length === 0 ? (
            <EmptyState title="Nothing new" description="You are told here when a run ends or a decision is needed." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.notifications.map((item) => (
                <li key={item.id} className={cx('flex flex-wrap items-start justify-between gap-3 px-5 py-4', !item.readAt && 'bg-ocean-50/50')}>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-slate-600">
                      {!item.readAt && <span className="mr-2 font-semibold text-ocean-700">New</span>}
                      {KINDS[item.kind] ?? item.kind} in {item.workspaceName}, <span title={formatDate(item.createdAt)}>{relativeTime(item.createdAt)}</span>
                    </p>
                    <Link
                      href={item.href}
                      onClick={() => {
                        // The page belongs to the workspace of the notification.
                        if (item.workspaceId !== workspace?.id) {
                          setWorkspaceId(item.workspaceId);
                          select(item.workspaceId);
                        }
                        if (!item.readAt) void read([item.id]);
                      }}
                      className="mt-0.5 inline-block break-words py-0.5 text-sm font-medium text-slate-900 underline decoration-slate-300 hover:text-ocean-700"
                    >
                      {item.title}
                    </Link>
                    {item.detail && <p className="mt-0.5 break-words text-sm text-slate-600">{item.detail}</p>}
                  </div>
                  {!item.readAt && (
                    <Button size="sm" variant="ghost" onClick={() => void read([item.id])}>
                      Mark as read<span className="sr-only">: {item.title}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
