import type { Prisma, PrismaClient } from '@prisma/client';
import { USE_SKILL_TOOL_NAME, type LlmToolCall, type LlmToolSpec, type LogLevel } from '@orchestai/shared';
import type { RunWithTaskAndAgent } from './gateway.js';

interface UsableSkill {
  versionId: string;
  name: string;
  version: number;
  description: string;
}

export interface SkillOffer {
  prompt: string;
  toolSpec: LlmToolSpec;
}

/**
 * Skills are reusable instructions. The agent sees only names and descriptions and loads the full text when a
 * task needs it. A skill never adds a tool: an agent without a required tool is not offered the skill.
 */
export class SkillLibrary {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly log: (runId: string, level: LogLevel, message: string, data?: unknown) => Promise<void>,
  ) {}

  async offer(run: RunWithTaskAndAgent): Promise<SkillOffer | null> {
    const { usable, skipped } = await this.find(run);
    if (skipped.length > 0) {
      await this.log(run.id, 'warn', `Skills not offered: ${skipped.join('; ')}.`);
    }
    if (usable.length === 0) return null;
    const list = usable.map(({ name, description }) => `- ${name}: ${description.replace(/\s+/g, ' ')}`).join('\n');
    return {
      prompt: `

Skills are instructions from this workspace for certain kinds of work. Before you start, check whether one fits the task. If it does, call ${USE_SKILL_TOOL_NAME} with its name first and follow what it returns. Your instructions above always come first.
${list}`,
      toolSpec: {
        name: USE_SKILL_TOOL_NAME,
        description: 'Load the full instructions of a skill. Call this before you start work that a skill describes.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', enum: usable.map(({ name }) => name), description: 'Name of the skill.' } },
          required: ['name'],
          additionalProperties: false,
        },
      },
    };
  }

  /** Records which version the agent loads. Skills change nothing outside, so this needs no approval. */
  async use(run: RunWithTaskAndAgent, call: LlmToolCall): Promise<void> {
    const { usable } = await this.find(run);
    const name = String((call.input as { name?: unknown } | null)?.name ?? '');
    const skill = usable.find((candidate) => candidate.name === name);
    const now = new Date();
    await this.prisma.toolExecution.create({
      data: {
        runId: run.id,
        callId: call.id,
        toolName: USE_SKILL_TOOL_NAME,
        input: (call.input ?? {}) as Prisma.InputJsonValue,
        startedAt: now,
        finishedAt: now,
        ...(skill
          ? {
              status: 'succeeded' as const,
              toolVersion: String(skill.version),
              output: { skill: skill.name, version: skill.version, versionId: skill.versionId },
            }
          : {
              status: 'failed' as const,
              // The agent is told and can go on without it.
              errorCode: 'TOOL_INVALID_INPUT',
              error: `There is no usable skill with this name. Skills: ${usable.map((item) => item.name).join(', ') || 'none'}.`,
            }),
      },
    });
    await this.log(
      run.id,
      skill ? 'info' : 'warn',
      skill ? `Loaded skill "${skill.name}" version ${skill.version}.` : `Skill "${name.slice(0, 64)}" could not be loaded.`,
    );
  }

  /** Versions never change, so a resumed run gets the same text again. */
  async instructions(output: Prisma.JsonValue): Promise<string> {
    const { versionId } = output as { versionId: string };
    const skill = await this.prisma.skillVersion.findUnique({ where: { id: versionId }, include: { skill: true } });
    if (!skill) return 'This skill was deleted. Continue without it.';
    return [
      `Instructions of the skill "${skill.skill.name}":\n\n${skill.instructions}`,
      skill.inputContract && `What this skill expects as input:\n${skill.inputContract}`,
      skill.outputContract && `What your final answer must look like:\n${skill.outputContract}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async find(run: RunWithTaskAndAgent): Promise<{ usable: UsableSkill[]; skipped: string[] }> {
    const assigned = run.testSkillVersionId
      ? await this.prisma.skillVersion.findMany({ where: { id: run.testSkillVersionId }, include: { skill: true } })
      : await this.assigned(run);
    const usable: UsableSkill[] = [];
    const skipped: string[] = [];
    for (const { id, version, description, tools, skill } of assigned) {
      const missing = tools.filter((tool) => !run.agent.tools.includes(tool));
      if (missing.length > 0) skipped.push(`"${skill.name}" needs the tools ${missing.join(', ')}`);
      else usable.push({ versionId: id, name: skill.name, version, description });
    }
    return { usable, skipped };
  }

  private async assigned(run: RunWithTaskAndAgent) {
    const assignments = await this.prisma.agentSkill.findMany({
      where: {
        agentId: run.agentId,
        skill: { workspaceId: run.project.workspaceId, enabled: true, visibility: 'workspace' },
      },
      include: { skill: true },
      orderBy: { skill: { name: 'asc' } },
    });
    if (assignments.length === 0) return [];
    return this.prisma.skillVersion.findMany({
      where: {
        OR: assignments.map(({ skillId, version, skill }) => ({ skillId, version: version ?? skill.currentVersion })),
      },
      include: { skill: true },
      orderBy: { skill: { name: 'asc' } },
    });
  }
}
