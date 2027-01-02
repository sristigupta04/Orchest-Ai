'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { approvalName, formatDate, relativeTime } from '@/lib/format';
import type { ApprovalDto } from '@/lib/types';
import {
  Button,
  Card,
  cx,
  EmptyState,
  ErrorBanner,
  Field,
  JsonBlock,
  LoadingBlock,
  Modal,
  PageHeader,
  Textarea,
} from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { StatusBadge } from '@/components/StatusBadge';

type Filter = 'pending' | 'approved' | 'rejected' | 'all';

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'all', label: 'All' },
];

export default function ApprovalsPage() {
  const { can } = useWorkspace();
  const [filter, setFilter] = useState<Filter>('pending');
  const [approvals, setApprovals] = useState<ApprovalDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [decision, setDecision] = useState<{ type: 'approve' | 'reject'; approval: ApprovalDto } | null>(null);
  const [note, setNote] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      try {
        const response = await api<{ approvals: ApprovalDto[] }>(`/approvals?status=${filter}&limit=100`);
        setApprovals(response.approvals);
        setError(null);
      } catch (err) {
        if (!silent) setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [filter],
  );

  useEffect(() => {
    setLoading(true);
    void load();
    const timer = setInterval(() => void load(true), 5000);
    return () => clearInterval(timer);
  }, [load]);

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

  return (
    <div>
      <PageHeader
        title="Approvals"
        description="Runs pause here when a tool or a team plan needs permission. Rejected requests never execute."
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="mb-5 inline-flex rounded-lg border border-slate-200 bg-white p-1 text-sm">
        {FILTERS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={filter === item.value}
            onClick={() => setFilter(item.value)}
            className={cx(
              'rounded-md px-3 py-1.5 font-medium transition-colors',
              filter === item.value ? 'bg-ocean-700 text-white' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <p role="status" className="sr-only">
        {approvals && !loading ? `${approvals.length} ${approvals.length === 1 ? 'request' : 'requests'} shown` : ''}
      </p>
      {loading && !approvals ? (
        <LoadingBlock label="Loading approval requests…" />
      ) : !approvals || approvals.length === 0 ? (
        <Card>
          <EmptyState
            title={filter === 'pending' ? 'No pending approvals' : 'No approval requests found'}
            description={
              filter === 'pending'
                ? 'When an agent requests a tool that requires permission, the request appears here.'
                : 'Try another filter to see decided approval requests.'
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {approvals.map((approval) => (
            <Card key={approval.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-900">{approvalName(approval.toolName)}</span>
                    <StatusBadge status={approval.status} />
                    <span className="text-xs text-slate-500" title={formatDate(approval.createdAt)}>
                      requested {relativeTime(approval.createdAt)}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{approval.reason}</p>
                  {approval.run && (
                    <p className="mt-2 text-sm text-slate-600">
                      Run:{' '}
                      <Link
                        href={`/runs/${approval.run.id}`}
                        className="font-medium text-ocean-700 underline hover:text-ocean-800"
                      >
                        {approval.run.taskTitle ?? approval.run.id}
                      </Link>{' '}
                      · {approval.run.projectName ?? 'Project'} · {approval.run.agentName ?? 'Agent'}
                    </p>
                  )}
                  <div className="mt-3">
                    <p className="text-xs uppercase tracking-wide text-slate-500">What will run</p>
                    <JsonBlock value={approval.toolInput} className="mt-1 max-h-48" />
                  </div>
                  {approval.decidedAt && (
                    <p className="mt-3 text-xs text-slate-500">
                      Decided {formatDate(approval.decidedAt)}
                      {approval.decisionNote ? ` · Note: ${approval.decisionNote}` : ''}
                    </p>
                  )}
                </div>

                {approval.status === 'pending' && can('approvals.decide') && (
                  <div className="flex shrink-0 flex-col gap-2">
                    <Button onClick={() => openDecision('approve', approval)}>
                      Approve<span className="sr-only"> {approvalName(approval.toolName)}, {approval.run?.taskTitle}</span>
                    </Button>
                    <Button variant="danger-outline" onClick={() => openDecision('reject', approval)}>
                      Reject<span className="sr-only"> {approvalName(approval.toolName)}, {approval.run?.taskTitle}</span>
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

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
            <Field label="Note (optional)" htmlFor="approval-note">
              <Textarea
                id="approval-note"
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
    </div>
  );
}
