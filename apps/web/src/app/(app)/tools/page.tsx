'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, errorMessage, getStoredUser } from '@/lib/api';
import type { ToolInfoDto } from '@/lib/types';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  JsonBlock,
  LoadingBlock,
  PageHeader,
  Textarea,
} from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { StatusBadge } from '@/components/StatusBadge';
import { formatDate } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';

function Rule({
  label,
  checked,
  locked = null,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  locked?: string | null;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled || locked !== null}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
      {locked && <span className="text-xs text-slate-500">({locked})</span>}
    </label>
  );
}

/** Empty means no limit of its own. */
function LimitRule({
  label,
  value,
  placeholder,
  disabled,
  onSave,
}: {
  label: string;
  value: number | null;
  placeholder: number;
  disabled: boolean;
  onSave: (value: number | null) => void;
}) {
  const saved = value === null ? '' : String(value);
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm text-slate-700"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(text === '' ? null : Number(text));
      }}
    >
      <label className="flex items-center gap-2 whitespace-nowrap">
        {label}
        <Input
          type="number"
          min={1}
          max={10000}
          step={1}
          className="w-24"
          value={text}
          placeholder={String(placeholder)}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {text !== saved && (
        <Button type="submit" size="sm" disabled={disabled}>
          Save
        </Button>
      )}
    </form>
  );
}

interface WebAccessDto {
  allowedDomains: string[];
  blockedDomains: string[];
}

/** One site per line. */
function WebAccessCard({ workspaceId, canManage }: { workspaceId: string; canManage: boolean }) {
  const { data, error, reload } = useResource<{ webAccess: WebAccessDto }>(`/workspaces/${workspaceId}/web-access`);
  const [draft, setDraft] = useState<{ allowed: string; blocked: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const shown = draft ?? { allowed: data?.webAccess.allowedDomains.join('\n') ?? '', blocked: data?.webAccess.blockedDomains.join('\n') ?? '' };
  const lines = (text: string) => text.split(/[\s,]+/).filter(Boolean);
  const change = (next: Partial<typeof shown>) => {
    setSaved(false);
    setDraft({ ...shown, ...next });
  };
  return (
    <Card>
      <CardHeader
        title="Websites that agents may open"
        description="Applies to read_web_page and the browser tools. Search results can still name other sites. Subdomains are included."
      />
      <form
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => {
              await api(`/workspaces/${workspaceId}/web-access`, {
                method: 'PUT',
                body: { allowedDomains: lines(shown.allowed), blockedDomains: lines(shown.blocked) },
              });
              await reload();
              setDraft(null);
            })
            .then(setSaved);
        }}
      >
        {(error ?? action.error) && <ErrorBanner message={(error ?? action.error)!} />}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Only these sites" htmlFor="web-allowed" hint="One per line. Empty means every public site.">
            <Textarea id="web-allowed" rows={3} disabled={!canManage || !data} value={shown.allowed} onChange={(event) => change({ allowed: event.target.value })} />
          </Field>
          <Field label="Never these sites" htmlFor="web-blocked" hint="One per line.">
            <Textarea id="web-blocked" rows={3} disabled={!canManage || !data} value={shown.blocked} onChange={(event) => change({ blocked: event.target.value })} />
          </Field>
        </div>
        {canManage && (
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" variant="secondary" loading={action.busy} disabled={!draft}>
              Save
            </Button>
            <span role="status" className="text-sm text-slate-600">
              {saved && 'Saved.'}
            </span>
          </div>
        )}
      </form>
    </Card>
  );
}

interface ToolCallEvent {
  id: string;
  action: string;
  actorEmail: string;
  targetId: string;
  createdAt: string;
  data: { runId: string; agent: string; code?: string; approvedBy?: string; durationMs?: number };
}

