'use client';

import { useState, type FormEvent } from 'react';
import { ROLE_DESCRIPTIONS, WORKSPACE_ROLES, type WorkspaceRoleName } from '@orchestai/shared/client';
import { api, getStoredUser } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';
import { Retention } from '@/components/Retention';
import { useWorkspace } from '@/components/workspace';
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

interface Member {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRoleName;
}
interface Members {
  members: Member[];
  invitations: Array<{ id: string; email: string; role: WorkspaceRoleName; expiresAt: string }>;
}
interface AuditEvent {
  id: string;
  actorEmail: string;
  action: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export default function WorkspacePage() {
  const { workspace, can } = useWorkspace();
  const team = workspace!.kind === 'team';
  return (
    <div>
      <PageHeader
        title={workspace!.name}
        description={
          team
            ? 'Members share the projects, agents, runs and approvals of this workspace. AI keys stay personal.'
            : 'This is your personal workspace. Create a team workspace from the sidebar to work with other people.'
        }
      />
      <div className="space-y-6">
        {can('workspace.manage') && <Rename />}
        {team && <People />}
        {can('audit.read') && <Audit />}
        {can('workspace.delete') && <Retention workspaceId={workspace!.id} />}
        {team && can('workspace.delete') && <DeleteWorkspace />}
      </div>
    </div>
  );
}

function Rename() {
  const { workspace, reload } = useWorkspace();
  const [name, setName] = useState(workspace!.name);
  const action = useAction();
  return (
    <Card>
      <form
        className="flex flex-wrap items-end gap-3 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await api(`/workspaces/${workspace!.id}`, { method: 'PATCH', body: { name } });
            await reload();
          });
        }}
      >
        <Field label="Workspace name" htmlFor="rename" error={action.error} className="w-full max-w-sm">
          <Input id="rename" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Button type="submit" variant="secondary" loading={action.busy} disabled={name.trim() === workspace!.name}>
          Rename
        </Button>
      </form>
    </Card>
  );
}

function RoleSelect({ id, value, onChange, disabled }: { id: string; value: WorkspaceRoleName; onChange: (role: WorkspaceRoleName) => void; disabled?: boolean }) {
  const { workspace } = useWorkspace();
  return (
    <Select
      id={id}
      aria-label="Role"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as WorkspaceRoleName)}
      className="capitalize"
    >
      {WORKSPACE_ROLES.map((role) => (
        <option key={role} value={role} disabled={role === 'owner' && workspace!.role !== 'owner'}>
          {role}
        </option>
      ))}
    </Select>
  );
}

