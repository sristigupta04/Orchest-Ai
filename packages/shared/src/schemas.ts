import { agentSkillsSchema } from './skills.js';
import { z } from 'zod';
import { CONNECTABLE_PROVIDERS, type ConnectableProvider } from './catalog.js';
import { AUTO_PROVIDER, TASK_CLASSES } from './routing.js';
import { PROVIDER_NAMES } from './status.js';
import { WORKSPACE_ROLES } from './rbac.js';

/** Shared validation schemas used by the API and the frontend forms. */

export const emailSchema = z
  .string()
  .trim()
  .email('Enter a valid email address')
  .max(254)
  .transform((value) => value.toLowerCase());

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: emailSchema,
  password: passwordSchema,
  /** Needed when only invited people may create an account. */
  inviteToken: z.string().max(200).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(128),
  newPassword: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
});

export const idParamSchema = z.object({
  id: z.string().min(1).max(64),
});

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export const projectConfigSchema = z
  .object({
    defaultAgentId: z.string().min(1).max(64).nullable().optional(),
    maxAttempts: z.number().int().min(1).max(5).optional(),
  })
  .strict();

export const createProjectSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  description: z.string().trim().max(2000).optional().default(''),
  config: projectConfigSchema.optional(),
});

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100).optional(),
    description: z.string().trim().max(2000).optional(),
    config: projectConfigSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const providerNameSchema = z.enum(PROVIDER_NAMES);
export const AGENT_PROVIDERS = [...PROVIDER_NAMES, AUTO_PROVIDER] as const;
const agentProviderSchema = z.enum(AGENT_PROVIDERS);
const modelNameSchema = z.string().trim().min(1, 'Model is required').max(120);
export const modelChoiceSchema = z.object({ provider: providerNameSchema, model: modelNameSchema });

export const aiConnectionProviderSchema = z.enum(CONNECTABLE_PROVIDERS as [ConnectableProvider, ...ConnectableProvider[]]);

export const createAiConnectionSchema = z.object({
  provider: aiConnectionProviderSchema,
  label: z.string().trim().max(80).optional().default(''),
  baseUrl: z
    .string()
    .trim()
    .url('Enter a valid URL')
    .max(500)
    .optional()
    .or(z.literal('')),
  /** Cloudflare only. The base URL is built from it. */
  accountId: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{32}$/i, 'The account ID is 32 letters (a to f) and numbers')
    .optional(),
  apiKey: z.string().trim().min(8, 'API key is too short').max(500),
  defaultModel: z.string().trim().max(120).optional().default(''),
});

export type CreateAiConnectionInput = z.infer<typeof createAiConnectionSchema>;

export const createAgentSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  description: z.string().trim().max(2000).optional().default(''),
  systemPrompt: z.string().trim().min(1, 'System instructions are required').max(8000),
  provider: agentProviderSchema,
  fallbacks: z.array(modelChoiceSchema).max(3).optional().default([]),
  model: z.string().trim().min(1, 'Model is required').max(120),
  temperature: z.number().min(0).max(2).nullable().optional(),
  tools: z
    .array(z.string().trim().min(1).max(64))
    .max(20)
    .optional()
    .default([]),
  skills: agentSkillsSchema.default([]),
  useMemory: z.boolean().default(true),
  enabled: z.boolean().optional().default(true),
});

export const updateAgentSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80).optional(),
    description: z.string().trim().max(2000).optional(),
    systemPrompt: z.string().trim().min(1, 'System instructions are required').max(8000).optional(),
    provider: agentProviderSchema.optional(),
    fallbacks: z.array(modelChoiceSchema).max(3).optional(),
    model: z.string().trim().min(1, 'Model is required').max(120).optional(),
    temperature: z.number().min(0).max(2).nullable().optional(),
    tools: z
      .array(z.string().trim().min(1).max(64))
      .max(20)
      .optional(),
    skills: agentSkillsSchema.optional(),
    useMemory: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const createTaskSchema = z.object({
  projectId: z.string().min(1, 'Project is required').max(64),
  title: z.string().trim().min(1, 'Title is required').max(160),
  description: z.string().trim().min(1, 'Instructions are required').max(8000),
  agentId: z.string().min(1).max(64).optional(),
  input: z.record(z.unknown()).optional(),
  /** "team" makes a plan, waits for its approval, then runs several agents. */
  mode: z.enum(['single', 'team']).optional().default('single'),
  /** Agents the planner may use. All enabled agents when empty. */
  teamAgentIds: z.array(z.string().min(1).max(64)).max(12).optional().default([]),
  /** Tests one skill: the agent is offered only this skill, also when it is off or private. */
  testSkill: z.object({ skillId: z.string().min(1).max(64), version: z.number().int().min(1) }).optional(),
});

