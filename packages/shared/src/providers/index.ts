import { PROVIDER_NAMES, type ProviderName } from '../status.js';
import { intEnv } from '../env.js';
import { createSafeFetch } from '../ssrf.js';
import { AnthropicProvider, DEFAULT_ANTHROPIC_BASE_URL } from './anthropic.js';
import { MockProvider } from './mock.js';
import { CLOUDFLARE_MODELS, cloudflareBaseUrl, DEFAULT_PROVIDER, PROVIDER_CATALOG, type ConnectableProvider } from '../catalog.js';
import { OpenAIProvider } from './openai.js';
import { ProviderError, type LlmProvider, type ProviderConfigSummary } from './types.js';

export * from './types.js';
export { AnthropicProvider, DEFAULT_ANTHROPIC_BASE_URL, PROVIDER_OUTPUT_TOKEN_CAP } from './anthropic.js';
export type { AnthropicProviderOptions } from './anthropic.js';
export { OpenAIProvider, DEFAULT_OPENAI_BASE_URL } from './openai.js';
export type { OpenAIProviderOptions } from './openai.js';
export { MockProvider, MOCK_MODEL } from './mock.js';

export const DEFAULT_LLM_TIMEOUT_MS = 120000;

export type ProviderEnv = Record<string, string | undefined>;

export interface CreateProviderOptions {
  env?: ProviderEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Per-user API key from the encrypted connection. Never read from env for runs. */
  apiKey?: string;
  /** Per-user base URL from the connection. */
  baseUrl?: string;
  defaultModel?: string;
  /** Allow loopback provider endpoints (ALLOW_LOCAL_AI_ENDPOINTS=true). */
  allowLocalEndpoints?: boolean;
}

/** A provider behind a saved connection can check its key and list its models. */
export type ConnectedProvider = LlmProvider & { testConnection(): Promise<{ ok: true; models: string[] }> };

/**
 * Builds a provider for a given agent profile configuration.
 * Real providers need a key from the user's connection; there is no env key
 * fallback and no mock fallback.
 */
export function createProvider(provider: ConnectableProvider, options?: CreateProviderOptions): ConnectedProvider;
export function createProvider(provider: ProviderName, options?: CreateProviderOptions): LlmProvider;
export function createProvider(provider: ProviderName, options: CreateProviderOptions = {}): LlmProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? createSafeFetch({ allowLocal: options.allowLocalEndpoints === true });
  const timeoutMs = options.timeoutMs ?? intEnv('LLM_TIMEOUT_MS', DEFAULT_LLM_TIMEOUT_MS, env);
  if (provider === 'anthropic') {
    return new AnthropicProvider({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl?.trim() || env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_ANTHROPIC_BASE_URL,
      defaultModel: options.defaultModel,
      timeoutMs,
      fetchImpl,
    });
  }
  if (provider !== 'mock') {
    const baseUrl = options.baseUrl?.trim() || PROVIDER_CATALOG[provider].baseUrl;
    if (!baseUrl) throw new ProviderError('PROVIDER_BASE_URL_MISSING', 'This connection needs a base URL.');
    return new OpenAIProvider({
      name: provider,
      apiKey: options.apiKey,
      baseUrl,
      defaultModel: options.defaultModel,
      timeoutMs,
      fetchImpl,
    });
  }
  return new MockProvider();
}

/** The provider the platform uses by default: LLM_PROVIDER, or Cloudflare. */
export function activeRuntimeProvider(env: ProviderEnv = process.env): ProviderName {
  return PROVIDER_NAMES.find((name) => name === env.LLM_PROVIDER?.trim()) ?? DEFAULT_PROVIDER;
}

/**
 * Cloudflare credentials from the environment, shared by everyone on this installation.
 * This is the only provider whose environment credentials are used for runs.
 */
export function cloudflareEnv(env: ProviderEnv = process.env) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
  const apiKey = env.CLOUDFLARE_API_TOKEN?.trim() ?? '';
  const missing = [
    ...(/^[0-9a-f]{32}$/i.test(accountId) ? [] : ['CLOUDFLARE_ACCOUNT_ID']),
    ...(apiKey ? [] : ['CLOUDFLARE_API_TOKEN']),
  ];
  return {
    model: env.CLOUDFLARE_MODEL?.trim() || CLOUDFLARE_MODELS[0],
    missing,
    credentials: missing.length === 0 ? { apiKey, baseUrl: cloudflareBaseUrl(accountId) } : null,
  };
}

/** Provider catalog shown in Settings/System status. Apart from Cloudflare, env keys are for display only. */
export function getProviderStatuses(env: ProviderEnv = process.env): ProviderConfigSummary[] {
  const cloudflare = cloudflareEnv(env);
  return [
    {
      name: 'cloudflare',
      label: PROVIDER_CATALOG.cloudflare.label,
      configured: cloudflare.credentials !== null,
      baseUrl: cloudflare.credentials?.baseUrl ?? null,
      defaultModel: cloudflare.model,
      missing: cloudflare.missing,
      notes: 'Shared by everyone on this installation. A person can also connect their own account in Settings.',
    },
    createProvider('mock', { env }).configSummary(),
    createProvider('anthropic', { env, apiKey: env.ANTHROPIC_API_KEY }).configSummary(),
    createProvider('openai', { env, apiKey: env.OPENAI_API_KEY }).configSummary(),
  ];
}