function People() {
  const { workspace, can, reload: reloadWorkspaces } = useWorkspace();
  const base = `/workspaces/${workspace!.id}`;
  const { data, error, reload } = useResource<Members>(`${base}/members`);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<WorkspaceRoleName>('member');
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const invite = useAction();
  const change = useAction();
  const manage = can('members.manage');
  const me = getStoredUser()?.id;

  const onInvite = (event: FormEvent) => {
    event.preventDefault();
    void invite.run(async () => {
      const { token } = await api<{ token: string }>(`${base}/invitations`, { method: 'POST', body: { email, role } });
      setLink({ email, url: `${window.location.origin}/invite#${token}` });
      setCopied(false);
      setEmail('');
      await reload();
    });
  };

  return (
    <Card>
      <CardHeader title="Members" description={Object.entries(ROLE_DESCRIPTIONS).map(([name, text]) => `${name}: ${text}`).join(' ')} />
      <div className="space-y-5 p-5">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {change.error && !removing && <ErrorBanner message={change.error} />}
        {!data && !error && <LoadingBlock />}
        <ul className="divide-y divide-slate-100">
          {data?.members.map((member) => (
            <li key={member.userId} className="flex flex-wrap items-center gap-3 py-3 first:pt-0">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-800">
                  {member.name} {member.userId === me && <span className="font-normal text-slate-500">(you)</span>}
                </p>
                <p className="truncate text-xs text-slate-500">{member.email}</p>
              </div>
              <div className="w-36">
                <RoleSelect
                  id={`role-${member.userId}`}
                  value={member.role}
                  disabled={!manage || change.busy || (member.role === 'owner' && workspace!.role !== 'owner')}
                  onChange={(next) =>
                    void change.run(async () => {
                      await api(`${base}/members/${member.userId}`, { method: 'PATCH', body: { role: next } });
                      await Promise.all([reload(), member.userId === me ? reloadWorkspaces() : undefined]);
                    })
                  }
                />
              </div>
              {(manage || member.userId === me) && (
                <Button variant="ghost" size="sm" onClick={() => setRemoving(member)}>
                  {member.userId === me ? 'Leave' : 'Remove'}
                </Button>
              )}
            </li>
          ))}
        </ul>

        {manage && (
          <form onSubmit={onInvite} className="grid items-end gap-3 border-t border-slate-100 pt-5 sm:grid-cols-[1fr_9rem_auto]">
            <Field label="Invite by email" htmlFor="invite-email">
              <Input id="invite-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            <Field label="Role" htmlFor="invite-role">
              <RoleSelect id="invite-role" value={role} onChange={setRole} />
            </Field>
            <Button type="submit" loading={invite.busy}>
              Create invitation
            </Button>
          </form>
        )}
        {invite.error && <ErrorBanner message={invite.error} />}
        {link && (
          <div className="rounded-lg border border-ocean-200 bg-ocean-50 p-4 text-sm text-ocean-900">
            <p>
              OrchestAI does not send email. Send this link to {link.email} yourself. It is shown once, works for 7 days and only for
              that address.
            </p>
            <div className="mt-3 flex gap-2">
              <Input readOnly value={link.url} aria-label="Invitation link" onFocus={(event) => event.target.select()} />
              <Button
                variant="secondary"
                onClick={() => void navigator.clipboard.writeText(link.url).then(() => setCopied(true))}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
          </div>
        )}
        {data && data.invitations.length > 0 && (
          <div className="border-t border-slate-100 pt-5">
            <p className="text-sm font-medium text-slate-700">Open invitations</p>
            <ul className="mt-2 space-y-2">
              {data.invitations.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 text-sm text-slate-600">
                  <span className="min-w-0 truncate">
                    {item.email}, {item.role}, until {formatDate(item.expiresAt)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void change.run(async () => {
                        await api(`${base}/invitations/${item.id}`, { method: 'DELETE' });
                        await reload();
                      })
                    }
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={removing !== null}
        title={removing?.userId === me ? 'Leave workspace' : 'Remove member'}
        confirmLabel={removing?.userId === me ? 'Leave workspace' : 'Remove member'}
        loading={change.busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() =>
          void change
            .run(async () => {
              await api(`${base}/members/${removing!.userId}`, { method: 'DELETE' });
              await (removing!.userId === me ? reloadWorkspaces() : reload());
            })
            .then((done) => done && setRemoving(null))
        }
        description={
          <>
            <p>
              {removing?.userId === me ? 'You lose' : `${removing?.name} loses`} access to this workspace immediately. Projects and runs stay.
            </p>
            {change.error && <p className="mt-2 text-rose-600">{change.error}</p>}
          </>
        }
      />
    </Card>
  );
}

const AUDIT_KINDS = { changes: 'All changes', permissions: 'Permissions and limits', tool_calls: 'Tool calls' } as const;
type AuditKind = keyof typeof AUDIT_KINDS;

/** Short facts about a change. Lists and objects become their size, because the details can be long. */
function auditDetails(data: Record<string, unknown>): string {
  return Object.entries(data)
    .filter(([, value]) => value !== null && value !== '')
    .map(([name, value]) => {
      const label = name.replace(/([A-Z])/g, ' $1').toLowerCase();
      if (name === 'from' || name === 'to') return `${name} ${String(value)}`;
      if (Array.isArray(value)) return `${label}: ${value.every((item) => typeof item !== 'object') ? value.join(', ') || 'none' : value.length}`;
      return `${label}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`;
    })
    .join(', ');
}

function Audit() {
  const { workspace } = useWorkspace();
  const [kind, setKind] = useState<AuditKind>('changes');
  const path = `/workspaces/${workspace!.id}/audit?limit=50&kind=${kind}`;
  const { data, error, reload } = useResource<{ more: boolean; events: AuditEvent[] }>(path);
  const [older, setOlder] = useState<{ path: string; more: boolean; events: AuditEvent[] } | null>(null);
  const load = useAction();
  const extra = older?.path === path ? older : null;
  const events = [...(data?.events ?? []), ...(extra?.events ?? [])];
  return (
    <Card>
      <CardHeader
        title="Audit trail"
        description="Who changed what, and which tools agents used. The newest entry is first."
        action={
          <Select aria-label="Kind of entries" value={kind} onChange={(event) => setKind(event.target.value as AuditKind)}>
            {Object.entries(AUDIT_KINDS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        }
      />
      {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingBlock />}
      {data?.events.length === 0 && <EmptyState title="Nothing recorded yet" />}
      <div className="max-h-96 overflow-y-auto" tabIndex={0} role="region" aria-label="Audit trail entries">
        <ul className="divide-y divide-slate-100">
          {events.map((event) => (
            <li key={event.id} className="px-5 py-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium text-slate-800">{event.action.replace('.', ': ').replaceAll('_', ' ')}</span>
                <span className="text-xs text-slate-500">{formatDate(event.createdAt)}</span>
              </div>
              <p className="break-words text-xs text-slate-500">{[event.actorEmail, auditDetails(event.data)].filter(Boolean).join(', ')}</p>
            </li>
          ))}
        </ul>
        {(extra ?? data)?.more && (
          <div className="p-4 text-center">
            <Button
              variant="secondary"
              size="sm"
              loading={load.busy}
              onClick={() =>
                void load.run(async () => {
                  const next = await api<{ more: boolean; events: AuditEvent[] }>(`${path}&before=${events.at(-1)!.id}`);
                  setOlder({ path, more: next.more, events: [...(extra?.events ?? []), ...next.events] });
                })
              }
            >
              Show older entries
            </Button>
          </div>
        )}
      </div>
      {load.error && <ErrorBanner message={load.error} />}
    </Card>
  );
}

function DeleteWorkspace() {
  const { workspace, reload } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const action = useAction();
  return (
    <Card>
      <CardHeader
        title="Delete workspace"
        description="Deletes all projects, agents, runs and history in this workspace. This cannot be undone."
        action={
          <Button variant="danger-outline" onClick={() => setOpen(true)}>
            Delete workspace
          </Button>
        }
      />
      <ConfirmDialog
        open={open}
        title={`Delete ${workspace!.name}`}
        confirmLabel="Delete workspace"
        loading={action.busy}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          if (typed !== workspace!.name) return;
          void action.run(async () => {
            await api(`/workspaces/${workspace!.id}`, { method: 'DELETE' });
            await reload();
          });
        }}
        description={
          <Field label={`Type "${workspace!.name}" to confirm`} htmlFor="delete-name" error={action.error}>
            <Input id="delete-name" value={typed} onChange={(event) => setTyped(event.target.value)} />
          </Field>
        }
      />
    </Card>
  );
}