function RecentCalls({ workspaceId }: { workspaceId: string }) {
  const { data, error, reload } = useResource<{ events: ToolCallEvent[] }>(
    `/workspaces/${workspaceId}/audit?kind=tool_calls&limit=50`,
  );
  return (
    <Card>
      <CardHeader title="Recent tool calls" description="The last 50 calls in this workspace, including refused ones." />
      {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingBlock />}
      {data?.events.length === 0 && <EmptyState title="No tool calls yet" />}
      <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
        {data?.events.map(({ id, action, actorEmail, targetId, createdAt, data: call }) => (
          <li key={id} className="px-5 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-medium text-slate-800">{targetId}</span>
                <StatusBadge status={action.replace('tool_call.', '')} />
                <Link href={`/runs/${call.runId}`} className="text-sky-700 hover:underline">
                  Open run
                </Link>
              </span>
              <span className="text-xs text-slate-500">{formatDate(createdAt)}</span>
            </div>
            <p className="mt-1 break-words text-xs text-slate-500">
              {call.agent}, started by {actorEmail}
              {call.approvedBy && `, approved by ${call.approvedBy}`}
              {call.durationMs !== undefined && `, ${(call.durationMs / 1000).toFixed(1)} s`}
              {call.code && `, ${call.code}`}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function ToolsPage() {
  const { can, workspace } = useWorkspace();
  const canManage = can('tools.manage');
  const isPlatformAdmin = getStoredUser()?.role === 'admin';
  const [tools, setTools] = useState<ToolInfoDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api<{ tools: ToolInfoDto[] }>('/tools');
      setTools(response.tools);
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

  const update = async (path: string, name: string, changes: object) => {
    setUpdating(name);
    setActionError(null);
    try {
      await api(path, { method: 'PATCH', body: changes });
      await load();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setUpdating(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Tools"
        description="What agents can do outside the chat. A workspace can make the platform rules stricter, never looser."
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

      {loading && !tools ? (
        <LoadingBlock label="Loading tools…" />
      ) : !tools || tools.length === 0 ? (
        <Card>
          <EmptyState
            title="No tools registered"
            description="The API registers tool definitions from code at startup."
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {tools.map((tool) => (
            <Card key={tool.name} data-testid={`tool-${tool.name}`}>
              <CardHeader
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{tool.name}</span>
                    <StatusBadge status={tool.enabled ? 'enabled' : 'disabled'} />
                    <StatusBadge status={tool.requiresApproval ? 'needs_approval' : 'auto'} />
                    <StatusBadge status={tool.configured ? 'ok' : 'not_configured'} />
                  </span>
                }
                description={tool.description}
              />
              <div className="grid grid-cols-1 gap-4 p-5 lg:grid-cols-3">
                <div className="space-y-3 text-sm">
                  <p className="text-slate-700">
                    {tool.access === 'write' ? 'Changes things outside OrchestAI.' : 'Only reads.'}{' '}
                    {tool.usedLastHour} of {tool.maxPerHour} calls used in the last hour.
                    <span className="mt-1 block text-xs text-slate-500">
                      {tool.source
                        ? `From ${tool.source.name}${tool.source.personal ? ', only in runs that you start' : ''}. `
                        : ''}
                      By {tool.owner}, version {tool.version}. Stops after {tool.timeoutMs / 1000} seconds.
                    </span>
                  </p>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Permissions</p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {tool.permissions.length === 0 ? (
                        <span className="text-xs text-slate-500">None</span>
                      ) : (
                        tool.permissions.map((permission) => (
                          <span
                            key={permission}
                            className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700"
                          >
                            {permission}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Rules for this workspace</p>
                    <div className="mt-1.5 space-y-1.5">
                      <Rule
                        label="Require approval"
                        checked={tool.requiresApproval}
                        locked={
                          tool.access === 'write'
                            ? 'always needed for changes'
                            : tool.platform.requiresApproval
                              ? 'set by the platform admin'
                              : null
                        }
                        disabled={!canManage || updating === tool.name}
                        onChange={(requireApproval) => void update(`/tools/${tool.name}/policy`, tool.name, { requireApproval })}
                      />
                      <Rule
                        label="Block this tool"
                        checked={!tool.enabled}
                        locked={tool.platform.enabled ? null : 'turned off by the platform admin'}
                        disabled={!canManage || updating === tool.name}
                        onChange={(blocked) => void update(`/tools/${tool.name}/policy`, tool.name, { blocked })}
                      />
                      <LimitRule
                        label="Calls per hour"
                        value={tool.policy.maxPerHour}
                        placeholder={tool.platform.maxPerHour}
                        disabled={!canManage || updating === tool.name}
                        onSave={(maxPerHour) => void update(`/tools/${tool.name}/policy`, tool.name, { maxPerHour })}
                      />
                    </div>
                  </div>
                  {isPlatformAdmin && (
                    <div>
                      <p className="text-xs uppercase tracking-wide text-slate-500">Rules for every workspace</p>
                      <div className="mt-1.5 space-y-1.5">
                        <Rule
                          label="Require approval"
                          checked={tool.platform.requiresApproval}
                          locked={tool.access === 'write' ? 'always needed for changes' : null}
                          disabled={updating === tool.name}
                          onChange={(requiresApproval) => void update(`/tools/${tool.name}`, tool.name, { requiresApproval })}
                        />
                        <Rule
                          label="Available"
                          checked={tool.platform.enabled}
                          disabled={updating === tool.name}
                          onChange={(enabled) => void update(`/tools/${tool.name}`, tool.name, { enabled })}
                        />
                        <LimitRule
                          label="Calls per hour"
                          value={tool.platform.maxPerHour}
                          placeholder={tool.platform.maxPerHour}
                          disabled={updating === tool.name}
                          onSave={(maxPerHour) => void update(`/tools/${tool.name}`, tool.name, { maxPerHour })}
                        />
                      </div>
                    </div>
                  )}
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Approval</p>
                    <p className="mt-1 text-slate-700">
                      {tool.requiresApproval
                        ? 'Requires human approval before execution.'
                        : 'Runs without approval when requested by an agent.'}
                    </p>
                    {tool.requiresApproval && !tool.configured && (
                      <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                        Provider not configured. Missing environment variable(s):{' '}
                        <span className="font-mono font-medium">{tool.missingConfig.join(', ') || 'credentials'}</span>.
                        The tool will report a clear error at execution time and never returns made-up results.
                      </p>
                    )}
                  </div>
                </div>
                <div className="lg:col-span-2">
                  <details>
                    <summary className="min-h-6 cursor-pointer text-sm font-medium text-slate-700">What the tool accepts</summary>
                    <JsonBlock value={tool.inputSchema} className="mt-1 max-h-56" />
                  </details>
                </div>
              </div>
            </Card>
          ))}
          {workspace && <WebAccessCard key={workspace.id} workspaceId={workspace.id} canManage={canManage} />}
          {can('audit.read') && workspace && <RecentCalls workspaceId={workspace.id} />}
        </div>
      )}
    </div>
  );
}
