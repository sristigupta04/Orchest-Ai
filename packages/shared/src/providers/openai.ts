import type { ProviderName } from '../status.js';
import { createSafeFetch, SsrfError } from '../ssrf.js';
import type {
  CompleteOptions,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
  ProviderConfigSummary,
} from './types.js';
import { PROVIDER_OUTPUT_TOKEN_CAP, ProviderError } from './types.js';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAIProviderOptions {
  /** Name recorded for this OpenAI-compatible service. */
  name?: Exclude<ProviderName, 'mock' | 'anthropic'>;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowLocalEndpoints?: boolean;
}

/** Cloudflare reports its own error codes inside the HTTP error body. */
function cloudflareError(text: string): ProviderError | null {
  const code = /"(?:internal_?)?code"\s*:\s*"?(\d+)/i.exec(text)?.[1];
  if (code === '3036' || /daily free allocation/i.test(text)) {
    return new ProviderError(
      'PROVIDER_QUOTA_EXHAUSTED',
      'The free Cloudflare Workers AI allowance for today is used up. It resets at 00:00 UTC.',
    );
  }
  if (code === '5035') {
    return new ProviderError('PROVIDER_PAID_MODEL', 'This Cloudflare model needs a paid plan. Choose another model.');
  }
  return null;
}

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown }>;
  tool_call_id?: string;
}

interface OpenAIResponseBody {
  model?: string;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string | Record<string, unknown> };
        extra_content?: Record<string, unknown>;
      }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; neurons?: number };
}

function toOpenAIMessages(system: string, messages: LlmMessage[], keepExtra: boolean): OpenAIMessage[] {
  const output: OpenAIMessage[] = [];
  if (system) output.push({ role: 'system', content: system });
  for (const message of messages) {
    if (message.role === 'assistant') {
      output.push({
        role: 'assistant',
        content: message.content || null,
        ...(message.toolCalls && message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
                ...(keepExtra && call.extra ? { extra_content: call.extra } : {}),
              })),
            }
          : {}),
      });
      continue;
    }
    if (message.role === 'tool') {
      output.push({ role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content });
      continue;
    }
    output.push({ role: 'user', content: message.content });
  }
  return output;
}

