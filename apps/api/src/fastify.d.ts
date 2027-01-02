import type { PrismaClient } from '@prisma/client';
import type { FastifyReply, FastifyRequest as FastifyRequestType } from 'fastify';
import type { Logger } from '@orchestai/shared';
import type { IntegrationContext } from '@orchestai/shared/node';
import type { ApiConfig } from './config.js';
import type { JobPublisher } from './rabbit.js';
import type { SessionUser, TokenService } from './auth/token.js';

declare module 'fastify' {
  interface FastifyInstance {
    prisma: PrismaClient;
    publisher: JobPublisher;
    tokens: TokenService;
    config: ApiConfig;
    appLog: Logger;
    /** Outbound fetch used for GitHub and AI connection tests. Defaults to SSRF-safe fetch. */
    outboundFetch: typeof fetch;
    /** Fetch for AI connection tests; loopback is allowed only with ALLOW_LOCAL_AI_ENDPOINTS=true. */
    aiFetch: typeof fetch;
    integrations: IntegrationContext;
    authenticate: (request: FastifyRequestType, reply: FastifyReply) => Promise<void>;
  }

  interface FastifyRequest {
    user: SessionUser | null;
  }
}
