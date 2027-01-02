import type { ProviderName } from '../status.js';

export type LlmRole = 'user' | 'assistant' | 'tool';

export interface LlmToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Opaque provider data that must be sent back with the call (Gemini thought signatures). */
  extra?: Record<string, unknown>;
}

export interface LlmMessage {
  role: LlmRole;
  content: string;
  /** Set for role "tool": the id of the tool call this message answers. */
  toolCallId?: string;
  /** Set for role "tool": the tool name. */
  name?: string;
  /** Set for role "assistant": tool calls requested by the model. */
  toolCalls?: LlmToolCall[];
}

export interface LlmToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools?: LlmToolSpec[];
  model: string;
  temperature?: number | null;
  maxTokens?: number;
  /** Why the call is made. Recorded with usage; the mock provider also uses it to pick a reply. */
  purpose?: 'agent' | 'plan' | 'summary' | 'workflow';
  /** Names the planner may assign. Only the mock provider reads this. */
  planAgents?: string[];
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Cost reported by the provider. Never calculated. */
  costUsd?: number;
  /** Cloudflare's own usage unit. */
  neurons?: number;
}

export interface LlmResponse {
  content: string;
  toolCalls: LlmToolCall[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'unknown';
  usage?: LlmUsage;
  provider: ProviderName;
  model: string;
}

export interface ProviderConfigSummary {
  name: ProviderName;
  label: string;
  configured: boolean;
  baseUrl: string | null;
  defaultModel: string | null;
  /** Names of missing environment variables (never values). */
  missing: string[];
  notes: string;
}

export interface CompleteOptions {
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: ProviderName;
  isConfigured(): boolean;
  complete(request: LlmRequest, options?: CompleteOptions): Promise<LlmResponse>;
  configSummary(): ProviderConfigSummary;
}

/** The longest answer of one model call. Models that think first spend a part of it on thinking. */
export const PROVIDER_OUTPUT_TOKEN_CAP = 8192;

export class ProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(code: string, message: string, options: { retryable?: boolean; status?: number; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}
