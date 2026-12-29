import { PrismaClient } from '@prisma/client';
import { createLogger } from '@orchestai/shared';
import { loadWorkerConfigWithEnvFile } from './config.js';
import { OrchestrationEngine } from './engine.js';
import { RunQueueConsumer } from './queue.js';
import { startHeartbeat } from './heartbeat.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const config = loadWorkerConfigWithEnvFile();
  const logger = createLogger('worker', { level: process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info' });
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });
  const engine = new OrchestrationEngine({ prisma, logger: logger.child({ component: 'engine' }) });
  let shuttingDown = false;

  const reconnect = async (): Promise<void> => {
    while (!shuttingDown) {
      await sleep(3000);
      if (shuttingDown) return;
      try {
        await consumer.start();
        logger.info('Worker reconnected to RabbitMQ', { queue: consumer.queueName });
        return;
      } catch (error) {
        logger.error('RabbitMQ reconnect failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const consumer: RunQueueConsumer = new RunQueueConsumer({
    url: config.rabbitmqUrl,
    engine,
    logger: logger.child({ component: 'queue' }),
    concurrency: config.concurrency,
    maxAttempts: config.maxAttempts,
    onConnectionClosed: () => {
      if (!shuttingDown) void reconnect();
    },
  });

  try {
    await prisma.$connect();
    logger.info('Worker connected to PostgreSQL', { workerId: config.workerId });
  } catch (error) {
    logger.error('Worker could not connect to PostgreSQL at startup', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const heartbeat = startHeartbeat({
    prisma,
    workerId: config.workerId,
    intervalMs: config.heartbeatMs,
    logger: logger.child({ component: 'heartbeat' }),
    getStatus: () => ({
      status: engine.currentRunId ? 'busy' : 'idle',
      currentRunId: engine.currentRunId,
      processedJobs: consumer.stats.processed,
      failedJobs: consumer.stats.failed,
    }),
  });

  // Connect with retry until RabbitMQ is reachable.
  let connected = false;
  while (!connected && !shuttingDown) {
    try {
      await consumer.start();
      connected = true;
      logger.info('Worker connected to RabbitMQ and is consuming jobs', {
        workerId: config.workerId,
        queue: consumer.queueName,
        concurrency: config.concurrency,
        maxAttempts: config.maxAttempts,
      });
    } catch (error) {
      logger.error('Could not connect to RabbitMQ; retrying in 5 seconds', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sleep(5000);
    }
  }

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down worker', { signal });
    try {
      await consumer.close();
      await heartbeat.stop();
      await prisma.$disconnect();
    } catch (error) {
      logger.error('Error during worker shutdown', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('Fatal error while starting the worker:', error);
  process.exit(1);
});
