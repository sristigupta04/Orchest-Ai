'use client';

import { useState, type FormEvent } from 'react';
import { CONNECTABLE_PROVIDERS, PROVIDER_CATALOG, type ConnectableProvider } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';
import type { AiConnectionDto } from '@/lib/types';
import { StatusBadge } from './StatusBadge';
import { Button, Card, CardHeader, ConfirmDialog, ErrorBanner, Field, Input, LoadingBlock, Modal } from './ui';

export function AiConnections() {
  const { data, error, reload } = useResource<{ connections: AiConnectionDto[] }>('/ai-connections');
  const [editing, setEditing] = useState<ConnectableProvider | null>(null);
  const [removing, setRemoving] = useState<AiConnectionDto | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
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

  const onSave = async (event: FormEvent) => {
    event.preventDefault();
    let savedId = '';
    const done = await save.run(async () => {
      const response = await api<{ connection: AiConnectionDto }>('/ai-connections', {
        method: 'POST',
        body: { provider: editing, apiKey, baseUrl },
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
                          Test
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(connection)}>
                          Remove
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setApiKey('');
                        setBaseUrl(connection?.baseUrl ?? info.baseUrl ?? '');
                        setEditing(provider);
                      }}
                    >
                      {connection ? 'Replace key' : 'Connect'}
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
          <Field label="API key" htmlFor="connection-key">
            <Input
              id="connection-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              required
              autoFocus
            />
          </Field>
          <Field label="Base URL" htmlFor="connection-url" hint="Change this only for a gateway or a custom service.">
            <Input id="connection-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required />
          </Field>
          {save.error && <ErrorBanner message={save.error} />}
        </form>
      </Modal>

      <ConfirmDialog
        open={removing !== null}
        title="Remove connection"
        confirmLabel="Remove connection"
        loading={remove.busy}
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
            {remove.error && <p className="mt-2 text-rose-600">{remove.error}</p>}
          </>
        }
      />
    </Card>
  );
}