/** Adapter for OpenAI-compatible Chat Completions APIs. Key is per connection, never from env. */
export class OpenAIProvider implements LlmProvider {
  readonly name: Exclude<ProviderName, 'mock' | 'anthropic'>;
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly defaultModel?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAIProviderOptions) {
    this.name = options.name ?? 'openai';
    this.apiKey = options.apiKey?.trim() || undefined;
    this.baseUrl = (options.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.defaultModel?.trim() || undefined;
    this.timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30000;
    this.fetchImpl = options.fetchImpl ?? createSafeFetch({ allowLocal: options.allowLocalEndpoints === true });
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  configSummary(): ProviderConfigSummary {
    return {
      name: this.name,
      label: 'OpenAI-compatible Chat Completions API',
      configured: this.isConfigured(),
      baseUrl: this.baseUrl,
      defaultModel: this.defaultModel ?? null,
      missing: this.apiKey ? [] : ['API key connection'],
      notes: this.isConfigured()
        ? 'Uses the API key saved in your AI connection.'
        : 'Add an AI provider connection in Settings with an API key.',
    };
  }

  async complete(request: LlmRequest, options?: CompleteOptions): Promise<LlmResponse> {
    if (!this.apiKey) {
      throw new ProviderError('PROVIDER_NOT_CONFIGURED', `The ${this.name} provider connection has no API key.`, {
        retryable: false,
      });
    }
    const model = request.model?.trim() || this.defaultModel;
    if (!model) {
      throw new ProviderError('PROVIDER_MODEL_MISSING', `No model configured for the ${this.name} provider.`, {
        retryable: false,
      });
    }
    const body: Record<string, unknown> = {
      model,
      messages: toOpenAIMessages(request.system, request.messages, this.name === 'gemini'),
    };
    // OpenAI's newer models reject max_tokens; most compatible services only know max_tokens.
    body[this.baseUrl === DEFAULT_OPENAI_BASE_URL ? 'max_completion_tokens' : 'max_tokens'] = request.maxTokens ?? PROVIDER_OUTPUT_TOKEN_CAP;
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
      }));
    }
    if (typeof request.temperature === 'number') body.temperature = request.temperature;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (error instanceof SsrfError) {
          throw new ProviderError('SSRF_BLOCKED', 'The provider base URL is blocked by the SSRF policy.', {
            retryable: false,
            cause: error,
          });
        }
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          throw new ProviderError('PROVIDER_TIMEOUT', `Provider request timed out after ${this.timeoutMs} ms`, {
            retryable: true,
            cause: error,
          });
        }
        throw new ProviderError(
          'PROVIDER_NETWORK_ERROR',
          `Provider request failed: ${error instanceof Error ? error.message : String(error)}`,
          { retryable: true, cause: error },
        );
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const known = this.name === 'cloudflare' ? cloudflareError(text) : null;
        if (known) throw known;
        throw new ProviderError(
          'PROVIDER_HTTP_ERROR',
          `Provider returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
          { retryable: response.status >= 500 || response.status === 429, status: response.status },
        );
      }
      const json = (await response.json()) as OpenAIResponseBody;
      const choice = json.choices?.[0];
      const message = choice?.message ?? {};
      const toolCalls: LlmToolCall[] = (message.tool_calls ?? [])
        .filter((call) => typeof call.function?.name === 'string')
        .map((call, index) => {
          let input: Record<string, unknown> = {};
          try {
            const raw = call.function?.arguments || '{}';
            // Some open models behind compatible services return an object instead of JSON text.
            const parsed = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
          } catch {
            input = {};
          }
          return { id: call.id || `call_${index}`, name: String(call.function?.name), input, ...(call.extra_content ? { extra: call.extra_content } : {}) };
        });
      const stopReason: LlmResponse['stopReason'] =
        choice?.finish_reason === 'tool_calls'
          ? 'tool_use'
          : choice?.finish_reason === 'length'
            ? 'max_tokens'
            : choice?.finish_reason === 'stop'
              ? 'end_turn'
              : toolCalls.length > 0
                ? 'tool_use'
                : 'unknown';
      return {
        content: typeof message.content === 'string' ? message.content : '',
        toolCalls,
        stopReason,
        usage: {
          inputTokens: json.usage?.prompt_tokens,
          outputTokens: json.usage?.completion_tokens,
          ...(typeof json.usage?.cost === 'number' ? { costUsd: json.usage.cost } : {}),
          ...(typeof json.usage?.neurons === 'number' ? { neurons: json.usage.neurons } : {}),
        },
        provider: this.name,
        model: json.model ?? model,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Cloudflare has no /models in its compatible API; its own search endpoint lists them. */
  private modelsUrl(): string {
    return this.name === 'cloudflare'
      ? `${this.baseUrl.replace(/\/v1$/, '')}/models/search?task=Text%20Generation&per_page=50`
      : `${this.baseUrl}/models`;
  }

  async testConnection(): Promise<{ ok: true; models: string[] }> {
    if (!this.apiKey) {
      throw new ProviderError('PROVIDER_NOT_CONFIGURED', `The ${this.name} provider connection has no API key.`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.modelsUrl(), {
          method: 'GET',
          headers: { authorization: `Bearer ${this.apiKey}`, accept: 'application/json' },
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof SsrfError) {
          throw new ProviderError('SSRF_BLOCKED', 'The provider base URL is blocked by the SSRF policy.');
        }
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          throw new ProviderError('PROVIDER_TIMEOUT', `Provider request timed out after ${this.timeoutMs} ms`, {
            retryable: true,
          });
        }
        throw new ProviderError('PROVIDER_NETWORK_ERROR', 'Provider request failed', { retryable: true, cause: error });
      }
      if (!response.ok) {
        throw new ProviderError(
          'PROVIDER_HTTP_ERROR',
          `Provider returned HTTP ${response.status}`,
          { retryable: response.status >= 500 || response.status === 429, status: response.status },
        );
      }
      const json = (await response.json()) as { data?: Array<{ id?: string }>; result?: Array<{ name?: string; properties?: Array<{ property_id?: string; value?: unknown }> }> };
      // Cloudflare's text category also holds classifiers. Agents need models that can use tools.
      const canUseTools = json.result?.filter((item) =>
        item.properties?.some((property) => property.property_id === 'function_calling' && String(property.value) === 'true'),
      );
      const names = canUseTools?.map((item) => item.name) ?? json.data?.map((item) => item.id) ?? [];
      return { ok: true, models: names.map((name) => String(name ?? '')).filter(Boolean).slice(0, 50) };
    } finally {
      clearTimeout(timer);
    }
  }
}
