/** RabbitMQ topology and job contract shared by the API (producer) and worker (consumer). */

export const RUNS_EXCHANGE = 'orchestai.exchange';
export const RUNS_ROUTING_KEY = 'runs';

export const QUEUE_RUNS = 'orchestai.runs';
export const QUEUE_RUNS_RETRY = 'orchestai.runs.retry';
export const QUEUE_RUNS_DEAD = 'orchestai.runs.dead';

export const DEAD_LETTER_EXCHANGE = 'orchestai.dlx';
export const DEAD_LETTER_ROUTING_KEY = 'dead';

export const MAX_JOB_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 5000;

/** "index" prepares a document for search. Its runId is the id of the document. */
export type RunJobKind = 'start' | 'resume' | 'index';

export interface RunJobPayload {
  runId: string;
  kind: RunJobKind;
  /** Number of processing attempts already made (0 for the first delivery). */
  attempt?: number;
  /** Identifier of the approval that triggered a resume job, when applicable. */
  approvalId?: string;
  /** Free-form reason used for logging. */
  reason?: string;
  enqueuedAt?: string;
}

export interface QueueTopology {
  exchange: string;
  routingKey: string;
  queue: string;
  retryQueue: string;
  deadQueue: string;
  deadLetterExchange: string;
  deadLetterRoutingKey: string;
  retryDelayMs: number;
}

export function defaultQueueTopology(overrides: Partial<QueueTopology> = {}): QueueTopology {
  return {
    exchange: RUNS_EXCHANGE,
    routingKey: RUNS_ROUTING_KEY,
    queue: QUEUE_RUNS,
    retryQueue: QUEUE_RUNS_RETRY,
    deadQueue: QUEUE_RUNS_DEAD,
    deadLetterExchange: DEAD_LETTER_EXCHANGE,
    deadLetterRoutingKey: DEAD_LETTER_ROUTING_KEY,
    retryDelayMs: Number(process.env.RETRY_DELAY_MS ?? RETRY_DELAY_MS) || RETRY_DELAY_MS,
    ...overrides,
  };
}

export function maxJobAttempts(): number {
  const parsed = Number(process.env.MAX_JOB_ATTEMPTS ?? MAX_JOB_ATTEMPTS);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : MAX_JOB_ATTEMPTS;
}
