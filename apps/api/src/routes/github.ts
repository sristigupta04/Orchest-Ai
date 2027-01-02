import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildAuthorizeUrl,
  createPkcePair,
  decryptSecret,
  generateOAuthState,
  hashOAuthState,
  parseEncryptionKey,
} from '@orchestai/shared/node';
import { parseInput } from '../lib/parse.js';
import { conflict, forbidden, notFound, serviceUnavailable } from '../errors.js';
import {
  exchangeCodeForTokens,
  listInstallations,
  listRepositories,
  requireGitHubConfig,
  revokeGitHubAuthorization,
  sealToken,
  toAppError,
  type GitHubDeps,
} from '../services/github.js';

const STATE_TTL_MS = 10 * 60 * 1000;

const oauthStartSchema = z.object({
  installationId: z
    .string()
    .trim()
    .regex(/^\d{1,30}$/, 'installationId must be numeric')
    .optional(),
});

const setupSchema = z.object({
  installationId: z
    .string()
    .trim()
    .regex(/^\d{1,30}$/, 'installationId must be numeric'),
});

const selectRepoSchema = z.object({
  repoId: z.string().trim().regex(/^\d{1,30}$/, 'repoId must be numeric'),
});

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function githubDeps(app: FastifyInstance): GitHubDeps {
  return { prisma: app.prisma, config: app.config, fetchImpl: app.outboundFetch };
}

async function buildStatus(app: FastifyInstance, userId: string) {
  const [connection, repoSelection] = await Promise.all([
    app.prisma.gitHubConnection.findUnique({ where: { userId } }),
    app.prisma.gitHubRepoSelection.findUnique({ where: { userId } }),
  ]);
  const github = app.config.github;
  return {
    appConfigured: Boolean(github),
    appSlug: github?.appSlug ?? '',
    connected: Boolean(connection && connection.installationId && connection.accessTokenCiphertext),
    needsReconnect: connection?.needsReconnect ?? false,
    hasTokens: Boolean(connection?.accessTokenCiphertext),
    installationId: connection?.installationId || null,
    installationAccountLogin: connection?.installationAccountLogin || null,
    accessTokenExpiresAt: connection?.accessTokenExpiresAt ?? null,
    refreshTokenExpiresAt: connection?.refreshTokenExpiresAt ?? null,
    selectedRepo: connection && repoSelection
      ? {
          repoId: repoSelection.repoId,
          repoFullName: repoSelection.repoFullName,
          defaultBranch: repoSelection.defaultBranch,
          installationId: repoSelection.installationId,
        }
      : null,
  };
}

