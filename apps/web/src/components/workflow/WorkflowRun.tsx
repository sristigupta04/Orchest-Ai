'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatDate, formatDuration } from '@/lib/format';
import type { RunDetail, WorkflowRunDto } from '@/lib/types';
import { useAction } from '@/lib/useResource';
import { StatusBadge } from '../StatusBadge';
import { Button, Card, CardHeader, cx, ErrorBanner, JsonBlock, LoadingBlock } from '../ui';
import { useWorkspace } from '../workspace';
import { StartDialog } from './StartDialog';
import { branchLabel, STEP_INFO } from './steps';

const Canvas = dynamic(() => import('./Canvas'), { ssr: false, loading: () => <LoadingBlock label="Loading canvas…" /> });
const TRIGGERS = { manual: 'started by hand', test: 'test of the draft', schedule: 'started by schedule', webhook: 'started by webhook' };
const FINISHED = ['completed', 'failed', 'cancelled', 'rejected'];

/** The steps of one workflow run, with what went in and what came out. */
export function WorkflowRun({ run, workflowRun, onChanged }: { run: RunDetail; workflowRun: WorkflowRunDto; onChanged: () => Promise<void> }) {
  const { can } = useWorkspace();
  const [selected, setSelected] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const retry = useAction();
  const { definition, steps } = workflowRun;
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const shown = (step: (typeof steps)[number]) => (step.childRun?.status === 'awaiting_approval' ? 'awaiting_approval' : step.status);
  const done = steps.filter(({ status }) => status === 'completed').length;
  const trigger = definition.nodes.find((node) => node.type === 'trigger');
  const mayRetry = ['failed', 'cancelled', 'rejected'].includes(run.status) && steps.some(({ status, error }) => status === 'failed' || (status === 'skipped' && error === 'cancelled'));

  return (
    <Card className="mb-6">
      <CardHeader
        title={<span role="status">{`${done} of ${steps.length} steps done`}</span>}
        description={
          <>
            {run.workflow ? (
              <Link href={`/workflows/${run.workflow.id}`} className="font-medium text-ocean-700 underline">
                {run.workflow.name}
              </Link>
            ) : (
              'Deleted workflow'
            )}
            {workflowRun.version !== null && `, version ${workflowRun.version}`}, {TRIGGERS[workflowRun.trigger]}
          </>
        }
        action={
          can('tasks.create') &&
          FINISHED.includes(run.status) && (
            <div className="flex gap-2">
              {mayRetry && (
                <Button
                  size="sm"
                  loading={retry.busy}
                  onClick={() =>
                    void retry.run(async () => {
                      await api(`/runs/${run.id}/retry`, { method: 'POST' });
                      await onChanged();
                    })
                  }
                >
                  Run failed steps again
                </Button>
              )}
              {run.workflow && trigger?.type === 'trigger' && (
                <Button size="sm" variant="secondary" onClick={() => setAgain(true)}>
                  New run
                </Button>
              )}
            </div>
          )
        }
      />
      {retry.error && (
        <div className="p-4">
          <ErrorBanner message={retry.error} />
        </div>
      )}
      <div className="h-80 border-b border-slate-100 bg-slate-50">
        <Canvas definition={definition} statuses={Object.fromEntries(steps.map((step) => [step.nodeId, shown(step)]))} selected={selected} onSelect={setSelected} />
      </div>
      <ol className="divide-y divide-slate-100">
        {steps.map((step) => {
          const node = nodes.get(step.nodeId);
          if (!node) return null;
          return (
            <li key={step.id}>
              <details open={selected === step.nodeId} className={cx(selected === step.nodeId && 'bg-ocean-50/40')}>
                <summary
                  className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3"
                  onClick={(event) => {
                    event.preventDefault();
                    setSelected(selected === step.nodeId ? null : step.nodeId);
                  }}
                >
                  <span className="text-sm font-semibold text-slate-900">{node.name}</span>
                  <span className="text-xs text-slate-600">{STEP_INFO[node.type].label}</span>
                  <StatusBadge status={shown(step)} />
                  {step.branch && <span className="text-xs text-slate-600">Exit: {branchLabel(step.branch as 'true', node.type)}</span>}
                  {step.attempt > 1 && <span className="text-xs text-slate-600">Try {step.attempt}</span>}
                  {step.status === 'waiting' && step.wakeAt && <span className="text-xs text-slate-600">until {formatDate(step.wakeAt)}</span>}
                  {step.finishedAt && step.startedAt && step.status !== 'skipped' && <span className="text-xs text-slate-600">{formatDuration(step.startedAt, step.finishedAt)}</span>}
                </summary>
                <div className="space-y-3 px-5 pb-4">
                  {step.error && step.error !== 'cancelled' && <p className="whitespace-pre-wrap break-words rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{step.error}</p>}
                  {step.input !== null && (
                    <div>
                      <p className="text-xs font-medium text-slate-600">Input</p>
                      <JsonBlock value={step.input} className="mt-1 max-h-60" />
                    </div>
                  )}
                  {step.output?.text ? (
                    <div>
                      <p className="text-xs font-medium text-slate-600">Result</p>
                      <div tabIndex={0} role="region" aria-label={`Result of ${node.name}`} className="mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800">
                        {step.output.text}
                      </div>
                    </div>
                  ) : (
                    step.output?.data !== undefined && <JsonBlock value={step.output.data} className="max-h-60" />
                  )}
                  {step.childRun && (
                    <Link href={`/runs/${step.childRun.id}`} className="inline-block text-sm font-medium text-ocean-700 underline">
                      {step.childRun.status === 'awaiting_approval' ? 'Open and decide' : 'Log, tool calls and usage'}
                    </Link>
                  )}
                  {step.status === 'pending' && <p className="text-sm text-slate-600">This step has not started.</p>}
                  {step.status === 'skipped' && <p className="text-sm text-slate-600">This step was not needed or the run stopped before it.</p>}
                </div>
              </details>
            </li>
          );
        })}
      </ol>
      {again && run.workflow && trigger?.type === 'trigger' && <StartDialog workflowId={run.workflow.id} trigger={trigger.config} draft={workflowRun.version === null} initial={workflowRun.input} onClose={() => setAgain(false)} />}
    </Card>
  );
}
