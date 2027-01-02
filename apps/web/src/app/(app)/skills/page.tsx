'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  createSkillSchema,
  skillContentSchema,
  type SkillDetailDto,
  type SkillDto,
  type SkillVersionDto,
} from '@orchestai/shared/client';
import { api, getStoredUser } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';
import type { AgentProfileDto, ProjectDto, ToolInfoDto } from '@/lib/types';
import { StatusBadge } from '@/components/StatusBadge';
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
import { useWorkspace } from '@/components/workspace';

type Dialog = { kind: 'new' | 'import' } | { kind: 'edit' | 'versions' | 'test' | 'delete'; skill: SkillDto };

export default function SkillsPage() {
  const { can } = useWorkspace();
  const canWrite = can('agents.write');
  const { data, error, reload } = useResource<{ skills: SkillDto[] }>('/skills');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const action = useAction();
  const close = () => setDialog(null);
  const done = () => {
    close();
    void reload();
  };
  const change = (skill: SkillDto, body: object) =>
    void action.run(async () => {
      await api(`/skills/${skill.id}`, { method: 'PATCH', body });
      await reload();
    });

  const actions = canWrite && (
    <>
      <Button variant="secondary" onClick={() => setDialog({ kind: 'import' })}>
        Import
      </Button>
      <Button onClick={() => setDialog({ kind: 'new' })}>New skill</Button>
    </>
  );

  return (
    <div>
      <PageHeader
        title="Skills"
        description="Instructions you write once and give to several agents. An agent loads a skill when a task fits its description."
        actions={actions}
      />
      <div className="space-y-4">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {action.error && <ErrorBanner message={action.error} />}
        {warnings && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-medium">Imported as private and switched off. Read it, test it, then share it and switch it on.</p>
            {warnings.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!data && !error && <LoadingBlock label="Loading skills…" />}
        {data?.skills.length === 0 && (
          <Card>
            <EmptyState
              title="No skills yet"
              description="Write one, or import a SKILL.md file. Then select it on an agent."
              action={actions && <div className="flex gap-2">{actions}</div>}
            />
          </Card>
        )}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data?.skills.map((skill) => (
            <Card key={skill.id} className="flex flex-col p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="break-all font-mono text-sm font-semibold text-slate-900">{skill.name}</h2>
                <StatusBadge status={skill.enabled ? 'enabled' : 'disabled'} />
                <span className="text-xs text-slate-500">
                  Version {skill.currentVersion}
                  {skill.visibility === 'private' && ', only visible to you'}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-600">{skill.current.description}</p>
              <p className="mt-2 text-xs text-slate-500">
                Tools: {skill.current.tools.join(', ') || 'none'}. Used by {skill.agentCount}{' '}
                {skill.agentCount === 1 ? 'agent' : 'agents'}.
              </p>
              <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
                <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'versions', skill })}>
                  View
                </Button>
                {canWrite && (
                  <>
                    <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'edit', skill })}>
                      Edit
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'test', skill })}>
                      Test
                    </Button>
                    <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => change(skill, { enabled: !skill.enabled })}>
                      {skill.enabled ? 'Switch off' : 'Switch on'}
                    </Button>
                    {(skill.visibility === 'private' || skill.createdById === getStoredUser()?.id) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={action.busy}
                        onClick={() => change(skill, { visibility: skill.visibility === 'private' ? 'workspace' : 'private' })}
                      >
                        {skill.visibility === 'private' ? 'Share' : 'Make private'}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="!text-rose-600 hover:!bg-rose-50"
                      onClick={() => setDialog({ kind: 'delete', skill })}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      </div>

      {dialog?.kind === 'new' && <SkillForm onClose={close} onSaved={done} />}
      {dialog?.kind === 'edit' && <SkillForm skill={dialog.skill} onClose={close} onSaved={done} />}
      {dialog?.kind === 'versions' && <Versions skill={dialog.skill} canWrite={canWrite} onClose={close} onSaved={done} />}
      {dialog?.kind === 'test' && <TestSkill skill={dialog.skill} onClose={close} />}
      {dialog?.kind === 'import' && (
        <ImportSkill
          onClose={close}
          onImported={(found) => {
            setWarnings(found);
            done();
          }}
        />
      )}
      {dialog?.kind === 'delete' && <DeleteSkill skill={dialog.skill} onClose={close} onDeleted={done} />}
    </div>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
      {message}
    </p>
  );
}

