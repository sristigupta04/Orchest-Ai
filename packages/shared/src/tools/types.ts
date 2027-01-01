import type { ZodTypeAny } from 'zod';
import type { WebAccess } from './web-access.js';
import type { WorkspaceData } from './workspace-data.js';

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
  web?: WebAccess;
  workspace?: WorkspaceData;
  /** Keeps a file with the run and returns its id. */
  saveFile?: (file: { name: string; mimeType: string; data: Buffer }) => Promise<string>;
}

export interface ToolResult {
  /** Structured result persisted on the tool execution record. */
  output: unknown;
  /** Short human-readable summary used in logs and LLM follow-up messages. */
  summary: string;
}

/** "write" tools change something outside OrchestAI. They always need approval and are never repeated automatically. */
export type ToolAccess = 'read' | 'write';

export interface OrchestTool {
  name: string;
  /** Change it when the tool starts doing something else. Older approvals are then no longer valid. */
  version: string;
  /** Who maintains the tool. */
  owner: string;
  access: ToolAccess;
  /** The gateway stops waiting after this time. */
  timeoutMs: number;
  /** Default number of calls per workspace and hour. */
  maxPerHour: number;
  description: string;
  /** JSON schema describing the accepted input. */
  inputSchema: Record<string, unknown>;
  /** Checks the input before anyone is asked for approval. */
  inputValidator: ZodTypeAny;
  /** Checks the result before an agent sees it. */
  outputValidator: ZodTypeAny;
  permissions: string[];
  requiresApproval: boolean;
  enabled: boolean;
  /** Names of environment variables this tool needs (used for status reporting). */
  requiredEnv: string[];
  isConfigured(env: ToolEnv): boolean;
  /** Extra rules for the checked input. Runs before anyone is asked, and again right before the call. */
  authorize?(input: unknown, web: WebAccess): void;
  execute(input: unknown, context: ToolExecutionContext): Promise<ToolResult>;
}
