import { cx } from './ui';
import { statusLabel } from '@/lib/format';

const STATUS_STYLES: Record<string, string> = {
  queued: 'bg-slate-100 text-slate-700 ring-slate-200',
  running: 'bg-ocean-50 text-ocean-700 ring-ocean-200',
  awaiting_approval: 'bg-amber-50 text-amber-800 ring-amber-200',
  completed: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  failed: 'bg-rose-50 text-rose-700 ring-rose-200',
  rejected: 'bg-orange-50 text-orange-700 ring-orange-200',
  cancelled: 'bg-slate-100 text-slate-600 ring-slate-200',
  pending: 'bg-amber-50 text-amber-800 ring-amber-200',
  approved: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  succeeded: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  ok: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  down: 'bg-rose-50 text-rose-700 ring-rose-200',
  degraded: 'bg-amber-50 text-amber-800 ring-amber-200',
  not_configured: 'bg-amber-50 text-amber-800 ring-amber-200',
  enabled: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  disabled: 'bg-slate-100 text-slate-600 ring-slate-200',
  info: 'bg-ocean-50 text-ocean-700 ring-ocean-200',
  warn: 'bg-amber-50 text-amber-800 ring-amber-200',
  error: 'bg-rose-50 text-rose-700 ring-rose-200',
  debug: 'bg-slate-100 text-slate-600 ring-slate-200',
  waiting_approval: 'bg-amber-50 text-amber-800 ring-amber-200',
  not_running: 'bg-slate-100 text-slate-600 ring-slate-200',
  waiting: 'bg-amber-50 text-amber-800 ring-amber-200',
  skipped: 'bg-slate-100 text-slate-600 ring-slate-200',
  connected: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  configured: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  ready: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  indexing: 'bg-amber-50 text-amber-800 ring-amber-200',
  update_needed: 'bg-amber-50 text-amber-800 ring-amber-200',
  sign_in_needed: 'bg-amber-50 text-amber-800 ring-amber-200',
  untested: 'bg-amber-50 text-amber-800 ring-amber-200',
};

const DOT_STYLES: Record<string, string> = {
  ready: 'bg-emerald-500',
  indexing: 'bg-amber-500',
  queued: 'bg-slate-400',
  running: 'bg-ocean-500 motion-safe:animate-pulse',
  awaiting_approval: 'bg-amber-500',
  completed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  rejected: 'bg-orange-500',
  cancelled: 'bg-slate-400',
  pending: 'bg-amber-500',
  approved: 'bg-emerald-500',
  succeeded: 'bg-emerald-500',
  ok: 'bg-emerald-500',
  down: 'bg-rose-500',
  degraded: 'bg-amber-500',
  not_configured: 'bg-amber-500',
};

export function StatusBadge({
  status,
  className,
  withDot = true,
}: {
  status: string;
  className?: string;
  withDot?: boolean;
}) {
  const style = STATUS_STYLES[status] ?? 'bg-slate-100 text-slate-700 ring-slate-200';
  const dot = DOT_STYLES[status] ?? 'bg-slate-400';
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset',
        style,
        className,
      )}
    >
      {withDot && <span className={cx('h-1.5 w-1.5 rounded-full forced-color-adjust-none', dot)} aria-hidden="true" />}
      <span className="capitalize">{statusLabel(status)}</span>
    </span>
  );
}
