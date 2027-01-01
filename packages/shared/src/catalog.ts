import type { ProviderName } from './status.js';

/** Providers that need a saved connection. Safe to use in the browser. */
export type ConnectableProvider = Exclude<ProviderName, 'mock'>;

/** Used for new agents, and for automatic agents in a workspace without routes. */
export const DEFAULT_PROVIDER = 'cloudflare' satisfies ConnectableProvider;

/**
 * Cloudflare models that support tools and do not need a paid plan, according to
 * Cloudflare's model and pricing pages (checked January 2027). The first is the default.
 */
export const CLOUDFLARE_MODELS = [
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/zai-org/glm-4.7-flash',
  '@cf/openai/gpt-oss-120b',
  '@cf/openai/gpt-oss-20b',
  '@cf/ibm-granite/granite-4.0-h-micro',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
];

/** Free Workers AI allowance per account and day. It resets at 00:00 UTC. */
export const CLOUDFLARE_FREE_NEURONS = 10_000;

export function cloudflareBaseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}

export const PROVIDER_CATALOG: Record<ConnectableProvider, { label: string; baseUrl: string | null; help: string }> = {
  cloudflare: {
    label: 'Cloudflare Workers AI',
    baseUrl: null,
    help: 'Has a free daily allowance. Needs your Cloudflare account ID and a Workers AI API token.',
  },
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    help: 'Needs an API key from the Anthropic Console. A Claude Pro or Max subscription is not an API key.',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    help: 'Needs an API key from the OpenAI platform. A ChatGPT subscription is not an API key.',
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    help: "Uses Google's OpenAI-compatible endpoint with a Gemini API key.",
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    help: 'One key for many models.',
  },
  custom: {
    label: 'Custom service',
    baseUrl: null,
    help: 'Any service with an OpenAI-compatible chat endpoint. Enter its base URL. Not every service supports tools.',
  },
};

export const CONNECTABLE_PROVIDERS = Object.keys(PROVIDER_CATALOG) as ConnectableProvider[];
