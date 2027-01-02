'use client';

import { useEffect, useState } from 'react';
import { TASK_CLASSES, type ModelChoice, type TaskClass } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatTokens, formatUsd } from '@/lib/format';
import { useAction, useResource } from '@/lib/useResource';
import type { AiConnectionDto } from '@/lib/types';
import { ModelChoices } from '@/components/ModelChoices';
import { UsageLimits, type UsageLimit } from '@/components/UsageLimits';
import { useWorkspace } from '@/components/workspace';
import { Button, Card, CardHeader, ErrorBanner, Field, Input, LoadingBlock, PageHeader } from '@/components/ui';

interface Price extends ModelChoice {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}
interface ModelSettings {
  routes: Array<{ taskClass: TaskClass; choices: ModelChoice[] }>;
  prices: Price[];
  budget: { monthlyTokenLimit: number | null; monthlyCostLimitUsd: number | null };
  month: { tokens: number; reportedCostUsd: number; estimatedCostUsd: number };
  limits: UsageLimit[];
}

const CLASS_HELP: Record<TaskClass, string> = {
  general: 'Used when no other kind matches, or when the matching kind has no models.',
  coding: 'Code, bugs, repositories, SQL',
  research: 'Searching, sources, market and competitor questions',
  writing: 'Drafts, emails, articles, translation',
  analysis: 'Data, metrics, trends, calculations',
};

export default function ModelsPage() {
  const settings = useResource<ModelSettings>('/models');
  const connections = useResource<{ connections: AiConnectionDto[] }>('/ai-connections');
  const { can } = useWorkspace();
  const editable = can('models.manage');
  const error = settings.error ?? connections.error;
  return (
    <div>
      <PageHeader
        title="Models"
        description="Choose which models this workspace uses for each kind of task, and how much it may spend."
      />
      {error && <ErrorBanner message={error} onRetry={() => void Promise.all([settings.reload(), connections.reload()])} />}
      {!editable && <p className="mb-4 text-sm text-slate-500">Only owners and admins can change these settings.</p>}
      {(!settings.data || !connections.data) && !error && <LoadingBlock />}
      {settings.data && connections.data && (
        <div className="space-y-6">
          <Routes data={settings.data} connections={connections.data.connections} editable={editable} />
          <Budget data={settings.data} editable={editable} onSaved={settings.reload} />
          <UsageLimits saved={settings.data.limits} editable={editable} onSaved={settings.reload} />
          <Prices data={settings.data} connections={connections.data.connections} editable={editable} />
        </div>
      )}
    </div>
  );
}

function SaveRow({ action, saved, onSave }: { action: ReturnType<typeof useAction>; saved: boolean; onSave: () => void }) {
  return (
    <div className="flex items-center gap-3 border-t border-slate-100 pt-4">
      <Button onClick={onSave} loading={action.busy}>
        Save changes
      </Button>
      <span role="status" className="text-sm text-emerald-700">
        {saved && !action.error ? 'Saved' : ''}
      </span>
      {action.error && <p role="alert" className="text-sm text-rose-700">{action.error}</p>}
    </div>
  );
}

function Routes({ data, connections, editable }: { data: ModelSettings; connections: AiConnectionDto[]; editable: boolean }) {
  const [routes, setRoutes] = useState(() => new Map(data.routes.map((route) => [route.taskClass, route.choices])));
  const [saved, setSaved] = useState(false);
  const action = useAction();
  return (
    <Card>
      <CardHeader
        title="Automatic routing"
        description="Agents set to Automatic use the first model here that works. Without any models here, they use the default Cloudflare model. The kind of task is decided by words in its title and instructions. Each run's log says which model was chosen and why."
      />
      <div className="space-y-5 p-5">
        {TASK_CLASSES.map((taskClass) => (
          <div key={taskClass} className="grid gap-2 lg:grid-cols-[14rem_1fr]">
            <div>
              <p className="text-sm font-medium capitalize text-slate-800">{taskClass}</p>
              <p className="text-xs text-slate-500">{CLASS_HELP[taskClass]}</p>
            </div>
            <div>
              {!editable && !routes.get(taskClass)?.length && <p className="text-sm text-slate-500">No models</p>}
              <ModelChoices
                id={`route-${taskClass}`}
                choices={routes.get(taskClass) ?? []}
                onChange={(choices) => {
                  setSaved(false);
                  setRoutes(new Map(routes).set(taskClass, choices));
                }}
                connections={connections}
                max={5}
                disabled={!editable}
                addLabel={routes.get(taskClass)?.length ? 'Add fallback' : 'Add model'}
              />
            </div>
          </div>
        ))}
        {editable && (
          <SaveRow
            action={action}
            saved={saved}
            onSave={() =>
              void action
                .run(async () => {
                  const body = {
                    routes: [...routes].filter(([, choices]) => choices.length > 0).map(([taskClass, choices]) => ({ taskClass, choices })),
                  };
                  await api('/models/routes', { method: 'PUT', body });
                })
                .then(setSaved)
            }
          />
        )}
      </div>
    </Card>
  );
}

