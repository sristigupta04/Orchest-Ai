import { PrismaClient } from '@prisma/client';
import { createLogger } from '@orchestai/shared';
import { loadConfigWithEnvFile } from './config.js';
import { buildApp } from './app.js';
import { JobPublisher } from './rabbit.js';
import { createFirstAgent } from './services/first-agent.js';
import { syncToolDefinitions } from './services/tool-sync.js';

async function main(): Promise<void> {
  const config = loadConfigWithEnvFile();
  const logger = createLogger('api', { level: process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info' });
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });
  const publisher = new JobPublisher(config.rabbitmqUrl, undefined, logger);
  const app = await buildApp({ config, prisma, publisher, logger });

  try {
    await prisma.$connect();
    logger.info('Connected to PostgreSQL');
  } catch (error) {
    logger.error('Could not connect to PostgreSQL at startup', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    await syncToolDefinitions(prisma);
    await createFirstAgent(prisma);
    logger.info('Tool definitions synchronized');
  } catch (error) {
    logger.error('Could not synchronize tool definitions', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  await app.listen({ host: config.host, port: config.port });
  logger.info('OrchestAI API listening', { url: `http://${config.host}:${config.port}` });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down API', { signal });
    try {
      await app.close();
      await publisher.close();
      await prisma.$disconnect();
    } catch (error) {
      logger.error('Error during shutdown', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('Fatal error while starting the API:', error);
  process.exit(1);
});
