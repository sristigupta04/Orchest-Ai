'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { DashboardStatsDto, ServiceStatusDto, SystemServicesDto } from '@/lib/types';
import {
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
  Skeleton,
  StatCard,
} from '@/components/ui';
import { BarChart } from '@/components/BarChart';
import { FirstSteps } from '@/components/FirstSteps';
import { LinkButton } from '@/components/LinkButton';
import { StatusBadge } from '@/components/StatusBadge';

export default function DashboardPage() {
  const [stats, setStats] = useState<DashboardStatsDto | null>(null);
  const [services, setServices] = useState<ServiceStatusDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [statsResponse, servicesResponse] = await Promise.all([
        api<DashboardStatsDto>('/dashboard/stats'),
        api<SystemServicesDto>('/system/services'),
      ]);
      setStats(statsResponse);
      setServices(servicesResponse.services);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 8000);
    return () => clearInterval(timer);
  }, [load]);

  if (loading && !stats) {
    return (
      <div>
        <PageHeader title="Overview" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-28" />
          ))}
        </div>
        <LoadingBlock />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Overview"
        description="Runs, approvals and the state of this workspace."
        actions={
          <>
            <LinkButton href="/runs" variant="secondary">
              View all runs
            </LinkButton>
            <LinkButton href="/tasks/new">New task</LinkButton>
          </>
        }
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      {stats && (
        <>
          <FirstSteps setup={stats.setup} />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <StatCard label="Projects" value={stats.projects} hint="In this workspace" href="/projects" />
            <StatCard label="Agent runs" value={stats.totalRuns} hint="Since the start" accent="ocean" />
            <StatCard
              label="Running tasks"
              value={stats.runningTasks}
              hint="Queued, running or awaiting approval"
              accent="amber"
            />
            <StatCard label="Completed tasks" value={stats.completedTasks} hint="Finished successfully" accent="emerald" />
            <StatCard label="Failed tasks" value={stats.failedTasks} hint="Ended with an error" accent="rose" />
            <StatCard
              label="Pending approvals"
              value={stats.pendingApprovals}
              hint="Waiting for a decision"
              accent="amber"
              href="/approvals"
            />
          </div>

          {stats.totalRuns > 0 && (
            <div className="mt-6">
              <BarChart
                title="Runs per day"
                description="The last 14 days in UTC. Chats are not counted."
                series={[
                  { name: 'Completed', color: '#1279b8' },
                  { name: 'Failed, rejected or cancelled', color: '#e11d48' },
                ]}
                days={stats.daily.map(({ day, completed, failed }) => ({ day, values: [completed, failed] }))}
              />
            </div>
          )}

          {services && (
            <Card className="mt-6">
              <CardHeader
                title="System service status"
                description="Live health of the local infrastructure."
                action={
                  <Link href="/system" className="text-xs font-medium text-ocean-700 hover:text-ocean-800">
                    View details →
                  </Link>
                }
              />
              <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
                {services.map((service) => (
                  <div key={service.name} className="rounded-lg border border-slate-200 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium capitalize text-slate-800">{service.name}</p>
                      <StatusBadge status={service.status} />
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs text-slate-500">{service.detail}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader
                title="Recent agent runs"
                description="The latest runs across your projects."
                action={
                  <Link href="/runs" className="text-xs font-medium text-ocean-700 hover:text-ocean-800">
                    All runs →
                  </Link>
                }
              />
              {stats.recentRuns.length === 0 ? (
                <EmptyState
                  title="No agent runs yet"
                  description="Create a task to start your first agent run."
                  action={<LinkButton href="/tasks/new">Create a task</LinkButton>}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-5 py-2.5 font-medium">Task</th>
                        <th className="px-5 py-2.5 font-medium">Project</th>
                        <th className="px-5 py-2.5 font-medium">Status</th>
                        <th className="px-5 py-2.5 font-medium">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {stats.recentRuns.map((run) => (
                        <tr key={run.id} className="hover:bg-slate-50">
                          <td className="px-5 py-3">
                            <Link href={`/runs/${run.id}`} className="font-medium text-slate-800 hover:text-ocean-700">
                              {run.taskTitle ?? run.taskId}
                            </Link>
                            <p className="text-xs text-slate-500">{run.agentName ?? 'Agent'}</p>
                          </td>
                          <td className="px-5 py-3 text-slate-600">{run.projectName ?? '—'}</td>
                          <td className="px-5 py-3">
                            <StatusBadge status={run.status} />
                          </td>
                          <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                            {relativeTime(run.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card>
              <CardHeader title="Recent execution activity" description="Latest log entries from your runs." />
              {stats.recentActivity.length === 0 ? (
                <EmptyState title="No activity yet" description="Logs appear when runs start processing." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {stats.recentActivity.map((entry) => (
                    <li key={entry.id} className="px-5 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <StatusBadge status={entry.level} withDot={false} />
                        <span className="text-xs text-slate-500" title={formatDate(entry.createdAt)}>
                          {relativeTime(entry.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm leading-snug text-slate-700">{entry.message}</p>
                      <Link
                        href={`/runs/${entry.runId}`}
                        className="mt-1 inline-block text-xs font-medium text-ocean-700 hover:text-ocean-800"
                      >
                        Open run<span className="sr-only">: {entry.message}</span> →
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
