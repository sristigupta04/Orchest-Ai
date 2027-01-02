import type { ConsumeMessage } from 'amqplib';
import amqp from 'amqplib';
import {
  defaultQueueTopology,
  maxJobAttempts,
  type Logger,
  type QueueTopology,
  type RunJobPayload,
} from '@orchestai/shared';
import { assertTopology, type AmqpChannel, type AmqpConnection } from './topology.js';
import {
  NonRetryableJobError,
  RetryableJobError,
  RunLeasedError,
  type OrchestrationEngine,
} from './engine.js';

export interface WorkerQueueStats {
  processed: number;
  failed: number;
  retried: number;
  deadLettered: number;
}

export interface RunQueueConsumerOptions {
  url: string;
  engine: OrchestrationEngine;
  logger: Logger;
  topology?: QueueTopology;
  concurrency?: number;
  maxAttempts?: number;
  /** Called when the RabbitMQ connection closes unexpectedly. */
  onConnectionClosed?: () => void;
}

/**
 * RabbitMQ consumer for run jobs.
 *
 * - durable queue, persistent messages
 * - manual acknowledgement
 * - retryable errors are re-published to the retry queue (delayed via TTL)
 * - exhausted and non-retryable failures are dead-lettered
 */
export class RunQueueConsumer {
  readonly stats: WorkerQueueStats = { processed: 0, failed: 0, retried: 0, deadLettered: 0 };
  private readonly topology: QueueTopology;
  private readonly maxAttempts: number;
  private readonly concurrency: number;
  private connection: AmqpConnection | null = null;
  private channel: AmqpChannel | null = null;
  private closing = false;
  private consumerTag: string | null = null;
  private sweepTimer: NodeJS.Timeout | undefined;
  private tickTimer: NodeJS.Timeout | undefined;

  constructor(private readonly options: RunQueueConsumerOptions) {
    this.topology = options.topology ?? defaultQueueTopology();
    this.maxAttempts = options.maxAttempts ?? maxJobAttempts();
    this.concurrency = Math.max(1, options.concurrency ?? 1);
  }

  get queueName(): string {
    return this.topology.queue;
  }

  async start(): Promise<void> {
    this.closing = false;
    const connection = await amqp.connect(this.options.url, { timeout: 10000 });
    connection.on('error', (error: Error) => {
      this.options.logger.error('RabbitMQ connection error', { error: error.message });
    });
    connection.on('close', () => {
      this.connection = null;
      this.channel = null;
      if (!this.closing) {
        this.options.logger.warn('RabbitMQ connection closed unexpectedly');
        this.options.onConnectionClosed?.();
      }
    });

    const channel = await connection.createChannel();
    channel.on('error', (error: Error) => {
      this.options.logger.error('RabbitMQ channel error', { error: error.message });
    });
    await assertTopology(channel, this.topology);
    await channel.prefetch(this.concurrency);
    const consumeResult = await channel.consume(
      this.topology.queue,
      (msg) => {
        if (!msg) return;
        void this.handleMessage(msg, channel).catch((error) => {
          this.options.logger.error('Unhandled consumer error', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
      { noAck: false },
    );

    this.connection = connection;
    this.channel = channel;
    this.options.engine.enqueue = async (job) => {
      channel.publish(
        this.topology.exchange,
        this.topology.routingKey,
        Buffer.from(JSON.stringify({ ...job, enqueuedAt: new Date().toISOString() })),
        { persistent: true, contentType: 'application/json', messageId: job.runId },
      );
    };
    this.consumerTag = consumeResult.consumerTag;
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => {
      this.options.engine.tick().catch((error: unknown) => {
        this.options.logger.warn('Checking schedules failed', { error: String(error) });
      });
    }, 5000);
    clearInterval(this.sweepTimer);
    this.sweepTimer = setInterval(() => {
      this.options.engine.wakeQuietRuns().catch((error: unknown) => {
        this.options.logger.warn('Recovery sweep failed', { error: String(error) });
      });
      this.options.engine.housekeeping().catch((error: unknown) => {
        this.options.logger.warn('Housekeeping failed', { error: String(error) });
      });
    }, 60000);
  }

  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweepTimer);
    clearInterval(this.tickTimer);
    try {
      if (this.channel && this.consumerTag) {
        await this.channel.cancel(this.consumerTag).catch(() => undefined);
      }
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // ignore close errors during shutdown
    }
    this.channel = null;
    this.connection = null;
    this.consumerTag = null;
  }

  private async handleMessage(message: ConsumeMessage, channel: AmqpChannel): Promise<void> {
    const logger = this.options.logger;
    let job: RunJobPayload;
    try {
      const parsed = JSON.parse(message.content.toString()) as RunJobPayload;
      if (!parsed || typeof parsed.runId !== 'string' || parsed.runId.length === 0) {
        throw new Error('Job payload has no runId');
      }
      job = parsed;
    } catch (error) {
      logger.error('Discarding malformed job message', {
        error: error instanceof Error ? error.message : String(error),
      });
      this.stats.failed += 1;
      this.stats.deadLettered += 1;
      channel.nack(message, false, false);
      return;
    }

    const attempt = job.attempt ?? 0;
    try {
      const outcome = await this.options.engine.processJob({ ...job, attempt });
      channel.ack(message);
      if (outcome.status === 'failed') {
        this.stats.failed += 1;
      } else {
        this.stats.processed += 1;
      }
      logger.info('Job processed', {
        runId: job.runId,
        kind: job.kind,
        attempt,
        outcome: outcome.status,
        ...(outcome.reason ? { reason: outcome.reason } : {}),
      });
    } catch (error) {
      if (error instanceof RunLeasedError) {
        // Wait in the retry queue without using up an attempt. If the other worker dies, its lease expires.
        channel.sendToQueue(this.topology.retryQueue, message.content, {
          persistent: true,
          contentType: 'application/json',
          messageId: job.runId,
        });
        channel.ack(message);
        logger.info('Run is busy on another worker; trying again later', { runId: job.runId });
        return;
      }
      if (error instanceof RetryableJobError) {
        const nextAttempt = attempt + 1;
        if (nextAttempt < this.maxAttempts) {
          const retryPayload = Buffer.from(
            JSON.stringify({ ...job, attempt: nextAttempt, enqueuedAt: new Date().toISOString() }),
          );
          channel.sendToQueue(this.topology.retryQueue, retryPayload, {
            persistent: true,
            contentType: 'application/json',
            messageId: job.runId,
          });
          channel.ack(message);
          this.stats.retried += 1;
          logger.warn('Job scheduled for retry', {
            runId: job.runId,
            nextAttempt,
            maxAttempts: this.maxAttempts,
            retryDelayMs: this.topology.retryDelayMs,
            error: error.message,
          });
          return;
        }
        logger.error('Job failed after all retry attempts', {
          runId: job.runId,
          attempts: this.maxAttempts,
          error: error.message,
        });
        // The run may allow more attempts than this worker. Never leave it "running" with no job.
        await this.options.engine.markRunFailed(job.runId, error.message).catch(() => undefined);
      } else if (error instanceof NonRetryableJobError) {
        logger.error('Job failed permanently', { runId: job.runId, error: error.message });
      } else {
        const message = error instanceof Error ? error.message : String(error);
        logger.error('Job failed with an unexpected error', { runId: job.runId, error: message });
        await this.options.engine.markRunFailed(job.runId, message).catch(() => undefined);
      }
      this.stats.failed += 1;
      this.stats.deadLettered += 1;
      // requeue=false dead-letters the message through the queue's DLX configuration
      channel.nack(message, false, false);
    }
  }
}
