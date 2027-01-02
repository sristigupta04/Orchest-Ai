'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { WorkflowConfig } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import { Button, ErrorBanner, Field, Input, Modal, Textarea } from '../ui';

/** Asks for the input fields and starts a run. */
export function StartDialog({ workflowId, trigger, draft, initial = {}, onClose }: { workflowId: string; trigger: WorkflowConfig<'trigger'>; draft: boolean; initial?: Record<string, unknown>; onClose: () => void }) {
  const router = useRouter();
  const [input, setInput] = useState<Record<string, unknown>>({ ...trigger.defaults, ...initial });
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { runId } = await api<{ runId: string }>(`/workflows/${workflowId}/runs`, { method: 'POST', body: { draft, input } });
      router.push(`/runs/${runId}`);
    });
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={draft ? 'Test the draft' : 'Run the workflow'}
      description={draft ? 'This is a real run: models, tools and approvals work as usual.' : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="start-form" loading={busy}>
            {draft ? 'Start test' : 'Run'}
          </Button>
        </>
      }
    >
      <form id="start-form" onSubmit={submit} className="space-y-4" noValidate>
        {trigger.fields.length === 0 && <p className="text-sm text-slate-600">This workflow needs no input.</p>}
        {trigger.fields.map(({ name, label, type, required }) => {
          const id = `start-${name}`;
          const value = input[name];
          const set = (next: unknown) => setInput({ ...input, [name]: next });
          if (type === 'boolean') {
            return (
              <label key={name} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={value === true} onChange={(event) => set(event.target.checked)} />
                {label}
              </label>
            );
          }
          const text = value === undefined ? '' : String(value);
          return (
            <Field key={name} label={required ? label : `${label} (optional)`} htmlFor={id}>
              {type === 'long_text' ? (
                <Textarea id={id} required={required} rows={6} value={text} onChange={(event) => set(event.target.value)} />
              ) : (
                <Input id={id} required={required} type={type === 'number' ? 'number' : 'text'} step="any" value={text} onChange={(event) => set(event.target.value)} />
              )}
            </Field>
          );
        })}
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}
