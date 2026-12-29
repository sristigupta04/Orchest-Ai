import type { PrismaClient } from '@prisma/client';
import type { FastifyReply, FastifyRequest as FastifyRequestType } from 'fastify';
import type { Logger } from '@orchestai/shared';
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
    authenticate: (request: FastifyRequestType, reply: FastifyReply) => Promise<void>;
  }

  interface FastifyRequest {
    user: SessionUser | null;
  }
}
