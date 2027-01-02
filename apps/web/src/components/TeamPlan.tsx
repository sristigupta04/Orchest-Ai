'use client';

import Link from 'next/link';
import { formatDuration } from '@/lib/format';
import type { PlanStepDto } from '@/lib/types';
import { Card, CardHeader } from './ui';
import { StatusBadge } from './StatusBadge';

/** Groups steps into columns. A step sits one column after the last step it waits for. */
function stages(steps: PlanStepDto[]): PlanStepDto[][] {
  const level = new Map<string, number>();
  const columns: PlanStepDto[][] = [];
  let open = [...steps];
  while (open.length > 0) {
    const ready = open.filter((step) => step.dependsOn.every((key) => level.has(key)));
    if (ready.length === 0) return [...columns, open];
    for (const step of ready) level.set(step.key, columns.length);
    columns.push(ready);
    open = open.filter((step) => !ready.includes(step));
  }
  return columns;
}

export function TeamPlan({ objective, steps }: { objective: string; steps: PlanStepDto[] }) {
  const titles = new Map(steps.map((step) => [step.key, step.title]));
  const done = steps.filter((step) => step.status === 'completed').length;
  return (
    <Card className="mb-6">
      <CardHeader title={<span role="status">{`Team plan: ${done} of ${steps.length} steps done`}</span>} description={objective} />
      <ol className="flex flex-col gap-4 overflow-x-auto p-5 lg:flex-row">
        {stages(steps).map((stage, index) => (
          <li key={index} className="min-w-0 flex-1 space-y-3 lg:min-w-[240px]">
            <p className="text-xs font-medium text-slate-500">
              Stage {index + 1}
              {stage.length > 1 ? ', at the same time' : ''}
            </p>
            {stage.map((step) => (
              <div key={step.id} className="rounded-lg border border-slate-200 p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">{step.title}</p>
                  <span data-testid="plan-step-status">
                    <StatusBadge status={step.childRun?.status === 'awaiting_approval' ? 'awaiting_approval' : step.status} />
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {step.agentName}
                  {step.childRun?.startedAt ? ` · ${formatDuration(step.childRun.startedAt, step.childRun.finishedAt)}` : ''}
                </p>
                {step.dependsOn.length > 0 && (
                  <p className="mt-2 text-xs text-slate-500">Uses: {step.dependsOn.map((key) => titles.get(key)).join(', ')}</p>
                )}
                {step.error && <p className="mt-2 text-xs text-rose-700">{step.error}</p>}
                <details className="mt-2 text-xs text-slate-600">
                  <summary className="cursor-pointer font-medium text-slate-500 hover:text-slate-700">Instructions</summary>
                  <p className="mt-1 whitespace-pre-wrap break-words">{step.instructions}</p>
                  {step.expectedOutput && <p className="mt-2">Expected: {step.expectedOutput}</p>}
                </details>
                {step.childRun && (
                  <Link
                    href={`/runs/${step.childRun.id}`}
                    className="mt-3 inline-block text-xs font-medium text-ocean-700 hover:text-ocean-800"
                  >
                    Open step
                  </Link>
                )}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </Card>
  );
}
