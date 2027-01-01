import type { FastifyInstance } from 'fastify';
import { Prisma, type Skill, type SkillVersion } from '@prisma/client';
import { z } from 'zod';
import {
  createSkillSchema,
  createSkillVersionSchema,
  formatSkillFile,
  idParamSchema,
  importSkillSchema,
  parseSkillFile,
  updateSkillSchema,
  type SkillContent,
  type WorkspacePermission,
} from '@orchestai/shared';
import type { SessionUser } from '../auth/token.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit, requireWorkspace } from '../services/access.js';
import { visibleSkills } from '../services/skills.js';
import { assertKnownTools, toolCatalog } from '../services/tools.js';

const exportQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

const isDuplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
const nameTaken = (error: unknown) =>
  isDuplicate(error) ? conflict('SKILL_NAME_TAKEN', 'A skill with this name already exists in this workspace') : error;

export async function skillRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  /** A private skill of someone else looks like a skill that does not exist. */
  async function findSkill(user: SessionUser, id: string, permission: WorkspacePermission = 'workspace.read') {
    const skill = await app.prisma.skill.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' } }, _count: { select: { agents: true } } },
    });
    if (!skill || (skill.visibility === 'private' && skill.createdById !== user.id)) throw notFound('Skill');
    await requireWorkspace(app, user.id, skill.workspaceId, permission, 'Skill');
    return skill;
  }

  /** Private drafts stay out of the audit trail, which other admins can read. */
  async function audit(db: Prisma.TransactionClient, user: SessionUser, skill: Skill, action: string, data: Prisma.InputJsonObject = {}) {
    if (skill.visibility === 'private') return;
    await recordAudit(db, user, {
      workspaceId: skill.workspaceId,
      action: `skill.${action}`,
      targetType: 'skill',
      targetId: skill.id,
      data: { name: skill.name, ...data },
    });
  }

  function shape(skill: Skill & { versions: SkillVersion[]; _count: { agents: number } }) {
    const { versions, _count, ...rest } = skill;
    return { ...rest, current: versions.find(({ version }) => version === skill.currentVersion), agentCount: _count.agents };
  }

  async function create(
    user: SessionUser,
    workspaceId: string,
    skill: { name: string; visibility: string; enabled: boolean },
    content: SkillContent,
  ) {
    try {
      return await app.prisma.$transaction(async (tx) => {
        const created = await tx.skill.create({
          data: { ...skill, workspaceId, createdById: user.id, versions: { create: { ...content, version: 1, createdByEmail: user.email } } },
          include: { versions: true, _count: { select: { agents: true } } },
        });
        await audit(tx, user, created, 'created');
        return shape(created);
      });
    } catch (error) {
      throw nameTaken(error);
    }
  }

  app.get('/skills', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const skills = await app.prisma.skill.findMany({
      where: visibleSkills(workspace.id, request.user!.id),
      orderBy: { name: 'asc' },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 }, _count: { select: { agents: true } } },
    });
    return { skills: skills.map(shape) };
  });

  app.get('/skills/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const skill = await findSkill(request.user!, id);
    const assignments = await app.prisma.agentSkill.findMany({
      where: { skillId: id },
      include: { agent: { select: { id: true, name: true, tools: true } } },
    });
    return {
      skill: {
        ...shape(skill),
        versions: skill.versions,
        agents: assignments.map(({ version, agent }) => {
          const used = skill.versions.find((item) => item.version === (version ?? skill.currentVersion));
          return { id: agent.id, name: agent.name, version, missingTools: used?.tools.filter((tool) => !agent.tools.includes(tool)) ?? [] };
        }),
      },
    };
  });

  app.post('/skills', auth, async (request, reply) => {
    const { name, visibility, enabled, ...content } = parseInput(createSkillSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'agents.write');
    await assertKnownTools(app, content.tools, { workspaceId: workspace.id, userId: request.user!.id });
    return reply.code(201).send({ skill: await create(request.user!, workspace.id, { name, visibility, enabled }, content) });
  });

  /** Imported text comes from outside, so it starts private and switched off until a person has read it. */
  app.post('/skills/import', auth, async (request, reply) => {
    const body = parseInput(importSkillSchema, request.body);
    const workspace = await currentWorkspace(app, request, 'agents.write');
    const parsed = parseSkillFile(body.content, [...(await toolCatalog(app, workspace.id, request.user!.id)).keys()]);
    if (!parsed.ok) throw badRequest('INVALID_SKILL_FILE', parsed.problems.join(' '), parsed.problems);
    const skill = await create(
      request.user!,
      workspace.id,
      { name: parsed.name, visibility: 'private', enabled: false },
      parsed.content,
    );
    return reply.code(201).send({ skill, warnings: parsed.warnings });
  });

  app.post('/skills/:id/versions', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { baseVersion, ...content } = parseInput(createSkillVersionSchema, request.body);
    const user = request.user!;
    const skill = await findSkill(user, id, 'agents.write');
    await assertKnownTools(app, content.tools, { workspaceId: skill.workspaceId, userId: user.id });
    await app.prisma.$transaction(async (tx) => {
      const { count } = await tx.skill.updateMany({
        where: { id, currentVersion: baseVersion },
        data: { currentVersion: baseVersion + 1 },
      });
      if (count === 0) {
        throw conflict('SKILL_CHANGED', 'Someone saved a newer version of this skill. Reload it and make your change again.');
      }
      await tx.skillVersion.create({ data: { ...content, skillId: id, version: baseVersion + 1, createdByEmail: user.email } });
      await audit(tx, user, skill, 'version_added', { version: baseVersion + 1 });
    });
    return reply.code(201).send({ skill: shape(await findSkill(user, id)) });
  });

  app.patch('/skills/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateSkillSchema, request.body);
    const user = request.user!;
    const skill = await findSkill(user, id, 'agents.write');
    if (body.visibility === 'private' && skill.visibility !== 'private') {
      if (skill.createdById !== user.id) throw forbidden('Only the author can make a skill private');
      if (skill._count.agents > 0) throw conflict('SKILL_IN_USE', 'Agents use this skill. Remove it from them before you make it private.');
    }
    try {
      await app.prisma.$transaction(async (tx) => {
        const updated = await tx.skill.update({ where: { id }, data: body });
        await audit(tx, user, updated, 'changed', body);
      });
    } catch (error) {
      throw nameTaken(error);
    }
    return { skill: shape(await findSkill(user, id)) };
  });

  app.delete('/skills/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const skill = await findSkill(user, id, 'agents.write');
    if (skill._count.agents > 0) {
      throw conflict('SKILL_IN_USE', `${skill._count.agents} agent(s) use this skill. Switch it off, or remove it from them first.`);
    }
    await app.prisma.$transaction(async (tx) => {
      await tx.skill.delete({ where: { id } });
      await audit(tx, user, skill, 'deleted');
    });
    return { deleted: true, id };
  });

  app.get('/skills/:id/export', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { version } = parseInput(exportQuery, request.query);
    const skill = await findSkill(request.user!, id);
    const content = skill.versions.find((item) => item.version === (version ?? skill.currentVersion));
    if (!content) throw notFound('Skill version');
    return { fileName: 'SKILL.md', content: formatSkillFile(skill.name, content.version, content) };
  });
}