export const chatMessageSchema = z.object({ message: z.string().trim().min(1, 'Write a message').max(8000) });
export const createConversationSchema = chatMessageSchema.extend({
  agentId: z.string().min(1).max(64),
  /** The agent uses the knowledge and notes of this project. Without it, the first project is used. */
  projectId: z.string().min(1).max(64).optional(),
});
export const updateConversationSchema = z
  .object({ title: z.string().trim().min(1).max(120), agentId: z.string().min(1).max(64) })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const approvalDecisionSchema = z.object({
  note: z.string().trim().max(2000).optional().default(''),
});

/** null removes the limit that was set here. */
const toolLimitSchema = z.number().int().min(1).max(10000).nullable().optional();

export const updateToolSchema = z
  .object({
    enabled: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    maxPerHour: toolLimitSchema,
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const approvalListQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'all']).optional().default('pending'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const runListQuerySchema = z.object({
  status: z.enum(['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'rejected', 'cancelled', 'all']).optional(),
  projectId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionSchema>;
export type UpdateToolInput = z.infer<typeof updateToolSchema>;

const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);

export const workspaceNameSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
});
export const inviteMemberSchema = z.object({ email: emailSchema, role: workspaceRoleSchema.default('member') });
export const updateMemberSchema = z.object({ role: workspaceRoleSchema });
export const acceptInvitationSchema = z.object({ token: z.string().trim().min(20).max(200) });
export const toolPolicySchema = z
  .object({ blocked: z.boolean().optional(), requireApproval: z.boolean().optional(), maxPerHour: toolLimitSchema })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const modelRoutesSchema = z.object({
  routes: z
    .array(z.object({ taskClass: z.enum(TASK_CLASSES), choices: z.array(modelChoiceSchema).max(5) }))
    .max(TASK_CLASSES.length)
    .refine((routes) => new Set(routes.map((route) => route.taskClass)).size === routes.length, {
      message: 'List each kind of task once',
    }),
});
export const modelPricesSchema = z.object({
  prices: z
    .array(
      modelChoiceSchema.extend({
        inputUsdPerMillion: z.number().min(0).max(10000),
        outputUsdPerMillion: z.number().min(0).max(10000),
      }),
    )
    .max(100)
    .refine((prices) => new Set(prices.map((price) => `${price.provider}/${price.model}`)).size === prices.length, {
      message: 'List each model once',
    }),
});
const tokenLimit = z.number().int().min(1).max(2_000_000_000).nullable();
const costLimit = z.number().positive().max(1_000_000).nullable();
export const budgetSchema = z.object({ monthlyTokenLimit: tokenLimit, monthlyCostLimitUsd: costLimit });
export const usageLimitsSchema = z.object({
  limits: z
    .array(
      z
        .object({ kind: z.enum(['provider', 'member']), target: z.string().min(1).max(64), tokenLimit, costLimitUsd: costLimit })
        .refine((limit) => limit.tokenLimit !== null || limit.costLimitUsd !== null, 'Enter a token limit or a cost limit'),
    )
    .max(200)
    .refine((limits) => new Set(limits.map(({ kind, target }) => `${kind}:${target}`)).size === limits.length, 'Each provider and member can have one limit'),
});
const retentionDays = z.number().int().min(7, 'At least 7 days').max(3650).nullable();
export const retentionSchema = z.object({ runDays: retentionDays, auditDays: retentionDays });
