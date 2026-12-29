import { describe, expect, it, vi } from 'vitest';
import { defaultQueueTopology } from '@orchestai/shared';
import { assertTopology, type AmqpChannel } from '../../src/topology.js';

describe('worker topology', () => {
  it('declares durable exchanges, queues, dead-lettering and retry TTL', async () => {
    const channel = {
      assertExchange: vi.fn(async () => ({})),
      assertQueue: vi.fn(async () => ({})),
      bindQueue: vi.fn(async () => ({})),
    };
    const topology = defaultQueueTopology({
      exchange: 'test.exchange',
      queue: 'test.runs',
      retryQueue: 'test.runs.retry',
      deadQueue: 'test.runs.dead',
      deadLetterExchange: 'test.dlx',
      deadLetterRoutingKey: 'dead',
      retryDelayMs: 1234,
    });

    await assertTopology(channel as unknown as AmqpChannel, topology);

    expect(channel.assertExchange).toHaveBeenCalledWith('test.exchange', 'direct', { durable: true });
    expect(channel.assertExchange).toHaveBeenCalledWith('test.dlx', 'direct', { durable: true });
    expect(channel.assertQueue).toHaveBeenCalledWith('test.runs', {
      durable: true,
      arguments: { 'x-dead-letter-exchange': 'test.dlx', 'x-dead-letter-routing-key': 'dead' },
    });
    expect(channel.assertQueue).toHaveBeenCalledWith('test.runs.retry', {
      durable: true,
      arguments: {
        'x-message-ttl': 1234,
        'x-dead-letter-exchange': 'test.exchange',
        'x-dead-letter-routing-key': topology.routingKey,
      },
    });
    expect(channel.assertQueue).toHaveBeenCalledWith('test.runs.dead', { durable: true });
    expect(channel.bindQueue).toHaveBeenCalledWith('test.runs', 'test.exchange', topology.routingKey);
    expect(channel.bindQueue).toHaveBeenCalledWith('test.runs.dead', 'test.dlx', 'dead');
  });
});
