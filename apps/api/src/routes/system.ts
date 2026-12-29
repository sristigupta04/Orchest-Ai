import type { FastifyInstance } from 'fastify';
import {
  activeRuntimeProvider,
  getProviderStatuses,
  intEnv,
  type ServiceStatusDto,
} from '@orchestai/shared';

export async function systemRoutes(app: FastifyInstance): Promise<void> {
  app.get('/system/services', { preHandler: app.authenticate }, async () => {
    const services: ServiceStatusDto[] = [];

    // PostgreSQL
    const dbStart = Date.now();
    try {
      await app.prisma.$queryRaw`SELECT 1`;
      services.push({
        name: 'postgresql',
        status: 'ok',
        detail: 'Database connection is healthy',
        latencyMs: Date.now() - dbStart,
      });
    } catch (error) {
      services.push({
        name: 'postgresql',
        status: 'down',
        detail: `Database is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    // RabbitMQ
    const queueStart = Date.now();
    const queue = await app.publisher.check();
    services.push({
      name: 'rabbitmq',
      status: queue.ok ? 'ok' : 'down',
      detail: queue.detail,
      latencyMs: Date.now() - queueStart,
      ...(queue.ok ? { meta: { messages: queue.messages ?? 0, consumers: queue.consumers ?? 0 } } : {}),
    });

    // Worker heartbeat
    const heartbeatMs = intEnv('WORKER_HEARTBEAT_MS', 5000);
    const staleAfterMs = Math.max(15000, heartbeatMs * 3);
    let worker: Awaited<ReturnType<typeof app.prisma.workerHeartbeat.findFirst>> = null;
    try {
      worker = await app.prisma.workerHeartbeat.findFirst({ orderBy: { lastSeenAt: 'desc' } });
    } catch {
      worker = null;
    }
    if (!worker) {
      services.push({
        name: 'worker',
        status: 'down',
        detail: 'No worker heartbeat found. Start the worker with "npm run dev:worker".',
      });
    } else {
      const ageMs = Date.now() - worker.lastSeenAt.getTime();
      const alive = ageMs <= staleAfterMs;
      services.push({
        name: 'worker',
        status: alive ? 'ok' : 'degraded',
        detail: alive
          ? `Worker "${worker.workerId}" is ${worker.status} (last heartbeat ${Math.round(ageMs / 1000)}s ago)`
          : `Last heartbeat from worker "${worker.workerId}" was ${Math.round(ageMs / 1000)}s ago`,
        meta: {
          workerId: worker.workerId,
          status: worker.status,
          currentRunId: worker.currentRunId,
          processedJobs: worker.processedJobs,
          failedJobs: worker.failedJobs,
          lastSeenAt: worker.lastSeenAt.toISOString(),
        },
      });
    }

    // LLM provider
    const runtimeProvider = activeRuntimeProvider(process.env);
    const providerStatuses = getProviderStatuses(process.env);
    const active = providerStatuses.find((provider) => provider.name === runtimeProvider);
    if (!active || !active.configured) {
      services.push({
        name: 'llm-provider',
        status: 'not_configured',
        detail: active
          ? `Provider "${runtimeProvider}" is not configured. Missing: ${active.missing.join(', ')}`
          : `Provider "${runtimeProvider}" is unknown`,
        meta: {
          activeRuntimeProvider: runtimeProvider,
          configuredProviders: providerStatuses.filter((provider) => provider.configured).map((p) => p.name),
        },
      });
    } else {
      services.push({
        name: 'llm-provider',
        status: 'ok',
        detail: `Active runtime provider: ${active.label}`,
        meta: {
          activeRuntimeProvider: runtimeProvider,
          configuredProviders: providerStatuses.filter((provider) => provider.configured).map((p) => p.name),
        },
      });
    }

    return { checkedAt: new Date().toISOString(), services };
  });
}
