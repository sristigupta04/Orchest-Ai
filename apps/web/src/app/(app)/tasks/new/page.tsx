'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createTaskSchema } from '@orchestai/shared/client';
import { api, errorMessage } from '@/lib/api';
import type { AgentProfileDto, ProjectDto, RunSummaryDto, TaskDto } from '@/lib/types';
import {
  Button,
  Card,
  CardHeader,
  cx,
  ErrorBanner,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { LinkButton } from '@/components/LinkButton';
import { useWorkspace } from '@/components/workspace';
import { StatusBadge } from '@/components/StatusBadge';

interface CreatedResult {
  task: TaskDto;
  run: RunSummaryDto;
}

export default function NewTaskPage() {
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [agents, setAgents] = useState<AgentProfileDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [projectId, setProjectId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [mode, setMode] = useState<'single' | 'team'>('single');
  const [teamAgentIds, setTeamAgentIds] = useState<string[]>([]);
  const { can } = useWorkspace();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [params, setParams] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedResult | null>(null);

  const load = useCallback(async () => {
    try {
      const [projectsResponse, agentsResponse] = await Promise.all([
        api<{ projects: ProjectDto[] }>('/projects'),
        api<{ agents: AgentProfileDto[] }>('/agents'),
      ]);
      setProjects(projectsResponse.projects);
      setAgents(agentsResponse.agents);
      let preselect = '';
      try {
        preselect = window.sessionStorage.getItem('orchestai.newTaskProjectId') ?? '';
        window.sessionStorage.removeItem('orchestai.newTaskProjectId');
      } catch {
        preselect = '';
      }
      const projectExists = projectsResponse.projects.some((project) => project.id === preselect);
      setProjectId(projectExists ? preselect : (projectsResponse.projects[0]?.id ?? ''));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const enabledAgents = agents.filter((agent) => agent.enabled);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    let input: Record<string, unknown> | undefined;
    if (params.trim() !== '') {
      try {
        const parsedParams = JSON.parse(params) as unknown;
        if (typeof parsedParams !== 'object' || parsedParams === null || Array.isArray(parsedParams)) {
          setFieldErrors({ params: 'Parameters must be a JSON object, for example {"topic":"ai"}.' });
          return;
        }
        input = parsedParams as Record<string, unknown>;
      } catch {
        setFieldErrors({ params: 'Parameters are not valid JSON.' });
        return;
      }
    }

    const parsed = createTaskSchema.safeParse({
      projectId,
      title,
      description,
      mode,
      ...(mode === 'team' ? { teamAgentIds } : {}),
      ...(agentId ? { agentId } : {}),
      ...(input ? { input } : {}),
    });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join('.') || 'form';
        if (!errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    try {
      const response = await api<CreatedResult>('/tasks', { method: 'POST', body: parsed.data });
      setCreated({ task: response.task, run: response.run });
      setTitle('');
      setDescription('');
      setParams('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !projects) {
    return (
      <div>
        <PageHeader title="New task" />
        <LoadingBlock label="Loading projects and agents…" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Create a task"
        description="A task starts an agent run. The worker picks up the job from RabbitMQ, calls the model and pauses for approval when a tool needs human permission."
      />

      {loadError && (
        <div className="mb-5">
          <ErrorBanner message={loadError} onRetry={() => void load()} />
        </div>
      )}

      {created && (
        <Card className="mb-6 border-emerald-200 bg-emerald-50/60">
          <div className="flex flex-wrap items-start justify-between gap-4 p-5">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-emerald-900">Task created and queued</p>
              <p className="mt-1 break-words text-sm text-emerald-800">
                <span className="font-medium">{created.task.title}</span> — run{' '}
                <span className="font-mono text-xs">{created.run.id}</span>
              </p>
              <div className="mt-2">
                <StatusBadge status={created.run.status} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <LinkButton href={`/runs/${created.run.id}`} variant="secondary">
                View run
              </LinkButton>
            </div>
          </div>
        </Card>
      )}

      {projects && projects.length === 0 ? (
        <Card>
          <div className="p-6 text-center">
            <p className="text-sm font-semibold text-slate-800">You need a project first</p>
            <p className="mt-1 text-sm text-slate-500">Create a project, then come back to create a task.</p>
            <div className="mt-4">
              <LinkButton href="/projects">Go to projects</LinkButton>
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <CardHeader title="Task details" description="Describe what the agent should do." />
            <form onSubmit={onSubmit} className="space-y-4 p-5" noValidate>
              <fieldset className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-1.5 text-sm font-medium text-slate-700">Who does the work?</legend>
                {(
                  [
                    ['single', 'One agent', 'Best for a single question or job. Uses the fewest tokens.'],
                    ['team', 'A team of agents', 'A lead agent makes a plan. You approve it, then several agents do the steps.'],
                  ] as const
                ).map(([value, label, help]) => (
                  <label
                    key={value}
                    className={cx(
                      'flex cursor-pointer gap-3 rounded-lg border p-3',
                      mode === value ? 'border-ocean-500 bg-ocean-50' : 'border-slate-200 hover:bg-slate-50',
                    )}
                  >
                    <input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="mt-1" />
                    <span>
                      <span className="block text-sm font-medium text-slate-800">{label}</span>
                      <span className="block text-xs text-slate-500">{help}</span>
                    </span>
                  </label>
                ))}
              </fieldset>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Project" htmlFor="task-project" error={fieldErrors.projectId}>
                  <Select id="task-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                    {(projects ?? []).map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={mode === 'team' ? 'Lead agent' : 'Agent'}
                  htmlFor="task-agent"
                  error={fieldErrors.agentId}
                  hint={
                    mode === 'team'
                      ? 'Makes the plan and writes the final answer.'
                      : 'The project default agent is used when none is selected.'
                  }
                >
                  <Select id="task-agent" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                    <option value="">Project default agent</option>
                    {enabledAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name} ({agent.provider === 'auto' ? 'automatic model' : `${agent.provider}/${agent.model}`})
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {mode === 'team' && (
                <fieldset>
                  <legend className="text-sm font-medium text-slate-700">Agents the plan may use</legend>
                  <p className="text-xs text-slate-500">
                    All enabled agents when none is selected. The planner reads each agent's description to assign work.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                    {enabledAgents.map((agent) => (
                      <label key={agent.id} className="flex items-center gap-2 text-sm text-slate-700">
                        <input
                          type="checkbox"
                          checked={teamAgentIds.includes(agent.id)}
                          onChange={(event) =>
                            setTeamAgentIds(
                              event.target.checked
                                ? [...teamAgentIds, agent.id]
                                : teamAgentIds.filter((item) => item !== agent.id),
                            )
                          }
                        />
                        {agent.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              <Field label="Title" htmlFor="task-title" error={fieldErrors.title}>
                <Input
                  id="task-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="e.g. Research recent AI orchestration trends"
                  maxLength={160}
                />
              </Field>

              <Field
                label="Instructions"
                htmlFor="task-description"
                error={fieldErrors.description}
                hint='Tip: with the mock provider, start the instructions with "Search: <query>" to request the web_search tool and trigger the approval workflow.'
              >
                <Textarea
                  id="task-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Describe the task for the agent…"
                  className="min-h-[140px]"
                  maxLength={8000}
                />
              </Field>

              <Field
                label="Parameters (JSON, optional)"
                htmlFor="task-params"
                error={fieldErrors.params}
                hint='Optional key/value data passed to the agent, for example {"topic":"ai"}'
              >
                <Textarea
                  id="task-params"
                  value={params}
                  onChange={(event) => setParams(event.target.value)}
                  placeholder='{"topic": "ai"}'
                  className="min-h-[72px] font-mono text-xs"
                />
              </Field>

              {formError && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  {formError}
                </p>
              )}

              <div className="flex items-center gap-2">
                <Button type="submit" loading={submitting} disabled={!can('tasks.create')}>
                  Create task and run
                </Button>
                {!can('tasks.create') && <span className="text-sm text-slate-500">Your role cannot start tasks.</span>}
                <Link href="/runs" className="text-sm font-medium text-ocean-700 hover:text-ocean-800">
                  View runs
                </Link>
              </div>
            </form>
          </Card>

          <Card>
            <CardHeader title="How it works" />
            <ol className="space-y-3 p-5 text-sm text-slate-600">
              <li className="flex gap-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-xs font-semibold text-ocean-700">1</span>
                <span>The API creates the task and a queued agent run.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-xs font-semibold text-ocean-700">2</span>
                <span>A job is published to RabbitMQ. The worker consumes it and starts the run.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-xs font-semibold text-ocean-700">3</span>
                <span>The agent, or the workspace's model routes, decide which AI model is called.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 text-xs font-semibold text-amber-700">4</span>
                <span>Tools that require approval pause the run until you approve or reject them in the approval inbox.</span>
              </li>
              <li className="flex gap-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-700">5</span>
                <span>The run completes with the final response, logs and tool history.</span>
              </li>
            </ol>
          </Card>
        </div>
      )}
    </div>
  );
}