function SkillForm({ skill, onClose, onSaved }: { skill?: SkillDto; onClose: () => void; onSaved: () => void }) {
  const current = skill?.current;
  const [form, setForm] = useState({
    name: skill?.name ?? '',
    description: current?.description ?? '',
    instructions: current?.instructions ?? '',
    compatibility: current?.compatibility ?? '',
    inputContract: current?.inputContract ?? '',
    outputContract: current?.outputContract ?? '',
    tools: current?.tools ?? [],
    visibility: 'workspace',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { data: tools } = useResource<{ tools: ToolInfoDto[] }>('/tools');
  const action = useAction();
  const field = (key: 'name' | 'description' | 'instructions' | 'compatibility' | 'inputContract' | 'outputContract') => ({
    id: `skill-${key}`,
    value: form[key],
    onChange: (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value }),
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = (skill ? skillContentSchema : createSkillSchema).safeParse(form);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])));
      return;
    }
    setErrors({});
    const saved = await action.run(async () => {
      if (skill) await api(`/skills/${skill.id}/versions`, { method: 'POST', body: { ...parsed.data, baseVersion: skill.currentVersion } });
      else await api('/skills', { method: 'POST', body: parsed.data });
    });
    if (saved) onSaved();
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={skill ? `Edit ${skill.name}` : 'New skill'}
      description={skill ? `Saves version ${skill.currentVersion + 1}. Older versions stay available.` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button type="submit" form="skill-form" loading={action.busy}>
            {skill ? 'Save new version' : 'Create skill'}
          </Button>
        </>
      }
    >
      <form id="skill-form" className="space-y-4" noValidate onSubmit={(event) => void submit(event)}>
        {!skill && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="skill-name" error={errors.name}>
              <Input {...field('name')} placeholder="check-sources" data-autofocus />
            </Field>
            <Field label="Who can see it" htmlFor="skill-visibility">
              <Select
                id="skill-visibility"
                value={form.visibility}
                onChange={(event) => setForm({ ...form, visibility: event.target.value })}
              >
                <option value="workspace">Everyone in this workspace</option>
                <option value="private">Only me (cannot be given to agents)</option>
              </Select>
            </Field>
          </div>
        )}
        <Field
          label="Description"
          htmlFor="skill-description"
          error={errors.description}
          hint="Say what it does and when to use it. The agent decides from this text alone."
        >
          <Textarea {...field('description')} className="min-h-[64px]" />
        </Field>
        <Field label="Instructions" htmlFor="skill-instructions" error={errors.instructions}>
          <Textarea {...field('instructions')} className="min-h-[200px] font-mono text-xs" />
        </Field>
        <fieldset>
          <legend className="text-sm font-medium text-slate-700">Tools it needs</legend>
          <p className="mt-0.5 text-xs text-slate-500">A skill never adds tools. The agent must already have them.</p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {tools?.tools.map(({ name }) => (
              <label key={name} className="flex items-center gap-2 font-mono text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={form.tools.includes(name)}
                  onChange={() =>
                    setForm({
                      ...form,
                      tools: form.tools.includes(name) ? form.tools.filter((tool) => tool !== name) : [...form.tools, name],
                    })
                  }
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="What it gets (optional)" htmlFor="skill-inputContract" error={errors.inputContract}>
            <Textarea {...field('inputContract')} className="min-h-[72px]" placeholder="One question about a price." />
          </Field>
          <Field label="What it must return (optional)" htmlFor="skill-outputContract" error={errors.outputContract}>
            <Textarea {...field('outputContract')} className="min-h-[72px]" placeholder="A table with name, price and link." />
          </Field>
        </div>
        <Field label="Other needs (optional)" htmlFor="skill-compatibility" error={errors.compatibility} hint="A note for people. It is not checked.">
          <Input {...field('compatibility')} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

function Versions({
  skill,
  canWrite,
  onClose,
  onSaved,
}: {
  skill: SkillDto;
  canWrite: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { data, error } = useResource<{ skill: SkillDetailDto }>(`/skills/${skill.id}`);
  const [selected, setSelected] = useState(skill.currentVersion);
  const action = useAction();
  const shown: SkillVersionDto = data?.skill.versions.find(({ version }) => version === selected) ?? skill.current;

  const download = () =>
    void action.run(async () => {
      const file = await api<{ fileName: string; content: string }>(`/skills/${skill.id}/export?version=${selected}`);
      const url = URL.createObjectURL(new Blob([file.content], { type: 'text/markdown' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = file.fileName;
      link.click();
      URL.revokeObjectURL(url);
    });
  const restore = async () => {
    const { description, instructions, compatibility, tools, inputContract, outputContract } = shown;
    const body = { description, instructions, compatibility, tools, inputContract, outputContract, baseVersion: skill.currentVersion };
    if (await action.run(async () => void (await api(`/skills/${skill.id}/versions`, { method: 'POST', body })))) onSaved();
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={skill.name}
      footer={
        <>
          {canWrite && selected !== skill.currentVersion && (
            <Button variant="secondary" loading={action.busy} onClick={() => void restore()}>
              Restore as version {skill.currentVersion + 1}
            </Button>
          )}
          <Button variant="secondary" disabled={action.busy} onClick={download}>
            Download SKILL.md
          </Button>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="space-y-4 text-sm text-slate-700">
        <FormError message={error ?? action.error} />
        <Field label="Version" htmlFor="skill-version">
          <Select id="skill-version" value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
            {(data?.skill.versions ?? [skill.current]).map(({ version, createdAt, createdByEmail }) => (
              <option key={version} value={version}>
                {version}
                {version === skill.currentVersion ? ' (newest)' : ''}, {formatDate(createdAt)}, {createdByEmail}
              </option>
            ))}
          </Select>
        </Field>
        <p>{shown.description}</p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed">
          {shown.instructions}
        </pre>
        {[
          ['Tools it needs', shown.tools.join(', ')],
          ['What it gets', shown.inputContract],
          ['What it must return', shown.outputContract],
          ['Other needs', shown.compatibility],
        ].map(
          ([label, value]) =>
            value && (
              <p key={label}>
                <span className="font-medium text-slate-900">{label}:</span> {value}
              </p>
            ),
        )}
        <div>
          <p className="font-medium text-slate-900">Agents that use it</p>
          {data?.skill.agents.length === 0 && <p className="text-slate-500">None yet. Select it when you edit an agent.</p>}
          <ul className="mt-1 space-y-1">
            {data?.skill.agents.map((agent) => (
              <li key={agent.id}>
                {agent.name}, {agent.version ? `stays on version ${agent.version}` : 'newest version'}
                {agent.missingTools.length > 0 && (
                  <span className="text-amber-700">. Not offered: the agent lacks {agent.missingTools.join(', ')}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}

function ImportSkill({ onClose, onImported }: { onClose: () => void; onImported: (warnings: string[]) => void }) {
  const [content, setContent] = useState('');
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const { warnings } = await api<{ warnings: string[] }>('/skills/import', { method: 'POST', body: { content } });
      onImported(warnings);
    });
  };
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Import a skill"
      description="Reads one SKILL.md file. Scripts and other files are never imported or run."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button type="submit" form="import-form" loading={action.busy} disabled={!content.trim()}>
            Import
          </Button>
        </>
      }
    >
      <form id="import-form" className="space-y-4" onSubmit={submit}>
        <Field label="Choose a file" htmlFor="import-file">
          <input
            id="import-file"
            type="file"
            accept=".md,text/markdown,text/plain"
            className="block text-sm"
            onChange={(event) => void event.target.files?.[0]?.text().then(setContent)}
          />
        </Field>
        <Field label="Or paste its text" htmlFor="import-content">
          <Textarea
            id="import-content"
            className="min-h-[220px] font-mono text-xs"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={'---\nname: check-sources\ndescription: …\n---\n\nInstructions'}
          />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

function TestSkill({ skill, onClose }: { skill: SkillDto; onClose: () => void }) {
  const router = useRouter();
  const projects = useResource<{ projects: ProjectDto[] }>('/projects');
  const agents = useResource<{ agents: AgentProfileDto[] }>('/agents');
  const usable = agents.data?.agents.filter(
    (agent) => agent.enabled && skill.current.tools.every((tool) => agent.tools.includes(tool)),
  );
  const [projectId, setProjectId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [description, setDescription] = useState('');
  const action = useAction();
  const firstProject = projects.data?.projects[0]?.id ?? '';
  const firstAgent = usable?.[0]?.id ?? '';
  useEffect(() => setProjectId((current) => current || firstProject), [firstProject]);
  useEffect(() => setAgentId((current) => current || firstAgent), [firstAgent]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const { run } = await api<{ run: { id: string } }>('/tasks', {
        method: 'POST',
        body: {
          projectId,
          agentId,
          title: `Test of ${skill.name} version ${skill.currentVersion}`,
          description,
          testSkill: { skillId: skill.id, version: skill.currentVersion },
        },
      });
      router.push(`/runs/${run.id}`);
    });
  };
  const missing =
    projects.data && !firstProject
      ? 'Create a project first.'
      : usable?.length === 0
        ? `No enabled agent has the tools this skill needs (${skill.current.tools.join(', ')}).`
        : null;

  return (
    <Modal
      open
      onClose={onClose}
      title={`Test ${skill.name}`}
      description="Starts a real run that is offered only this skill. It uses your AI allowance, and everyone in the workspace can see the run."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button type="submit" form="test-form" loading={action.busy} disabled={!projectId || !agentId || !description.trim()}>
            Start test
          </Button>
        </>
      }
    >
      <form id="test-form" className="space-y-4" onSubmit={submit}>
        <FormError message={missing ?? projects.error ?? agents.error ?? action.error} />
        <Field label="Project" htmlFor="test-project">
          <Select id="test-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.data?.projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Agent" htmlFor="test-agent" hint="Only agents that have the tools this skill needs.">
          <Select id="test-agent" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
            {usable?.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Example task" htmlFor="test-task">
          <Textarea id="test-task" value={description} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

function DeleteSkill({ skill, onClose, onDeleted }: { skill: SkillDto; onClose: () => void; onDeleted: () => void }) {
  const action = useAction();
  return (
    <ConfirmDialog
      open
      title="Delete skill"
      confirmLabel="Delete skill"
      loading={action.busy}
      onCancel={onClose}
      onConfirm={() =>
        void action.run(async () => {
          await api(`/skills/${skill.id}`, { method: 'DELETE' });
          onDeleted();
        })
      }
      description={
        <div className="space-y-2">
          <p>
            Delete <span className="font-semibold text-slate-800">{skill.name}</span> and all its versions? This cannot be undone.
          </p>
          <FormError message={action.error} />
        </div>
      }
    />
  );
}
