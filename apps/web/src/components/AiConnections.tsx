'use client';

import { useState, type FormEvent } from 'react';
import { CONNECTABLE_PROVIDERS, PROVIDER_CATALOG, type ConnectableProvider } from '@orchestai/shared/client';
import { api, getStoredUser } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';
import type { AiConnectionDto, AiConnectionsResponse } from '@/lib/types';
import { StatusBadge } from './StatusBadge';
import { Button, Card, CardHeader, ConfirmDialog, ErrorBanner, Field, Input, LoadingBlock, Modal } from './ui';

export function AiConnections() {
  const { data, error, reload } = useResource<AiConnectionsResponse>('/ai-connections');
  const [editing, setEditing] = useState<ConnectableProvider | null>(null);
  const [removing, setRemoving] = useState<AiConnectionDto | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [accountId, setAccountId] = useState('');
  const [sharedResult, setSharedResult] = useState('');
  const isPlatformAdmin = getStoredUser()?.role === 'admin';
  const save = useAction();
  const test = useAction();
  const remove = useAction();

  const runTest = async (id: string) => {
    setTesting(id);
    await test.run(async () => {
      await api(`/ai-connections/${id}/test`, { method: 'POST' });
    });
    setTesting(null);
    await reload();
  };

  const testShared = async () => {
    setTesting('shared');
    setSharedResult('');
    await test.run(async () => {
      const { models } = await api<{ models: string[] }>('/ai-connections/shared/test', { method: 'POST' });
      setSharedResult(`Works. ${models.length} models found.`);
    });
    setTesting(null);
  };

  const onSave = async (event: FormEvent) => {
    event.preventDefault();
    let savedId = '';
    const done = await save.run(async () => {
      const response = await api<{ connection: AiConnectionDto }>('/ai-connections', {
        method: 'POST',
        body: { provider: editing, apiKey, ...(editing === 'cloudflare' ? { accountId: accountId.trim() } : { baseUrl }) },
      });
      savedId = response.connection.id;
    });
    if (!done) return;
    setEditing(null);
    setApiKey('');
    await runTest(savedId);
  };

  return (
    <Card>
      <CardHeader
        title="AI connections"
        description="Your own API keys. They are encrypted, never shown again, and used only for runs that you start, including runs in team workspaces."
      />
      <div className="space-y-4 p-5">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {test.error && <ErrorBanner message={`Connection test failed: ${test.error}`} />}
        {!data && !error && <LoadingBlock />}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900">Shared Cloudflare Workers AI</p>
              <p className="mt-1 break-words text-xs text-slate-600">
                {data.shared.configured
                  ? `Set on the server. Everyone can use it, and everyone shares its free daily allowance. Default model: ${data.shared.model}.`
                  : `Not set up. ${data.shared.missing.join(' and ')} must be set on the server.`}
              </p>
              <p role="status" className="text-xs text-emerald-700">
                {sharedResult}
              </p>
            </div>
            {data.shared.configured && isPlatformAdmin && (
              <Button size="sm" variant="secondary" loading={testing === 'shared'} onClick={() => void testShared()}>
                Test shared account
              </Button>
            )}
          </div>
        )}
        {data && (
          <ul className="divide-y divide-slate-100">
            {CONNECTABLE_PROVIDERS.map((provider) => {
              const info = PROVIDER_CATALOG[provider];
              const connection = data.connections.find((item) => item.provider === provider);
              return (
                <li key={provider} className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-slate-900">{info.label}</p>
                      {connection && <StatusBadge status={connection.status} />}
                    </div>
                    <p className="mt-1 break-words text-xs text-slate-500">
                      {connection
                        ? `Key ending in ${connection.apiKeyLast4}, ${connection.baseUrl ?? ''}. ${
                            connection.lastTestedAt
                              ? `Tested ${relativeTime(connection.lastTestedAt)}, ${connection.models.length} models found.`
                              : 'Not tested yet.'
                          }`
                        : provider === 'cloudflare' && data.shared.configured
                          ? 'Optional. Connect your own account to use your own free allowance instead of the shared one.'
                          : info.help}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {connection && (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={testing === connection.id}
                          onClick={() => void runTest(connection.id)}
                        >
                          Test<span className="sr-only"> {info.label}</span>
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(connection)}>
                          Remove<span className="sr-only"> {info.label}</span>
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setApiKey('');
                        setAccountId(/accounts\/([0-9a-f]{32})\//i.exec(connection?.baseUrl ?? '')?.[1] ?? '');
                        setBaseUrl(connection?.baseUrl ?? info.baseUrl ?? '');
                        setEditing(provider);
                      }}
                    >
                      {connection ? 'Replace key' : 'Connect'}
                      <span className="sr-only"> {info.label}</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Connect ${PROVIDER_CATALOG[editing].label}` : ''}
        description={editing ? PROVIDER_CATALOG[editing].help : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="connection-form" loading={save.busy}>
              Save and test
            </Button>
          </>
        }
      >
        <form id="connection-form" onSubmit={(event) => void onSave(event)} className="space-y-4">
          <Field label={editing === 'cloudflare' ? 'API token' : 'API key'} htmlFor="connection-key">
            <Input
              id="connection-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              required
              data-autofocus
            />
          </Field>
          {editing === 'cloudflare' ? (
            <Field label="Account ID" htmlFor="connection-account" hint="In the Cloudflare dashboard: Workers AI, then Use REST API.">
              <Input id="connection-account" value={accountId} onChange={(event) => setAccountId(event.target.value)} required />
            </Field>
          ) : (
            <Field label="Base URL" htmlFor="connection-url" hint="Change this only for a gateway or a custom service.">
              <Input id="connection-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required />
            </Field>
          )}
          {save.error && <ErrorBanner message={save.error} />}
        </form>
      </Modal>

      <ConfirmDialog
        open={removing !== null}
        title="Remove connection"
        confirmLabel="Remove connection"
        loading={remove.busy}
        error={remove.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() =>
          void remove
            .run(async () => {
              await api(`/ai-connections/${removing?.id}`, { method: 'DELETE' });
              await reload();
            })
            .then((done) => done && setRemoving(null))
        }
        description={
          <>
            <p>The saved key is deleted. Your agents that use this provider will fail until you connect it again.</p>
          </>
        }
      />
    </Card>
  );
}
