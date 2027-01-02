'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createProjectSchema, updateProjectSchema } from '@orchestai/shared/client';
import { useWorkspace } from '@/components/workspace';
import { api, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { ProjectDto } from '@/lib/types';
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
  Textarea,
} from '@/components/ui';

interface ProjectFormState {
  name: string;
  description: string;
}

const EMPTY_FORM: ProjectFormState = { name: '', description: '' };

export default function ProjectsPage() {
  const { can } = useWorkspace();
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectDto | null>(null);
  const [form, setForm] = useState<ProjectFormState>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [deleting, setDeleting] = useState<ProjectDto | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api<{ projects: ProjectDto[] }>('/projects');
      setProjects(response.projects);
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
    setForm(EMPTY_FORM);
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (project: ProjectDto) => {
    setEditing(project);
    setForm({ name: project.name, description: project.description });
    setFieldErrors({});
    setFormError(null);
    setFormOpen(true);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});
    const schema = editing ? updateProjectSchema : createProjectSchema;
    const parsed = schema.safeParse({ name: form.name, description: form.description });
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
        await api(`/projects/${editing.id}`, { method: 'PATCH', body: parsed.data });
      } else {
        await api('/projects', { method: 'POST', body: parsed.data });
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      await api(`/projects/${deleting.id}`, { method: 'DELETE' });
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
        title="Projects"
        description="Group tasks and agent runs into projects. Each project has its own default agent and retry configuration."
        actions={can('projects.write') && <Button onClick={openCreate}>New project</Button>}
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      {loading && !projects ? (
        <LoadingBlock label="Loading projects…" />
      ) : !projects || projects.length === 0 ? (
        <Card>
          <EmptyState
            title="No projects yet"
            description="Create a project to start creating tasks for your agents."
            action={<Button onClick={openCreate}>Create your first project</Button>}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((project) => (
            <Card key={project.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link
                    href={`/projects/${project.id}`}
                    className="block truncate text-base font-semibold text-slate-900 hover:text-ocean-700"
                  >
                    {project.name}
                  </Link>
                  <p className="mt-0.5 text-xs text-slate-500">Updated {formatDate(project.updatedAt)}</p>
                </div>
                <span className="shrink-0 rounded-full bg-ocean-50 px-2.5 py-0.5 text-xs font-medium text-ocean-700 ring-1 ring-inset ring-ocean-200">
                  {project.runCount ?? 0} runs
                </span>
              </div>
              <p className="mt-3 line-clamp-3 flex-1 text-sm leading-relaxed text-slate-600">
                {project.description || 'No description.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                <span className="text-xs text-slate-500">{project.taskCount ?? 0} task(s)</span>
                <div className="flex items-center gap-1.5">
                  <Link
                    href={`/projects/${project.id}`}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-ocean-700 hover:bg-ocean-50"
                  >
                    Open
                  </Link>
                  {can('projects.write') && (
                    <Button variant="ghost" size="sm" onClick={() => openEdit(project)}>
                      Edit<span className="sr-only"> {project.name}</span>
                    </Button>
                  )}
                  {can('projects.delete') && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="!text-rose-600 hover:!bg-rose-50 hover:!text-rose-700"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleting(project);
                      }}
                    >
                      Delete<span className="sr-only"> {project.name}</span>
                    </Button>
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
        title={editing ? 'Edit project' : 'New project'}
        description={editing ? 'Update the project details.' : 'Projects group tasks and agent runs.'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="project-form" loading={saving}>
              {editing ? 'Save changes' : 'Create project'}
            </Button>
          </>
        }
      >
        <form id="project-form" onSubmit={onSubmit} className="space-y-4" noValidate>
          <Field label="Name" htmlFor="project-name" error={fieldErrors.name}>
            <Input
              id="project-name"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="e.g. Research Assistant"
              maxLength={100}
              data-autofocus
            />
          </Field>
          <Field label="Description" htmlFor="project-description" error={fieldErrors.description}>
            <Textarea
              id="project-description"
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="What is this project for?"
              maxLength={2000}
            />
          </Field>
          {formError && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {formError}
            </p>
          )}
        </form>
      </Modal>

      <ConfirmDialog
        open={deleting !== null}
        title="Delete project"
        confirmLabel="Delete project"
        loading={deleteLoading}
        error={deleteError}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void onDelete()}
        description={
          <div className="space-y-2">
            <p>
              Delete <span className="font-semibold text-slate-800">{deleting?.name}</span> together with all its
              tasks, runs, logs and approval records? This cannot be undone.
            </p>
          </div>
        }
      />
    </div>
  );
}
