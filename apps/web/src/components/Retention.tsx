'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useResource } from '@/lib/useResource';
import { Button, Card, CardHeader, ConfirmDialog, ErrorBanner, Field, LoadingBlock, Select } from './ui';

interface Times {
  runDays: number | null;
  auditDays: number | null;
}
interface Expired {
  tasks: number;
  chats: number;
  auditEvents: number;
}

const CHOICES = [
  ['', 'Keep forever'],
  ['30', '30 days'],
  ['90', '90 days'],
  ['180', '180 days'],
  ['365', '1 year'],
  ['730', '2 years'],
] as const;
const query = ({ runDays, auditDays }: Times) =>
  new URLSearchParams([...(runDays ? [['runDays', String(runDays)]] : []), ...(auditDays ? [['auditDays', String(auditDays)]] : [])]).toString();

/** How long history stays. Before saving, the page says how much would be deleted now. */
export function Retention({ workspaceId }: { workspaceId: string }) {
  const path = `/workspaces/${workspaceId}/retention`;
  const { data, error, reload } = useResource<{ retention: Times }>(path);
  const [draft, setDraft] = useState<Times | null>(null);
  const [expired, setExpired] = useState<Expired | null>(null);
  const [saved, setSaved] = useState(false);
  const check = useAction();
  const save = useAction();
  const times = draft ?? data?.retention;
  const field = (id: keyof Times, label: string, hint: string) => (
    <Field label={label} htmlFor={id} hint={hint}>
      <Select
        id={id}
        value={times![id] ?? ''}
        onChange={(event) => {
          setDraft({ ...times!, [id]: event.target.value ? Number(event.target.value) : null });
          setSaved(false);
        }}
      >
        {!CHOICES.some(([value]) => value === String(times![id] ?? '')) && <option value={times![id]!}>{times![id]} days</option>}
        {CHOICES.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </Select>
    </Field>
  );
  return (
    <Card>
      <CardHeader title="Data retention" description="OrchestAI can delete old history by itself. Deleted history cannot be restored." />
      <div className="space-y-4 p-5">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {!times && !error && <LoadingBlock />}
        {times && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {field('runDays', 'Runs and chats', 'Counts from the end of the run or the last message. Also deletes their files and logs.')}
              {field('auditDays', 'Audit trail', 'Ask whoever is responsible for compliance before you shorten this.')}
            </div>
            {check.error && <ErrorBanner message={check.error} />}
            <div className="flex items-center gap-3">
              <Button
                loading={check.busy}
                disabled={!draft}
                onClick={() => void check.run(async () => setExpired((await api<{ expired: Expired }>(`${path}?${query(times)}`)).expired))}
              >
                Save retention
              </Button>
              <span role="status" className="text-sm text-emerald-700">
                {saved && 'Saved'}
              </span>
            </div>
          </>
        )}
      </div>
      <ConfirmDialog
        open={expired !== null}
        title="Change data retention"
        confirmLabel="Save retention"
        loading={save.busy}
        onCancel={() => setExpired(null)}
        onConfirm={() =>
          void save
            .run(async () => {
              await api(path, { method: 'PUT', body: times });
              await reload();
            })
            .then((done) => {
              if (!done) return;
              setDraft(null);
              setExpired(null);
              setSaved(true);
            })
        }
        description={
          expired && (
            <>
              <p>
                {expired.tasks + expired.chats + expired.auditEvents === 0
                  ? 'Nothing is old enough to be deleted now.'
                  : `This deletes ${expired.tasks} tasks with their runs, ${expired.chats} chats and ${expired.auditEvents} audit entries within a few minutes.`}
              </p>
              {save.error && <p className="mt-2 text-rose-700">{save.error}</p>}
            </>
          )
        }
      />
    </Card>
  );
}
