'use client';

import { useState } from 'react';
import { formatTokens, formatUsd } from '@/lib/format';
import { useResource } from '@/lib/useResource';
import type { ModelUsageDto, UsageSums } from '@/lib/types';
import { Card, CardHeader, EmptyState, ErrorBanner, LoadingBlock, PageHeader, Select, StatCard } from '@/components/ui';

interface Day {
  day: string;
  tokens: number;
  calls: number;
}
interface Usage {
  days: number;
  cloudflareToday: { neurons: number; freePerDay: number } | null;
  daily: Day[];
  byModel: Array<ModelUsageDto & { failedCalls: number; averageLatencyMs: number }>;
  byAgent: Array<UsageSums & { agentId: string; agentName: string; calls: number }>;
}

const tokens = (row: UsageSums) => (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
/** Null when no row has a value, so an unknown cost never shows as zero. */
const sum = (rows: UsageSums[], field: keyof UsageSums) =>
  rows.reduce<number | null>((total, row) => (row[field] === null ? total : (total ?? 0) + row[field]), null);

export default function UsagePage() {
  const [days, setDays] = useState(30);
  const { data, error, reload } = useResource<Usage>(`/usage?days=${days}`);
  const calls = data?.byModel.reduce((total, row) => total + row.calls, 0) ?? 0;
  const failed = data?.byModel.reduce((total, row) => total + row.failedCalls, 0) ?? 0;
  return (
    <div>
      <PageHeader
        title="Usage"
        description="Every model call made in this workspace, including failed calls and fallbacks."
        actions={
          <Select aria-label="Period" value={days} onChange={(event) => setDays(Number(event.target.value))}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </Select>
        }
      />
      {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingBlock />}
      {data && calls === 0 && (
        <Card>
          <EmptyState title="No model calls in this period" description="Usage appears here after the first agent run." />
        </Card>
      )}
      {data && calls > 0 && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label="Tokens" value={formatTokens(data.byModel.reduce((total, row) => total + tokens(row), 0))} />
            <StatCard label="Model calls" value={calls} hint={`${failed} failed`} accent={failed ? 'rose' : 'slate'} />
            <StatCard label="Reported cost" value={formatUsd(sum(data.byModel, 'reportedCostUsd'))} hint="Returned by providers" />
            <StatCard label="Estimated cost" value={formatUsd(sum(data.byModel, 'estimatedCostUsd'))} hint="From prices you entered" />
          </div>
          {data.cloudflareToday && <FreeAllowance {...data.cloudflareToday} />}
          <DailyTokens days={data.daily} />
          <UsageTable
            title="By model"
            head="Model"
            rows={data.byModel.map((row) => ({
              key: `${row.provider}/${row.model}`,
              name: `${row.provider}/${row.model}`,
              note: `${row.failedCalls} failed, ${(row.averageLatencyMs / 1000).toFixed(1)} s on average`,
              ...row,
            }))}
          />
          <UsageTable title="By agent" head="Agent" rows={data.byAgent.map((row) => ({ key: row.agentId, name: row.agentName, ...row }))} />
        </div>
      )}
    </div>
  );
}

function FreeAllowance({ neurons, freePerDay }: { neurons: number; freePerDay: number }) {
  const percent = Math.min(100, (neurons / freePerDay) * 100);
  return (
    <Card>
      <CardHeader
        title="Cloudflare free allowance today"
        description="Used by this workspace. Other workspaces and apps on the same Cloudflare account share the allowance. It resets at 00:00 UTC."
      />
      <div className="p-5">
        <p className="text-sm text-slate-700">
          <span className="font-semibold text-slate-900">{neurons.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span> of{' '}
          {freePerDay.toLocaleString()} neurons
        </p>
        <div
          role="progressbar"
          aria-label="Cloudflare free allowance used today"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
        >
          <div className="h-full rounded-full bg-ocean-600" style={{ width: neurons > 0 ? `max(4px, ${percent}%)` : 0 }} />
        </div>
      </div>
    </Card>
  );
}

function DailyTokens({ days }: { days: Day[] }) {
  const [active, setActive] = useState<Day | null>(null);
  const max = Math.max(...days.map((day) => day.tokens), 1);
  const label = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <Card>
      <CardHeader
        title="Tokens per day"
        description="Days in UTC"
        action={
          <p className="h-4 text-xs text-slate-600" aria-live="polite">
            {active && `${label(active.day)}: ${active.tokens.toLocaleString()} tokens in ${active.calls} calls`}
          </p>
        }
      />
      <div className="p-5">
        <p className="mb-1 text-xs text-slate-500">{formatTokens(max)}</p>
        <div className="flex h-40 items-stretch gap-0.5 border-b border-t border-slate-200 border-t-slate-100" onMouseLeave={() => setActive(null)}>
          {days.map((day) => (
            <button
              key={day.day}
              type="button"
              aria-label={`${label(day.day)}: ${day.tokens} tokens in ${day.calls} calls`}
              onMouseEnter={() => setActive(day)}
              onFocus={() => setActive(day)}
              className="flex min-w-0 flex-1 items-end justify-center hover:bg-slate-50 focus-visible:bg-slate-100 focus-visible:outline-none"
            >
              <span
                className="w-full max-w-6 rounded-t bg-ocean-600"
                style={{ height: day.tokens ? `max(2px, ${(day.tokens / max) * 100}%)` : 0 }}
              />
            </button>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-slate-500">
          <span>{label(days[0].day)}</span>
          <span>{label(days[days.length - 1].day)}</span>
        </div>
      </div>
    </Card>
  );
}

function UsageTable({
  title,
  head,
  rows,
}: {
  title: string;
  head: string;
  rows: Array<UsageSums & { key: string; name: string; note?: string; calls: number }>;
}) {
  return (
    <Card>
      <CardHeader title={title} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-slate-100 text-xs text-slate-500">
            <tr>
              <th className="px-5 py-2.5 font-medium">{head}</th>
              {['Calls', 'Input tokens', 'Output tokens', 'Reported cost', 'Estimated cost'].map((name) => (
                <th key={name} className="px-5 py-2.5 text-right font-medium">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular-nums">
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="px-5 py-3">
                  <p className="font-medium text-slate-800">{row.name}</p>
                  {row.note && <p className="text-xs text-slate-500">{row.note}</p>}
                </td>
                <td className="px-5 py-3 text-right">{row.calls}</td>
                <td className="px-5 py-3 text-right">{(row.inputTokens ?? 0).toLocaleString()}</td>
                <td className="px-5 py-3 text-right">{(row.outputTokens ?? 0).toLocaleString()}</td>
                <td className="px-5 py-3 text-right">{formatUsd(row.reportedCostUsd)}</td>
                <td className="px-5 py-3 text-right">{formatUsd(row.estimatedCostUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
