'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { KnowledgeHit, ProjectDto } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatBytes, relativeTime } from '@/lib/format';
import type { DocumentDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { StatusBadge } from '@/components/StatusBadge';
import { Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

const MAX_BYTES = 8_000_000;
const MIME_TYPES: Record<string, string> = { pdf: 'application/pdf', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', htm: 'text/html' };
const readTags = (value: string) => [...new Set(value.split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean))];

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('The browser could not read this file.'));
    reader.readAsDataURL(file);
  });
}

function ProjectSelect({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { data } = useResource<{ projects: ProjectDto[] }>('/projects');
  return (
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">All projects</option>
      {data?.projects.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name}
        </option>
      ))}
    </Select>
  );
}

function AddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [kind, setKind] = useState<'file' | 'url' | 'text'>('file');
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [tags, setTags] = useState('');
  const [projectId, setProjectId] = useState('');
  const { busy, error, run } = useAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const common = { ...(name.trim() ? { name } : {}), tags: readTags(tags), projectId: projectId || null };
      let source: object = { url };
      if (kind === 'text') source = { text };
      if (kind === 'file') {
        if (!file) throw new Error('Choose a file.');
        if (file.size > MAX_BYTES) throw new Error(`This file has ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_BYTES)}.`);
        const mimeType = MIME_TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? file.type;
        source = { file: { mimeType, base64: await toBase64(file) }, name: name.trim() || file.name };
      }
      await api('/knowledge/documents', { method: 'POST', body: { ...common, ...source } });
      onAdded();
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Add a document"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="document-form" loading={busy}>
            Add document
          </Button>
        </>
      }
    >
      <form id="document-form" onSubmit={submit} className="space-y-4">
        <Field label="Source" htmlFor="document-kind">
          <Select id="document-kind" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
            <option value="file">File</option>
            <option value="url">Web page</option>
            <option value="text">Text</option>
          </Select>
        </Field>
        {kind === 'file' && (
          <Field label="File" htmlFor="document-file" hint="PDF with text, Markdown, plain text, HTML, CSV or JSON, up to 8 MB. Scanned pages cannot be read.">
            <Input id="document-file" type="file" required accept=".pdf,.md,.txt,.html,.htm,.csv,.json" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </Field>
        )}
        {kind === 'url' && (
          <Field label="Address" htmlFor="document-url" hint="The page is copied once. Later changes on the website do not appear here.">
            <Input id="document-url" type="url" required value={url} placeholder="https://" onChange={(event) => setUrl(event.target.value)} />
          </Field>
        )}
        {kind === 'text' && (
          <Field label="Text" htmlFor="document-text">
            <Textarea id="document-text" rows={8} required value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
        )}
        <Field label={kind === 'text' ? 'Name' : 'Name (optional)'} htmlFor="document-name" hint="Agents cite the document with this name.">
          <Input id="document-name" required={kind === 'text'} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Available in" htmlFor="document-project">
          <ProjectSelect id="document-project" value={projectId} onChange={setProjectId} />
        </Field>
        <Field label="Tags (optional)" htmlFor="document-tags" hint="Separate tags with commas.">
          <Input id="document-tags" value={tags} placeholder="pricing, 2027" onChange={(event) => setTags(event.target.value)} />
        </Field>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

function EditDialog({ document, onClose, onSaved }: { document: DocumentDto; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(document.name);
  const [tags, setTags] = useState(document.tags.join(', '));
  const [projectId, setProjectId] = useState(document.projectId ?? '');
  const { busy, error, run } = useAction();
  return (
    <Modal
      open
      onClose={onClose}
      title="Change document"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="document-edit" loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="document-edit"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await api(`/knowledge/documents/${document.id}`, { method: 'PATCH', body: { name, tags: readTags(tags), projectId: projectId || null } });
            onSaved();
          });
        }}
      >
        <Field label="Name" htmlFor="edit-name">
          <Input id="edit-name" required value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Available in" htmlFor="edit-project">
          <ProjectSelect id="edit-project" value={projectId} onChange={setProjectId} />
        </Field>
        <Field label="Tags" htmlFor="edit-tags" hint="Separate tags with commas.">
          <Input id="edit-tags" value={tags} onChange={(event) => setTags(event.target.value)} />
        </Field>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

function PassagesDialog({ document, onClose }: { document: DocumentDto; onClose: () => void }) {
  const { data, error } = useResource<{ passages: Array<{ id: string; heading: string | null; page: number | null; text: string }> }>(`/knowledge/documents/${document.id}`);
  return (
    <Modal open size="lg" onClose={onClose} title={document.name}>
      <p className="mb-3 text-sm text-slate-600">
        This is the text that agents search, split into {document.chunkCount} passages.
        {document.chunkCount > 200 && ' The first 200 are shown.'}
      </p>
      {error && <ErrorBanner message={error} />}
      {!data && !error && <LoadingBlock />}
      <ol className="space-y-3">
        {data?.passages.map(({ id, heading, page, text }) => (
          <li key={id} className="rounded-lg border border-slate-200 p-3">
            {(heading || page) && <p className="mb-1 text-xs font-medium text-slate-600">{[page && `Page ${page}`, heading].filter(Boolean).join(' · ')}</p>}
            <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{text}</p>
          </li>
        ))}
      </ol>
    </Modal>
  );
}

