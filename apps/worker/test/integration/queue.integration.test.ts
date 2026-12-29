import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import amqp from 'amqplib';
import { createLogger, defaultQueueTopology, type Logger, type QueueTopology } from '@orchestai/shared';
import { NonRetryableJobError, RetryableJobError, type OrchestrationEngine } from '../../src/engine.js';
import { RunQueueConsumer } from '../../src/queue.js';
import { getRabbitmqUrl } from './helpers.js';

const RUN_ID = 'run-queue-test-1';

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('RabbitMQ run queue consumer', () => {
  const prefix = `orchestai.test.${process.pid}.${Date.now()}`;
  const topology: QueueTopology = defaultQueueTopology({
    exchange: `${prefix}.exchange`,
    queue: `${prefix}.runs`,
    retryQueue: `${prefix}.runs.retry`,
    deadQueue: `${prefix}.runs.dead`,
    deadLetterExchange: `${prefix}.dlx`,
    retryDelayMs: 300,
  });
  const logger: Logger = createLogger('queue-test', { level: 'error' });

  let connection: Awaited<ReturnType<typeof amqp.connect>>;
  let channel: Awaited<ReturnType<Awaited<ReturnType<typeof amqp.connect>>['createChannel']>>;
  const consumers: RunQueueConsumer[] = [];

  beforeAll(async () => {
    connection = await amqp.connect(getRabbitmqUrl(), { timeout: 10000 });
    channel = await connection.createChannel();
  });

  afterAll(async () => {
    for (const consumer of consumers) await consumer.close();
    for (const queue of [topology.queue, topology.retryQueue, topology.deadQueue]) {
      await channel.deleteQueue(queue).catch(() => undefined);
    }
    await channel.deleteExchange(topology.exchange).catch(() => undefined);
    await channel.deleteExchange(topology.deadLetterExchange).catch(() => undefined);
    await channel.close().catch(() => undefined);
    await connection.close().catch(() => undefined);
  });

  async function startConsumer(engine: Partial<OrchestrationEngine>, options: { maxAttempts?: number } = {}) {
    // Each test uses its own consumer. Close earlier consumers so they do not steal messages.
    while (consumers.length > 0) {
      const previous = consumers.pop();
      if (previous) await previous.close();
    }
    const consumer = new RunQueueConsumer({
      url: getRabbitmqUrl(),
      engine: engine as unknown as OrchestrationEngine,
      logger,
      topology,
      maxAttempts: options.maxAttempts ?? 3,
    });
    await consumer.start();
    consumers.push(consumer);
    return consumer;
  }

  function publish(payload: Buffer | string): void {
    channel.publish(topology.exchange, topology.routingKey, Buffer.from(payload), {
      persistent: true,
      contentType: 'application/json',
      messageId: RUN_ID,
    });
  }

  it('consumes a start job and acknowledges it after a successful run', async () => {
    const processJob = vi.fn(async () => ({ status: 'completed' as const }));
    const markRunFailed = vi.fn(async () => undefined);
    const consumer = await startConsumer({ processJob, markRunFailed });

    publish(JSON.stringify({ runId: RUN_ID, kind: 'start', attempt: 0 }));

    await waitFor(() => processJob.mock.calls.length === 1, 'first job to be processed');
    expect(processJob).toHaveBeenCalledWith(expect.objectContaining({ runId: RUN_ID, kind: 'start', attempt: 0 }));
    await waitFor(() => consumer.stats.processed === 1, 'stats.processed to be 1');

    const info = await channel.checkQueue(topology.queue);
    expect(info.messageCount).toBe(0);
    expect(info.consumerCount).toBe(1);
    expect(consumer.stats.deadLettered).toBe(0);
  });

  it('retries a transient failure through the retry queue with an increased attempt', async () => {
    const processJob = vi
      .fn()
      .mockRejectedValueOnce(new RetryableJobError('provider overloaded'))
      .mockResolvedValueOnce({ status: 'completed' });
    const markRunFailed = vi.fn(async () => undefined);
    const consumer = await startConsumer({ processJob, markRunFailed }, { maxAttempts: 3 });

    publish(JSON.stringify({ runId: 'run-retry', kind: 'start', attempt: 0 }));

    await waitFor(() => processJob.mock.calls.length === 2, 'retried job to be processed', 12000);
    expect(processJob.mock.calls[0][0]).toMatchObject({ runId: 'run-retry', attempt: 0 });
    expect(processJob.mock.calls[1][0]).toMatchObject({ runId: 'run-retry', attempt: 1 });
    expect(consumer.stats.retried).toBe(1);
    expect(consumer.stats.deadLettered).toBe(0);
    await waitFor(() => consumer.stats.processed === 1, 'stats.processed to be 1');
    expect(markRunFailed).not.toHaveBeenCalled();
  });

  it('dead-letters a non-retryable failure without re-queuing it', async () => {
    const processJob = vi.fn(async () => {
      throw new NonRetryableJobError('permanent failure');
    });
    const markRunFailed = vi.fn(async () => undefined);
    const consumer = await startConsumer({ processJob, markRunFailed });

    publish(JSON.stringify({ runId: 'run-dead', kind: 'start', attempt: 0 }));

    await waitFor(() => consumer.stats.deadLettered === 1, 'job to be dead-lettered');
    const dead = await channel.get(topology.deadQueue, { noAck: true });
    expect(dead).not.toBe(false);
    if (dead) {
      expect(JSON.parse(dead.content.toString())).toMatchObject({ runId: 'run-dead' });
    }
    expect(consumer.stats.retried).toBe(0);
    // The non-retryable job must not return to the main queue.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(processJob).toHaveBeenCalledTimes(1);
  });

  it('marks the run as failed and dead-letters when the engine throws an unexpected error', async () => {
    const processJob = vi.fn(async () => {
      throw new Error('unexpected boom');
    });
    const markRunFailed = vi.fn(async () => undefined);
    const consumer = await startConsumer({ processJob, markRunFailed });

    publish(JSON.stringify({ runId: 'run-unexpected', kind: 'start', attempt: 0 }));

    await waitFor(() => consumer.stats.deadLettered === 1, 'unexpected failure to be dead-lettered');
    expect(markRunFailed).toHaveBeenCalledWith('run-unexpected', 'unexpected boom');
  });

  it('dead-letters malformed messages without calling the engine', async () => {
    const processJob = vi.fn(async () => ({ status: 'completed' as const }));
    const markRunFailed = vi.fn(async () => undefined);
    const consumer = await startConsumer({ processJob, markRunFailed });

    publish('this is not json');

    await waitFor(() => consumer.stats.deadLettered === 1, 'malformed message to be dead-lettered');
    expect(processJob).not.toHaveBeenCalled();
  });
});
