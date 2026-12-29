export type ToolEnv = Record<string, string | undefined>;

export class ToolError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'ToolError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

export interface ToolExecutionContext {
  env: ToolEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ToolResult {
  /** Structured result persisted on the tool execution record. */
  output: unknown;
  /** Short human-readable summary used in logs and LLM follow-up messages. */
  summary: string;
}

export interface OrchestTool {
  name: string;
  description: string;
  /** JSON schema describing the accepted input. */
  inputSchema: Record<string, unknown>;
  permissions: string[];
  requiresApproval: boolean;
  enabled: boolean;
  /** Names of environment variables this tool needs (used for status reporting). */
  requiredEnv: string[];
  isConfigured(env: ToolEnv): boolean;
  execute(input: unknown, context: ToolExecutionContext): Promise<ToolResult>;
}
