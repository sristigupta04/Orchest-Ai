import amqp from 'amqplib';
import {
  defaultQueueTopology,
  type Logger,
  type QueueTopology,
  type RunJobPayload,
} from '@orchestai/shared';

export type AmqpConnection = Awaited<ReturnType<typeof amqp.connect>>;
export type AmqpChannel = Awaited<ReturnType<AmqpConnection['createChannel']>>;

export interface QueueHealth {
  ok: boolean;
  detail: string;
  messages?: number;
  consumers?: number;
}

/** Declares the durable queues, exchanges and dead-letter wiring used by the worker. */
export async function assertTopology(channel: AmqpChannel, topology: QueueTopology): Promise<void> {
  await channel.assertExchange(topology.exchange, 'direct', { durable: true });
  await channel.assertExchange(topology.deadLetterExchange, 'direct', { durable: true });
  await channel.assertQueue(topology.queue, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': topology.deadLetterExchange,
      'x-dead-letter-routing-key': topology.deadLetterRoutingKey,
    },
  });
  await channel.bindQueue(topology.queue, topology.exchange, topology.routingKey);
  // Retry queue: messages expire after retryDelayMs and return to the main queue through the exchange.
  await channel.assertQueue(topology.retryQueue, {
    durable: true,
    arguments: {
      'x-message-ttl': topology.retryDelayMs,
      'x-dead-letter-exchange': topology.exchange,
      'x-dead-letter-routing-key': topology.routingKey,
    },
  });
  await channel.assertQueue(topology.deadQueue, { durable: true });
  await channel.bindQueue(topology.deadQueue, topology.deadLetterExchange, topology.deadLetterRoutingKey);
}

/**
 * RabbitMQ job producer with lazy connection and persistent messages.
 * The API never exposes RabbitMQ details to the frontend.
 */
export class JobPublisher {
  private connection: AmqpConnection | null = null;
  private channel: AmqpChannel | null = null;
  private connecting: Promise<AmqpChannel> | null = null;

  constructor(
    private readonly url: string,
    private readonly topology: QueueTopology = defaultQueueTopology(),
    private readonly logger?: Logger,
  ) {}

  private async ensureChannel(): Promise<AmqpChannel> {
    if (this.channel) return this.channel;
    if (!this.connecting) {
      this.connecting = (async () => {
        const connection = await amqp.connect(this.url, { timeout: 5000 });
        connection.on('error', (error: Error) => {
          this.logger?.error('RabbitMQ connection error', { error: error.message });
        });
        connection.on('close', () => {
          this.connection = null;
          this.channel = null;
        });
        const channel = await connection.createChannel();
        channel.on('error', (error: Error) => {
          this.logger?.error('RabbitMQ channel error', { error: error.message });
        });
        channel.on('close', () => {
          this.channel = null;
        });
        await assertTopology(channel, this.topology);
        this.connection = connection;
        this.channel = channel;
        return channel;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  async publish(job: RunJobPayload): Promise<void> {
    const channel = await this.ensureChannel();
    const payload = Buffer.from(
      JSON.stringify({ ...job, enqueuedAt: job.enqueuedAt ?? new Date().toISOString() }),
    );
    const writable = channel.publish(this.topology.exchange, this.topology.routingKey, payload, {
      persistent: true,
      contentType: 'application/json',
      messageId: job.runId,
      timestamp: Date.now(),
    });
    if (!writable) {
      await new Promise<void>((resolve) => channel.once('drain', () => resolve()));
    }
  }

  async check(): Promise<QueueHealth> {
    try {
      const channel = await this.ensureChannel();
      const info = await channel.checkQueue(this.topology.queue);
      return {
        ok: true,
        detail: `Queue "${this.topology.queue}" is reachable`,
        messages: info.messageCount,
        consumers: info.consumerCount,
      };
    } catch (error) {
      return {
        ok: false,
        detail: `RabbitMQ is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async close(): Promise<void> {
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // ignore close errors during shutdown
    }
    this.channel = null;
    this.connection = null;
  }
}
