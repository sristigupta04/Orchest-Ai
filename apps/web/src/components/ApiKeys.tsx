'use client';

import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { ApiKeyDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { Button, Card, CardHeader, ConfirmDialog, ErrorBanner, Field, Input, LoadingBlock, Modal } from './ui';
import { useWorkspace } from './workspace';

const EMPTY = { name: '', host: '', header: 'Authorization', value: '' };

/** Keys for the "API request" step of workflows. */
export function ApiKeys() {
  const { can } = useWorkspace();
  const { data, error, reload } = useResource<{ apiKeys: ApiKeyDto[] }>('/api-keys');
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [removing, setRemoving] = useState<ApiKeyDto | null>(null);
  const action = useAction();
  const manage = can('tools.manage');
  const set = (change: Partial<typeof EMPTY>) => setForm((old) => ({ ...(old ?? EMPTY), ...change }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api('/api-keys', { method: 'POST', body: form! });
      setForm(null);
      await reload();
    });
  };
  return (
    <Card>
      <CardHeader title="API keys for workflows" description="Used by the step “API request”. Each key is sent to one host only, over https." action={manage && <Button size="sm" onClick={() => setForm(EMPTY)}>Add key</Button>} />
      {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingBlock />}
      {data?.apiKeys.length === 0 && <p className="p-5 text-sm text-slate-600">No keys saved.</p>}
      <ul className="divide-y divide-slate-100">
        {data?.apiKeys.map((key) => (
          <li key={key.id} className="flex items-center justify-between gap-3 px-5 py-3">
            <div className="min-w-0 text-sm text-slate-900">
              <span className="font-medium">{key.name}</span> <span className="break-all text-slate-600">{key.host}</span>
              <p className="text-xs text-slate-600">
                {key.header}, ends with {key.hint}, added by {key.createdByEmail} on {formatDate(key.createdAt)}
              </p>
            </div>
            {manage && (
              <Button size="sm" variant="danger-outline" aria-label={`Delete key ${key.name}`} onClick={() => setRemoving(key)}>
                Delete
              </Button>
            )}
          </li>
        ))}
      </ul>
      {form && (
        <Modal
          open
          onClose={() => setForm(null)}
          title="Add an API key"
          footer={
            <>
              <Button variant="secondary" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button type="submit" form="api-key-form" loading={action.busy}>
                Save
              </Button>
            </>
          }
        >
          <form id="api-key-form" onSubmit={submit} className="space-y-4">
            <Field label="Name" htmlFor="key-name" hint="Workflows use this name, for example crm.">
              <Input id="key-name" required maxLength={60} value={form.name} onChange={(event) => set({ name: event.target.value })} />
            </Field>
            <Field label="Host" htmlFor="key-host" hint="For example api.example.com">
              <Input id="key-host" required value={form.host} onChange={(event) => set({ host: event.target.value })} />
            </Field>
            <Field label="Header" htmlFor="key-header">
              <Input id="key-header" required value={form.header} onChange={(event) => set({ header: event.target.value })} />
            </Field>
            <Field label="Value of the header" htmlFor="key-value" hint="Many services want the word Bearer and a space before the key. Stored encrypted, never shown again.">
              <Input id="key-value" required type="password" autoComplete="off" value={form.value} onChange={(event) => set({ value: event.target.value })} />
            </Field>
            {action.error && <ErrorBanner message={action.error} />}
          </form>
        </Modal>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={`Delete key ${removing?.name ?? ''}?`}
        description="Workflows that use it will fail at that step. The key still works at the service until you revoke it there."
        confirmLabel="Delete"
        loading={action.busy}
        error={action.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() =>
          void action.run(async () => {
            await api(`/api-keys/${removing!.id}`, { method: 'DELETE' });
            setRemoving(null);
            await reload();
          })
        }
      />
    </Card>
  );
}
