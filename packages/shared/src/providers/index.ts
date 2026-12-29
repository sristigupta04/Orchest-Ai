import type { ProviderName } from '../status.js';
import { intEnv } from '../env.js';
import { AnthropicProvider } from './anthropic.js';
import { MockProvider } from './mock.js';
import type { LlmProvider, ProviderConfigSummary } from './types.js';

export * from './types.js';
export { AnthropicProvider } from './anthropic.js';
export type { AnthropicProviderOptions } from './anthropic.js';
export { MockProvider, MOCK_MODEL } from './mock.js';

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const DEFAULT_LLM_TIMEOUT_MS = 30000;

export type ProviderEnv = Record<string, string | undefined>;

/**
 * Builds a provider for a given agent profile configuration.
 * Real providers only become active when the agent explicitly selects them
 * and the matching credentials are configured in the environment.
 */
export function createProvider(
  provider: ProviderName,
  options: { env?: ProviderEnv; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): LlmProvider {
  const env = options.env ?? process.env;
  if (provider === 'anthropic') {
    return new AnthropicProvider({
      apiKey: env.ANTHROPIC_API_KEY,
      baseUrl: env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_ANTHROPIC_BASE_URL,
      defaultModel: env.ANTHROPIC_MODEL?.trim() || undefined,
      timeoutMs: options.timeoutMs ?? intEnv('LLM_TIMEOUT_MS', DEFAULT_LLM_TIMEOUT_MS, env),
      fetchImpl: options.fetchImpl,
    });
  }
  return new MockProvider();
}

/** The provider the platform suggests as the runtime default. Mock unless set explicitly. */
export function activeRuntimeProvider(env: ProviderEnv = process.env): ProviderName {
  return env.LLM_PROVIDER === 'anthropic' ? 'anthropic' : 'mock';
}

export function getProviderStatuses(env: ProviderEnv = process.env): ProviderConfigSummary[] {
  return [createProvider('mock', { env }).configSummary(), createProvider('anthropic', { env }).configSummary()];
}
