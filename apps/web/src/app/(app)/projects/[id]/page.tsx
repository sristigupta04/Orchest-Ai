'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { updateProjectSchema } from '@orchestai/shared/client';
import { api, errorMessage } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { AgentProfileDto, ProjectDto, RunStatus, TaskDto } from '@/lib/types';
import {
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
} from '@/components/ui';
import { LinkButton } from '@/components/LinkButton';
import { StatusBadge } from '@/components/StatusBadge';

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const projectId = params.id;

  const [project, setProject] = useState<ProjectDto | null>(null);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [agents, setAgents] = useState<AgentProfileDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [defaultAgentId, setDefaultAgentId] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('3');
  const [configError, setConfigError] = useState<string | null>(null);
  const [configFieldError, setConfigFieldError] = useState<string | null>(null);
  const [configSaved, setConfigSaved] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [projectResponse, agentsResponse] = await Promise.all([
        api<{ project: ProjectDto; tasks: TaskDto[] }>(`/projects/${projectId}`),
        api<{ agents: AgentProfileDto[] }>('/agents'),
      ]);
      setProject(projectResponse.project);
      setTasks(projectResponse.tasks);
      setAgents(agentsResponse.agents);
      setDefaultAgentId(projectResponse.project.config.defaultAgentId ?? '');
      setMaxAttempts(String(projectResponse.project.config.maxAttempts ?? 3));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveConfig = async (event: FormEvent) => {
    event.preventDefault();
    setConfigError(null);
    setConfigFieldError(null);
    setConfigSaved(false);
    const parsed = updateProjectSchema.safeParse({
      config: {
        defaultAgentId: defaultAgentId ? defaultAgentId : null,
        maxAttempts: Number(maxAttempts),
      },
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setConfigFieldError(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid configuration');
      return;
    }
    setSavingConfig(true);
    try {
      const response = await api<{ project: ProjectDto }>(`/projects/${projectId}`, {
        method: 'PATCH',
        body: parsed.data,
      });
      setProject((current) => (current ? { ...current, ...response.project } : response.project));
      setConfigSaved(true);
    } catch (err) {
      setConfigError(errorMessage(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const onDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await api(`/projects/${projectId}`, { method: 'DELETE' });
      router.replace('/projects');
    } catch (err) {
      setDeleteError(errorMessage(err));
      setDeleting(false);
    }
  };

  const startNewTask = () => {
    try {
      window.sessionStorage.setItem('orchestai.newTaskProjectId', projectId);
    } catch {
      // ignore storage errors
    }
    router.push('/tasks/new');
  };

  if (loading && !project) {
    return (
      <div>
        <PageHeader title="Project" />
        <LoadingBlock label="Loading project…" />
      </div>
    );
  }

  if (!project && error) {
    return (
      <div>
        <PageHeader title="Project" />
        <ErrorBanner message={error} onRetry={() => void load()} />
        <div className="mt-4">
          <LinkButton href="/projects" variant="secondary">
            Back to projects
          </LinkButton>
        </div>
      </div>
    );
  }

  if (!project) return null;

  return (
    <div>
      <div className="mb-2">
        <Link href="/projects" className="text-sm font-medium text-ocean-700 hover:text-ocean-800">
          ← Projects
        </Link>
      </div>
      <PageHeader
        title={project.name}
        description={project.description || 'No description.'}
        actions={
          <>
            <Button variant="danger-outline" onClick={() => setDeleteOpen(true)}>
              Delete
            </Button>
            <Button onClick={startNewTask}>New task in this project</Button>
          </>
        }
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-1">
          <CardHeader title="Project configuration" description="Defaults used when tasks are created in this project." />
          <form onSubmit={saveConfig} className="space-y-4 p-5" noValidate>
            <Field
              label="Default agent"
              htmlFor="default-agent"
              hint="Used when a task does not select an agent explicitly."
            >
              <Select id="default-agent" value={defaultAgentId} onChange={(event) => setDefaultAgentId(event.target.value)}>
                <option value="">No default (first enabled agent)</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                    {agent.enabled ? '' : ' (disabled)'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Max job attempts"
              htmlFor="max-attempts"
              error={configFieldError}
              hint="How many times the worker retries a failed job (1-5)."
            >
              <Input
                id="max-attempts"
                type="number"
                min={1}
                max={5}
                value={maxAttempts}
                onChange={(event) => setMaxAttempts(event.target.value)}
              />
            </Field>
            {configError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {configError}
              </p>
            )}
            {configSaved && (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
                Configuration saved.
              </p>
            )}
            <Button type="submit" loading={savingConfig}>
              Save configuration
            </Button>
          </form>
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 p-5 text-sm">
            <div>
              <p className="text-xs text-slate-500">Created</p>
              <p className="mt-0.5 text-slate-700">{formatDate(project.createdAt)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Updated</p>
              <p className="mt-0.5 text-slate-700">{formatDate(project.updatedAt)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Tasks</p>
              <p className="mt-0.5 font-medium text-slate-800">{project.taskCount ?? tasks.length}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Runs</p>
              <p className="mt-0.5 font-medium text-slate-800">{project.runCount ?? 0}</p>
            </div>
          </div>
        </Card>

        <Card className="xl:col-span-2">
          <CardHeader
            title="Task history"
            description="Tasks created in this project."
            action={
              <Button size="sm" onClick={startNewTask}>
                New task
              </Button>
            }
          />
          {tasks.length === 0 ? (
            <EmptyState
              title="No tasks in this project yet"
              description="Create a task to run an agent in this project."
              action={<Button onClick={startNewTask}>Create a task</Button>}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Task</th>
                    <th className="px-5 py-2.5 font-medium">Agent</th>
                    <th className="px-5 py-2.5 font-medium">Status</th>
                    <th className="px-5 py-2.5 font-medium">Created</th>
                    <th className="px-5 py-2.5 font-medium" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tasks.map((task) => {
                    const status: RunStatus = task.latestRun?.status ?? task.status;
                    return (
                      <tr key={task.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-800">{task.title}</p>
                          <p className="line-clamp-1 text-xs text-slate-400">{task.description}</p>
                        </td>
                        <td className="px-5 py-3 text-slate-600">{task.agentName ?? '—'}</td>
                        <td className="px-5 py-3">
                          <StatusBadge status={status} />
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                          {relativeTime(task.createdAt)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {task.latestRun ? (
                            <Link
                              href={`/runs/${task.latestRun.id}`}
                              className="whitespace-nowrap text-xs font-medium text-ocean-700 hover:text-ocean-800"
                            >
                              View run →
                            </Link>
                          ) : (
                            <span className="text-xs text-slate-400">No run</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete project"
        confirmLabel="Delete project"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void onDelete()}
        description={
          <div className="space-y-2">
            <p>
              Delete <span className="font-semibold text-slate-800">{project.name}</span> together with all its
              tasks, runs, logs and approval records? This cannot be undone.
            </p>
            {deleteError && <p className="text-sm font-medium text-rose-600">{deleteError}</p>}
          </div>
        }
      />
    </div>
  );
}
