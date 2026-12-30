import { createHash, createSign, randomBytes } from 'node:crypto';

/** GitHub App / OAuth helpers shared by the API and the worker (Node only). */

export const DEFAULT_GITHUB_API_URL = 'https://api.github.com';
export const DEFAULT_GITHUB_OAUTH_BASE_URL = 'https://github.com';
export const GITHUB_REQUEST_TIMEOUT_MS = 10000;

export class GitHubApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly code: string;
  constructor(code: string, message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.code = code;
    this.status = options.status ?? 0;
    this.retryable = options.retryable ?? false;
  }
}

export interface GitHubOAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date | null;
  scope: string | null;
}

export interface GitHubAppAuth {
  appId: string;
  privateKeyPem: string;
  apiUrl?: string;
}

export interface GitHubOAuthCredentials {
  clientId: string;
  clientSecret: string;
  oauthBaseUrl?: string;
  apiUrl?: string;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/** Creates a short-lived RS256 JWT for GitHub App authentication. */
export function createAppJwt(appId: string, privateKeyPem: string, nowMs: number = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const unsigned = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(privateKeyPem).toString('base64url');
  return `${unsigned}.${signature}`;
}

export function decodePrivateKeyBase64(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('BEGIN')) return trimmed.replace(/\\n/g, '\n');
  return Buffer.from(trimmed, 'base64').toString('utf8');
}

// ---------------------------------------------------------------------------
// PKCE and OAuth state
// ---------------------------------------------------------------------------

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

export function hashOAuthState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

