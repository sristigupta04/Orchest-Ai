'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RUN_STATUSES } from '@orchestai/shared/client';
import { api, errorMessage } from '@/lib/api';
import { formatDuration, relativeTime, statusLabel } from '@/lib/format';
import type { ProjectDto, RunSummaryDto } from '@/lib/types';
import { Card, CardHeader, EmptyState, ErrorBanner, LoadingBlock, PageHeader, Select } from '@/components/ui';
import { LinkButton } from '@/components/LinkButton';
import { StatusBadge } from '@/components/StatusBadge';

export default function RunsPage() {
  const [runs, setRuns] = useState<RunSummaryDto[] | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [status, setStatus] = useState('all');
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (silent = false) => {
    try {
      const query = new URLSearchParams({ limit: '50' });
      if (status !== 'all') query.set('status', status);
      if (projectId) query.set('projectId', projectId);
      const response = await api<{ runs: RunSummaryDto[] }>(`/runs?${query.toString()}`);
      setRuns(response.runs);
      setError(null);
    } catch (err) {
      if (!silent) setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [status, projectId]);

  useEffect(() => {
    void api<{ projects: ProjectDto[] }>('/projects')
      .then((response) => setProjects(response.projects))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setLoading(true);
    void load();
    const timer = setInterval(() => void load(true), 4000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Agent runs"
        description="Every task execution creates an agent run. The list refreshes automatically while you watch."
        actions={<LinkButton href="/tasks/new">New task</LinkButton>}
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      <Card>
        <CardHeader
          title="Run history"
          description="Filter by status or project."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="filter-status">
                Status
              </label>
              <Select
                id="filter-status"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
                className="w-40 py-1.5 text-xs"
              >
                <option value="all">All statuses</option>
                {RUN_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {statusLabel(value)}
                  </option>
                ))}
              </Select>
              <label className="sr-only" htmlFor="filter-project">
                Project
              </label>
              <Select
                id="filter-project"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                className="w-44 py-1.5 text-xs"
              >
                <option value="">All projects</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </Select>
            </div>
          }
        />

        <p role="status" className="sr-only">
          {runs && !loading ? `${runs.length} ${runs.length === 1 ? 'run' : 'runs'} shown` : ''}
        </p>
        {loading && !runs ? (
          <LoadingBlock label="Loading runs…" />
        ) : !runs || runs.length === 0 ? (
          <EmptyState
            title="No runs match this filter"
            description="Create a task or change the filter to see agent runs."
            action={<LinkButton href="/tasks/new">Create a task</LinkButton>}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Task</th>
                  <th className="px-5 py-2.5 font-medium">Project</th>
                  <th className="px-5 py-2.5 font-medium">Agent</th>
                  <th className="px-5 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium">Attempt</th>
                  <th className="px-5 py-2.5 font-medium">Duration</th>
                  <th className="px-5 py-2.5 font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <Link href={`/runs/${run.id}`} className="font-medium text-slate-800 hover:text-ocean-700">
                        {run.taskTitle ?? run.taskId}
                      </Link>
                      <p className="font-mono text-[11px] text-slate-500">{run.id}</p>
                    </td>
                    <td className="px-5 py-3 text-slate-600">{run.projectName ?? '—'}</td>
                    <td className="px-5 py-3 text-slate-600">{run.agentName ?? '—'}</td>
                    <td className="px-5 py-3">
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      {run.attempt + 1}/{run.maxAttempts}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                      {run.startedAt ? formatDuration(run.startedAt, run.finishedAt ?? undefined) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500" title={run.createdAt}>
                      {relativeTime(run.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
