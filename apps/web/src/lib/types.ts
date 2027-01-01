import type {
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
  input: unknown;
  output: {
    content?: string;
    provider?: string;
    model?: string;
    usage?: { inputTokens?: number; outputTokens?: number } | null;
    toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  } | null;
  plan?: unknown;
  agent?: { id: string; name: string; provider: string; model: string };
  task?: { id: string; title: string };
  logs: ExecutionLogDto[];
  toolExecutions: ToolExecutionWithApproval[];
  approvals: ApprovalDto[];
}

export interface ProviderSettingDto {
  provider: string;
  label: string;
  baseUrl: string | null;
  model: string | null;
  apiKeyEnv: string | null;
  enabled: boolean;
  isDefault: boolean;
  notes: string;
}

export interface ProviderStatusItem {
  name: string;
  label: string;
  configured: boolean;
  baseUrl: string | null;
  defaultModel: string | null;
  missing: string[];
  notes: string;
}

export interface ProvidersResponse {
  providers: ProviderStatusItem[];
  activeRuntimeProvider: string;
  settings: ProviderSettingDto[];
}

export interface AuthResponse {
  token: string;
  user: UserDto;
}
