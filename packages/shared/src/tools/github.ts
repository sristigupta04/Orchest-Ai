import { z } from 'zod';
import { ToolError, type OrchestTool, type ToolExecutionContext, type ToolResult } from './types.js';

export const GITHUB_LIST_FILES_TOOL_NAME = 'github_list_files';
export const GITHUB_READ_FILE_TOOL_NAME = 'github_read_file';

export const githubListFilesInputSchema = z.object({
  path: z.string().trim().max(500).optional(),
  ref: z.string().trim().min(1).max(200).optional(),
});

export const githubReadFileInputSchema = z.object({
  path: z.string().trim().min(1, 'path is required').max(500),
  ref: z.string().trim().min(1).max(200).optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

const githubListFilesOutputSchema = z.object({
  repo: z.string(),
  ref: z.string(),
  entries: z.array(
    z.object({
      path: z.string(),
      type: z.enum(['file', 'dir', 'symlink', 'submodule']),
      size: z.number().nullable(),
    }),
  ),
});

const githubReadFileOutputSchema = z.object({
  repo: z.string(),
  ref: z.string(),
  path: z.string(),
  totalLines: z.number(),
  startLine: z.number(),
  endLine: z.number(),
  content: z.string(),
});

function requireGitHub(context: ToolExecutionContext) {
  if (!context.github) {
    throw new ToolError(
      'TOOL_NOT_CONFIGURED',
      'GitHub is not connected for this run. Connect GitHub and select a repository in Settings.',
    );
  }
  return context.github;
}

export const githubListFilesTool: OrchestTool = {
  name: GITHUB_LIST_FILES_TOOL_NAME,
  version: '1',
  owner: 'OrchestAI',
  access: 'read',
  timeoutMs: 60000,
  maxPerHour: 300,
  inputValidator: githubListFilesInputSchema,
  outputValidator: githubListFilesOutputSchema,
  description:
    'List files and directories in the selected GitHub repository at a git ref (branch, tag or commit SHA). Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Optional directory or file path prefix to filter by.' },
      ref: { type: 'string', description: 'Optional branch, tag or commit SHA. Defaults to the pinned commit.' },
    },
    additionalProperties: false,
  },
  permissions: ['github:read'],
  requiresApproval: false,
  enabled: true,
  requiredEnv: ['GITHUB_APP_ID', 'GITHUB_APP_CLIENT_ID'],
  isConfigured: (env) => Boolean(env.GITHUB_APP_ID?.trim() && env.GITHUB_APP_CLIENT_ID?.trim()),

  async execute(input: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const github = requireGitHub(context);
    const parsed = githubListFilesInputSchema.safeParse(input ?? {});
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
      throw new ToolError('TOOL_INVALID_INPUT', `Invalid input for github_list_files: ${details}`);
    }
    const result = await github.listFiles(parsed.data);
    const lines = result.entries.slice(0, 300).map((entry) => `${entry.type === 'dir' ? 'dir ' : 'file'} ${entry.path}`);
    return {
      output: result,
      summary: `Listed ${result.entries.length} entries in ${result.repo} at ${result.ref}${parsed.data.path ? ` under ${parsed.data.path}` : ''}.`,
      ...(lines.length > 0 ? {} : {}),
    };
  },
};

export const githubReadFileTool: OrchestTool = {
  name: GITHUB_READ_FILE_TOOL_NAME,
  version: '1',
  owner: 'OrchestAI',
  access: 'read',
  timeoutMs: 60000,
  maxPerHour: 300,
  inputValidator: githubReadFileInputSchema,
  outputValidator: githubReadFileOutputSchema,
  description:
    'Read a text file from the selected GitHub repository at a git ref and return numbered lines. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Repository-relative file path.', minLength: 1 },
      ref: { type: 'string', description: 'Optional branch, tag or commit SHA. Defaults to the pinned commit.' },
      startLine: { type: 'integer', description: 'First line to return (1-based).', minimum: 1 },
      endLine: { type: 'integer', description: 'Last line to return (inclusive).', minimum: 1 },
    },
    required: ['path'],
    additionalProperties: false,
  },
  permissions: ['github:read'],
  requiresApproval: false,
  enabled: true,
  requiredEnv: ['GITHUB_APP_ID', 'GITHUB_APP_CLIENT_ID'],
  isConfigured: (env) => Boolean(env.GITHUB_APP_ID?.trim() && env.GITHUB_APP_CLIENT_ID?.trim()),

  async execute(input: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const github = requireGitHub(context);
    const parsed = githubReadFileInputSchema.safeParse(input ?? {});
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
      throw new ToolError('TOOL_INVALID_INPUT', `Invalid input for github_read_file: ${details}`);
    }
    if (parsed.data.startLine && parsed.data.endLine && parsed.data.endLine < parsed.data.startLine) {
      throw new ToolError('TOOL_INVALID_INPUT', 'endLine must be greater than or equal to startLine');
    }
    const result = await github.readFile(parsed.data);
    return {
      output: result,
      summary: `Read ${result.path} (lines ${result.startLine}-${result.endLine} of ${result.totalLines}) from ${result.repo} at ${result.ref}.`,
    };
  },
};
