import type { PrismaClient } from '@prisma/client';
import {
  decryptSecret,
  encryptSecret,
  exchangeOAuthCode,
  listInstallationRepositories,
  listUserInstallations,
  mintInstallationToken,
  refreshUserAccessToken,
  revokeOAuthGrant,
  parseEncryptionKey,
  type GitHubAppAuth,
  type GitHubInstallationSummary,
  type GitHubOAuthCredentials,
  type GitHubOAuthTokens,
  type GitHubRepositorySummary,
} from '@orchestai/shared/node';
import type { ApiConfig, GitHubConfig } from '../config.js';
import { AppError, serviceUnavailable } from '../errors.js';

export interface GitHubDeps {
  prisma: PrismaClient;
  config: ApiConfig;
  fetchImpl: typeof fetch;
}

export class GitHubTokenError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = 'GitHubTokenError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

const ACCESS_TOKEN_EXPIRY_MARGIN_MS = 60 * 1000;
const REFRESH_CALL_TIMEOUT_MS = 10000;
const ROW_LOCK_TIMEOUT_MS = 15000;

export function requireGitHubConfig(config: ApiConfig): GitHubConfig {
  if (!config.github) {
    throw serviceUnavailable(
      'GITHUB_NOT_CONFIGURED',
      'GitHub App is not configured. Set GITHUB_APP_ID, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_PRIVATE_KEY_BASE64.',
    );
  }
  return config.github;
}

function encryptionKey(config: ApiConfig): Buffer {
  if (!config.encryptionKey) {
    throw serviceUnavailable('ENCRYPTION_KEY_MISSING', 'CONNECTION_ENCRYPTION_KEY is not configured.');
  }
  try {
    return parseEncryptionKey(config.encryptionKey);
  } catch (error) {
    throw serviceUnavailable('ENCRYPTION_KEY_INVALID', error instanceof Error ? error.message : 'Invalid encryption key');
  }
}

export function oauthCredentials(github: GitHubConfig): GitHubOAuthCredentials {
  return {
    clientId: github.clientId,
    clientSecret: github.clientSecret,
    apiUrl: github.apiUrl,
    oauthBaseUrl: github.oauthBaseUrl,
  };
}

export function appAuth(github: GitHubConfig): GitHubAppAuth {
  return {
    appId: github.appId,
    privateKeyPem: Buffer.from(github.privateKeyBase64, 'base64').toString('utf8'),
    apiUrl: github.apiUrl,
  };
}

export async function exchangeCodeForTokens(
  deps: GitHubDeps,
  input: { code: string; redirectUri: string; codeVerifier: string },
): Promise<GitHubOAuthTokens> {
  const github = requireGitHubConfig(deps.config);
  return exchangeOAuthCode(deps.fetchImpl, oauthCredentials(github), input);
}

export function sealToken(token: string, config: ApiConfig): string {
  return encryptSecret(token, encryptionKey(config));
}

export function openToken(ciphertext: string, config: ApiConfig): string {
  return decryptSecret(ciphertext, encryptionKey(config));
}

const inFlightRefresh = new Map<string, Promise<string>>();

/**
 * Returns a valid GitHub user access token. If the token is expired it is
 * refreshed under a PostgreSQL row lock with a timeout on the HTTP call.
 * - Definitive errors (e.g. bad_refresh_token) clear the stored tokens and
 *   mark the connection as needing reconnect.
 * - Timeouts and 5xx keep the stored tokens and raise a retryable error.
 */
export async function getUserAccessToken(deps: GitHubDeps, userId: string): Promise<string> {
  const github = requireGitHubConfig(deps.config);
  const existing = await deps.prisma.gitHubConnection.findUnique({ where: { userId } });
  if (!existing) {
    throw new GitHubTokenError('GITHUB_NOT_CONNECTED', 'GitHub is not connected for this user.');
  }
  if (existing.needsReconnect) {
    throw new GitHubTokenError('GITHUB_RECONNECT_REQUIRED', 'GitHub authorization expired. Reconnect GitHub in Settings.');
  }
  if (
    existing.accessTokenCiphertext &&
    existing.accessTokenExpiresAt &&
    existing.accessTokenExpiresAt.getTime() - ACCESS_TOKEN_EXPIRY_MARGIN_MS > Date.now()
  ) {
    return openToken(existing.accessTokenCiphertext, deps.config);
  }
  if (!existing.refreshTokenCiphertext) {
    throw new GitHubTokenError('GITHUB_RECONNECT_REQUIRED', 'GitHub authorization expired. Reconnect GitHub in Settings.');
  }

  const running = inFlightRefresh.get(userId);
  if (running) return running;

  const promise = refreshUnderRowLock(deps, github, userId).finally(() => {
    inFlightRefresh.delete(userId);
  });
  inFlightRefresh.set(userId, promise);
  return promise;
}

