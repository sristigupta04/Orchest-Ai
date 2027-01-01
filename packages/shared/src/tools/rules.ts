import type { OrchestTool } from './types.js';

interface PlatformRule {
  enabled: boolean;
  requiresApproval: boolean;
  maxPerHour: number | null;
}

interface WorkspaceRule {
  blocked: boolean;
  requireApproval: boolean;
  maxPerHour: number | null;
}

export interface EffectiveToolRules {
  enabled: boolean;
  requiresApproval: boolean;
  maxPerHour: number;
}

/** The one place that combines tool rules. A workspace can only be stricter than the platform. */
export function effectiveToolRules(
  tool: Pick<OrchestTool, 'access' | 'enabled' | 'requiresApproval' | 'maxPerHour'>,
  platform?: PlatformRule | null,
  workspace?: WorkspaceRule | null,
): EffectiveToolRules {
  const platformLimit = platform?.maxPerHour ?? tool.maxPerHour;
  return {
    enabled: (platform?.enabled ?? tool.enabled) && !workspace?.blocked,
    requiresApproval:
      tool.access === 'write' ||
      (platform?.requiresApproval ?? tool.requiresApproval) ||
      Boolean(workspace?.requireApproval),
    maxPerHour: Math.min(platformLimit, workspace?.maxPerHour ?? platformLimit),
  };
}
