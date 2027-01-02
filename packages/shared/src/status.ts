/**
 * Canonical state definitions shared by the API, worker, database and frontend.
 */

export const RUN_STATUSES = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'rejected',
  'cancelled',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  'completed',
  'failed',
  'rejected',
  'cancelled',
];

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ['queued', 'running', 'awaiting_approval'];

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['awaiting_approval', 'completed', 'failed', 'cancelled'],
  awaiting_approval: ['running', 'completed', 'failed', 'rejected', 'cancelled'],
  completed: [],
  failed: [],
  rejected: [],
  cancelled: [],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransitionRun(from, to)) {
    throw new Error(`Invalid run state transition: ${from} -> ${to}`);
  }
}

/**
 * Task status mirrors the status of its latest agent run. Keeping the same
 * value set keeps dashboard counts and filters consistent across layers.
 */
export const TASK_STATUSES = RUN_STATUSES;
export type TaskStatus = RunStatus;

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const TOOL_EXECUTION_STATUSES = [
  'awaiting_approval',
  'running',
  'succeeded',
  'failed',
  'rejected',
  'cancelled',
] as const;
export type ToolExecutionStatus = (typeof TOOL_EXECUTION_STATUSES)[number];

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const PROVIDER_NAMES = ['mock', 'cloudflare', 'anthropic', 'openai', 'gemini', 'openrouter', 'custom'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === 'string' && (RUN_STATUSES as readonly string[]).includes(value);
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return isTerminalRunStatus(status);
}
