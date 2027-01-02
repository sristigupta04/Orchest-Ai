'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { approvalName, formatDate, formatDuration, formatTime, formatTokens, formatUsd, prettyJson, relativeTime, statusLabel } from '@/lib/format';
import type { ApprovalDto, RunDetail } from '@/lib/types';
import {
  Button,
  Card,
  cx,
  CardHeader,
  ConfirmDialog,
  ErrorBanner,
  Field,
  JsonBlock,
  LoadingBlock,
  Modal,
  PageHeader,
  Textarea,
} from '@/components/ui';
import { RunFiles } from '@/components/RunFiles';
import { TeamPlan } from '@/components/TeamPlan';
import { useWorkspace } from '@/components/workspace';
import { Answer } from '@/components/Answer';
import { StatusBadge } from '@/components/StatusBadge';
import { WorkflowRun } from '@/components/workflow/WorkflowRun';

const ACTIVE_STATUSES = ['queued', 'running', 'awaiting_approval'];

export default function RunDetailPage() {
  const params = useParams<{ id: string }>();
  const runId = params.id;

  const { can } = useWorkspace();
  const [run, setRun] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [decision, setDecision] = useState<{ type: 'approve' | 'reject'; approval: ApprovalDto } | null>(null);
  const [note, setNote] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      try {
        const response = await api<{ run: RunDetail }>(`/runs/${runId}`);
        setRun(response.run);
        setError(null);
      } catch (err) {
        if (!silent) setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [runId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const isActive = run ? ACTIVE_STATUSES.includes(run.status) : true;

  useEffect(() => {
    if (!isActive) return;
    const timer = setInterval(() => void load(true), 2500);
    return () => clearInterval(timer);
  }, [isActive, load]);

  const openDecision = (type: 'approve' | 'reject', approval: ApprovalDto) => {
    setDecision({ type, approval });
    setNote('');
    setDecisionError(null);
  };

  const submitDecision = async () => {
    if (!decision) return;
    setDeciding(true);
    setDecisionError(null);
    try {
      await api(`/approvals/${decision.approval.id}/${decision.type}`, {
        method: 'POST',
        body: { note },
      });
      setDecision(null);
      await load(true);
    } catch (err) {
      setDecisionError(errorMessage(err));
    } finally {
      setDeciding(false);
    }
  };

  const submitCancel = async () => {
    setCancelling(true);
    setCancelError(null);
    try {
      await api(`/runs/${runId}/cancel`, { method: 'POST' });
      setCancelOpen(false);
      await load(true);
    } catch (err) {
      setCancelError(errorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  if (loading && !run) {
    return (
      <div>
        <PageHeader title="Agent run" />
        <LoadingBlock label="Loading run details…" />
      </div>
    );
  }

  if (!run) {
    return (
      <div>
        <PageHeader title="Agent run" />
        <ErrorBanner message={error ?? 'Run not found'} onRetry={() => void load()} />
      </div>
    );
  }

  const hasOutputContent = typeof run.output?.content === 'string' && run.output.content.length > 0;

  return (
    <div>
      <div className="mb-2">
        <Link
          href={run.parentRun ? `/runs/${run.parentRun.id}` : '/runs'}
          className="text-sm font-medium text-ocean-700 hover:text-ocean-800"
        >
          ← {run.parentRun ? `${run.workflowStepName ? 'Workflow run' : 'Team run'}: ${run.parentRun.task.title}` : 'Agent runs'}
        </Link>
      </div>

      <PageHeader
        title={run.planStep?.title ?? run.workflowStepName ?? run.taskTitle ?? 'Agent run'}
        description={`Run ${run.id} · project ${run.projectName ?? '—'}`}
        actions={
          <>
            <span role="status">
              <span className="sr-only">Run status: </span>
              <span data-testid="run-status">
                <StatusBadge status={run.status} />
              </span>
            </span>
            {isActive && !run.parentRun && can('runs.cancel') && (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setCancelError(null);
                  setCancelOpen(true);
                }}
              >
                Cancel run
              </Button>
            )}
          </>
        }
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      {run.error && (
        <div role="alert" className="mb-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <p className="font-semibold">Error</p>
          <p className="mt-1 break-words">{run.error}</p>
        </div>
      )}

      {run.cancelRequested && !['cancelled', 'completed', 'failed', 'rejected'].includes(run.status) && (
        <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Cancellation was requested. The worker will stop at the next safe checkpoint.
        </div>
      )}

      {run.teamPlan && <TeamPlan objective={run.teamPlan.objective} steps={run.teamPlan.steps} />}

      {run.workflowRun && <WorkflowRun run={run} workflowRun={run.workflowRun} onChanged={() => load(true)} />}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Output" description="Final result of the run." />
          <div className="space-y-4 p-5">
            {run.output?.partial && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                This answer is cut off because the run reached a limit.
              </p>
            )}
            {run.modelUsage.length > 0 && (
              <ul className="space-y-1 text-xs text-slate-600">
                {run.modelUsage.map((usage) => (
                  <li key={`${usage.provider}/${usage.model}`}>
                    <span className="font-medium text-slate-800">
                      {usage.provider}/{usage.model}
                    </span>
                    : {usage.calls} calls, {formatTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0))} tokens,{' '}
                    {usage.reportedCostUsd !== null
                      ? `${formatUsd(usage.reportedCostUsd)} reported`
                      : usage.estimatedCostUsd !== null
                        ? `about ${formatUsd(usage.estimatedCostUsd)}`
                        : 'cost unknown'}
                  </li>
                ))}
              </ul>
            )}
            {run.status === 'completed' && (
              <>
                {hasOutputContent ? (
                  <div data-testid="run-result" className="rounded-lg border border-slate-200 p-4">
                    <Answer>{run.output?.content ?? ''}</Answer>
                  </div>
                ) : (
                  <p className="text-sm text-slate-500">The run completed without text output.</p>
                )}
                {run.output?.provider && (
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-slate-500">Provider</dt>
                    <dd className="mt-0.5 font-medium text-slate-800">{run.output?.provider ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Model</dt>
                    <dd className="mt-0.5 break-all font-medium text-slate-800">{run.output?.model ?? '—'}</dd>
                  </div>
                </dl>
                )}
                {run.output?.toolCalls && run.output.toolCalls.length > 0 && (
                  <div>
                    <p className="text-xs uppercase tracking-wide text-slate-500">Tool calls</p>
                    <ul className="mt-1.5 space-y-1.5">
                      {run.output.toolCalls.map((call) => (
                        <li key={call.id} className="rounded-lg border border-slate-200 p-2 text-xs">
                          <span className="font-mono font-medium text-slate-800">{call.name}</span>
                          <pre className="mt-1 whitespace-pre-wrap break-words text-slate-500">
                            {prettyJson(call.input)}
                          </pre>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
            {run.status === 'awaiting_approval' && (
              <p className="text-sm text-slate-600">
                The run is paused and waits for approval. Review the request below or in the{' '}
                <Link href="/approvals" className="font-medium text-ocean-700 underline hover:text-ocean-800">
                  Approvals page
                </Link>
                .
              </p>
            )}
            {run.status === 'rejected' && (
              <p className="text-sm text-slate-600">
                The request was rejected. Nothing was executed and the run ended.
              </p>
            )}
            {run.status === 'failed' && (
              <p className="text-sm text-slate-600">The run failed. See the error message above and the logs below.</p>
            )}
            {run.status === 'cancelled' && (
              <p className="text-sm text-slate-600">The run was cancelled before it finished.</p>
            )}
            {(run.status === 'queued' || run.status === 'running') && (
              <p className="text-sm text-slate-600">
                The run is {statusLabel(run.status)}. This page updates automatically.
              </p>
            )}
          </div>
        </Card>

        <Card className="self-start">
          <CardHeader title="Execution summary" />
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 p-5 sm:grid-cols-2">
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Project</dt>
              <dd className="mt-1 text-sm text-slate-800">
                {run.projectId ? (
                  <Link href={`/projects/${run.projectId}`} className="font-medium text-ocean-700 hover:text-ocean-800">
                    {run.projectName ?? run.projectId}
                  </Link>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Agent</dt>
              <dd className="mt-1 text-sm text-slate-800">{run.agentName ?? run.agent?.name ?? '—'}</dd>
              {run.agent && !run.workflowRun && (
                <dd className="text-xs text-slate-500">
                  {run.agent.provider} / {run.agent.model}
                </dd>
              )}
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Attempt</dt>
              <dd className="mt-1 text-sm text-slate-800">
                {run.attempt + 1} / {run.maxAttempts}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Queued</dt>
              <dd className="mt-1 text-sm text-slate-800">{formatDate(run.queuedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Started</dt>
              <dd className="mt-1 text-sm text-slate-800">{formatDate(run.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Finished</dt>
              <dd className="mt-1 text-sm text-slate-800">{formatDate(run.finishedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Duration</dt>
              <dd className="mt-1 text-sm text-slate-800">{formatDuration(run.startedAt, run.finishedAt)}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Task input</dt>
              <dd className="mt-1">
                <JsonBlock value={run.input} className="max-h-40" />
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      {/* A workflow shows approvals and tools at its steps. */}
      {!run.workflowRun && (
        <Card className="mt-6">
        <CardHeader
          title="Approval history"
          description="Requests that need human permission."
        />
        {run.approvals.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">No approval requests were created for this run.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {run.approvals.map((approval) => (
              <li key={approval.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900">{approvalName(approval.toolName)}</span>
                      <StatusBadge status={approval.status} />
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{approval.reason}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Requested {formatDate(approval.createdAt)}
                      {approval.decidedAt
                        ? ` · decided ${formatDate(approval.decidedAt)}`
                        : ''}
                    </p>
                  </div>
                  {approval.status === 'pending' && can('approvals.decide') && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => openDecision('approve', approval)}>
                        Approve
                      </Button>
                      <Button size="sm" variant="danger-outline" onClick={() => openDecision('reject', approval)}>
                        Reject
                      </Button>
                    </div>
                  )}
                </div>
                <div className="mt-3">
                  <p className="text-xs uppercase tracking-wide text-slate-500">What will run</p>
                  <JsonBlock value={approval.toolInput} className="mt-1" />
                </div>
                {approval.decisionNote && (
                  <p className="mt-2 text-sm text-slate-600">
                    <span className="font-medium text-slate-700">Decision note:</span> {approval.decisionNote}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      )}

      <div className={cx('mt-6 grid grid-cols-1 gap-6', !run.workflowRun && 'xl:grid-cols-2')}>
        {!run.workflowRun && (<Card>
          <CardHeader title="Tool invocations" description="Records of requested and executed tools." />
          {run.toolExecutions.length === 0 ? (
            <p className="px-5 py-6 text-sm text-slate-500">No tool invocations for this run.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {run.toolExecutions.map((execution) => (
                <li key={execution.id} className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-900">{execution.toolName}</span>
                    <StatusBadge status={execution.status} />
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">{execution.id}</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-xs uppercase tracking-wide text-slate-500">Input</p>
                      <JsonBlock value={execution.input} className="mt-1 max-h-44" />
                    </div>
                    <div>
                      <p className="text-xs uppercase tracking-wide text-slate-500">Result</p>
                      {execution.output !== null && execution.output !== undefined ? (
                        <JsonBlock value={execution.output} className="mt-1 max-h-44" />
                      ) : execution.error ? (
                        <p className="mt-1 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                          {execution.error}
                        </p>
                      ) : (
                        <p className="mt-1 text-xs text-slate-500">No result recorded.</p>
                      )}
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Started {execution.startedAt ? formatDate(execution.startedAt) : '—'} · Finished{' '}
                    {execution.finishedAt ? formatDate(execution.finishedAt) : '—'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>)}

        {(run.files?.length ?? 0) > 0 && <RunFiles runId={run.id} files={run.files!} />}

        <Card>
          <CardHeader
            title="Execution logs"
            description="Chronological log of the run. Updates automatically while the run is active."
          />
          {run.logs.length === 0 ? (
            <p className="px-5 py-6 text-sm text-slate-500">No logs yet.</p>
          ) : (
            <ul className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto scrollbar-thin">
              {run.logs.map((log) => (
                <li key={log.id} className="px-5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-500" title={formatDate(log.createdAt)}>
                      {formatTime(log.createdAt)}
                    </span>
                    <StatusBadge status={log.level} withDot={false} />
                    <span className="text-[11px] text-slate-500">{relativeTime(log.createdAt)}</span>
                  </div>
                  <p className="mt-1 break-words text-sm leading-snug text-slate-700">{log.message}</p>
                  {log.data !== null && log.data !== undefined && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[11px] font-medium text-slate-500 hover:text-slate-600">
                        Details
                      </summary>
                      <JsonBlock value={log.data} className="mt-1 max-h-40" />
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Modal
        open={decision !== null}
        onClose={() => setDecision(null)}
        title={decision?.type === 'approve' ? 'Approve request' : 'Reject request'}
        description={
          decision?.type === 'approve'
            ? 'The run continues with exactly what is shown below.'
            : 'The run ends and nothing is executed.'
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setDecision(null)} disabled={deciding}>
              Cancel
            </Button>
            <Button
              variant={decision?.type === 'approve' ? 'primary' : 'danger'}
              onClick={() => void submitDecision()}
              loading={deciding}
            >
              {decision?.type === 'approve' ? 'Approve and continue' : 'Reject request'}
            </Button>
          </>
        }
      >
        {decision && (
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p>
                Request: <span className="font-mono font-semibold text-slate-900">{approvalName(decision.approval.toolName)}</span>
              </p>
              <p className="mt-1 text-xs text-slate-600">{decision.approval.reason}</p>
            </div>
            <JsonBlock value={decision.approval.toolInput} className="max-h-40" />
            <Field label="Note (optional)" htmlFor="decision-note">
              <Textarea
                id="decision-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why are you approving or rejecting this action?"
                className="min-h-[80px]"
                maxLength={2000}
              />
            </Field>
            {decisionError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {decisionError}
              </p>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={cancelOpen}
        title="Cancel run"
        confirmLabel="Cancel run"
        cancelLabel="Keep run"
        loading={cancelling}
        error={cancelError}
        onCancel={() => setCancelOpen(false)}
        onConfirm={() => void submitCancel()}
        description={
          <div className="space-y-2">
            <p>
              Cancel this run? Pending approvals are cancelled and the tool will not execute. A running step stops at
              the next safe checkpoint.
            </p>
          </div>
        }
      />
    </div>
  );
}
