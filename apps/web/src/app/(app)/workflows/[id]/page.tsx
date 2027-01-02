'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { branchesOf, newNode, WORKFLOW_MAX_STEPS, WORKFLOW_STEP_TYPES, workflowDefinitionSchema, workflowProblems, type WorkflowDefinition, type WorkflowStepType } from '@orchestai/shared/client';
import { api, API_BASE, errorMessage } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { RunSummaryDto, WorkflowDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { StatusBadge } from '@/components/StatusBadge';
import { Button, Card, CardHeader, ConfirmDialog, cx, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { StartDialog } from '@/components/workflow/StartDialog';
import { StepSettings, loadEditorData, type EditorData } from '@/components/workflow/StepSettings';
import { arrange, connect, removeStep, STEP_INFO } from '@/components/workflow/steps';

const Canvas = dynamic(() => import('@/components/workflow/Canvas'), { ssr: false, loading: () => <LoadingBlock label="Loading canvas…" /> });
const SAVE_DELAY_MS = 1000;
type Saving = { state: 'saved' | 'saving' } | { state: 'error'; message: string };
type WorkflowRunRow = RunSummaryDto & { version: number | null; trigger: string };

export default function WorkflowPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useWorkspace();
  const canEdit = can('agents.write');
  const [workflow, setWorkflow] = useState<WorkflowDto | null>(null);
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const [past, setPast] = useState<WorkflowDefinition[]>([]);
  const [data, setData] = useState<EditorData>({ agents: [], tools: [], keys: [], connections: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Saving>({ state: 'saved' });
  const [dialog, setDialog] = useState<'test' | 'run' | 'publish' | 'details' | 'delete' | null>(null);
  const [layout, setLayout] = useState(0);
  const [note, setNote] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const action = useAction();
  const runs = useResource<{ runs: WorkflowRunRow[] }>(`/workflows/${id}/runs`);

  /** The draft as the server has it, and its revision. */
  const saved = useRef<{ draft: WorkflowDefinition | null; revision: number }>({ draft: null, revision: 0 });
  const current = useRef<WorkflowDefinition | null>(null);
  current.current = draft;

  const show = useCallback((next: WorkflowDto) => {
    saved.current = { draft: next.draft, revision: next.revision };
    setWorkflow(next);
    setDraft(next.draft);
    setSaving({ state: 'saved' });
  }, []);
  const load = useCallback(async () => {
    try {
      const [response, editor] = await Promise.all([api<{ workflow: WorkflowDto }>(`/workflows/${id}`), loadEditorData()]);
      setData(editor);
      show(response.workflow);
      setPast([]);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [id, show]);
  useEffect(() => void load(), [load]);

  const moving = useRef(false);
  const panel = useRef<HTMLDivElement>(null);

  /** One save at a time, so that revisions stay in order. */
  const running = useRef<Promise<void> | null>(null);
  const save = useCallback(async (): Promise<void> => {
    await running.current;
    const next = current.current;
    if (!next || next === saved.current.draft) return;
    const parsed = workflowDefinitionSchema.safeParse(next);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const step = next.nodes[Number(issue.path[1])];
      setSaving({ state: 'error', message: `${step ? `${step.name || 'A step without a name'}: ` : ''}${issue.message}` });
      throw new Error('The draft could not be saved.');
    }
    setSaving({ state: 'saving' });
    const job = api<{ workflow: WorkflowDto }>(`/workflows/${id}`, { method: 'PATCH', body: { draft: next, revision: saved.current.revision } }).then(({ workflow: answer }) => {
      saved.current = { draft: next, revision: answer.revision };
      setWorkflow(answer);
      setSaving({ state: 'saved' });
    });
    running.current = job.catch(() => undefined);
    try {
      await job;
    } catch (error) {
      setSaving({ state: 'error', message: errorMessage(error) });
      throw error;
    }
  }, [id]);

  useEffect(() => {
    if (!draft || draft === saved.current.draft || !canEdit) return;
    const timer = setTimeout(() => void save().catch(() => undefined), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, save, canEdit]);
  // Leaving the page within the waiting time must not lose the last change.
  useEffect(() => () => void save().catch(() => undefined), [save]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (current.current !== saved.current.draft) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  if (!workflow || !draft) {
    return (
      <div>
        <PageHeader title="Workflow" />
        {loadError ? <ErrorBanner message={loadError} onRetry={() => void load()} /> : <LoadingBlock />}
      </div>
    );
  }

  const edit = (next: WorkflowDefinition, options: { moving?: boolean } = {}) => {
    if (!canEdit) return;
    // Many small moves are one step back.
    if (!options.moving || !moving.current) setPast((list) => [...list.slice(-49), draft]);
    moving.current = Boolean(options.moving);
    setDraft(next);
  };
  const addStep = (type: WorkflowStepType) => {
    let number = 1;
    while (draft.nodes.some((node) => node.id === `${type}_${number}`)) number += 1;
    const stepId = `${type}_${number}`;
    const from = draft.nodes.find((node) => node.id === selected) ?? draft.nodes.find((node) => node.type === 'trigger');
    const column = (from?.position.x ?? 0) + 290;
    let y = from?.position.y ?? 0;
    while (draft.nodes.some(({ position }) => Math.abs(position.x - column) < 230 && Math.abs(position.y - y) < 100)) y += 140;
    const node = newNode(type, stepId, number > 1 ? `${STEP_INFO[type].label} ${number}` : STEP_INFO[type].label, { x: column, y });
    let next: WorkflowDefinition = { ...draft, nodes: [...draft.nodes, node] };
    // A free exit of the selected step leads to the new one.
    const exit = from && branchesOf(from).find((branch) => !draft.edges.some((edge) => edge.source === from.id && edge.branch === branch));
    if (from && exit !== undefined) next = connect(next, from.id, exit, stepId);
    edit(next);
    setSelected(stepId);
    setLayout(layout + 1);
  };
  const remove = (stepId: string) => {
    edit(removeStep(draft, stepId));
    setSelected(null);
    panel.current?.focus({ preventScroll: true });
  };
  const act = (task: () => Promise<void>) => action.run(task);
  const post = (path: string, method: 'POST' | 'PUT' = 'POST', body?: object) =>
    act(async () => {
      await save();
      show((await api<{ workflow: WorkflowDto }>(`/workflows/${id}${path}`, { method, ...(body ? { body } : {}) })).workflow);
    });

  const unsaved = draft !== saved.current.draft;
  const problems = unsaved ? workflowProblems(draft) : workflow.problems;
  const node = draft.nodes.find((step) => step.id === selected);
  const trigger = draft.nodes.find((step) => step.type === 'trigger');
  const general = problems.filter(({ stepId }) => stepId === null);
  const published = workflow.publishedTrigger;

  return (
    <div>
      <Link href="/workflows" className="text-sm font-medium text-ocean-700 hover:underline">
        ← Workflows
      </Link>
      <PageHeader
        title={workflow.name}
        description={`${workflow.projectName} · ${workflow.publishedVersion ? `version ${workflow.publishedVersion} published${workflow.changedSincePublish || unsaved ? ', the draft is different' : ''}` : 'only a draft'}`}
        actions={
          <>
            {canEdit && (
              <span role="status" className={cx('text-xs', saving.state === 'error' ? 'font-medium text-rose-700' : 'text-slate-600')}>
                {saving.state === 'error' ? `Not saved. ${saving.message}` : saving.state === 'saving' || unsaved ? 'Saving…' : 'Saved'}
              </span>
            )}
            {canEdit && (
              <Button variant="secondary" onClick={() => setDialog('details')}>
                Details
              </Button>
            )}
            {canEdit && (
              <Button
                variant="secondary"
                disabled={past.length === 0}
                onClick={() => {
                  setDraft(past.at(-1)!);
                  setPast(past.slice(0, -1));
                }}
              >
                Undo
              </Button>
            )}
            {can('tasks.create') && (
              <Button variant="secondary" disabled={problems.length > 0} title={problems.length > 0 ? 'Fix the problems first' : undefined} onClick={() => void act(save).then((ok) => ok && setDialog('test'))}>
                Test draft
              </Button>
            )}
            {canEdit && (
              <Button variant={workflow.publishedVersion && !workflow.changedSincePublish && !unsaved ? 'secondary' : 'primary'} disabled={problems.length > 0 || (!workflow.changedSincePublish && !unsaved)} onClick={() => setDialog('publish')}>
                Publish
              </Button>
            )}
            {can('tasks.create') && published && <Button onClick={() => setDialog('run')}>Run version {workflow.publishedVersion}</Button>}
          </>
        }
      />
      {action.error && dialog === null && (
        <div className="mb-4">
          <ErrorBanner message={action.error} />
        </div>
      )}
      {saving.state === 'error' && saving.message.includes('Reload') && (
        <div className="mb-4">
          <ErrorBanner message={saving.message} onRetry={() => void load()} />
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0 overflow-hidden">
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
              <Select acts aria-label="Add a step" value="" disabled={draft.nodes.length >= WORKFLOW_MAX_STEPS} className="!w-52" onChange={(event) => addStep(event.target.value as WorkflowStepType)}>
                <option value="">Add a step…</option>
                {WORKFLOW_STEP_TYPES.filter((type) => type !== 'trigger').map((type) => (
                  <option key={type} value={type}>
                    {STEP_INFO[type].label}: {STEP_INFO[type].hint}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" onClick={() => {
                  edit(arrange(draft));
                  setLayout(layout + 1);
                }}>
                Arrange
              </Button>
              <p className="text-xs text-slate-600">Drag from a blue dot to connect two steps.</p>
            </div>
          )}
          <div className="h-[320px] bg-slate-50 md:h-[420px] xl:h-[620px]">
            <Canvas
              definition={draft}
              problems={new Set(problems.flatMap(({ stepId }) => stepId ?? []))}
              selected={selected}
              layout={layout}
              onSelect={setSelected}
              {...(canEdit ? { onChange: edit, onRemove: remove } : {})}
            />
          </div>
        </Card>
        <Card ref={panel} tabIndex={-1} role="region" aria-label={node ? `Settings of ${node.name || 'the step'}` : 'Steps'} className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ocean-600 xl:max-h-[680px] xl:overflow-y-auto">
          {node ? (
            <>
              <CardHeader
                title={node.name || 'Step'}
                description={STEP_INFO[node.type].label}
                action={
                  <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
                    All steps
                  </Button>
                }
              />
              <div className="p-5">
                <StepSettings
                  key={node.id}
                  definition={draft}
                  node={node}
                  data={data}
                  problems={problems.filter(({ stepId }) => stepId === node.id).map(({ message }) => message)}
                  readOnly={!canEdit}
                  onChange={edit}
                  onRemove={() => remove(node.id)}
                />
              </div>
            </>
          ) : (
            <>
              <CardHeader title="Steps" description={problems.length === 0 ? 'Ready to publish.' : `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} to fix before publishing.`} />
              {general.length > 0 && (
                <ul className="m-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {general.map(({ message }) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              )}
              <ul className="divide-y divide-slate-100">
                {draft.nodes.map((step) => {
                  const own = problems.filter(({ stepId }) => stepId === step.id);
                  return (
                    <li key={step.id}>
                      <button type="button" onClick={() => setSelected(step.id)} className="w-full px-5 py-3 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ocean-500">
                        <span className="block text-sm font-medium text-slate-900">{step.name}</span>
                        <span className="block text-xs text-slate-600">{STEP_INFO[step.type].label}</span>
                        {own.map(({ message }) => (
                          <span key={message} className="block text-xs text-amber-800">
                            {message}
                          </span>
                        ))}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Card>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        {published && published.kind !== 'manual' && (
          <Card className="xl:col-span-2">
            <CardHeader
              title={published.kind === 'schedule' ? 'Schedule' : 'Webhook'}
              description={workflow.active ? 'On. Runs use the access of the person who turned it on or published last.' : 'Off'}
              action={
                canEdit && (
                  <Button size="sm" variant={workflow.active ? 'secondary' : 'primary'} loading={action.busy} onClick={() => void post('/active', 'PUT', { active: !workflow.active })}>
                    {workflow.active ? 'Turn off' : 'Turn on'}
                  </Button>
                )
              }
            />
            <div className="space-y-3 p-5 text-sm text-slate-700">
              {workflow.triggerError && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">Turned off: {workflow.triggerError}</p>}
              {published.kind === 'schedule' ? (
                <p>{workflow.nextRunAt ? `Next run: ${formatDate(workflow.nextRunAt)}` : `Planned: ${published.cron} (${published.timezone})`}</p>
              ) : (
                <>
                  <p>
                    Send a POST request with a JSON object to <code className="break-all rounded bg-slate-100 px-1">{`${API_BASE}${workflow.webhookPath}`}</code>. Fields: {published.fields.map(({ name }) => name).join(', ') || 'none'}.
                  </p>
                  <p>
                    Header <code>x-orchestai-timestamp</code>: Unix time in seconds. Header <code>x-orchestai-signature</code>: <code>sha256=</code> and the HMAC-SHA256 (hex) of timestamp, a dot and the body, with your secret.
                  </p>
                  {secret && (
                    <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                      New secret, shown only now: <code className="break-all">{secret}</code>
                    </p>
                  )}
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void act(async () => {
                          setSecret((await api<{ secret: string }>(`/workflows/${id}/webhook-secret`, { method: 'POST' })).secret);
                          setWorkflow({ ...workflow, hasWebhookSecret: true });
                        })
                      }
                    >
                      {workflow.hasWebhookSecret ? 'Replace secret' : 'Create secret'}
                    </Button>
                  )}
                </>
              )}
            </div>
          </Card>
        )}
        <Card>
          <CardHeader title="Runs" description="The latest 50." action={<Button size="sm" variant="ghost" onClick={() => void runs.reload()}>Refresh</Button>} />
          {runs.error && <ErrorBanner message={runs.error} />}
          {runs.data?.runs.length === 0 && <p className="p-5 text-sm text-slate-600">This workflow has not run yet.</p>}
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {runs.data?.runs.map((run) => (
              <li key={run.id}>
                <Link href={`/runs/${run.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50">
                  <span className="text-sm text-slate-800">
                    {run.version === null ? 'Draft' : `Version ${run.version}`}, {run.trigger} <span className="text-xs text-slate-600">{relativeTime(run.createdAt)}</span>
                  </span>
                  <StatusBadge status={run.status} />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Versions" description="A published version never changes." />
          {workflow.versions.length === 0 && <p className="p-5 text-sm text-slate-600">Nothing published yet.</p>}
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {workflow.versions.map((version) => (
              <li key={version.version} className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0 text-sm text-slate-800">
                  Version {version.version}
                  {version.version === workflow.publishedVersion && <span className="ml-2 text-xs font-medium text-emerald-700">in use</span>}
                  {version.note && <p className="break-words text-slate-600">{version.note}</p>}
                  <p className="text-xs text-slate-600">
                    {version.createdByEmail}, {formatDate(version.createdAt)}
                  </p>
                </div>
                {canEdit && (
                  <Button size="sm" variant="secondary" aria-label={`Copy version ${version.version} to the draft`} onClick={() => void post(`/versions/${version.version}/restore`).then((ok) => ok && setPast([...past, draft]))}>
                    Copy to draft
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {dialog === 'test' && trigger?.type === 'trigger' && <StartDialog workflowId={id} trigger={trigger.config} draft onClose={() => setDialog(null)} />}
      {dialog === 'run' && published && <StartDialog workflowId={id} trigger={published} draft={false} onClose={() => setDialog(null)} />}
      <Modal
        open={dialog === 'publish'}
        onClose={() => setDialog(null)}
        title={`Publish version ${(workflow.versions[0]?.version ?? 0) + 1}`}
        description="New runs, schedules and webhooks use it at once. Runs that have started keep their version."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              loading={action.busy}
              onClick={() =>
                void act(async () => {
                  await save();
                  show((await api<{ workflow: WorkflowDto }>(`/workflows/${id}/publish`, { method: 'POST', body: { note, revision: saved.current.revision } })).workflow);
                  setNote('');
                  setDialog(null);
                })
              }
            >
              Publish
            </Button>
          </>
        }
      >
        <Field label="What changed? (optional)" htmlFor="publish-note">
          <Input id="publish-note" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {action.error && <p role="alert" className="mt-3 text-sm text-rose-700">{action.error}</p>}
      </Modal>
      {dialog === 'details' && (
        <DetailsDialog
          workflow={workflow}
          onClose={() => setDialog(null)}
          onDelete={() => setDialog('delete')}
          onSave={async (values) => {
            await save();
            show((await api<{ workflow: WorkflowDto }>(`/workflows/${id}`, { method: 'PATCH', body: { ...values, revision: saved.current.revision } })).workflow);
            setDialog(null);
          }}
          onDuplicate={async () => {
            await save();
            const copy = await api<{ workflow: WorkflowDto }>(`/workflows/${id}/duplicate`, { method: 'POST' });
            router.push(`/workflows/${copy.workflow.id}`);
          }}
        />
      )}
      <ConfirmDialog
        open={dialog === 'delete'}
        title={`Delete ${workflow.name}?`}
        description="The draft and all versions are deleted, and its schedule or webhook stops. Past runs stay in the list of runs."
        confirmLabel="Delete"
        loading={action.busy}
        error={action.error}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          void act(async () => {
            await api(`/workflows/${id}`, { method: 'DELETE' });
            saved.current.draft = draft;
            router.push('/workflows');
          })
        }
      />
    </div>
  );
}

function DetailsDialog({ workflow, onClose, onDelete, onSave, onDuplicate }: { workflow: WorkflowDto; onClose: () => void; onDelete: () => void; onSave: (values: { name: string; description: string }) => Promise<void>; onDuplicate: () => Promise<void> }) {
  const [name, setName] = useState(workflow.name);
  const [description, setDescription] = useState(workflow.description);
  const { busy, error, run } = useAction();
  return (
    <Modal
      open
      onClose={onClose}
      title="Details"
      footer={
        <>
          <Button variant="danger-outline" className="mr-auto" onClick={onDelete}>
            Delete
          </Button>
          <Button variant="secondary" onClick={() => void run(onDuplicate)}>
            Duplicate
          </Button>
          <Button loading={busy} onClick={() => void run(() => onSave({ name, description }))}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" htmlFor="details-name">
          <Input id="details-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Description" htmlFor="details-description">
          <Textarea id="details-description" value={description} maxLength={1000} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        {error && <ErrorBanner message={error} />}
      </div>
    </Modal>
  );
}