export async function githubRoutes(app: FastifyInstance): Promise<void> {
  app.get('/github/status', { preHandler: app.authenticate }, async (request) => {
    return { status: await buildStatus(app, request.user!.id) };
  });

  // Authenticated: creates a single-use, expiring OAuth state row with a PKCE verifier.
  app.post('/github/oauth/start', { preHandler: app.authenticate }, async (request) => {
    const github = requireGitHubConfig(app.config);
    const body = parseInput(oauthStartSchema, request.body ?? {});
    const userId = request.user!.id;
    const state = generateOAuthState();
    const pkce = createPkcePair();
    await app.prisma.gitHubOAuthState.create({
      data: {
        stateHash: hashOAuthState(state),
        userId,
        codeVerifierCiphertext: sealToken(pkce.verifier, app.config),
        redirectUri: github.callbackUrl,
        installationId: body.installationId ?? null,
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
      },
    });
    const authorizeUrl = buildAuthorizeUrl({
      oauthBaseUrl: github.oauthBaseUrl,
      clientId: github.clientId,
      redirectUri: github.callbackUrl,
      state,
      codeChallenge: pkce.challenge,
    });
    return { authorizeUrl, expiresInSeconds: STATE_TTL_MS / 1000 };
  });

  // Unauthenticated browser redirect from GitHub. The user comes only from the state row.
  app.get('/github/callback', async (request, reply) => {
    const github = requireGitHubConfig(app.config);
    const query = parseInput(callbackQuerySchema, request.query);
    const setupBase = github.setupUrl;
    const redirectWith = (params: Record<string, string>) => {
      const url = new URL(setupBase);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      return reply.redirect(url.toString());
    };
    if (query.error || !query.code || !query.state) {
      return redirectWith({ github: 'error', reason: query.error ?? 'missing_code_or_state' });
    }
    const stateHash = hashOAuthState(query.state);
    const now = new Date();
    const stateRow = await app.prisma.gitHubOAuthState.findUnique({ where: { stateHash } });
    if (!stateRow || stateRow.usedAt || stateRow.expiresAt.getTime() <= now.getTime()) {
      return redirectWith({ github: 'error', reason: 'state_invalid' });
    }
    // Single use: consume the state atomically.
    const consumed = await app.prisma.gitHubOAuthState.updateMany({
      where: { id: stateRow.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (consumed.count === 0) {
      return redirectWith({ github: 'error', reason: 'state_invalid' });
    }

    try {
      if (!app.config.encryptionKey) {
        throw serviceUnavailable('ENCRYPTION_KEY_MISSING', 'CONNECTION_ENCRYPTION_KEY is not configured.');
      }
      const verifier = decryptSecret(
        stateRow.codeVerifierCiphertext,
        parseEncryptionKey(app.config.encryptionKey),
      );
      const tokens = await exchangeCodeForTokens(githubDeps(app), {
        code: query.code,
        redirectUri: stateRow.redirectUri,
        codeVerifier: verifier,
      });
      const accessCipher = sealToken(tokens.accessToken, app.config);
      const refreshCipher = tokens.refreshToken ? sealToken(tokens.refreshToken, app.config) : null;
      await app.prisma.gitHubConnection.upsert({
        where: { userId: stateRow.userId },
        create: {
          userId: stateRow.userId,
          installationId: '',
          installationAccountLogin: '',
          accessTokenCiphertext: accessCipher,
          refreshTokenCiphertext: refreshCipher,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
          needsReconnect: false,
        },
        update: {
          accessTokenCiphertext: accessCipher,
          refreshTokenCiphertext: refreshCipher,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
          needsReconnect: false,
          tokenVersion: { increment: 1 },
        },
      });
      app.appLog.info('GitHub OAuth completed', { userId: stateRow.userId });
      return redirectWith({
        github: 'connected',
        ...(stateRow.installationId ? { installation_id: stateRow.installationId } : {}),
      });
    } catch (error) {
      app.appLog.warn('GitHub OAuth callback failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return redirectWith({ github: 'error', reason: 'token_exchange_failed' });
    }
  });

  // Authenticated: verifies the installation ID against the user's installations.
  app.post('/github/setup', { preHandler: app.authenticate }, async (request) => {
    const body = parseInput(setupSchema, request.body);
    const userId = request.user!.id;
    try {
      const installations = await listInstallations(githubDeps(app), userId);
      const match = installations.find((item) => item.id === body.installationId);
      if (!match) {
        throw forbidden('This GitHub App installation does not belong to your GitHub account.');
      }
      const existing = await app.prisma.gitHubConnection.findUnique({ where: { userId } });
      if (!existing) throw notFound('GitHub connection');
      const changed = existing.installationId !== '' && existing.installationId !== match.id;
      await app.prisma.$transaction(async (tx) => {
        if (changed) {
          await tx.gitHubRepoSelection.deleteMany({ where: { userId } });
        }
        await tx.gitHubConnection.update({
          where: { userId },
          data: { installationId: match.id, installationAccountLogin: match.accountLogin },
        });
      });
      app.appLog.info('GitHub installation verified', { userId, installationId: match.id });
      return { status: await buildStatus(app, userId) };
    } catch (error) {
      throw toAppError(error);
    }
  });

  app.get('/github/installations', { preHandler: app.authenticate }, async (request) => {
    try {
      const installations = await listInstallations(githubDeps(app), request.user!.id);
      const status = await buildStatus(app, request.user!.id);
      return { installations, currentInstallationId: status.installationId };
    } catch (error) {
      throw toAppError(error);
    }
  });

  app.get('/github/repos', { preHandler: app.authenticate }, async (request) => {
    try {
      const repos = await listRepositories(githubDeps(app), request.user!.id);
      const selection = await app.prisma.gitHubRepoSelection.findUnique({ where: { userId: request.user!.id } });
      return { repos, selectedRepoId: selection?.repoId ?? null };
    } catch (error) {
      throw toAppError(error);
    }
  });

  app.post('/github/repos', { preHandler: app.authenticate }, async (request) => {
    const body = parseInput(selectRepoSchema, request.body);
    const userId = request.user!.id;
    try {
      const connection = await app.prisma.gitHubConnection.findUnique({ where: { userId } });
      if (!connection || !connection.installationId) throw conflict('GITHUB_NOT_CONNECTED', 'Connect GitHub first.');
      const repos = await listRepositories(githubDeps(app), userId);
      const repo = repos.find((item) => item.id === body.repoId);
      if (!repo) throw notFound('Repository');
      const selection = await app.prisma.gitHubRepoSelection.upsert({
        where: { userId },
        create: {
          userId,
          installationId: connection.installationId,
          repoId: repo.id,
          repoFullName: repo.fullName,
          defaultBranch: repo.defaultBranch,
        },
        update: {
          installationId: connection.installationId,
          repoId: repo.id,
          repoFullName: repo.fullName,
          defaultBranch: repo.defaultBranch,
          selectedAt: new Date(),
        },
      });
      app.appLog.info('GitHub repository selected', { userId, repoId: repo.id });
      return {
        selectedRepo: {
          repoId: selection.repoId,
          repoFullName: selection.repoFullName,
          defaultBranch: selection.defaultBranch,
          installationId: selection.installationId,
        },
      };
    } catch (error) {
      throw toAppError(error);
    }
  });

  app.delete('/github/repos', { preHandler: app.authenticate }, async (request) => {
    await app.prisma.gitHubRepoSelection.deleteMany({ where: { userId: request.user!.id } });
    return { deleted: true };
  });

  app.delete('/github/connection', { preHandler: app.authenticate }, async (request) => {
    const userId = request.user!.id;
    try {
      await revokeGitHubAuthorization(githubDeps(app), userId);
      app.appLog.info('GitHub connection removed', { userId });
      return { deleted: true };
    } catch (error) {
      throw toAppError(error);
    }
  });

}
