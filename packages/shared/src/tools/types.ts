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

export interface GitHubListFilesRequest {
  path?: string;
  ref?: string;
}

export interface GitHubListFilesResult {
  repo: string;
  ref: string;
  entries: Array<{ path: string; type: 'file' | 'dir' | 'symlink' | 'submodule'; size: number | null }>;
}

export interface GitHubReadFileRequest {
  path: string;
  ref?: string;
  startLine?: number;
  endLine?: number;
}

export interface GitHubReadFileResult {
  repo: string;
  ref: string;
  path: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  content: string;
}

/** Read-only GitHub access provided by the worker for one run. */
export interface GitHubToolAccess {
  listFiles(input: GitHubListFilesRequest): Promise<GitHubListFilesResult>;
  readFile(input: GitHubReadFileRequest): Promise<GitHubReadFileResult>;
}

export interface ToolExecutionContext {
  env: ToolEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  github?: GitHubToolAccess;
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
