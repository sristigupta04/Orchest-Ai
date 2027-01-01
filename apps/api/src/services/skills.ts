import type { Prisma, PrismaClient } from '@prisma/client';
import { defaultToolRegistry } from '@orchestai/shared';
import { badRequest, notFound } from '../errors.js';

export function assertKnownTools(tools: string[]): void {
  const unknown = tools.filter((name) => !defaultToolRegistry.has(name));
  if (unknown.length > 0) {
    throw badRequest('UNKNOWN_TOOL', `Unknown tool(s): ${unknown.join(', ')}`);
  }
}

/** Shared skills of the workspace, plus the person's own private ones. */
export function visibleSkills(workspaceId: string, userId: string): Prisma.SkillWhereInput {
  return { workspaceId, OR: [{ visibility: 'workspace' }, { createdById: userId }] };
}

function assertHasTools(skillName: string, required: string[], available: string[]): void {
  const missing = required.filter((tool) => !available.includes(tool));
  if (missing.length > 0) {
    throw badRequest('SKILL_TOOLS_MISSING', `The skill "${skillName}" needs these tools on the agent: ${missing.join(', ')}`);
  }
}

/** Checks the skills of an agent together with its tools. workspaceId is null for built-in agents. */
export async function assertAssignableSkills(
  prisma: PrismaClient,
  workspaceId: string | null,
  tools: string[],
  assignments: Array<{ skillId: string; version: number | null }>,
): Promise<void> {
  if (assignments.length === 0) return;
  if (!workspaceId) {
    throw badRequest('SKILL_BUILT_IN_AGENT', 'Built-in agents are used by every workspace and cannot have skills. Duplicate the agent first.');
  }
  const skills = await prisma.skill.findMany({
    where: { id: { in: assignments.map(({ skillId }) => skillId) }, workspaceId, visibility: 'workspace' },
  });
  for (const { skillId, version } of assignments) {
    const skill = skills.find((candidate) => candidate.id === skillId);
    const content =
      skill &&
      (await prisma.skillVersion.findUnique({
        where: { skillId_version: { skillId, version: version ?? skill.currentVersion } },
      }));
    if (!skill || !content) {
      throw badRequest('SKILL_UNAVAILABLE', 'A selected skill or version does not exist, or the skill is private');
    }
    assertHasTools(skill.name, content.tools, tools);
  }
}

/** Finds the version to test. Skills that are off or private can be tested by people who can see them. */
export async function findTestVersion(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  agentTools: string[],
  test: { skillId: string; version: number },
): Promise<string> {
  const version = await prisma.skillVersion.findFirst({
    where: { version: test.version, skill: { id: test.skillId, ...visibleSkills(workspaceId, userId) } },
    include: { skill: { select: { name: true } } },
  });
  if (!version) throw notFound('Skill version');
  assertHasTools(version.skill.name, version.tools, agentTools);
  return version.id;
}
