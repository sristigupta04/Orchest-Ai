import { describe, expect, it } from 'vitest';
import {
  QUEUE_RUNS,
  QUEUE_RUNS_DEAD,
  QUEUE_RUNS_RETRY,
  RUNS_EXCHANGE,
  RUNS_ROUTING_KEY,
  ToolRegistry,
  defaultQueueTopology,
  maxJobAttempts,
  webSearchTool,
} from '../src/index.js';

describe('queue topology', () => {
  it('provides durable queue defaults shared by API and worker', () => {
    const topology = defaultQueueTopology();
    expect(topology.exchange).toBe(RUNS_EXCHANGE);
    expect(topology.routingKey).toBe(RUNS_ROUTING_KEY);
    expect(topology.queue).toBe(QUEUE_RUNS);
    expect(topology.retryQueue).toBe(QUEUE_RUNS_RETRY);
    expect(topology.deadQueue).toBe(QUEUE_RUNS_DEAD);
    expect(topology.retryDelayMs).toBeGreaterThan(0);
    expect(defaultQueueTopology({ queue: 'custom.queue' }).queue).toBe('custom.queue');
  });

  it('reads the max attempt count with a safe fallback', () => {
    expect(maxJobAttempts()).toBeGreaterThanOrEqual(1);
  });
});

describe('tool registry', () => {
  it('registers tools and rejects duplicates', () => {
    const registry = new ToolRegistry([webSearchTool]);
    expect(registry.names()).toEqual(['web_search']);
    expect(() => registry.register(webSearchTool)).toThrow(/already registered/);
  });

  it('builds tool specs only for enabled, registered tools', () => {
    const registry = new ToolRegistry([webSearchTool]);
    const specs = registry.toToolSpecs(['web_search', 'missing_tool']);
    expect(specs).toHaveLength(1);
    expect(specs[0].name).toBe('web_search');
    expect(specs[0].inputSchema).toMatchObject({ type: 'object' });
  });
});
