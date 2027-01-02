import type { PrismaClient } from '@prisma/client';
import {
  DEFAULT_GITHUB_API_URL,
  GitHubApiError,
  decryptSecret,
  encryptSecret,
  getRepositoryFile,
  getRepositoryTree,
  listInstallationRepositories,
  mintInstallationToken,
  parseEncryptionKey,
  refreshUserAccessToken,
  type GitHubAppAuth,
  type GitHubOAuthCredentials,
} from '@orchestai/shared/node';
import { ToolError, type GitHubToolAccess } from '@orchestai/shared';

export interface WorkerGitHubDeps {
  prisma: PrismaClient;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export class WorkerGitHubTokenError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = 'WorkerGitHubTokenError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

const EXPIRY_MARGIN_MS = 60 * 1000;
const REFRESH_TIMEOUT_MS = 10000;
const ROW_LOCK_TIMEOUT_MS = 15000;
const MAX_READ_LINES = 400;

function readGitHubEnv(env: Record<string, string | undefined>) {
  const appId = env.GITHUB_APP_ID?.trim();
  const privateKeyBase64 = env.GITHUB_APP_PRIVATE_KEY_BASE64?.trim();
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
  if (!appId || !privateKeyBase64 || !clientId || !clientSecret) return null;
  const apiUrl = env.GITHUB_API_URL?.trim() || DEFAULT_GITHUB_API_URL;
  return {
    appId,
    privateKeyPem: Buffer.from(privateKeyBase64, 'base64').toString('utf8'),
    apiUrl,
    oauthBaseUrl: env.GITHUB_OAUTH_BASE_URL?.trim() || 'https://github.com',
    clientId,
    clientSecret,
  };
}

function encryptionKey(env: Record<string, string | undefined>): Buffer {
  try {
    return parseEncryptionKey(env.CONNECTION_ENCRYPTION_KEY);
  } catch {
    throw new WorkerGitHubTokenError('ENCRYPTION_KEY_MISSING', 'CONNECTION_ENCRYPTION_KEY is not configured for the worker.');
  }
}

const inFlightRefresh = new Map<string, Promise<string>>();

async function getUserToken(deps: WorkerGitHubDeps, userId: string): Promise<string> {
  const cfg = readGitHubEnv(deps.env);
  if (!cfg) throw new WorkerGitHubTokenError('GITHUB_NOT_CONFIGURED', 'GitHub App is not configured for the worker.');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const row = await deps.prisma.gitHubConnection.findUnique({ where: { userId } });
  if (!row) throw new WorkerGitHubTokenError('GITHUB_NOT_CONNECTED', 'GitHub is not connected for this user.');
  if (row.needsReconnect) {
    throw new WorkerGitHubTokenError('GITHUB_RECONNECT_REQUIRED', 'GitHub authorization expired. Reconnect GitHub in Settings.');
  }
  if (row.accessTokenCiphertext && row.accessTokenExpiresAt) {
    if (row.accessTokenExpiresAt.getTime() - EXPIRY_MARGIN_MS > Date.now()) {
      return decryptSecret(row.accessTokenCiphertext, encryptionKey(deps.env));
    }
  }
  if (!row.refreshTokenCiphertext) {
    throw new WorkerGitHubTokenError('GITHUB_RECONNECT_REQUIRED', 'GitHub authorization expired. Reconnect GitHub in Settings.');
  }
  const running = inFlightRefresh.get(userId);
  if (running) return running;
  const promise = refreshUnderLock(deps, cfg, fetchImpl, userId).finally(() => inFlightRefresh.delete(userId));
  inFlightRefresh.set(userId, promise);
  return promise;
}

async function refreshUnderLock(
  deps: WorkerGitHubDeps,
  cfg: NonNullable<ReturnType<typeof readGitHubEnv>>,
  fetchImpl: typeof fetch,
  userId: string,
): Promise<string> {
  const credentials: GitHubOAuthCredentials = {
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    apiUrl: cfg.apiUrl,
    oauthBaseUrl: cfg.oauthBaseUrl,
  };
  const key = encryptionKey(deps.env);
  try {
    return await deps.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "GitHubConnection" WHERE "userId" = ${userId} FOR UPDATE`;
        const row = await tx.gitHubConnection.findUnique({ where: { userId } });
        if (!row) throw new WorkerGitHubTokenError('GITHUB_NOT_CONNECTED', 'GitHub is not connected for this user.');
        if (
          row.accessTokenCiphertext &&
          row.accessTokenExpiresAt &&
          row.accessTokenExpiresAt.getTime() - EXPIRY_MARGIN_MS > Date.now()
        ) {
          return decryptSecret(row.accessTokenCiphertext, key);
        }
        if (row.needsReconnect || !row.refreshTokenCiphertext) {
          throw new WorkerGitHubTokenError(
            'GITHUB_RECONNECT_REQUIRED',
            'GitHub authorization expired. Reconnect GitHub in Settings.',
          );
        }
        const outcome = await refreshUserAccessToken(
          fetchImpl,
          credentials,
          decryptSecret(row.refreshTokenCiphertext, key),
          REFRESH_TIMEOUT_MS,
        );
        if (outcome.kind === 'ok') {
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
          throw new WorkerGitHubTokenError(
            'GITHUB_RECONNECT_REQUIRED',
            'GitHub authorization is no longer valid. Reconnect GitHub in Settings.',
          );
        }
        throw new WorkerGitHubTokenError('GITHUB_REFRESH_RETRYABLE', outcome.message, { retryable: true });
      },
      { timeout: ROW_LOCK_TIMEOUT_MS, maxWait: 5000 },
    );
  } catch (error) {
    if (error instanceof WorkerGitHubTokenError) throw error;
    throw new WorkerGitHubTokenError('GITHUB_REFRESH_RETRYABLE', 'GitHub token refresh could not complete. Try again.', {
      retryable: true,
    });
  }
}

interface RepoSelection {
  repoId: string;
  repoFullName: string;
  defaultBranch: string;
  installationId: string;
}

const installationTokenCache = new Map<string, { token: string; expiresAt: Date }>();

function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  if (error instanceof WorkerGitHubTokenError) {
    return new ToolError(error.code, error.message, { retryable: error.retryable });
  }
  if (error instanceof GitHubApiError) {
    return new ToolError(error.code, error.message, { retryable: error.retryable });
  }
  return new ToolError('GITHUB_TOOL_ERROR', error instanceof Error ? error.message : 'GitHub request failed');
}

/**
 * Creates read-only GitHub access for one user's selected repository.
 * Before EVERY tool call it re-checks that the user still has access to the
 * selected repository and mints a read-only installation token limited to it.
 */
export function createWorkerGitHubAccess(
  deps: WorkerGitHubDeps,
  userId: string,
  connection: { installationId: string },
  selection: RepoSelection,
): GitHubToolAccess {
  const cfg = readGitHubEnv(deps.env);

  async function prepareCall(): Promise<{ token: string; repo: RepoSelection }> {
    if (!cfg) {
      throw new ToolError('GITHUB_NOT_CONFIGURED', 'GitHub App is not configured for the worker.');
    }
    const fetchImpl = deps.fetchImpl ?? fetch;
    if (selection.installationId !== connection.installationId) {
      throw new ToolError('GITHUB_REPO_ACCESS_DENIED', 'The selected repository does not belong to the active installation.');
    }
    // Re-check repository access on every tool call using the user's token.
    const userToken = await getUserToken(deps, userId);
    const repos = await listInstallationRepositories(
      fetchImpl,
      cfg.apiUrl,
      userToken,
      connection.installationId,
    );
    if (!repos.some((repo) => repo.id === selection.repoId)) {
      throw new ToolError(
        'GITHUB_REPO_ACCESS_DENIED',
        `You no longer have access to repository ${selection.repoFullName}. Select another repository in Settings.`,
      );
    }
    const cacheKey = `${connection.installationId}:${selection.repoId}`;
    const cached = installationTokenCache.get(cacheKey);
    let token: string;
    if (cached && cached.expiresAt.getTime() - EXPIRY_MARGIN_MS > Date.now()) {
      token = cached.token;
    } else {
      const auth: GitHubAppAuth = { appId: cfg.appId, privateKeyPem: cfg.privateKeyPem, apiUrl: cfg.apiUrl };
      const minted = await mintInstallationToken(fetchImpl, auth, connection.installationId, [selection.repoId]);
      installationTokenCache.set(cacheKey, minted);
      token = minted.token;
    }
    return { token, repo: selection };
  }

  return {
    async listFiles(input) {
      try {
        const { token, repo } = await prepareCall();
        if (!cfg) throw new ToolError('GITHUB_NOT_CONFIGURED', 'GitHub App is not configured for the worker.');
        const ref = input.ref?.trim() || repo.defaultBranch;
        const entries = await getRepositoryTree(
          deps.fetchImpl ?? fetch,
          cfg.apiUrl,
          token,
          repo.repoFullName,
          ref,
          input.path ?? '',
        );
        return { repo: repo.repoFullName, ref, entries };
      } catch (error) {
        throw toToolError(error);
      }
    },
    async readFile(input) {
      try {
        const { token, repo } = await prepareCall();
        if (!cfg) throw new ToolError('GITHUB_NOT_CONFIGURED', 'GitHub App is not configured for the worker.');
        const ref = input.ref?.trim() || repo.defaultBranch;
        const file = await getRepositoryFile(
          deps.fetchImpl ?? fetch,
          cfg.apiUrl,
          token,
          repo.repoFullName,
          input.path,
          ref,
        );
        const lines = file.content.split(/\r?\n/);
        const totalLines = lines.length;
        const startLine = Math.max(1, input.startLine ?? 1);
        const requestedEnd = input.endLine ?? startLine + MAX_READ_LINES - 1;
        const endLine = Math.min(totalLines, requestedEnd, startLine + MAX_READ_LINES - 1);
        const content =
          startLine > totalLines
            ? ''
            : lines
                .slice(startLine - 1, endLine)
                .map((line, index) => `${startLine + index}: ${line}`)
                .join('\n');
        return {
          repo: repo.repoFullName,
          ref,
          path: input.path,
          totalLines,
          startLine,
          endLine: Math.max(startLine - 1, endLine),
          content,
        };
      } catch (error) {
        throw toToolError(error);
      }
    },
  };
}