async function refreshUnderRowLock(deps: GitHubDeps, github: GitHubConfig, userId: string): Promise<string> {
  const credentials = oauthCredentials(github);
  try {
    return await deps.prisma.$transaction(
      async (tx) => {
        // Row lock: only one worker/API request can refresh this connection at a time.
        await tx.$queryRaw`SELECT "id" FROM "GitHubConnection" WHERE "userId" = ${userId} FOR UPDATE`;
        const row = await tx.gitHubConnection.findUnique({ where: { userId } });
        if (!row) {
          throw new GitHubTokenError('GITHUB_NOT_CONNECTED', 'GitHub is not connected for this user.');
        }
        if (
          row.accessTokenCiphertext &&
          row.accessTokenExpiresAt &&
          row.accessTokenExpiresAt.getTime() - ACCESS_TOKEN_EXPIRY_MARGIN_MS > Date.now()
        ) {
          return openToken(row.accessTokenCiphertext, deps.config);
        }
        if (row.needsReconnect || !row.refreshTokenCiphertext) {
          throw new GitHubTokenError(
            'GITHUB_RECONNECT_REQUIRED',
            'GitHub authorization expired. Reconnect GitHub in Settings.',
          );
        }
        const refreshToken = openToken(row.refreshTokenCiphertext, deps.config);
        // The HTTP call under the lock has its own timeout (10 seconds).
        const outcome = await refreshUserAccessToken(
          deps.fetchImpl,
          credentials,
          refreshToken,
          REFRESH_CALL_TIMEOUT_MS,
        );
        if (outcome.kind === 'ok') {
          const key = encryptionKey(deps.config);
          await tx.gitHubConnection.update({
            where: { userId },
            data: {
              accessTokenCiphertext: encryptSecret(outcome.tokens.accessToken, key),
              refreshTokenCiphertext: outcome.tokens.refreshToken
                ? encryptSecret(outcome.tokens.refreshToken, key)
                : row.refreshTokenCiphertext,
              accessTokenExpiresAt: outcome.tokens.accessTokenExpiresAt,
              refreshTokenExpiresAt: outcome.tokens.refreshTokenExpiresAt ?? row.refreshTokenExpiresAt,
              tokenVersion: { increment: 1 },
              needsReconnect: false,
            },
          });
          return outcome.tokens.accessToken;
        }
        if (outcome.kind === 'definitive') {
          await tx.gitHubConnection.update({
            where: { userId },
            data: {
              accessTokenCiphertext: null,
              refreshTokenCiphertext: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              needsReconnect: true,
              tokenVersion: { increment: 1 },
            },
          });
          throw new GitHubTokenError(
            'GITHUB_RECONNECT_REQUIRED',
            'GitHub authorization is no longer valid. Reconnect GitHub in Settings.',
          );
        }
        // Timeout or 5xx: keep the tokens and report a retryable error.
        throw new GitHubTokenError('GITHUB_REFRESH_RETRYABLE', outcome.message, { retryable: true });
      },
      { timeout: ROW_LOCK_TIMEOUT_MS, maxWait: 5000 },
    );
  } catch (error) {
    if (error instanceof GitHubTokenError) throw error;
    throw new GitHubTokenError('GITHUB_REFRESH_RETRYABLE', 'GitHub token refresh could not complete. Try again.', {
      retryable: true,
    });
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof GitHubTokenError) {
    if (error.code === 'GITHUB_NOT_CONNECTED') return new AppError(404, error.code, error.message);
    if (error.code === 'GITHUB_RECONNECT_REQUIRED') return new AppError(401, error.code, error.message);
    return new AppError(503, error.code, error.message);
  }
  return new AppError(502, 'GITHUB_ERROR', error instanceof Error ? error.message : 'GitHub request failed');
}

export async function listInstallations(deps: GitHubDeps, userId: string): Promise<GitHubInstallationSummary[]> {
  const github = requireGitHubConfig(deps.config);
  const token = await getUserAccessToken(deps, userId);
  return listUserInstallations(deps.fetchImpl, github.apiUrl, token);
}

export async function listRepositories(deps: GitHubDeps, userId: string): Promise<GitHubRepositorySummary[]> {
  const github = requireGitHubConfig(deps.config);
  const connection = await deps.prisma.gitHubConnection.findUnique({ where: { userId } });
  if (!connection || !connection.installationId) {
    throw new GitHubTokenError('GITHUB_NOT_CONNECTED', 'GitHub installation is not verified. Open GitHub setup and verify it.');
  }
  const token = await getUserAccessToken(deps, userId);
  return listInstallationRepositories(deps.fetchImpl, github.apiUrl, token, connection.installationId);
}

export async function mintScopedInstallationToken(
  deps: GitHubDeps,
  installationId: string,
  repoId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const github = requireGitHubConfig(deps.config);
  return mintInstallationToken(deps.fetchImpl, appAuth(github), installationId, [repoId]);
}

export async function revokeGitHubAuthorization(deps: GitHubDeps, userId: string): Promise<void> {
  const github = requireGitHubConfig(deps.config);
  const connection = await deps.prisma.gitHubConnection.findUnique({ where: { userId } });
  if (!connection) return;

  let accessToken: string | null = null;
  if (connection.accessTokenCiphertext && connection.accessTokenExpiresAt) {
    if (connection.accessTokenExpiresAt.getTime() - ACCESS_TOKEN_EXPIRY_MARGIN_MS > Date.now()) {
      accessToken = openToken(connection.accessTokenCiphertext, deps.config);
    } else {
      try {
        accessToken = await getUserAccessToken(deps, userId);
      } catch (error) {
        if (error instanceof GitHubTokenError && error.code === 'GITHUB_RECONNECT_REQUIRED') {
          // GitHub has already invalidated the grant; nothing left to revoke.
          accessToken = null;
        } else {
          throw error;
        }
      }
    }
  }

  if (accessToken) {
    const result = await revokeOAuthGrant(deps.fetchImpl, oauthCredentials(github), accessToken, REFRESH_CALL_TIMEOUT_MS);
    if (!result.revoked) {
      throw new GitHubTokenError(
        result.retryable ? 'GITHUB_REVOKE_RETRYABLE' : 'GITHUB_REVOKE_FAILED',
        `Could not revoke GitHub authorization (${result.detail}). The connection was not deleted.`,
        { retryable: result.retryable },
      );
    }
  }

  await deps.prisma.$transaction([
    deps.prisma.gitHubRepoSelection.deleteMany({ where: { userId } }),
    deps.prisma.gitHubOAuthState.deleteMany({ where: { userId } }),
    deps.prisma.gitHubConnection.delete({ where: { userId } }),
  ]);
}
