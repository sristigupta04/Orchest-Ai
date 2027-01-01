import type { FastifyInstance } from 'fastify';
import {
  cloudflareBaseUrl,
  cloudflareEnv,
  createAiConnectionSchema,
  createProvider,
  idParamSchema,
  PROVIDER_CATALOG,
  ProviderError,
} from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, notFound } from '../errors.js';
import { requirePlatformAdmin } from '../services/access.js';
import {
  buildUserProvider,
  connectionKeyLast4,
  encryptConnectionSecret,
  shapeConnection,
} from '../services/ai-connections.js';

export async function aiConnectionRoutes(app: FastifyInstance): Promise<void> {
  app.get('/ai-connections', { preHandler: app.authenticate }, async (request) => {
    const connections = await app.prisma.aiProviderConnection.findMany({
      where: { userId: request.user!.id },
      orderBy: { provider: 'asc' },
    });
    const shared = cloudflareEnv(process.env);
    return {
      connections: connections.map(shapeConnection),
      // Never includes the token or the account ID.
      shared: { provider: 'cloudflare', configured: shared.credentials !== null, missing: shared.missing, model: shared.model },
    };
  });

  app.post('/ai-connections/shared/test', { preHandler: app.authenticate }, async (request) => {
    requirePlatformAdmin(request.user!);
    const { credentials, missing } = cloudflareEnv(process.env);
    if (!credentials) throw badRequest('PROVIDER_NOT_CONFIGURED', `Set ${missing.join(' and ')} on the server`);
    try {
      const { models } = await createProvider('cloudflare', { ...credentials, fetchImpl: app.aiFetch }).testConnection();
      return { ok: true, models };
    } catch (error) {
      throw badRequest('PROVIDER_TEST_FAILED', error instanceof ProviderError ? error.message : 'Could not reach Cloudflare.');
    }
  });

  app.post('/ai-connections', { preHandler: app.authenticate }, async (request, reply) => {
    const body = parseInput(createAiConnectionSchema, request.body);
    const userId = request.user!.id;
    const ciphertext = encryptConnectionSecret(body.apiKey, app.config);
    const last4 = connectionKeyLast4(body.apiKey);
    if (body.provider === 'cloudflare' && !body.accountId) {
      throw badRequest('ACCOUNT_ID_REQUIRED', 'Enter your Cloudflare account ID');
    }
    const baseUrl =
      body.provider === 'cloudflare' ? cloudflareBaseUrl(body.accountId!) : body.baseUrl || PROVIDER_CATALOG[body.provider].baseUrl;
    if (!baseUrl) throw badRequest('BASE_URL_REQUIRED', 'Enter the base URL of this service');
    const connection = await app.prisma.aiProviderConnection.upsert({
      where: { userId_provider: { userId, provider: body.provider } },
      create: {
        userId,
        provider: body.provider,
        label: body.label || body.provider,
        baseUrl,
        apiKeyCiphertext: ciphertext,
        apiKeyLast4: last4,
        defaultModel: body.defaultModel || null,
        status: 'untested',
      },
      update: {
        label: body.label || body.provider,
        baseUrl,
        apiKeyCiphertext: ciphertext,
        apiKeyLast4: last4,
        defaultModel: body.defaultModel || null,
        status: 'untested',
        models: [],
        lastTestedAt: null,
      },
    });
    app.appLog.info('AI provider connection saved', { connectionId: connection.id, userId, provider: connection.provider });
    return reply.code(201).send({ connection: shapeConnection(connection) });
  });

  app.post('/ai-connections/:id/test', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const connection = await app.prisma.aiProviderConnection.findFirst({
      where: { id, userId: request.user!.id },
    });
    if (!connection) throw notFound('AI connection');
    const provider = buildUserProvider(connection, app.config, app.aiFetch);
    try {
      const result = await provider.testConnection();
      const updated = await app.prisma.aiProviderConnection.update({
        where: { id: connection.id },
        data: { status: 'ok', models: result.models.slice(0, 500), lastTestedAt: new Date() },
      });
      return { ok: true, models: result.models, connection: shapeConnection(updated) };
    } catch (error) {
      await app.prisma.aiProviderConnection.update({ where: { id: connection.id }, data: { status: 'error', lastTestedAt: new Date() } });
      if (error instanceof ProviderError) {
        throw badRequest(
          error.code === 'SSRF_BLOCKED' ? 'SSRF_BLOCKED' : 'PROVIDER_TEST_FAILED',
          error.message,
        );
      }
      throw badRequest('PROVIDER_TEST_FAILED', 'Could not reach the provider. Check the base URL and API key.');
    }
  });

  app.delete('/ai-connections/:id', { preHandler: app.authenticate }, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const connection = await app.prisma.aiProviderConnection.findFirst({
      where: { id, userId: request.user!.id },
    });
    if (!connection) throw notFound('AI connection');
    await app.prisma.aiProviderConnection.delete({ where: { id: connection.id } });
    app.appLog.info('AI provider connection deleted', { connectionId: connection.id, userId: request.user!.id });
    return { deleted: true, id: connection.id };
  });
}