export function buildAuthorizeUrl(options: {
  oauthBaseUrl?: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const base = (options.oauthBaseUrl ?? DEFAULT_GITHUB_OAUTH_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}/login/oauth/authorize`);
  url.searchParams.set('client_id', options.clientId);
  url.searchParams.set('redirect_uri', options.redirectUri);
  url.searchParams.set('state', options.state);
  url.searchParams.set('code_challenge', options.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

// ---------------------------------------------------------------------------
// OAuth token calls (code exchange, refresh, revoke)
// ---------------------------------------------------------------------------

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

function toTokens(raw: RawTokenResponse, now = Date.now()): GitHubOAuthTokens {
  const accessExpires = typeof raw.expires_in === 'number' && raw.expires_in > 0 ? raw.expires_in : 8 * 3600;
  const refreshExpires =
    typeof raw.refresh_token_expires_in === 'number' && raw.refresh_token_expires_in > 0
      ? raw.refresh_token_expires_in
      : null;
  return {
    accessToken: String(raw.access_token),
    refreshToken: raw.refresh_token ? String(raw.refresh_token) : null,
    accessTokenExpiresAt: new Date(now + accessExpires * 1000),
    refreshTokenExpiresAt: refreshExpires ? new Date(now + refreshExpires * 1000) : null,
    scope: raw.scope ?? null,
  };
}

async function postTokenEndpoint(
  fetchImpl: typeof fetch,
  credentials: GitHubOAuthCredentials,
  body: Record<string, string>,
  timeoutMs: number,
): Promise<{ ok: true; tokens: GitHubOAuthTokens } | { ok: false; kind: 'definitive' | 'retryable'; error: string }> {
  const base = (credentials.oauthBaseUrl ?? DEFAULT_GITHUB_OAUTH_BASE_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/login/oauth/access_token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          ...body,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      return {
        ok: false,
        kind: 'retryable',
        error: isAbort ? `GitHub token request timed out after ${timeoutMs} ms` : 'GitHub token request failed',
      };
    }
    if (response.status >= 500 || response.status === 429) {
      return { ok: false, kind: 'retryable', error: `GitHub token endpoint returned HTTP ${response.status}` };
    }
    let json: RawTokenResponse = {};
    try {
      json = (await response.json()) as RawTokenResponse;
    } catch {
      return { ok: false, kind: 'retryable', error: 'GitHub token endpoint returned an invalid response' };
    }
    if (typeof json.access_token === 'string' && json.access_token.length > 0) {
      return { ok: true, tokens: toTokens(json) };
    }
    const error = json.error || (response.ok ? 'missing_access_token' : `http_${response.status}`);
    return { ok: false, kind: 'definitive', error };
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeOAuthCode(
  fetchImpl: typeof fetch,
  credentials: GitHubOAuthCredentials,
  input: { code: string; redirectUri: string; codeVerifier: string; timeoutMs?: number },
): Promise<GitHubOAuthTokens> {
  const result = await postTokenEndpoint(
    fetchImpl,
    credentials,
    {
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    },
    input.timeoutMs ?? GITHUB_REQUEST_TIMEOUT_MS,
  );
  if (!result.ok) {
    throw new GitHubApiError(
      'GITHUB_OAUTH_EXCHANGE_FAILED',
      `GitHub authorization code exchange failed (${result.error})`,
      { retryable: result.kind === 'retryable' },
    );
  }
  return result.tokens;
}

export type RefreshOutcome =
  | { kind: 'ok'; tokens: GitHubOAuthTokens }
  | { kind: 'definitive'; error: string; message: string }
  | { kind: 'retryable'; error: string; message: string };

/**
 * Refreshes a GitHub user access token. Definitive errors (for example
 * bad_refresh_token) must clear stored tokens; timeouts and 5xx must not.
 */
export async function refreshUserAccessToken(
  fetchImpl: typeof fetch,
  credentials: GitHubOAuthCredentials,
  refreshToken: string,
  timeoutMs: number = GITHUB_REQUEST_TIMEOUT_MS,
): Promise<RefreshOutcome> {
  const result = await postTokenEndpoint(
    fetchImpl,
    credentials,
    { grant_type: 'refresh_token', refresh_token: refreshToken },
    timeoutMs,
  );
  if (result.ok) return { kind: 'ok', tokens: result.tokens };
  if (result.kind === 'retryable') {
    return { kind: 'retryable', error: 'GITHUB_REFRESH_RETRYABLE', message: result.error };
  }
  return {
    kind: 'definitive',
    error: result.error,
    message: `GitHub token refresh failed: ${result.error}`,
  };
}

/** Revokes the OAuth grant on GitHub. Returns true when GitHub confirms it is gone. */
export async function revokeOAuthGrant(
  fetchImpl: typeof fetch,
  credentials: GitHubOAuthCredentials,
  accessToken: string,
  timeoutMs: number = GITHUB_REQUEST_TIMEOUT_MS,
): Promise<{ revoked: boolean; retryable: boolean; detail: string }> {
  const apiUrl = (credentials.apiUrl ?? DEFAULT_GITHUB_API_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}/applications/${encodeURIComponent(credentials.clientId)}/grant`, {
        method: 'DELETE',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64')}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'orchestai',
        },
        body: JSON.stringify({ access_token: accessToken }),
        signal: controller.signal,
      });
    } catch (error) {
      const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      return { revoked: false, retryable: true, detail: isAbort ? 'GitHub revoke timed out' : 'GitHub revoke failed' };
    }
    if (response.status === 204 || response.status === 404 || response.status === 422) {
      return { revoked: true, retryable: false, detail: `GitHub revoke returned HTTP ${response.status}` };
    }
    return {
      revoked: false,
      retryable: response.status >= 500 || response.status === 429,
      detail: `GitHub revoke returned HTTP ${response.status}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// GitHub API calls
// ---------------------------------------------------------------------------

function githubHeaders(token: string): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'orchestai',
  };
}

async function readJson<T>(response: Response, label: string): Promise<T> {
  if (!response.ok) {
    throw new GitHubApiError(
      'GITHUB_API_ERROR',
      `${label} failed with HTTP ${response.status}`,
      { status: response.status, retryable: response.status >= 500 || response.status === 429 },
    );
  }
  return (await response.json()) as T;
}

function nextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

export interface GitHubInstallationSummary {
  id: string;
  accountLogin: string;
}

/** Lists installations for the authenticated user. Paginates until no next link remains. */
export async function listUserInstallations(
  fetchImpl: typeof fetch,
  apiUrl: string,
  accessToken: string,
): Promise<GitHubInstallationSummary[]> {
  const base = apiUrl.replace(/\/+$/, '');
  const results: GitHubInstallationSummary[] = [];
  let url: string | null = `${base}/user/installations?per_page=100`;
  let page = 0;
  while (url && page < 20) {
    page += 1;
    const response = await fetchImpl(url, { method: 'GET', headers: githubHeaders(accessToken) });
    const json = await readJson<{
      installations?: Array<{ id: number; account?: { login?: string } }>;
    }>(response, 'Listing GitHub installations');
    for (const item of json.installations ?? []) {
      results.push({ id: String(item.id), accountLogin: item.account?.login ?? String(item.id) });
    }
    url = nextLink(response.headers.get('link'));
  }
  return results;
}

export interface GitHubRepositorySummary {
  id: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

/** Lists repositories the user can access for an installation. */
export async function listInstallationRepositories(
  fetchImpl: typeof fetch,
  apiUrl: string,
  accessToken: string,
  installationId: string,
): Promise<GitHubRepositorySummary[]> {
  const base = apiUrl.replace(/\/+$/, '');
  const results: GitHubRepositorySummary[] = [];
  let url: string | null =
    `${base}/user/installations/${encodeURIComponent(installationId)}/repositories?per_page=100`;
  let page = 0;
  while (url && page < 20) {
    page += 1;
    const response = await fetchImpl(url, { method: 'GET', headers: githubHeaders(accessToken) });
    const json = await readJson<{
      repositories?: Array<{ id: number; full_name: string; default_branch?: string; private?: boolean }>;
    }>(response, 'Listing installation repositories');
    for (const repo of json.repositories ?? []) {
      results.push({
        id: String(repo.id),
        fullName: repo.full_name,
        defaultBranch: repo.default_branch ?? 'main',
        private: repo.private === true,
      });
    }
    url = nextLink(response.headers.get('link'));
  }
  return results;
}

export interface InstallationToken {
  token: string;
  expiresAt: Date;
}

/** Mints a read-only installation token limited to the given repository IDs. */
export async function mintInstallationToken(
  fetchImpl: typeof fetch,
  auth: GitHubAppAuth,
  installationId: string,
  repositoryIds: string[],
): Promise<InstallationToken> {
  if (repositoryIds.length === 0) {
    throw new GitHubApiError('GITHUB_REPO_REQUIRED', 'At least one repository must be selected');
  }
  const apiUrl = (auth.apiUrl ?? DEFAULT_GITHUB_API_URL).replace(/\/+$/, '');
  const jwt = createAppJwt(auth.appId, auth.privateKeyPem);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `${apiUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: 'POST',
        headers: githubHeaders(jwt),
        body: JSON.stringify({
          repository_ids: repositoryIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)),
          permissions: {
            contents: 'read',
            metadata: 'read',
            issues: 'read',
            pull_requests: 'read',
          },
        }),
        signal: controller.signal,
      },
    );
    const json = await readJson<{ token?: string; expires_at?: string }>(response, 'Minting installation token');
    if (!json.token) {
      throw new GitHubApiError('GITHUB_TOKEN_MISSING', 'GitHub did not return an installation token');
    }
    return {
      token: json.token,
      expiresAt: json.expires_at ? new Date(json.expires_at) : new Date(Date.now() + 55 * 60 * 1000),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface GitHubTreeEntry {
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number | null;
}

export async function getRepositoryTree(
  fetchImpl: typeof fetch,
  apiUrl: string,
  token: string,
  repoFullName: string,
  ref: string,
  path: string,
): Promise<GitHubTreeEntry[]> {
  const base = apiUrl.replace(/\/+$/, '');
  const response = await fetchImpl(
    `${base}/repos/${repoFullName}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    { method: 'GET', headers: githubHeaders(token) },
  );
  const json = await readJson<{
    tree?: Array<{ path?: string; type?: string; size?: number }>;
    truncated?: boolean;
  }>(response, 'Reading repository tree');
  const prefix = path.replace(/^\/+|\/+$/g, '');
  const entries: GitHubTreeEntry[] = [];
  for (const item of json.tree ?? []) {
    if (!item.path) continue;
    if (prefix && item.path !== prefix && !item.path.startsWith(`${prefix}/`)) continue;
    const type = item.type === 'tree' ? 'dir' : item.type === 'commit' ? 'submodule' : item.type === 'symlink' ? 'symlink' : 'file';
    entries.push({ path: item.path, type, size: typeof item.size === 'number' ? item.size : null });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export async function getRepositoryFile(
  fetchImpl: typeof fetch,
  apiUrl: string,
  token: string,
  repoFullName: string,
  filePath: string,
  ref: string,
): Promise<{ content: string; size: number | null }> {
  const base = apiUrl.replace(/\/+$/, '');
  const cleanPath = filePath.replace(/^\/+/, '');
  const response = await fetchImpl(
    `${base}/repos/${repoFullName}/contents/${cleanPath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`,
    { method: 'GET', headers: githubHeaders(token) },
  );
  const json = await readJson<{ type?: string; content?: string; encoding?: string; size?: number }>(
    response,
    'Reading repository file',
  );
  if (json.type !== 'file' || typeof json.content !== 'string') {
    throw new GitHubApiError('GITHUB_NOT_A_FILE', `"${filePath}" is not a file in ${repoFullName}`);
  }
  if (json.encoding === 'base64') {
    return { content: Buffer.from(json.content.replace(/\n/g, ''), 'base64').toString('utf8'), size: json.size ?? null };
  }
  return { content: json.content, size: json.size ?? null };
}
