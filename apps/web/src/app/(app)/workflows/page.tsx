'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { WorkflowTemplate } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { ProjectDto, WorkflowSummaryDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { StatusBadge } from '@/components/StatusBadge';
import { Button, Card, cx, EmptyState, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader, Select } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

const STARTS = { manual: 'By hand', schedule: 'On a schedule', webhook: 'By webhook' };

function CreateDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const templates = useResource<{ templates: WorkflowTemplate[] }>('/workflow-templates');
  const projects = useResource<{ projects: ProjectDto[] }>('/projects');
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState('');
  const { busy, error, run } = useAction();
  const project = projectId || projects.data?.projects[0]?.id || '';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (!project) throw new Error('Create a project first. Workflows belong to a project.');
      if (!name.trim()) throw new Error('Enter a name.');
      const { workflow } = await api<{ workflow: { id: string } }>('/workflows', { method: 'POST', body: { name, projectId: project, ...(templateId ? { templateId } : {}) } });
      router.push(`/workflows/${workflow.id}`);
    });
  };
  const choices = [{ id: '', category: 'Empty', name: 'Empty workflow', description: 'Only a start and an end.', needs: [] as string[] }, ...(templates.data?.templates ?? [])];

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="New workflow"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="workflow-form" loading={busy}>
            Create
          </Button>
        </>
      }
    >
      <form id="workflow-form" onSubmit={submit} className="space-y-4" noValidate>
        <fieldset>
          <legend className="text-sm font-medium text-slate-700">Template</legend>
          {templates.error && <ErrorBanner message={templates.error} onRetry={() => void templates.reload()} />}
          <div className="mt-2 grid max-h-80 gap-2 overflow-y-auto p-1 sm:grid-cols-2">
            {choices.map((template) => (
              <label
                key={template.id}
                className={cx('flex cursor-pointer gap-3 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-ocean-500', templateId === template.id ? 'border-ocean-600 bg-ocean-50' : 'border-slate-200')}
              >
                <input
                  type="radio"
                  name="template"
                  className="mt-1 h-4 w-4 shrink-0"
                  checked={templateId === template.id}
                  onChange={() => {
                    const old = choices.find(({ id }) => id === templateId)?.name;
                    if (!name || name === old) setName(template.id ? template.name : '');
                    setTemplateId(template.id);
                  }}
                />
                <span className="min-w-0">
                  <span className="block text-xs text-slate-600">{template.category}</span>
                  <span className="block text-sm font-semibold text-slate-900">{template.name}</span>
                  <span className="mt-0.5 block text-xs text-slate-600">{template.description}</span>
                  {template.needs.length > 0 && <span className="mt-1 block text-xs text-amber-800">Needs: {template.needs.join(', ')}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Name" htmlFor="workflow-name">
          <Input id="workflow-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Project" htmlFor="workflow-project" hint="Runs use the knowledge, notes and repository of this project.">
          <Select id="workflow-project" value={project} onChange={(event) => setProjectId(event.target.value)}>
            {(projects.data?.projects ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

export default function WorkflowsPage() {
  const { can } = useWorkspace();
  const { data, error, reload } = useResource<{ workflows: WorkflowSummaryDto[] }>('/workflows');
  const [creating, setCreating] = useState(false);
  const create = can('agents.write') && <Button onClick={() => setCreating(true)}>New workflow</Button>;
  return (
    <div>
      <PageHeader title="Workflows" description="Steps that run in a fixed order: models, agents, tools, conditions and approvals." actions={create} />
      {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingBlock />}
      {data?.workflows.length === 0 && (
        <Card>
          <EmptyState title="No workflows yet" description="Start from a template or from an empty canvas." action={create} />
        </Card>
      )}
      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data?.workflows.map((workflow) => (
          <li key={workflow.id}>
            <Card className="flex h-full flex-col p-5">
              <h2 className="text-base font-semibold text-slate-900">
                <Link href={`/workflows/${workflow.id}`} className="hover:text-ocean-700 hover:underline">
                  {workflow.name}
                </Link>
              </h2>
              <p className="text-xs text-slate-600">
                {workflow.projectName} · {workflow.stepCount} steps · changed {relativeTime(workflow.updatedAt)}
              </p>
              {workflow.description && <p className="mt-2 line-clamp-3 text-sm text-slate-600">{workflow.description}</p>}
              <dl className="mt-auto space-y-1 pt-4 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Version</dt>
                  <dd className="text-slate-900">{workflow.publishedVersion ? `${workflow.publishedVersion} published` : 'Only a draft'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Starts</dt>
                  <dd className="text-right text-slate-900">
                    {STARTS[workflow.trigger]}
                    {workflow.trigger !== 'manual' && (workflow.active ? ', on' : ', off')}
                    {workflow.nextRunAt && <span className="block text-xs text-slate-600">next {formatDate(workflow.nextRunAt)}</span>}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-600">Last run</dt>
                  <dd>
                    {workflow.lastRun ? (
                      <Link href={`/runs/${workflow.lastRun.id}`} className="inline-flex items-center gap-2">
                        <span className="sr-only">Last run of {workflow.name},</span>
                        <span className="text-xs text-slate-600">{relativeTime(workflow.lastRun.createdAt)}</span>
                        <StatusBadge status={workflow.lastRun.status} />
                      </Link>
                    ) : (
                      <span className="text-slate-900">None</span>
                    )}
                  </dd>
                </div>
              </dl>
              {workflow.triggerError && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Turned off: {workflow.triggerError}</p>}
            </Card>
          </li>
        ))}
      </ul>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
