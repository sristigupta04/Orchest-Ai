'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RUN_STATUSES } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatDate, relativeTime, statusLabel } from '@/lib/format';
import type { RunSummaryDto, TaskDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { LinkButton } from '@/components/LinkButton';
import { ProjectField, query, SearchField } from '@/components/filters';
import { StatusBadge } from '@/components/StatusBadge';
import { Button, Card, EmptyState, ErrorBanner, Field, LoadingBlock, PageHeader, Select } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

type Task = TaskDto & { latestRun: (RunSummaryDto & { workflowId?: string | null }) | null };

export default function TasksPage() {
  const router = useRouter();
  const { can } = useWorkspace();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [projectId, setProjectId] = useState('');
  const { data, error, reload } = useResource<{ tasks: Task[] }>(`/tasks?${query({ limit: 100, q, status, projectId })}`);
  const action = useAction();
  useEffect(() => {
    const timer = setInterval(() => void reload(), 8000);
    return () => clearInterval(timer);
  }, [reload]);
  const again = (task: Task) =>
    void action.run(async () => {
      const { run } = await api<{ run: { id: string } }>(`/tasks/${task.id}/runs`, { method: 'POST' });
      router.push(`/runs/${run.id}`);
    });
  const filtered = Boolean(q || status || projectId);
  return (
    <div>
      <PageHeader
        title="Tasks"
        description="The jobs your team gave to agents, with the latest run of each. The newest 100 are shown."
        actions={can('tasks.create') && <LinkButton href="/tasks/new">New task</LinkButton>}
      />
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <SearchField id="task-search" label="Search title and instructions" onSearch={setQ} />
        <Field label="Status" htmlFor="task-status">
          <Select id="task-status" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {RUN_STATUSES.map((value) => (
              <option key={value} value={value}>
                {statusLabel(value)}
              </option>
            ))}
          </Select>
        </Field>
        <ProjectField id="task-project" value={projectId} onChange={setProjectId} />
      </div>
      {(error || action.error) && <div className="mb-5"><ErrorBanner message={(error ?? action.error)!} onRetry={() => void reload()} /></div>}
      {!data && !error && <LoadingBlock label="Loading tasks…" />}
      {data && (
        <Card>
          {data.tasks.length === 0 ? (
            filtered ? (
              <EmptyState title="No task matches these filters" />
            ) : (
              <EmptyState title="No tasks yet" description="Give an agent something to do." action={can('tasks.create') && <LinkButton href="/tasks/new">New task</LinkButton>} />
            )
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.tasks.map((task) => {
                const run = task.latestRun;
                const done = ['completed', 'failed', 'rejected', 'cancelled'].includes(task.status);
                return (
                  <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                    <div className="min-w-0 flex-1 basis-64">
                      {run ? (
                        <Link href={`/runs/${run.id}`} className="inline-block py-0.5 text-sm font-medium text-slate-900 hover:text-ocean-700 hover:underline">
                          {task.title}
                        </Link>
                      ) : (
                        <p className="text-sm font-medium text-slate-900">{task.title}</p>
                      )}
                      {task.description && <p className="line-clamp-1 text-sm text-slate-600">{task.description}</p>}
                      <p className="mt-0.5 text-xs text-slate-500">
                        {run?.workflowId ? 'Workflow' : task.agentName} in {task.projectName}, <span title={formatDate(task.createdAt)}>{relativeTime(task.createdAt)}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusBadge status={task.status} />
                      {done && !run?.workflowId && can('tasks.create') && (
                        <Button size="sm" variant="secondary" disabled={action.busy} onClick={() => again(task)}>
                          Run again<span className="sr-only">: {task.title}</span>
                        </Button>
                      )}
                      {run?.workflowId && (
                        <LinkButton size="sm" variant="secondary" href={`/workflows/${run.workflowId}`}>
                          Open workflow<span className="sr-only">: {task.title}</span>
                        </LinkButton>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
