'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AUTO_PROVIDER,
  CONNECTABLE_PROVIDERS,
  createAgentSchema,
  CLOUDFLARE_MODELS,
  DEFAULT_PROVIDER,
  PROVIDER_CATALOG,
  updateAgentSchema,
  type ModelChoice,
  type SkillDto,
} from '@orchestai/shared/client';
import { api, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { AgentProfileDto, AiConnectionDto, AiConnectionsResponse, ToolInfoDto } from '@/lib/types';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { ModelChoices, ModelInput } from '@/components/ModelChoices';
import { StatusBadge } from '@/components/StatusBadge';
import { useWorkspace } from '@/components/workspace';
import { getStoredUser } from '@/lib/api';

interface AgentFormState {
  name: string;
  description: string;
  systemPrompt: string;
  provider: AgentProfileDto['provider'];
  fallbacks: ModelChoice[];
  model: string;
  temperature: string;
  tools: string[];
  skills: Array<{ skillId: string; version: number | null }>;
  useMemory: boolean;
  enabled: boolean;
}

const EMPTY_FORM: AgentFormState = {
  name: '',
  description: '',
  systemPrompt: '',
  provider: DEFAULT_PROVIDER,
  model: CLOUDFLARE_MODELS[0],
  fallbacks: [],
  temperature: '',
  tools: [],
  skills: [],
  useMemory: true,
  enabled: true,
};

const DEFAULT_PROMPT =
  'You are a helpful general-purpose assistant. Answer clearly and concisely.';

export default function AgentsPage() {
  const [agents, setAgents] = useState<AgentProfileDto[] | null>(null);
  const [tools, setTools] = useState<ToolInfoDto[]>([]);
  const [skills, setSkills] = useState<SkillDto[]>([]);
  const [connections, setConnections] = useState<AiConnectionDto[]>([]);
  const [shared, setShared] = useState<AiConnectionsResponse['shared'] | null>(null);
  const { can } = useWorkspace();
  const canWrite = can('agents.write');
  const isPlatformAdmin = getStoredUser()?.role === 'admin';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AgentProfileDto | null>(null);
  const [form, setForm] = useState<AgentFormState>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deleting, setDeleting] = useState<AgentProfileDto | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [agentsResponse, toolsResponse, connectionsResponse, skillsResponse] = await Promise.all([
        api<{ agents: AgentProfileDto[] }>('/agents'),
        api<{ tools: ToolInfoDto[] }>('/tools'),
        api<AiConnectionsResponse>('/ai-connections'),
        api<{ skills: SkillDto[] }>('/skills'),
      ]);
      setSkills(skillsResponse.skills);
      setConnections(connectionsResponse.connections);
      setShared(connectionsResponse.shared);
      setAgents(agentsResponse.agents);
      setTools(toolsResponse.tools);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, model: shared?.model ?? EMPTY_FORM.model, systemPrompt: DEFAULT_PROMPT });
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (agent: AgentProfileDto) => {
    setEditing(agent);
    setForm({
      name: agent.name,
      description: agent.description,
      systemPrompt: agent.systemPrompt,
      provider: agent.provider,
      model: agent.model,
      fallbacks: agent.fallbacks,
      temperature: agent.temperature === null || agent.temperature === undefined ? '' : String(agent.temperature),
      tools: [...agent.tools],
      skills: agent.skills.map(({ skillId, version }) => ({ skillId, version })),
      useMemory: agent.useMemory,
      enabled: agent.enabled,
    });
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const openDuplicate = (agent: AgentProfileDto) => {
    openEdit(agent);
    setEditing(null);
    setForm((current) => ({ ...current, name: `${agent.name} copy`.slice(0, 80) }));
  };

  const toggleTool = (name: string) => {
    setForm((current) => ({
      ...current,
      tools: current.tools.includes(name)
        ? current.tools.filter((item) => item !== name)
        : [...current.tools, name],
    }));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});
    const temperatureValue = form.temperature.trim() === '' ? null : Number(form.temperature);
    const payload = {
      name: form.name,
      description: form.description,
      systemPrompt: form.systemPrompt,
      provider: form.provider,
      model: form.provider === AUTO_PROVIDER ? AUTO_PROVIDER : form.model,
      fallbacks: form.provider === AUTO_PROVIDER || form.provider === 'mock' ? [] : form.fallbacks,
      temperature: temperatureValue,
      tools: form.tools,
      skills: form.skills,
      useMemory: form.useMemory,
      enabled: form.enabled,
    };
    const schema = editing ? updateAgentSchema : createAgentSchema;
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join('.') || 'form';
        if (!errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await api(`/agents/${editing.id}`, { method: 'PATCH', body: parsed.data });
      } else {
        await api('/agents', { method: 'POST', body: parsed.data });
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (agent: AgentProfileDto) => {
    setActionError(null);
    try {
      await api(`/agents/${agent.id}`, { method: 'PATCH', body: { enabled: !agent.enabled } });
      await load();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const onDelete = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      await api(`/agents/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      await load();
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Agents"
        description="Agent profiles define the system instructions, model provider and the tools an agent may use."
        actions={canWrite && <Button onClick={openCreate}>New agent</Button>}
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}
      {actionError && (
        <div className="mb-5">
          <ErrorBanner message={actionError} />
        </div>
      )}

      {loading && !agents ? (
        <LoadingBlock label="Loading agents…" />
      ) : !agents || agents.length === 0 ? (
        <Card>
          <EmptyState
            title="No agents yet"
            description="Create an agent profile to start running tasks."
            action={canWrite && <Button onClick={openCreate}>Create an agent</Button>}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {agents.map((agent) => (
            <Card key={agent.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-900">{agent.name}</h2>
                    <StatusBadge status={agent.enabled ? 'enabled' : 'disabled'} />
                    {!agent.workspaceId && <span className="text-xs text-slate-500">Built-in</span>}
                  </div>
                  <p className="mt-1 text-sm text-slate-600">{agent.description || 'No description.'}</p>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-lg bg-slate-50 px-3 py-2">
                  <dt className="text-xs text-slate-500">Provider</dt>
                  <dd className="mt-0.5 font-medium text-slate-800">
                    {agent.provider === 'auto'
                      ? 'Automatic'
                      : agent.provider === 'mock'
                        ? 'Mock (test only)'
                        : PROVIDER_CATALOG[agent.provider].label}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 px-3 py-2">
                  <dt className="text-xs text-slate-500">Model</dt>
                  <dd className="mt-0.5 truncate font-mono text-xs font-medium text-slate-800">
                    {agent.provider === 'auto' ? 'Chosen per task' : agent.model}
                    {agent.fallbacks.length > 0 && ` + ${agent.fallbacks.length} fallback`}
                  </dd>
                </div>
              </dl>

              <div className="mt-3">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Tools</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {agent.tools.length === 0 ? (
                    <span className="text-xs text-slate-500">No tools</span>
                  ) : (
                    agent.tools.map((tool) => (
                      <span
                        key={tool}
                        className="rounded-md bg-ocean-50 px-2 py-0.5 font-mono text-xs text-ocean-700 ring-1 ring-inset ring-ocean-100"
                      >
                        {tool}
                      </span>
                    ))
                  )}
                </div>
              </div>

              {agent.skills.length > 0 && (
                <p className="mt-3 text-xs text-slate-500">
                  Skills:{' '}
                  {agent.skills
                    .map(({ name, version, enabled }) => `${name}${version ? ` (version ${version})` : ''}${enabled ? '' : ' (switched off)'}`)
                    .join(', ')}
                </p>
              )}

              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-700">
                  System instructions
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                  {agent.systemPrompt}
                </pre>
              </details>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                <span className="text-xs text-slate-500">Updated {formatDate(agent.updatedAt)}</span>
                <div className="flex items-center gap-1.5">
                  {canWrite && (
                    <Button variant="ghost" size="sm" onClick={() => openDuplicate(agent)}>
                      Duplicate<span className="sr-only"> {agent.name}</span>
                    </Button>
                  )}
                  {(agent.workspaceId ? canWrite : isPlatformAdmin) && (
                    <>
                  <Button variant="ghost" size="sm" onClick={() => void toggleEnabled(agent)}>
                    {agent.enabled ? 'Disable' : 'Enable'}
                    <span className="sr-only"> {agent.name}</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => openEdit(agent)}>
                    Edit<span className="sr-only"> {agent.name}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="!text-rose-600 hover:!bg-rose-50 hover:!text-rose-700"
                    onClick={() => {
                      setDeleteError(null);
                      setDeleting(agent);
                    }}
                  >
                    Delete<span className="sr-only"> {agent.name}</span>
                  </Button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit agent' : 'New agent'}
        description="Choose the provider, model and the tools this agent may request."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="agent-form" loading={saving}>
              {editing ? 'Save changes' : 'Create agent'}
            </Button>
          </>
        }
      >
        <form id="agent-form" onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="agent-name" error={fieldErrors.name}>
              <Input
                id="agent-name"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="e.g. Research Assistant"
                data-autofocus
              />
            </Field>
            <Field label="Description" htmlFor="agent-description" error={fieldErrors.description}>
              <Input
                id="agent-description"
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="What is this agent for?"
              />
            </Field>
          </div>

          <Field label="System instructions" htmlFor="agent-prompt" error={fieldErrors.systemPrompt}>
            <Textarea
              id="agent-prompt"
              value={form.systemPrompt}
              onChange={(event) => setForm({ ...form, systemPrompt: event.target.value })}
              className="min-h-[110px] font-mono text-xs"
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Provider" htmlFor="agent-provider" error={fieldErrors.provider}>
              <Select
                id="agent-provider"
                value={form.provider}
                onChange={(event) => {
                  const provider = event.target.value as AgentFormState['provider'];
                  setForm({ ...form, provider, model: provider === 'mock' ? 'mock-orchestrator' : provider === 'cloudflare' ? (shared?.model ?? CLOUDFLARE_MODELS[0]) : '' });
                }}
              >
                <option value={AUTO_PROVIDER}>Automatic (workspace routing)</option>
                {CONNECTABLE_PROVIDERS.map((provider) => (
                  <option key={provider} value={provider}>
                    {PROVIDER_CATALOG[provider].label}
                    {connections.some((connection) => connection.provider === provider) || (provider === 'cloudflare' && shared?.configured) ? '' : ' (not connected)'}
                  </option>
                ))}
                <option value="mock">Mock (test only, no real AI)</option>
              </Select>
            </Field>
            {form.provider === AUTO_PROVIDER ? (
              <p className="self-center text-xs text-slate-500">The model is chosen for each task from the routes on the Models page.</p>
            ) : (
              <Field
                label="Model"
                htmlFor="agent-model"
                error={fieldErrors.model}
                hint={form.provider === 'mock' ? 'Gives fixed test answers.' : 'Suggestions come from your last connection test.'}
              >
                <ModelInput
                  id="agent-model"
                  provider={form.provider}
                  value={form.model}
                  onChange={(model) => setForm({ ...form, model })}
                  connections={connections}
                />
              </Field>
            )}
            <Field label="Temperature (optional)" htmlFor="agent-temperature" error={fieldErrors.temperature}>
              <Input
                id="agent-temperature"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={form.temperature}
                onChange={(event) => setForm({ ...form, temperature: event.target.value })}
                placeholder="0.2"
              />
            </Field>
          </div>

          {form.provider !== AUTO_PROVIDER && form.provider !== 'mock' && (
            <div>
              <p className="text-sm font-medium text-slate-700">Fallback models (optional)</p>
              <p className="mb-2 mt-0.5 text-xs text-slate-500">Tried in order when the main model fails.</p>
              <ModelChoices
                id="agent-fallback"
                choices={form.fallbacks}
                onChange={(fallbacks) => setForm({ ...form, fallbacks })}
                connections={connections}
                max={3}
                addLabel="Add fallback"
              />
            </div>
          )}

          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Available tools</legend>
            <p className="mt-0.5 text-xs text-slate-500">
              The agent can use only the tools you select. Fewer tools mean less risk. The Tools page says which ones need approval.
            </p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {tools.map((tool) => (
                <label
                  key={tool.name}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-3 hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={form.tools.includes(tool.name)}
                    onChange={() => toggleTool(tool.name)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-ocean-600 focus:ring-ocean-500"
                  />
                  <span className="min-w-0">
                    <span className="block font-mono text-xs font-medium text-slate-800">{tool.name}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">{tool.description}</span>
                    {!tool.configured && (
                      <span className="mt-1 block text-xs font-medium text-amber-700">
                        Provider not configured: {tool.missingConfig.join(', ') || 'missing credentials'}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* Built-in agents belong to every workspace, so they cannot have skills. */}
          {(!editing || editing.workspaceId) && (
            <fieldset>
              <legend className="text-sm font-medium text-slate-700">Skills</legend>
              <p className="mt-0.5 text-xs text-slate-500">The agent loads a skill when a task fits its description.</p>
              {skills.every((skill) => skill.visibility === 'private') && (
                <p className="mt-2 text-xs text-slate-500">This workspace has no shared skills yet. Add one on the Skills page.</p>
              )}
              <div className="mt-2 space-y-2">
                {skills
                  .filter((skill) => skill.visibility === 'workspace')
                  .map((skill) => {
                    const chosen = form.skills.find(({ skillId }) => skillId === skill.id);
                    const others = form.skills.filter(({ skillId }) => skillId !== skill.id);
                    const missing = skill.current.tools.filter((tool) => !form.tools.includes(tool));
                    return (
                      <div key={skill.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 p-3">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(chosen)}
                            onChange={() =>
                              setForm({ ...form, skills: chosen ? others : [...others, { skillId: skill.id, version: null }] })
                            }
                            className="mt-0.5 h-4 w-4"
                          />
                          <span className="min-w-0">
                            <span className="block font-mono text-xs font-medium text-slate-800">
                              {skill.name}
                              {!skill.enabled && ' (switched off)'}
                            </span>
                            <span className="mt-0.5 block text-xs text-slate-500">{skill.current.description}</span>
                            {chosen && missing.length > 0 && (
                              <span className="mt-1 block text-xs font-medium text-amber-700">Also select: {missing.join(', ')}</span>
                            )}
                          </span>
                        </label>
                        {chosen && (
                          <Select
                            aria-label={`Version of ${skill.name}`}
                            className="!w-auto text-xs"
                            value={chosen.version ?? ''}
                            onChange={(event) =>
                              setForm({
                                ...form,
                                skills: [...others, { skillId: skill.id, version: event.target.value ? Number(event.target.value) : null }],
                              })
                            }
                          >
                            <option value="">Always newest</option>
                            {Array.from({ length: skill.currentVersion }, (_, index) => skill.currentVersion - index).map((version) => (
                              <option key={version} value={version}>
                                Version {version}
                              </option>
                            ))}
                          </Select>
                        )}
                      </div>
                    );
                  })}
              </div>
            </fieldset>
          )}

          <label className="flex items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={form.useMemory}
              onChange={(event) => setForm({ ...form, useMemory: event.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-ocean-600 focus:ring-ocean-500"
            />
            Agent gets the saved notes from Memory
          </label>

          <label className="flex items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-ocean-600 focus:ring-ocean-500"
            />
            Agent is enabled and can be selected for new tasks
          </label>

          {formError && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {formError}
            </p>
          )}
        </form>
      </Modal>

      <ConfirmDialog
        open={deleting !== null}
        title="Delete agent"
        confirmLabel="Delete agent"
        loading={deleteLoading}
        error={deleteError}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void onDelete()}
        description={
          <div className="space-y-2">
            <p>
              Delete the agent profile <span className="font-semibold text-slate-800">{deleting?.name}</span>? Agents used by
              existing tasks cannot be deleted; disable them instead.
            </p>
          </div>
        }
      />
    </div>
  );
}
