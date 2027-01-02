import { intEnv, requiredEnv } from '@orchestai/shared';
import { loadRootEnv } from '@orchestai/shared/env-file';

export interface GitHubConfig {
  appId: string;
  appSlug: string;
  clientId: string;
  clientSecret: string;
  privateKeyBase64: string;
  callbackUrl: string;
  setupUrl: string;
  apiUrl: string;
  oauthBaseUrl: string;
}

export interface ApiConfig {
  nodeEnv: string;
  host: string;
  port: number;
  webOrigins: string[];
  /** Address of the web app, used when another service sends people back. */
  webUrl: string;
  databaseUrl: string;
  authSecret: string;
  tokenTtlSeconds: number;
  rabbitmqUrl: string;
  /** 32-byte base64 key for AES-256-GCM encryption of connection secrets. */
  encryptionKey: string | null;
  allowLocalAiEndpoints: boolean;
  /** False: only people with an invitation can create an account. The first account is always allowed. */
  openSignUp: boolean;
  /** Addresses of the reverse proxy in front of the API. Needed for rate limits per client address. */
  trustProxy: string | false;
  github: GitHubConfig | null;
}

export function loadGitHubConfig(env: Record<string, string | undefined>): GitHubConfig | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
  const privateKeyBase64 = env.GITHUB_APP_PRIVATE_KEY_BASE64?.trim();
  if (!appId || !clientId || !clientSecret || !privateKeyBase64) return null;
  return {
    appId,
    appSlug: env.GITHUB_APP_SLUG?.trim() || '',
    clientId,
    clientSecret,
    privateKeyBase64,
    callbackUrl: env.GITHUB_CALLBACK_URL?.trim() || 'http://127.0.0.1:4000/github/callback',
    setupUrl: env.GITHUB_SETUP_URL?.trim() || 'http://127.0.0.1:3000/github/setup',
    apiUrl: env.GITHUB_API_URL?.trim() || 'https://api.github.com',
    oauthBaseUrl: env.GITHUB_OAUTH_BASE_URL?.trim() || 'https://github.com',
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  const secret = env.AUTH_SECRET ?? '';
  if (env.NODE_ENV === 'production' && (secret.length < 32 || secret.startsWith('replace-me'))) {
    throw new Error('AUTH_SECRET must be a random value of at least 32 characters in production');
  }
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    host: env.API_HOST?.trim() || '127.0.0.1',
    port: intEnv('API_PORT', 4000, env),
    webOrigins: (env.WEB_ORIGIN ?? 'http://localhost:3000,http://127.0.0.1:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    webUrl: (env.WEB_URL?.trim() || 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    databaseUrl: requiredEnv('DATABASE_URL', env),
    authSecret: requiredEnv('AUTH_SECRET', env),
    tokenTtlSeconds: intEnv('AUTH_TOKEN_TTL_SECONDS', 86400, env),
    rabbitmqUrl: env.RABBITMQ_URL?.trim() || 'amqp://orchestai:orchestai_dev_password@127.0.0.1:5672',
    encryptionKey: env.CONNECTION_ENCRYPTION_KEY?.trim() || null,
    allowLocalAiEndpoints: env.ALLOW_LOCAL_AI_ENDPOINTS === 'true',
    openSignUp: env.ALLOW_SIGN_UP?.trim() !== 'false',
    trustProxy: env.TRUST_PROXY?.trim() || false,
    github: loadGitHubConfig(env),
  };
}

export function loadConfigWithEnvFile(): ApiConfig {
  loadRootEnv();
  return loadConfig(process.env);
}
