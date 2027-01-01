'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, getStoredUser } from '@/lib/api';
import type { ToolInfoDto } from '@/lib/types';
import {
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  JsonBlock,
  LoadingBlock,
  PageHeader,
} from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { StatusBadge } from '@/components/StatusBadge';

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

export default function ToolsPage() {
  const { can } = useWorkspace();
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
        title="Tool registry"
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
        <LoadingBlock label="Loading tool registry…" />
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
            <Card key={tool.name}>
              <CardHeader
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{tool.name}</span>
                    <StatusBadge status={tool.enabled ? 'enabled' : 'disabled'} />
                    <StatusBadge status={tool.requiresApproval ? 'awaiting_approval' : 'auto'} />
                    <StatusBadge status={tool.configured ? 'ok' : 'not_configured'} />
                  </span>
                }
                description={tool.description}
              />
              <div className="grid grid-cols-1 gap-4 p-5 lg:grid-cols-3">
                <div className="space-y-3 text-sm">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Permissions</p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {tool.permissions.length === 0 ? (
                        <span className="text-xs text-slate-400">None</span>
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
                        locked={tool.platform.requiresApproval ? 'set by the platform admin' : null}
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
                    </div>
                  </div>
                  {isPlatformAdmin && (
                    <div>
                      <p className="text-xs uppercase tracking-wide text-slate-500">Rules for every workspace</p>
                      <div className="mt-1.5 space-y-1.5">
                        <Rule
                          label="Require approval"
                          checked={tool.platform.requiresApproval}
                          disabled={updating === tool.name}
                          onChange={(requiresApproval) => void update(`/tools/${tool.name}`, tool.name, { requiresApproval })}
                        />
                        <Rule
                          label="Available"
                          checked={tool.platform.enabled}
                          disabled={updating === tool.name}
                          onChange={(enabled) => void update(`/tools/${tool.name}`, tool.name, { enabled })}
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
                  <p className="text-xs uppercase tracking-wide text-slate-500">Input schema</p>
                  <JsonBlock value={tool.inputSchema} className="mt-1 max-h-56" />
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
