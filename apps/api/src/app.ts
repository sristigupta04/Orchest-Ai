import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import { createLogger, ToolError, type Logger } from '@orchestai/shared';
import type { ApiConfig } from './config.js';
import { AppError, unauthorized } from './errors.js';
import { createTokenService } from './auth/token.js';
import type { JobPublisher } from './rabbit.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { projectRoutes } from './routes/projects.js';
import { agentRoutes } from './routes/agents.js';
import { skillRoutes } from './routes/skills.js';
import { taskRoutes } from './routes/tasks.js';
import { chatRoutes } from './routes/chat.js';
import { activityRoutes } from './routes/activity.js';
import { runRoutes } from './routes/runs.js';
import { approvalRoutes } from './routes/approvals.js';
import { toolRoutes } from './routes/tools.js';
import { providerRoutes } from './routes/providers.js';
import { systemRoutes } from './routes/system.js';
import { aiConnectionRoutes } from './routes/ai-connections.js';
import { githubRoutes } from './routes/github.js';
import { modelRoutes } from './routes/models.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { integrationRoutes } from './routes/integrations.js';
import { knowledgeRoutes } from './routes/knowledge.js';
import { workflowRoutes } from './routes/workflows.js';
import { createSafeFetch, parseEncryptionKey, type IntegrationContext } from '@orchestai/shared/node';

export interface BuildAppOptions {
  config: ApiConfig;
  prisma: PrismaClient;
  publisher: JobPublisher;
  logger?: Logger;
  /** Outbound fetch override (tests only). Defaults to the SSRF-safe fetch. */
  fetchImpl?: typeof fetch;
}

function errorBody(code: string, message: string, details?: unknown) {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const logger = options.logger ?? createLogger('api');
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024, trustProxy: options.config.trustProxy }) as unknown as FastifyInstance;

  await app.register(cors, {
    origin: options.config.webOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Workspace-Id'],
    maxAge: 600,
  });

  await app.register(rateLimit, {
    global: true,
    max: 1000,
    timeWindow: '1 minute',
    errorResponseBuilder: () => errorBody('RATE_LIMITED', 'Too many requests. Please slow down.'),
  });

  app.decorate('prisma', options.prisma);
  app.decorate('publisher', options.publisher);
  app.decorate('config', options.config);
  app.decorate('appLog', logger);
  app.decorate(
    'outboundFetch',
    options.fetchImpl ?? (createSafeFetch({ allowLocal: false }) as unknown as typeof fetch),
  );
  app.decorate(
    'aiFetch',
    options.fetchImpl ??
      (createSafeFetch({ allowLocal: options.config.allowLocalAiEndpoints }) as unknown as typeof fetch),
  );
  app.decorate('integrations', {
    prisma: options.prisma,
    env: process.env,
    key: options.config.encryptionKey ? parseEncryptionKey(options.config.encryptionKey) : null,
    fetchImpl: options.fetchImpl,
  } satisfies IntegrationContext);
  app.decorate('tokens', createTokenService(options.config.authSecret, options.config.tokenTtlSeconds));
  app.decorateRequest('user', null);

  async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw unauthorized('Missing bearer token');
    }
    const token = header.slice(7).trim();
    if (!token) throw unauthorized('Missing bearer token');
    const session = await app.tokens.verify(token);
    // Read the user on every request so role changes and deleted accounts apply at once.
    const user = await app.prisma.user.findUnique({
      where: { id: session.id },
      select: { id: true, email: true, name: true, role: true, sessionVersion: true },
    });
    if (!user) throw unauthorized('Session user no longer exists');
    if (user.sessionVersion !== session.sessionVersion) throw unauthorized('This session was ended. Sign in again.');
    request.user = { id: user.id, email: user.email, name: user.name, role: user.role };
  }
  app.decorate('authenticate', authenticate);

  // Answers are data. A browser must never run or frame them.
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; frame-ancestors 'none'").header('cache-control', 'no-store');
  });

  app.addHook('onResponse', async (request, reply) => {
    logger.info('Request completed', {
      method: request.method,
      url: request.url,
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
    });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send(errorBody(error.code, error.message, error.details));
    }
    if (error instanceof ToolError) {
      return reply.code(error.retryable ? 502 : 400).send(errorBody(error.code, error.message));
    }
    if (error instanceof ZodError) {
      return reply.code(400).send(
        errorBody('VALIDATION_ERROR', 'Request validation failed', {
          issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        }),
      );
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2025') {
        return reply.code(404).send(errorBody('NOT_FOUND', 'The requested record was not found'));
      }
      if (error.code === 'P2002') {
        return reply.code(409).send(errorBody('CONFLICT', 'A record with these values already exists'));
      }
      if (error.code === 'P2003') {
        return reply
          .code(409)
          .send(errorBody('CONSTRAINT_VIOLATION', 'This record is still referenced by other records'));
      }
      logger.error('Database error', { code: error.code, method: request.method, url: request.url });
      return reply.code(500).send(errorBody('DATABASE_ERROR', 'A database error occurred'));
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      const code = (error as { code?: string }).code ?? 'BAD_REQUEST';
      const message = statusCode === 400 ? 'Invalid request' : 'Request failed';
      return reply.code(statusCode).send(errorBody(code, message));
    }
    logger.error('Unhandled request error', {
      error: error instanceof Error ? error.message : String(error),
      method: request.method,
      url: request.url,
    });
    return reply.code(500).send(errorBody('INTERNAL_ERROR', 'An unexpected error occurred'));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send(errorBody('ROUTE_NOT_FOUND', `Route ${request.method} ${request.url} not found`));
  });

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(dashboardRoutes);
  await app.register(workspaceRoutes);
  await app.register(modelRoutes);
  await app.register(projectRoutes);
  await app.register(agentRoutes);
  await app.register(skillRoutes);
  await app.register(taskRoutes);
  await app.register(chatRoutes);
  await app.register(activityRoutes);
  await app.register(runRoutes);
  await app.register(approvalRoutes);
  await app.register(toolRoutes);
  await app.register(integrationRoutes);
  await app.register(knowledgeRoutes);
  await app.register(workflowRoutes);
  await app.register(providerRoutes);
  await app.register(systemRoutes);
  await app.register(aiConnectionRoutes);
  await app.register(githubRoutes);

  return app;
}
