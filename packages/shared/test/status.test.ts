import { describe, expect, it } from 'vitest';
import {
  ACTIVE_RUN_STATUSES,
  APPROVAL_STATUSES,
  RUN_STATUSES,
  canTransitionRun,
  isRunStatus,
  isTerminalRunStatus,
} from '../src/index.js';

describe('shared run states', () => {
  it('exposes the 7 canonical run states', () => {
    expect(RUN_STATUSES).toEqual([
      'queued',
      'running',
      'awaiting_approval',
      'completed',
      'failed',
      'rejected',
      'cancelled',
    ]);
    expect(APPROVAL_STATUSES).toEqual(['pending', 'approved', 'rejected', 'cancelled']);
  });

  it('classifies terminal and active states', () => {
    for (const status of ['completed', 'failed', 'rejected', 'cancelled'] as const) {
      expect(isTerminalRunStatus(status)).toBe(true);
    }
    for (const status of ACTIVE_RUN_STATUSES) {
      expect(isTerminalRunStatus(status)).toBe(false);
    }
    expect(ACTIVE_RUN_STATUSES).toEqual(['queued', 'running', 'awaiting_approval']);
  });

  it('validates state values', () => {
    expect(isRunStatus('awaiting_approval')).toBe(true);
    expect(isRunStatus('done')).toBe(false);
    expect(isRunStatus(null)).toBe(false);
  });

  it('allows only valid transitions', () => {
    expect(canTransitionRun('queued', 'running')).toBe(true);
    expect(canTransitionRun('running', 'awaiting_approval')).toBe(true);
    expect(canTransitionRun('awaiting_approval', 'rejected')).toBe(true);
    expect(canTransitionRun('awaiting_approval', 'completed')).toBe(true);
    expect(canTransitionRun('completed', 'running')).toBe(false);
    expect(canTransitionRun('rejected', 'running')).toBe(false);
    expect(canTransitionRun('queued', 'completed')).toBe(false);
  });
});
