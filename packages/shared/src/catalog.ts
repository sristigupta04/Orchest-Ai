import type { ProviderName } from './status.js';

/** Providers that need a saved connection. Safe to use in the browser. */
export type ConnectableProvider = Exclude<ProviderName, 'mock'>;

export const PROVIDER_CATALOG: Record<ConnectableProvider, { label: string; baseUrl: string | null; help: string }> = {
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
    label: 'Custom (OpenAI-compatible)',
    baseUrl: null,
    help: 'Any service with an OpenAI-compatible chat endpoint. Enter its base URL. Not every service supports tools.',
  },
};

export const CONNECTABLE_PROVIDERS = Object.keys(PROVIDER_CATALOG) as ConnectableProvider[];