function Budget({ data, editable, onSaved }: { data: ModelSettings; editable: boolean; onSaved: () => Promise<void> }) {
  const [tokens, setTokens] = useState(data.budget.monthlyTokenLimit?.toString() ?? '');
  const [cost, setCost] = useState(data.budget.monthlyCostLimitUsd?.toString() ?? '');
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const { month } = data;
  return (
    <Card>
      <CardHeader
        title="Monthly budget"
        description="New model calls stop when a limit is reached. Calls already running can go slightly over. Resets on the first day of the month, UTC."
      />
      <div className="space-y-4 p-5">
        <p className="text-sm text-slate-700">
          Used this month: {formatTokens(month.tokens)} tokens, {formatUsd(month.reportedCostUsd)} reported by providers,{' '}
          {formatUsd(month.estimatedCostUsd)} estimated from your prices.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Token limit" htmlFor="budget-tokens" hint="Leave empty for no limit.">
            <Input
              id="budget-tokens"
              type="number"
              min={1}
              value={tokens}
              disabled={!editable}
              onChange={(event) => setTokens(event.target.value)}
            />
          </Field>
          <Field
            label="Cost limit (USD)"
            htmlFor="budget-cost"
            hint="Counts only calls with a reported cost or a price below. Set a token limit too if some models have no price."
          >
            <Input
              id="budget-cost"
              type="number"
              min={0}
              step="0.01"
              value={cost}
              disabled={!editable}
              onChange={(event) => setCost(event.target.value)}
            />
          </Field>
        </div>
        {editable && (
          <SaveRow
            action={action}
            saved={saved}
            onSave={() =>
              void action
                .run(async () => {
                  await api('/models/budget', {
                    method: 'PUT',
                    body: { monthlyTokenLimit: tokens ? Number(tokens) : null, monthlyCostLimitUsd: cost ? Number(cost) : null },
                  });
                  await onSaved();
                })
                .then(setSaved)
            }
          />
        )}
      </div>
    </Card>
  );
}

function Prices({ data, connections, editable }: { data: ModelSettings; connections: AiConnectionDto[]; editable: boolean }) {
  const [prices, setPrices] = useState<Price[]>(data.prices);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  useEffect(() => setSaved(false), [prices]);
  return (
    <Card>
      <CardHeader
        title="Model prices"
        description="Used to estimate cost when a provider does not report it. Copy prices from your provider's price list. Estimates are not a bill."
      />
      <div className="space-y-4 p-5">
        {prices.length === 0 && <p className="text-sm text-slate-500">No prices yet. Cost shows as unknown unless the provider reports it.</p>}
        <ModelChoices
          id="price"
          choices={prices}
          connections={connections}
          max={100}
          disabled={!editable}
          addLabel="Add price"
          onChange={(choices) =>
            setPrices(choices.map((choice) => ({ inputUsdPerMillion: 0, outputUsdPerMillion: 0, ...choice })))
          }
        />
        {prices.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">Model</th>
                  <th className="py-2 pr-3 font-medium">USD per million input tokens</th>
                  <th className="py-2 font-medium">USD per million output tokens</th>
                </tr>
              </thead>
              <tbody>
                {prices.map((price, index) => (
                  <tr key={index}>
                    <td className="py-1.5 pr-3 font-mono text-xs">{price.model || 'Unnamed model'}</td>
                    {(['inputUsdPerMillion', 'outputUsdPerMillion'] as const).map((field) => (
                      <td key={field} className="py-1.5 pr-3">
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          aria-label={`${price.model} ${field === 'inputUsdPerMillion' ? 'input' : 'output'} price`}
                          value={price[field]}
                          disabled={!editable}
                          onChange={(event) =>
                            setPrices(
                              prices.map((item, position) =>
                                position === index ? { ...item, [field]: Number(event.target.value) } : item,
                              ),
                            )
                          }
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editable && (
          <SaveRow
            action={action}
            saved={saved}
            onSave={() =>
              void action.run(async () => void (await api('/models/prices', { method: 'PUT', body: { prices } }))).then(setSaved)
            }
          />
        )}
      </div>
    </Card>
  );
}
