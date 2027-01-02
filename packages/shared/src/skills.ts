import { z } from 'zod';

/** Skills follow the open Agent Skills format (SKILL.md). This file is safe for the browser. */

export const USE_SKILL_TOOL_NAME = 'use_skill';
export const MAX_SKILLS_PER_AGENT = 10;
export const MAX_SKILL_FILE_CHARS = 60_000;

export const skillNameSchema = z
  .string()
  .trim()
  .max(64, 'Use 64 characters or fewer')
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens, for example "check-sources"');

/** The part of a skill that gets a new version on every change. */
export const skillContentSchema = z.object({
  description: z.string().trim().min(1, 'Say what the skill does and when to use it').max(1024),
  instructions: z.string().trim().min(1, 'Instructions are required').max(30000),
  /** What the skill needs besides tools. People read it, the app does not check it. */
  compatibility: z.string().trim().max(500).default(''),
  tools: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
  inputContract: z.string().trim().max(2000).default(''),
  outputContract: z.string().trim().max(2000).default(''),
});
export type SkillContent = z.infer<typeof skillContentSchema>;

const skillVisibilitySchema = z.enum(['private', 'workspace']);

export const createSkillSchema = skillContentSchema.extend({
  name: skillNameSchema,
  visibility: skillVisibilitySchema.default('workspace'),
  enabled: z.boolean().default(true),
});

/** baseVersion is the version the person was editing. It stops two people from overwriting each other. */
export const createSkillVersionSchema = skillContentSchema.extend({ baseVersion: z.number().int().min(1) });

export const updateSkillSchema = z
  .object({
    name: skillNameSchema.optional(),
    visibility: skillVisibilitySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const importSkillSchema = z.object({ content: z.string().min(1).max(MAX_SKILL_FILE_CHARS) });

/** version null means: always the newest version. */
export const agentSkillsSchema = z
  .array(z.object({ skillId: z.string().min(1).max(64), version: z.number().int().min(1).nullable().default(null) }))
  .max(MAX_SKILLS_PER_AGENT)
  .refine((skills) => new Set(skills.map(({ skillId }) => skillId)).size === skills.length, {
    message: 'List each skill once',
  });

export interface SkillVersionDto extends SkillContent {
  id: string;
  version: number;
  createdByEmail: string;
  createdAt: string;
}

export interface SkillDto {
  id: string;
  name: string;
  visibility: 'private' | 'workspace';
  enabled: boolean;
  currentVersion: number;
  createdById: string;
  current: SkillVersionDto;
  agentCount: number;
}

export interface SkillDetailDto extends SkillDto {
  versions: SkillVersionDto[];
  /** An agent that misses a required tool is not offered the skill. */
  agents: Array<{ id: string; name: string; version: number | null; missingTools: string[] }>;
}
