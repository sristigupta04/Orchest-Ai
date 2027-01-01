'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PROVIDER_CATALOG, type ConnectableProvider } from '@orchestai/shared/client';
import { formatTokens, formatUsd } from '@/lib/format';
import { useResource } from '@/lib/useResource';
import { BarChart } from '@/components/BarChart';
import { Card, CardHeader, EmptyState, ErrorBanner, LoadingBlock, Meter, PageHeader, Select, StatCard } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

interface Sums {
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** Null means unknown, which is not the same as zero. */
  reportedCostUsd: number | null;
  estimatedCostUsd: number | null;
}
const GROUPS = {
  model: 'Model',
  provider: 'Provider',
  agent: 'Agent',
  project: 'Project',
  workflow: 'Workflow',
  purpose: 'Purpose',
  member: 'Member',
} as const;
type Group = keyof typeof GROUPS;

interface Limit {
  kind: 'workspace' | 'provider' | 'member';
  target: string;
  name: string;
  measure: 'tokens' | 'cost';
  used: number;
  limit: number;
}
interface Usage {
  cloudflareToday: { neurons: number; freePerDay: number } | null;
  daily: Array<{ day: string; inputTokens: number; outputTokens: number; calls: number }>;
  total: Sums | null;
  limits: Limit[];
  groups: Record<Group, Array<Sums & { key: string; name: string }>>;
}

const PURPOSES: Record<string, string> = {
  agent: 'Agent steps',
  plan: 'Team plans',
  summary: 'Team summaries',
  embedding: 'Document search',
  workflow: 'Workflow steps',
};
const providerName = (name: string) => PROVIDER_CATALOG[name as ConnectableProvider]?.label ?? name;
const seconds = ({ latencyMs, calls }: Sums) => `${(latencyMs / Math.max(calls, 1) / 1000).toFixed(1)} s`;

export default function UsagePage() {
  const [days, setDays] = useState(30);
  const { can } = useWorkspace();
  const { data, error, reload } = useResource<Usage>(`/usage?days=${days}`);
  return (
    <div>
      <PageHeader
        title="Usage"
        description="Every model call in this workspace, including chats, failed calls and fallbacks."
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
      {data && (
        <div className="space-y-6">
          {data.total ? (
            <Totals total={data.total} />
          ) : (
            <Card>
              <EmptyState title="No model calls in this period" description="Usage appears here after the first agent run." />
            </Card>
          )}
          <Limits data={data} editable={can('models.manage')} />
          {data.total && (
            <>
              <BarChart
                title="Tokens per day"
                description="Days in UTC"
                series={[
                  { name: 'Input tokens', color: '#1279b8' },
                  { name: 'Output tokens', color: '#b45309' },
                ]}
                days={data.daily.map(({ day, inputTokens, outputTokens }) => ({ day, values: [inputTokens, outputTokens] }))}
                format={formatTokens}
                note={(index) => `${data.daily[index]!.calls} calls`}
              />
              <Breakdown groups={data.groups} seesMembers={can('models.manage')} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Totals({ total }: { total: Sums }) {
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      <StatCard label="Tokens" value={formatTokens(total.inputTokens + total.outputTokens)} hint={`${formatTokens(total.inputTokens)} in, ${formatTokens(total.outputTokens)} out`} />
      <StatCard label="Model calls" value={total.calls} hint={`${total.failedCalls} failed, ${seconds(total)} on average`} accent={total.failedCalls ? 'rose' : 'slate'} />
      <StatCard label="Reported cost" value={formatUsd(total.reportedCostUsd)} hint="Returned by providers" />
      <StatCard label="Estimated cost" value={formatUsd(total.estimatedCostUsd)} hint="From prices you entered" />
    </div>
  );
}

function Limits({ data, editable }: { data: Usage; editable: boolean }) {
  const free = data.cloudflareToday;
  return (
    <Card>
      <CardHeader
        title="Limits"
        description="Limits count from the first day of the month, UTC. Admins are told at 80% and when a limit is used up."
        action={
          editable && (
            <Link href="/models" className="text-sm font-medium text-ocean-700 hover:underline">
              Change limits
            </Link>
          )
        }
      />
      <div className="grid gap-x-8 gap-y-5 p-5 md:grid-cols-2">
        {data.limits.length === 0 && <p className="text-sm text-slate-600">No monthly limits are set.</p>}
        {data.limits.map((limit) => {
          const amount = (value: number) => (limit.measure === 'tokens' ? `${formatTokens(value)} tokens` : formatUsd(value));
          return (
            <Meter
              key={`${limit.kind}${limit.target}${limit.measure}`}
              label={limit.kind === 'workspace' ? 'Workspace' : limit.kind === 'provider' ? providerName(limit.target) : limit.name}
              value={limit.used}
              max={limit.limit}
              text={`${amount(limit.used)} of ${amount(limit.limit)}`}
            />
          );
        })}
        {free && (
          <Meter
            label="Cloudflare free allowance today"
            value={free.neurons}
            max={free.freePerDay}
            text={`${free.neurons.toLocaleString(undefined, { maximumFractionDigits: 1 })} of ${free.freePerDay.toLocaleString()} neurons`}
            hint="Used by this workspace. Everything on the same Cloudflare account shares it."
          />
        )}
      </div>
    </Card>
  );
}

function Breakdown({ groups, seesMembers }: { groups: Usage['groups']; seesMembers: boolean }) {
  const [group, setGroup] = useState<Group>('model');
  const rows = groups[group];
  const nameOf = (name: string) => (group === 'provider' ? providerName(name) : group === 'purpose' ? (PURPOSES[name] ?? name) : name);
  return (
    <Card>
      <CardHeader
        title={`Usage by ${GROUPS[group].toLowerCase()}`}
        description={group === 'member' && !seesMembers ? 'Only owners and admins see the usage of other members.' : undefined}
        action={
          <Select aria-label="Group by" value={group} onChange={(event) => setGroup(event.target.value as Group)}>
            {Object.entries(GROUPS).map(([value, label]) => (
              <option key={value} value={value}>
                By {label.toLowerCase()}
              </option>
            ))}
          </Select>
        }
      />
      {rows.length === 0 ? (
        <EmptyState title="Nothing in this period" />
      ) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Usage by ${GROUPS[group].toLowerCase()}`}>
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-slate-100 text-xs text-slate-500">
              <tr>
                <th scope="col" className="px-5 py-2.5 font-medium">
                  {GROUPS[group]}
                </th>
                {['Calls', 'Average time', 'Input tokens', 'Output tokens', 'Reported cost', 'Estimated cost'].map((name) => (
                  <th key={name} scope="col" className="px-4 py-2.5 text-right font-medium">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row" className="px-5 py-3 text-left font-medium text-slate-800">
                    {nameOf(row.name)}
                  </th>
                  <td className="px-4 py-3 text-right">
                    {row.calls}
                    {row.failedCalls > 0 && <span className="block whitespace-nowrap text-xs text-rose-700">{row.failedCalls} failed</span>}
                  </td>
                  <td className="px-4 py-3 text-right">{seconds(row)}</td>
                  <td className="px-4 py-3 text-right">{row.inputTokens.toLocaleString()}</td>
                  <td className="px-4 py-3 text-right">{row.outputTokens.toLocaleString()}</td>
                  <td className="px-4 py-3 text-right">{formatUsd(row.reportedCostUsd)}</td>
                  <td className="px-4 py-3 text-right">{formatUsd(row.estimatedCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
