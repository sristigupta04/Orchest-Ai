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
import { ProviderError } from './types.js';

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const PROVIDER_OUTPUT_TOKEN_CAP = 4096;

export interface AnthropicProviderOptions {
  apiKey?: string;
  /** Base URL of an Anthropic-compatible Messages API gateway. */
  baseUrl?: string;
  /** Optional default model from the environment. */
  defaultModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowLocalEndpoints?: boolean;
}

interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

interface AnthropicResponseBody {
  model?: string;
  stop_reason?: string;
  content?: AnthropicContentBlock[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

function toAnthropicMessages(messages: LlmMessage[]): AnthropicMessage[] {
  const output: AnthropicMessage[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') {
      const blocks: AnthropicContentBlock[] = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
      }
      if (blocks.length > 0) output.push({ role: 'assistant', content: blocks });
      continue;
    }
    if (message.role === 'tool') {
      const block: AnthropicContentBlock = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: message.content,
      };
      const last = output[output.length - 1];
      if (last && last.role === 'user' && last.content.every((item) => item.type === 'tool_result')) {
        last.content.push(block);
      } else {
        output.push({ role: 'user', content: [block] });
      }
      continue;
    }
    output.push({ role: 'user', content: [{ type: 'text', text: message.content }] });
  }
  return output;
}

/**
 * Adapter for the Anthropic Messages API and compatible gateways.
 * The API key comes from the user's encrypted provider connection. All HTTP
 * requests use the SSRF-safe fetch helper.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic' as const;
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly defaultModel?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AnthropicProviderOptions) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.baseUrl = (options.baseUrl?.trim() || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
    this.defaultModel = options.defaultModel?.trim() || undefined;
    this.timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 30000;
    this.fetchImpl = options.fetchImpl ?? createSafeFetch({ allowLocal: options.allowLocalEndpoints === true });
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  configSummary(): ProviderConfigSummary {
    return {
      name: 'anthropic',
      label: 'Anthropic-compatible Messages API',
      configured: this.isConfigured(),
      baseUrl: this.baseUrl,
      defaultModel: this.defaultModel ?? null,
      missing: this.apiKey ? [] : ['API key connection'],
      notes: this.isConfigured()
        ? 'Uses the API key saved in your AI connection.'
        : 'Add an AI provider connection in Settings with an API key.',
    };
  }

  private mapRequestError(error: unknown): ProviderError {
    if (error instanceof ProviderError) return error;
    if (error instanceof SsrfError) {
      return new ProviderError('SSRF_BLOCKED', 'The provider base URL is blocked by the SSRF policy.', {
        retryable: false,
        cause: error,
      });
    }
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      return new ProviderError('PROVIDER_TIMEOUT', `Provider request timed out after ${this.timeoutMs} ms`, {
        retryable: true,
        cause: error,
      });
    }
    return new ProviderError(
      'PROVIDER_NETWORK_ERROR',
      `Provider request failed: ${error instanceof Error ? error.message : String(error)}`,
      { retryable: true, cause: error },
    );
  }

  async complete(request: LlmRequest, options?: CompleteOptions): Promise<LlmResponse> {
    if (!this.apiKey) {
      throw new ProviderError(
        'PROVIDER_NOT_CONFIGURED',
        'The anthropic provider is not configured for this user. Add a connection in Settings.',
        { retryable: false },
      );
    }
    const model = request.model?.trim() || this.defaultModel;
    if (!model) {
      throw new ProviderError('PROVIDER_MODEL_MISSING', 'No model configured for the anthropic provider.', {
        retryable: false,
      });
    }

    const body: Record<string, unknown> = {
      model,
      max_tokens: request.maxTokens ?? PROVIDER_OUTPUT_TOKEN_CAP,
      system: request.system,
      messages: toAnthropicMessages(request.messages),
    };
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
    }
    if (typeof request.temperature === 'number') {
      body.temperature = request.temperature;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        throw this.mapRequestError(error);
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new ProviderError(
          'PROVIDER_HTTP_ERROR',
          `Provider returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
          { retryable: response.status >= 500 || response.status === 429, status: response.status },
        );
      }

      const json = (await response.json()) as AnthropicResponseBody;
      const blocks = Array.isArray(json.content) ? json.content : [];
      const content = blocks
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text as string)
        .join('\n');
      const toolCalls: LlmToolCall[] = blocks
        .filter((block) => block.type === 'tool_use' && typeof block.name === 'string')
        .map((block) => ({
          id: String(block.id ?? ''),
          name: String(block.name),
          input: (block.input ?? {}) as Record<string, unknown>,
        }));
      const stopReason: LlmResponse['stopReason'] =
        json.stop_reason === 'tool_use'
          ? 'tool_use'
          : json.stop_reason === 'max_tokens'
            ? 'max_tokens'
            : json.stop_reason === 'end_turn'
              ? 'end_turn'
              : 'unknown';

      return {
        content,
        toolCalls,
        stopReason,
        usage: {
          inputTokens: json.usage?.input_tokens,
          outputTokens: json.usage?.output_tokens,
        },
        provider: 'anthropic',
        model: json.model ?? model,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<{ ok: true; models: string[] }> {
    if (!this.apiKey) {
      throw new ProviderError('PROVIDER_NOT_CONFIGURED', 'The anthropic provider connection has no API key.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/v1/models`, {
          method: 'GET',
          headers: {
            'x-api-key': this.apiKey,
            'anthropic-version': '2023-06-01',
            accept: 'application/json',
          },
          signal: controller.signal,
        });
      } catch (error) {
        throw this.mapRequestError(error);
      }
      if (!response.ok) {
        throw new ProviderError('PROVIDER_HTTP_ERROR', `Provider returned HTTP ${response.status}`, {
          retryable: response.status >= 500 || response.status === 429,
          status: response.status,
        });
      }
      const json = (await response.json()) as { data?: Array<{ id?: string }> };
      return { ok: true, models: (json.data ?? []).map((item) => String(item.id ?? '')).filter(Boolean).slice(0, 50) };
    } finally {
      clearTimeout(timer);
    }
  }
}
