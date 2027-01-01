'use client';

import { useState } from 'react';
import { CONNECTABLE_PROVIDERS, PROVIDER_CATALOG } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { useAction, useResource } from '@/lib/useResource';
import { useWorkspace } from './workspace';
import { Button, Card, CardHeader, ErrorBanner, Field, Input, Select } from './ui';

export interface UsageLimit {
  kind: 'provider' | 'member';
  target: string;
  tokenLimit: number | null;
  costLimitUsd: number | null;
}

/** Monthly limits for one provider or one member, next to the budget of the workspace. */
export function UsageLimits({ saved, editable, onSaved }: { saved: UsageLimit[]; editable: boolean; onSaved: () => Promise<void> }) {
  const { workspace } = useWorkspace();
  const { data, error } = useResource<{ members: Array<{ userId: string; name: string }> }>(`/workspaces/${workspace!.id}/members`);
  const [limits, setLimits] = useState(saved);
  const [done, setDone] = useState(false);
  const action = useAction();
  const targets = [
    ...CONNECTABLE_PROVIDERS.map((name) => ({ kind: 'provider' as const, target: name as string, label: PROVIDER_CATALOG[name].label })),
    ...(data?.members ?? []).map(({ userId, name }) => ({ kind: 'member' as const, target: userId, label: name })),
  ];
  const keyOf = ({ kind, target }: Pick<UsageLimit, 'kind' | 'target'>) => `${kind}:${target}`;
  const taken = new Set(limits.map(keyOf));
  const free = targets.find((target) => !taken.has(keyOf(target)));
  const change = (next: UsageLimit[]) => {
    setLimits(next);
    setDone(false);
  };
  const update = (index: number, values: Partial<UsageLimit>) => change(limits.map((limit, position) => (position === index ? { ...limit, ...values } : limit)));
  const number = (value: string) => (value === '' ? null : Number(value));

  return (
    <Card>
      <CardHeader
        title="Limits for providers and members"
        description="When a provider's limit is used up, agents go on with their fallback models. When a member's limit is used up, runs of that member stop."
      />
      <form
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => {
              await api('/models/limits', { method: 'PUT', body: { limits } });
              await onSaved();
            })
            .then(setDone);
        }}
      >
        {error && <ErrorBanner message={error} />}
        {limits.length === 0 && <p className="text-sm text-slate-600">No limits yet.</p>}
        {limits.map((limit, index) => (
          <div key={keyOf(limit)} className="grid items-end gap-3 border-b border-slate-100 pb-4 sm:grid-cols-[1fr_9rem_9rem_auto]">
            <Field label="Provider or member" htmlFor={`limit-${index}`}>
              <Select
                id={`limit-${index}`}
                value={keyOf(limit)}
                disabled={!editable}
                onChange={(event) => {
                  const chosen = targets.find((target) => keyOf(target) === event.target.value)!;
                  update(index, { kind: chosen.kind, target: chosen.target });
                }}
              >
                {!targets.some((target) => keyOf(target) === keyOf(limit)) && <option value={keyOf(limit)}>{data ? 'Former member' : 'Loading'}</option>}
                {(['provider', 'member'] as const).map((kind) => (
                  <optgroup key={kind} label={kind === 'provider' ? 'Providers' : 'Members'}>
                    {targets
                      .filter((target) => target.kind === kind)
                      .map((target) => (
                        <option key={keyOf(target)} value={keyOf(target)} disabled={taken.has(keyOf(target)) && keyOf(target) !== keyOf(limit)}>
                          {target.label}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <Field label="Tokens per month" htmlFor={`limit-tokens-${index}`}>
              <Input
                id={`limit-tokens-${index}`}
                type="number"
                min={1}
                value={limit.tokenLimit ?? ''}
                disabled={!editable}
                required={limit.costLimitUsd === null}
                onChange={(event) => update(index, { tokenLimit: number(event.target.value) })}
              />
            </Field>
            <Field label="USD per month" htmlFor={`limit-cost-${index}`}>
              <Input
                id={`limit-cost-${index}`}
                type="number"
                min={0.01}
                step="0.01"
                value={limit.costLimitUsd ?? ''}
                disabled={!editable}
                onChange={(event) => update(index, { costLimitUsd: number(event.target.value) })}
              />
            </Field>
            {editable && (
              <Button
                variant="ghost"
                aria-label={`Remove the limit for ${targets.find((target) => keyOf(target) === keyOf(limit))?.label ?? 'this member'}`}
                onClick={() => change(limits.filter((_, position) => position !== index))}
              >
                Remove
              </Button>
            )}
          </div>
        ))}
        {action.error && <ErrorBanner message={action.error} />}
        {editable && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" disabled={!free} onClick={() => free && change([...limits, { kind: free.kind, target: free.target, tokenLimit: null, costLimitUsd: null }])}>
              Add limit
            </Button>
            <Button type="submit" loading={action.busy}>
              Save limits
            </Button>
            <span role="status" className="text-sm text-emerald-700">
              {done && 'Saved'}
            </span>
          </div>
        )}
      </form>
    </Card>
  );
}
