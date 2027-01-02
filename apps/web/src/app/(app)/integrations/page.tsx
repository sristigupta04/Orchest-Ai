'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { PluginDto, ToolInfoDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { StatusBadge } from '@/components/StatusBadge';
import { ApiKeys } from '@/components/ApiKeys';
import { TryTool } from '@/components/TryTool';
import { Button, Card, ConfirmDialog, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

function pluginStatus(plugin: PluginDto): { badge: string; text: string } {
  const { installation } = plugin;
  if (!installation) return { badge: 'not_installed', text: 'Not installed in this workspace.' };
  if (installation.lastError) return { badge: 'failed', text: installation.lastError };
  if (installation.needsUpdate) return { badge: 'update_needed', text: `Version ${plugin.version} is out. Its tools are paused until you accept it.` };
  if (!installation.enabled) return { badge: 'disabled', text: 'Installed, but switched off.' };
  return { badge: 'connected', text: `Connected as ${installation.account}. Checked ${relativeTime(installation.lastCheckedAt)}.` };
}

function ConnectDialog({ plugin, onClose, onDone }: { plugin: PluginDto; onClose: () => void; onDone: () => void }) {
  const [config, setConfig] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const blocked = plugin.missingConfig.length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await run(async () => {
      if (plugin.signIn) {
        const { authorizationUrl } = await api<{ authorizationUrl: string }>(`/plugins/${plugin.id}/sign-in`, { method: 'POST' });
        window.location.assign(authorizationUrl);
        return;
      }
      await api(`/plugins/${plugin.id}`, { method: 'PUT', body: { config } });
    });
    if (ok && !plugin.signIn) onDone();
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Connect ${plugin.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="plugin-form" loading={busy} disabled={blocked || plugin.fields.some(({ key }) => !config[key]?.trim())}>
            {plugin.signIn ? `Sign in with ${plugin.name}` : 'Check and connect'}
          </Button>
        </>
      }
    >
      <form id="plugin-form" onSubmit={(event) => void submit(event)} className="space-y-5 text-sm text-slate-700">
        <ol className="list-decimal space-y-1.5 pl-5">
          {plugin.setup.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p>
          <a href={plugin.website} target="_blank" rel="noreferrer" className="font-medium text-ocean-700 underline">
            Open the {plugin.name} settings page (new tab)
          </a>
        </p>
        {plugin.redirectUrl && (
          <p>
            Redirect address: <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-xs">{plugin.redirectUrl}</code>
          </p>
        )}
        {blocked && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
            Not available yet. The operator must set <span className="font-mono">{plugin.missingConfig.join(' and ')}</span> on the server.
          </p>
        )}
        {plugin.fields.map(({ key, label, hint, secret }) => (
          <Field key={key} label={label} htmlFor={`plugin-${key}`} hint={hint ?? undefined}>
            <Input
              id={`plugin-${key}`}
              type={secret ? 'password' : 'text'}
              autoComplete="off"
              value={config[key] ?? ''}
              onChange={(event) => setConfig({ ...config, [key]: event.target.value })}
            />
          </Field>
        ))}
        <div>
          <h3 className="font-medium text-slate-900">What agents can then do</h3>
          <ul className="mt-1 space-y-1">
            {plugin.tools.map((tool) => (
              <li key={tool.name}>
                <span className="font-mono text-xs">{tool.name}</span>: {tool.description}
              </li>
            ))}
          </ul>
        </div>
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

export default function IntegrationsPage() {
  const { can } = useWorkspace();
  const canManage = can('tools.manage');
  const { data, error, reload } = useResource<{ plugins: PluginDto[] }>('/plugins');
  const tools = useResource<{ tools: ToolInfoDto[] }>('/tools');
  const github = useResource<{ status: { configured: boolean; connected: boolean } }>('/github/status');
  const [connecting, setConnecting] = useState<PluginDto | null>(null);
  const [removing, setRemoving] = useState<PluginDto | null>(null);
  const [trying, setTrying] = useState<ToolInfoDto | null>(null);
  const action = useAction();

  const change = (path: string, method: 'PATCH' | 'POST' | 'DELETE', body?: object) =>
    action.run(async () => {
      await api(path, { method, body });
      await Promise.all([reload(), tools.reload()]);
    });
  const search = tools.data?.tools.find(({ name }) => name === 'web_search');

  return (
    <div>
      <PageHeader
        title="Integrations"
        description="Services that agents can use. A plugin counts as connected only after the service itself confirmed the account."
      />
      <div className="space-y-4">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {action.error && <ErrorBanner message={action.error} />}
        {!data && !error && <LoadingBlock label="Loading integrations…" />}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data?.plugins.map((plugin) => {
            const { badge, text } = pluginStatus(plugin);
            const { installation } = plugin;
            return (
              <Card key={plugin.id} className="flex flex-col p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-900">{plugin.name}</h2>
                  <StatusBadge status={badge} />
                  <span className="text-xs text-slate-500">Version {plugin.version}</span>
                </div>
                <p className="mt-1 text-sm text-slate-600">{plugin.description}</p>
                <p className={`mt-2 break-words text-sm ${installation?.lastError ? 'text-rose-700' : 'text-slate-600'}`}>{text}</p>
                <ul className="mt-3 space-y-1 text-xs text-slate-600">
                  {plugin.tools.map((tool) => {
                    const live = tools.data?.tools.find(({ name }) => name === tool.name);
                    return (
                      <li key={tool.name} className="flex flex-wrap items-center gap-x-2">
                        <span className="font-mono">{tool.name}</span>
                        <span>{tool.access === 'write' ? 'asks for approval' : 'only reads'}</span>
                        {live && (tool.access === 'read' || can('approvals.decide')) && (
                          <button type="button" className="min-h-6 font-medium text-ocean-700 underline" onClick={() => setTrying(live)}>
                            Try<span className="sr-only"> {tool.name}</span>
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {plugin.history.length > 0 && (
                  <details className="mt-3 text-xs text-slate-600">
                    <summary className="min-h-6 cursor-pointer font-medium">Last calls by agents</summary>
                    <ul className="mt-1 space-y-1">
                      {plugin.history.map((call) => (
                        <li key={call.id}>
                          <Link href={`/runs/${call.runId}`} className="text-ocean-700 underline">
                            {call.toolName}
                          </Link>{' '}
                          {call.status} {call.errorCode} {formatDate(call.createdAt)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {canManage ? (
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
                    <Button size="sm" variant={installation?.account ? 'secondary' : 'primary'} onClick={() => setConnecting(plugin)}>
                      {installation ? 'Connect again' : 'Connect'}
                    </Button>
                    {installation && (
                      <>
                        {installation.needsUpdate && (
                          <Button size="sm" disabled={action.busy} onClick={() => void change(`/plugins/${plugin.id}`, 'PATCH', { acceptVersion: plugin.version })}>
                            Accept version {plugin.version}
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" disabled={action.busy} onClick={() => void change(`/plugins/${plugin.id}/check`, 'POST')}>
                          Check now
                        </Button>
                        <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => void change(`/plugins/${plugin.id}`, 'PATCH', { enabled: !installation.enabled })}>
                          {installation.enabled ? 'Switch off' : 'Switch on'}
                        </Button>
                        <Button size="sm" variant="ghost" className="!text-rose-700 hover:!bg-rose-50" onClick={() => setRemoving(plugin)}>
                          Remove
                        </Button>
                      </>
                    )}
                  </div>
                ) : (
                  <p className="mt-auto pt-4 text-xs text-slate-500">Owners and admins connect plugins.</p>
                )}
              </Card>
            );
          })}
          {data && (
            <>
              <Card className="p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-900">GitHub</h2>
                  <StatusBadge status={github.data?.status.connected ? 'connected' : github.data?.status.configured ? 'sign_in_needed' : 'not_configured'} />
                </div>
                <p className="mt-1 text-sm text-slate-600">Each person connects one repository, which their own tasks can read.</p>
                <Link href="/settings" className="mt-3 inline-block text-sm font-medium text-ocean-700 underline">
                  GitHub settings
                </Link>
              </Card>
              <Card className="p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-900">Web search</h2>
                  <StatusBadge status={search?.configured ? 'configured' : 'not_configured'} />
                </div>
                <p className="mt-1 text-sm text-slate-600">Tavily, with one key for the whole server that the operator sets.</p>
                <Link href="/tools" className="mt-3 inline-block text-sm font-medium text-ocean-700 underline">
                  Rules and recent calls
                </Link>
              </Card>
            </>
          )}
        </div>
        <ApiKeys />
        <p className="text-sm text-slate-600">
          Is a service missing? If it offers an MCP server, add it under{' '}
          <Link href="/mcp" className="font-medium text-ocean-700 underline">
            MCP servers
          </Link>
          .
        </p>
      </div>
      {connecting && (
        <ConnectDialog
          plugin={connecting}
          onClose={() => setConnecting(null)}
          onDone={() => {
            setConnecting(null);
            void reload();
            void tools.reload();
          }}
        />
      )}
      {trying && <TryTool name={trying.name} access={trying.access} inputSchema={trying.inputSchema} onClose={() => setTrying(null)} />}
      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? ''}?`}
        description="The saved key is deleted and agents lose these tools. The key still works at the service until you revoke it there."
        confirmLabel="Remove"
        loading={action.busy}
        error={action.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void change(`/plugins/${removing!.id}`, 'DELETE').then((done) => done && setRemoving(null))}
      />
    </div>
  );
}
