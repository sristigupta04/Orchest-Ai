'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createTaskSchema } from '@orchestai/shared/client';
import { api, errorMessage } from '@/lib/api';
import type { AgentProfileDto, ProjectDto, RunSummaryDto } from '@/lib/types';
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
  const router = useRouter();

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
      const { run } = await api<{ run: RunSummaryDto }>('/tasks', { method: 'POST', body: parsed.data });
      router.push(`/runs/${run.id}`);
    } catch (err) {
      setFormError(errorMessage(err));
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
        title="New task"
        description="Say what you need. You can watch the work, and agents ask you before they use a tool that needs approval."
      />

      {loadError && (
        <div className="mb-5">
          <ErrorBanner message={loadError} onRetry={() => void load()} />
        </div>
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
                      <span className="block text-xs text-slate-600">{help}</span>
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

              <Field label="Title" htmlFor="task-title" required error={fieldErrors.title}>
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
                required
                error={fieldErrors.description}
                hint="Say what the result should look like, and who it is for."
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
            <ol className="list-decimal space-y-3 p-5 pl-9 text-sm text-slate-600 marker:font-semibold marker:text-ocean-700">
              <li>The agent reads your instructions and the saved notes it may use.</li>
              <li>A team first shows you a plan. Nothing starts until you approve it.</li>
              <li>When a tool needs approval, the work waits for you. You find the question under Approvals.</li>
              <li>You get a notification when the result is ready. Every step stays in the logs.</li>
            </ol>
          </Card>
        </div>
      )}
    </div>
  );
}
