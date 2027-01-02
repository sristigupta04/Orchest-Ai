'use client';

import { useState, type FormEvent } from 'react';
import { MEMORY_MAX_CHARS, type AgentProfileDto, type MemoryScope, type ProjectDto } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { MemoryDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { Button, Card, ConfirmDialog, EmptyState, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

const SCOPES: Record<MemoryScope, { label: string; who: string }> = {
  user: { label: 'About me', who: 'Used in tasks that you start. Only you see it here, but the runs you start can repeat it.' },
  project: { label: 'Project', who: 'Used in every task of one project.' },
  workspace: { label: 'Workspace', who: 'Used in every task of this workspace.' },
  agent: { label: 'Agent', who: 'Used whenever this agent works in this workspace.' },
};

function useMayEdit() {
  const { can } = useWorkspace();
  return (scope: MemoryScope) =>
    scope === 'user' || can(scope === 'project' ? 'projects.write' : scope === 'agent' ? 'agents.write' : 'workspace.manage');
}

function NoteDialog({ memory, onClose, onSaved }: { memory: MemoryDto | null; onClose: () => void; onSaved: () => void }) {
  const mayEdit = useMayEdit();
  const [scope, setScope] = useState<MemoryScope>(memory?.scope ?? 'user');
  const [content, setContent] = useState(memory?.content ?? '');
  const [projectId, setProjectId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [expires, setExpires] = useState(memory?.expiresAt?.slice(0, 10) ?? '');
  const projects = useResource<{ projects: ProjectDto[] }>('/projects');
  const agents = useResource<{ agents: AgentProfileDto[] }>('/agents');
  const { busy, error, run } = useAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const expiresAt = expires ? new Date(`${expires}T23:59:59`).toISOString() : null;
    void run(async () => {
      if (memory) await api(`/memories/${memory.id}`, { method: 'PATCH', body: { content, expiresAt } });
      else {
        const target = scope === 'project' ? { projectId } : scope === 'agent' ? { agentId } : {};
        await api('/memories', { method: 'POST', body: { scope, content, expiresAt, ...target } });
      }
      onSaved();
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={memory ? 'Change note' : 'Add a note'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="note-form" loading={busy}>
            Save note
          </Button>
        </>
      }
    >
      <form id="note-form" onSubmit={submit} className="space-y-4">
        {!memory && (
          <Field label="Applies to" htmlFor="note-scope" hint={SCOPES[scope].who}>
            <Select id="note-scope" value={scope} onChange={(event) => setScope(event.target.value as MemoryScope)}>
              {(Object.keys(SCOPES) as MemoryScope[]).filter(mayEdit).map((value) => (
                <option key={value} value={value}>
                  {SCOPES[value].label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!memory && scope === 'project' && (
          <Field label="Project" htmlFor="note-project">
            <Select id="note-project" required value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Choose a project</option>
              {projects.data?.projects.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!memory && scope === 'agent' && (
          <Field label="Agent" htmlFor="note-agent">
            <Select id="note-agent" required value={agentId} onChange={(event) => setAgentId(event.target.value)}>
              <option value="">Choose an agent</option>
              {agents.data?.agents.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Note" htmlFor="note-content" hint={`${content.length} of ${MEMORY_MAX_CHARS} characters. The AI provider receives this text, so leave out passwords and keys.`}>
          <Textarea id="note-content" rows={3} required minLength={3} maxLength={MEMORY_MAX_CHARS} value={content} placeholder="Example: Write reports in British English, with prices in euros." onChange={(event) => setContent(event.target.value)} />
        </Field>
        <Field label="Delete after (optional)" htmlFor="note-expires">
          <Input id="note-expires" type="date" value={expires} onChange={(event) => setExpires(event.target.value)} />
        </Field>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

export default function MemoryPage() {
  const { data, error, reload } = useResource<{ memories: MemoryDto[] }>('/memories');
  const mayEdit = useMayEdit();
  const action = useAction();
  const [filter, setFilter] = useState<MemoryScope | ''>('');
  const [editing, setEditing] = useState<MemoryDto | 'new' | null>(null);
  const [deleting, setDeleting] = useState<MemoryDto | null>(null);
  const shown = data?.memories.filter(({ scope }) => !filter || scope === filter) ?? [];
  const proposed = shown.filter(({ status }) => status === 'proposed');
  const active = shown.filter(({ status }) => status === 'active');

  const row = (memory: MemoryDto) => (
    <li key={memory.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="break-words text-sm text-slate-900">{memory.content}</p>
        <p className="mt-1 text-xs text-slate-500">
          {SCOPES[memory.scope].label}
          {memory.project && `: ${memory.project.name}`}
          {memory.agent && `: ${memory.agent.name}`}
          {` · ${memory.sourceRunId ? 'suggested by an agent' : memory.createdByEmail} · ${relativeTime(memory.updatedAt)}`}
          {memory.expiresAt && ` · deleted after ${formatDate(memory.expiresAt)}`}
        </p>
      </div>
      {mayEdit(memory.scope) && (
        <div className="flex shrink-0 gap-2">
          {memory.status === 'proposed' && (
            <Button size="sm" disabled={action.busy} onClick={() => void action.run(async () => { await api(`/memories/${memory.id}`, { method: 'PATCH', body: { accept: true } }); reload(); })}>
              Keep<span className="sr-only">: {memory.content}</span>
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setEditing(memory)}>
            Change<span className="sr-only">: {memory.content}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setDeleting(memory)}>
            Delete<span className="sr-only">: {memory.content}</span>
          </Button>
        </div>
      )}
    </li>
  );

  return (
    <>
      <PageHeader
        title="Memory"
        description="Short notes that agents get with every task they fit. Agents can suggest notes, and a person decides which ones are kept."
        actions={<Button onClick={() => setEditing('new')}>Add note</Button>}
      />
      {(error || action.error) && <ErrorBanner message={error ?? action.error!} onRetry={error ? reload : undefined} />}
      <div className="mb-4 max-w-xs">
        <Field label="Show" htmlFor="memory-filter">
          <Select id="memory-filter" value={filter} onChange={(event) => setFilter(event.target.value as MemoryScope | '')}>
            <option value="">All notes</option>
            {(Object.keys(SCOPES) as MemoryScope[]).map((value) => (
              <option key={value} value={value}>
                {SCOPES[value].label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {!data && !error && <LoadingBlock />}
      {proposed.length > 0 && (
        <Card className="mb-6">
          <h2 className="border-b border-slate-200 px-5 py-4 text-sm font-semibold text-slate-900">Suggested by agents</h2>
          <ul className="divide-y divide-slate-100">{proposed.map(row)}</ul>
        </Card>
      )}
      {data && (
        <Card>
          <h2 className="border-b border-slate-200 px-5 py-4 text-sm font-semibold text-slate-900">In use</h2>
          {active.length === 0 ? (
            <EmptyState title="No notes yet" description="Add lasting facts, such as a writing style or a naming rule." />
          ) : (
            <ul className="divide-y divide-slate-100">{active.map(row)}</ul>
          )}
        </Card>
      )}
      {editing && (
        <NoteDialog
          memory={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title="Delete note"
        description={`Agents will no longer get this note: "${deleting?.content ?? ''}"`}
        confirmLabel="Delete"
        loading={action.busy}
        error={action.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          void action.run(async () => {
            await api(`/memories/${deleting!.id}`, { method: 'DELETE' });
            setDeleting(null);
            reload();
          })
        }
      />
    </>
  );
}
