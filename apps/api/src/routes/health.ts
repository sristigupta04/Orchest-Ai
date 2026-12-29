import type { FastifyInstance } from 'fastify';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async () => ({
    status: 'ok',
    service: 'orchestai-api',
    version: '0.1.0',
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  }));

  app.get('/health/ready', async (_request, reply) => {
    const checks: Record<string, { ok: boolean; detail: string }> = {};
    try {
      await app.prisma.$queryRaw`SELECT 1`;
      checks.database = { ok: true, detail: 'PostgreSQL is reachable' };
    } catch (error) {
      checks.database = {
        ok: false,
        detail: `PostgreSQL is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const queue = await app.publisher.check();
    checks.queue = { ok: queue.ok, detail: queue.detail };
    const ready = Object.values(checks).every((check) => check.ok);
    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      checks,
      timestamp: new Date().toISOString(),
    });
  });
}
