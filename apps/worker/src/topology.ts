import amqp from 'amqplib';
import type { QueueTopology } from '@orchestai/shared';

export type AmqpConnection = Awaited<ReturnType<typeof amqp.connect>>;
export type AmqpChannel = Awaited<ReturnType<AmqpConnection['createChannel']>>;

/**
 * Declares the durable queues and exchanges. Must stay identical to the API
 * publisher topology (shared defaults in @orchestai/shared).
 */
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
  // Retry queue: messages wait for retryDelayMs, then return to the main queue.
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