function SearchCard() {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ hits: KnowledgeHit[]; byMeaning: boolean } | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Card className="mb-6">
      <CardHeader title="Search" description="Agents with the search_knowledge tool get the same passages." />
      <div className="p-5">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => setResult(await api('/knowledge/search', { method: 'POST', body: { query } })));
          }}
        >
          <div className="flex-1">
            <Field label="Question or key words" htmlFor="knowledge-query">
              <Input id="knowledge-query" required minLength={2} maxLength={500} value={query} onChange={(event) => setQuery(event.target.value)} />
            </Field>
          </div>
          <Button type="submit" loading={busy}>
            Search
          </Button>
        </form>
        {error && <div className="mt-3"><ErrorBanner message={error} /></div>}
        <div aria-live="polite">
          {result && (
            <p className="mt-4 text-sm text-slate-600">
              {result.hits.length === 0 ? 'No passage fits.' : `${result.hits.length} passages, best first.`}
              {!result.byMeaning && ' Only words were compared, because search by meaning is not available right now.'}
            </p>
          )}
        </div>
        {result && result.hits.length > 0 && (
          <ol className="mt-3 space-y-3">
            {result.hits.map((hit, index) => (
              <li key={index} className="rounded-lg border border-slate-200 p-3">
                <p className="text-xs font-medium text-slate-700">
                  {[hit.document, hit.page && `page ${hit.page}`, hit.heading].filter(Boolean).join(' · ')}
                  <span className="font-normal text-slate-500"> · found by {hit.foundBy.join(' and ')}</span>
                </p>
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-sm text-slate-800">{hit.text}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

export default function KnowledgePage() {
  const { can } = useWorkspace();
  const canEdit = can('projects.write');
  const { data, error, reload } = useResource<{ documents: DocumentDto[]; limit: number }>('/knowledge/documents');
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'view' | 'delete'; document: DocumentDto } | null>(null);
  const close = () => setDialog(null);

  const indexing = data?.documents.some(({ status }) => status === 'indexing') ?? false;
  useEffect(() => {
    if (!indexing) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [indexing, reload]);

  return (
    <>
      <PageHeader
        title="Knowledge"
        description="Documents that agents can search and cite."
        actions={canEdit ? <Button onClick={() => setAdding(true)}>Add document</Button> : undefined}
      />
      {(error || action.error) && <ErrorBanner message={error ?? action.error!} onRetry={error ? reload : undefined} />}
      {data && data.documents.length > 0 && <SearchCard />}
      {!data && !error && <LoadingBlock />}
      {data && (
        <Card>
          <CardHeader title="Documents" description={`${data.documents.length} of ${data.limit}`} />
          {data.documents.length === 0 ? (
            <EmptyState title="No documents yet" description="Add a file, a web page or a text. Then give an agent the search_knowledge tool." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.documents.map((document) => (
                <li key={document.id} className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="break-words text-sm font-medium text-slate-900">{document.name}</h3>
                      <StatusBadge status={document.status} />
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {[document.project?.name ?? 'All projects', formatBytes(document.size), `${document.chunkCount} passages`, `added ${relativeTime(document.createdAt)} by ${document.createdByEmail}`].join(' · ')}
                    </p>
                    {document.url && (
                      <a href={document.url} target="_blank" rel="noreferrer" className="mt-1 block break-all text-xs text-ocean-700 underline">
                        {document.url}
                      </a>
                    )}
                    {document.tags.length > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-1" aria-label="Tags">
                        {document.tags.map((tag) => (
                          <li key={tag} className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                            {tag}
                          </li>
                        ))}
                      </ul>
                    )}
                    {document.note && <p className="mt-2 text-xs text-amber-800">{document.note}</p>}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'view', document })}>
                      Read<span className="sr-only"> {document.name}</span>
                    </Button>
                    {canEdit && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'edit', document })}>
                          Change<span className="sr-only"> {document.name}</span>
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'delete', document })}>
                          Delete<span className="sr-only"> {document.name}</span>
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {adding && <AddDialog onClose={() => setAdding(false)} onAdded={() => { setAdding(false); reload(); }} />}
      {dialog?.kind === 'edit' && <EditDialog document={dialog.document} onClose={close} onSaved={() => { close(); reload(); }} />}
      {dialog?.kind === 'view' && <PassagesDialog document={dialog.document} onClose={close} />}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title="Delete document"
        description={`"${dialog?.document.name ?? ''}" and its search data will be deleted. Results of earlier runs keep their quotes.`}
        confirmLabel="Delete"
        loading={action.busy}
        error={action.error}
        onCancel={close}
        onConfirm={() =>
          void action.run(async () => {
            await api(`/knowledge/documents/${dialog!.document.id}`, { method: 'DELETE' });
            close();
            reload();
          })
        }
      />
    </>
  );
}
