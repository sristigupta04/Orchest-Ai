import type {
  AgentProfileDto,
  ApprovalDto,
  DashboardStatsDto,
  ExecutionLogDto,
  MemoryScope,
  ProjectDto,
  RunStatus,
  RunSummaryDto,
  ServiceStatusDto,
  SystemServicesDto,
  ToolExecutionDto,
  ToolInfoDto,
  UserDto,
  WorkerHeartbeatDto,
  ConnectableProvider,
  WorkspacePermission,
  WorkspaceRoleName,
} from '@orchestai/shared/client';

export type {
  AgentProfileDto,
  ApprovalDto,
  DashboardStatsDto,
  ExecutionLogDto,
  ProjectDto,
  RunStatus,
  RunSummaryDto,
  ServiceStatusDto,
  SystemServicesDto,
  ToolExecutionDto,
  ToolInfoDto,
  UserDto,
  WorkerHeartbeatDto,
};

export interface WorkspaceDto {
  id: string;
  name: string;
  kind: 'personal' | 'team';
  role: WorkspaceRoleName;
  permissions: WorkspacePermission[];
}

export interface UsageSums {
  inputTokens: number | null;
  outputTokens: number | null;
  reportedCostUsd: number | null;
  estimatedCostUsd: number | null;
}

export type ModelUsageDto = UsageSums & { provider: string; model: string; calls: number };

export interface PlanStepDto {
  id: string;
  key: string;
  title: string;
  instructions: string;
  expectedOutput: string;
  dependsOn: string[];
  agentName: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  error: string | null;
  childRun: {
    id: string;
    status: RunStatus;
    startedAt: string | null;
    finishedAt: string | null;
    output: { content?: string } | null;
  } | null;
}

export interface AiConnectionDto {
  id: string;
  provider: ConnectableProvider;
  label: string;
  baseUrl: string | null;
  apiKeyLast4: string;
  status: string;
  models: string[];
  lastTestedAt: string | null;
}

export interface AiConnectionsResponse {
  connections: AiConnectionDto[];
  /** Cloudflare account set on the server and shared by everyone. */
  shared: { provider: 'cloudflare'; configured: boolean; missing: string[]; model: string };
}

export interface TaskDto {
  id: string;
  projectId: string;
  agentId: string;
  title: string;
  description: string;
  input: Record<string, unknown>;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  projectName?: string;
  agentName?: string;
  latestRun?: RunSummaryDto | null;
  runs?: RunSummaryDto[];
}

export type ToolExecutionWithApproval = ToolExecutionDto & {
  approval?: ApprovalDto | null;
};

export interface RunDetail extends RunSummaryDto {
  files?: Array<{ id: string; name: string; mimeType: string; size: number }>;
  input: unknown;
  output: {
    content?: string;
    provider?: string;
    model?: string;
    partial?: boolean;
    usage?: { inputTokens?: number; outputTokens?: number } | null;
    toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  } | null;
  plan?: unknown;
  parentRun: { id: string; task: { title: string } } | null;
  planStep: { title: string } | null;
  teamPlan: { objective: string; steps: PlanStepDto[] } | null;
  modelUsage: ModelUsageDto[];
  agent?: { id: string; name: string; provider: string; model: string };
  task?: { id: string; title: string };
  logs: ExecutionLogDto[];
  toolExecutions: ToolExecutionWithApproval[];
  approvals: ApprovalDto[];
}

export interface AuthResponse {
  token: string;
  user: UserDto;
}

export interface McpToolDto {
  id: string;
  name: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  version: string;
  claimsReadOnly: boolean;
  readOnly: boolean;
  available: boolean;
}

export interface McpServerDto {
  id: string;
  userId: string | null;
  name: string;
  slug: string;
  transport: 'http' | 'local';
  url: string | null;
  localKey: string | null;
  auth: 'none' | 'header' | 'oauth';
  hasSecret: boolean;
  enabled: boolean;
  authenticatedAt: string | null;
  connectedAt: string | null;
  testedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  serverVersion: string;
  resources: Array<{ uri: string; name: string; description: string }>;
  tools: McpToolDto[];
}

export interface PluginDto {
  id: string;
  name: string;
  version: string;
  description: string;
  category: string;
  website: string;
  setup: string[];
  fields: Array<{ key: string; label: string; hint: string | null; secret: boolean }>;
  signIn: boolean;
  redirectUrl: string | null;
  missingConfig: string[];
  tools: Array<{ name: string; access: 'read' | 'write'; description: string; permissions: string[] }>;
  installation: {
    version: string;
    enabled: boolean;
    account: string | null;
    lastCheckedAt: string | null;
    lastError: string | null;
    needsUpdate: boolean;
  } | null;
  history: Array<{ id: string; runId: string; toolName: string; status: string; errorCode: string | null; createdAt: string }>;
}

export interface MemoryDto {
  id: string;
  scope: MemoryScope;
  content: string;
  status: 'active' | 'proposed';
  project: { name: string } | null;
  agent: { name: string } | null;
  sourceRunId: string | null;
  createdByEmail: string;
  expiresAt: string | null;
  updatedAt: string;
}

export interface DocumentDto {
  id: string;
  name: string;
  url: string | null;
  size: number;
  tags: string[];
  projectId: string | null;
  project: { name: string } | null;
  status: 'indexing' | 'ready';
  note: string | null;
  chunkCount: number;
  createdByEmail: string;
  createdAt: string;
}
