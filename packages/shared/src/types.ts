import type {
  ApprovalStatus,
  LogLevel,
  ProviderName,
  RunStatus,
  ToolExecutionStatus,
} from './status.js';
import type { ProviderConfigSummary } from './providers/types.js';
import type { ToolAccess } from './tools/types.js';

/** API contract types exchanged between the API, worker and web app. */

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: UserDto;
}

export interface ProjectConfig {
  defaultAgentId?: string | null;
  maxAttempts?: number;
}

export interface ProjectDto {
  id: string;
  name: string;
  description: string;
  config: ProjectConfig;
  createdAt: string;
  updatedAt: string;
  taskCount?: number;
  runCount?: number;
}

export interface AgentProfileDto {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  /** Null for built-in agents, which only the platform admin can change. */
  workspaceId: string | null;
  provider: ProviderName | 'auto';
  model: string;
  fallbacks: Array<{ provider: ProviderName; model: string }>;
  temperature: number | null;
  tools: string[];
  skills: Array<{ skillId: string; name: string; version: number | null; enabled: boolean }>;
  /** Gets saved notes with each task. */
  useMemory: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ToolInfoDto {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permissions: string[];
  requiresApproval: boolean;
  enabled: boolean;
  configured: boolean;
  missingConfig: string[];
  version: string;
  owner: string;
  access: ToolAccess;
  /** Null for built-in tools. Personal tools work only in runs started by their owner. */
  source: { kind: 'plugin' | 'mcp'; name: string; personal: boolean } | null;
  timeoutMs: number;
  /** Calls allowed per hour in this workspace, and calls started in the last hour. */
  maxPerHour: number;
  usedLastHour: number;
  /** Rules for every workspace, set by the platform admin. */
  platform: { enabled: boolean; requiresApproval: boolean; maxPerHour: number };
  /** Extra restrictions of this workspace. */
  policy: { blocked: boolean; requireApproval: boolean; maxPerHour: number | null };
}

export interface RunSummaryDto {
  id: string;
  taskId: string;
  projectId: string;
  projectName?: string;
  agentId: string;
  agentName?: string;
  taskTitle?: string;
  kind: 'agent' | 'team' | 'workflow' | 'llm' | 'tool' | 'approval';
  parentRunId: string | null;
  status: RunStatus;
  attempt: number;
  maxAttempts: number;
  error: string | null;
  cancelRequested: boolean;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ExecutionLogDto {
  id: string;
  runId: string;
  level: LogLevel;
  message: string;
  data: unknown;
  createdAt: string;
}

export interface ToolExecutionDto {
  id: string;
  runId: string;
  toolName: string;
  input: unknown;
  output: unknown;
  status: ToolExecutionStatus;
  error: string | null;
  errorCode: string | null;
  toolVersion: string | null;
  approvalId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ApprovalDto {
  id: string;
  runId: string;
  toolExecutionId: string | null;
  toolName: string;
  toolInput: unknown;
  reason: string;
  status: ApprovalStatus;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  run?: RunSummaryDto;
}

export interface RunDetailDto extends RunSummaryDto {
  input: unknown;
  output: unknown;
  logs: ExecutionLogDto[];
  toolExecutions: ToolExecutionDto[];
  approvals: ApprovalDto[];
}

export interface DashboardStatsDto {
  projects: number;
  agents: number;
  totalRuns: number;
  runningTasks: number;
  completedTasks: number;
  failedTasks: number;
  awaitingApprovalRuns: number;
  pendingApprovals: number;
  recentRuns: RunSummaryDto[];
  recentActivity: Array<{
    id: string;
    runId: string;
    level: LogLevel;
    message: string;
    createdAt: string;
  }>;
  /** The last 14 days in UTC. */
  daily: Array<{ day: string; completed: number; failed: number }>;
  /** First steps that the workspace has done. */
  setup: { model: boolean; agent: boolean; task: boolean; document: boolean; workflow: boolean };
}

export interface ServiceStatusDto {
  name: string;
  status: 'ok' | 'degraded' | 'down' | 'not_configured';
  detail: string;
  latencyMs?: number;
  meta?: Record<string, unknown>;
}

export interface SystemServicesDto {
  checkedAt: string;
  services: ServiceStatusDto[];
}

export interface ProviderStatusDto extends ProviderConfigSummary {
  activeRuntimeProvider: ProviderName;
}

export interface WorkerHeartbeatDto {
  workerId: string;
  hostname: string;
  pid: number;
  status: string;
  lastSeenAt: string;
  currentRunId: string | null;
  processedJobs: number;
  failedJobs: number;
  startedAt: string;
}
