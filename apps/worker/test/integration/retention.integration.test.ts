import type { PrismaClient } from '@prisma/client';
import { countExpired, deleteExpired } from '@orchestai/shared/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestPrisma, prepareTestDatabase, resetDatabase } from './helpers.js';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

describe('data retention (PostgreSQL)', () => {
  let prisma: PrismaClient;
  beforeAll(() => {
    prepareTestDatabase();
    prisma = createTestPrisma();
  });
  afterAll(() => prisma.$disconnect());
  beforeEach(() => resetDatabase(prisma));

  it('deletes only finished history that is older than the workspace allows', async () => {
    const user = await prisma.user.create({ data: { email: 'u@example.com', name: 'U', passwordHash: 'x' } });
    const make = async (name: string, runRetentionDays: number | null) => {
      const workspace = await prisma.workspace.create({
        data: { name, runRetentionDays, auditRetentionDays: runRetentionDays, members: { create: { userId: user.id, role: 'owner' } } },
      });
      const project = await prisma.project.create({ data: { name, userId: user.id, workspaceId: workspace.id } });
      const agent = await prisma.agentProfile.create({ data: { workspaceId: workspace.id, name, systemPrompt: 'x', provider: 'mock', model: 'm' } });
      const job = async (title: string, age: number, status: 'completed' | 'running' | 'awaiting_approval', conversationId?: string) => {
        const task = await prisma.task.create({
          data: { projectId: project.id, agentId: agent.id, title, description: 'x', status, conversationId, updatedAt: daysAgo(age) },
        });
        const finishedAt = status === 'completed' ? daysAgo(age) : null;
        const run = await prisma.agentRun.create({ data: { taskId: task.id, projectId: project.id, agentId: agent.id, status, finishedAt, input: {} } });
        await prisma.executionLog.create({ data: { runId: run.id, level: 'info', message: title } });
        await prisma.usageRecord.create({ data: { workspaceId: workspace.id, userId: user.id, runId: run.id, provider: 'mock', model: 'm', purpose: 'agent', latencyMs: 1, ok: true, createdAt: daysAgo(age) } });
      };
      const chat = (title: string, age: number) =>
        prisma.conversation.create({ data: { workspaceId: workspace.id, projectId: project.id, agentId: agent.id, userId: user.id, title, updatedAt: daysAgo(age) } });
      await job('old', 40, 'completed');
      await job('new', 5, 'completed');
      await job('old and waiting', 40, 'awaiting_approval');
      await job('old chat message', 40, 'completed', (await chat('old chat', 40)).id);
      await job('old message in a new chat', 40, 'completed', (await chat('new chat', 2)).id);
      await prisma.auditEvent.createMany({
        data: [40, 5].map((age) => ({ workspaceId: workspace.id, actorUserId: user.id, actorEmail: 'u', action: `a.${age}`, targetType: 't', targetId: 'x', createdAt: daysAgo(age) })),
      });
      return workspace;
    };
    const limited = await make('limited', 30);
    await make('forever', null);
    await prisma.notification.createMany({
      data: [100, 5].map((age) => ({ userId: user.id, workspaceId: limited.id, kind: 'run_failed', title: String(age), href: '/', key: String(age), createdAt: daysAgo(age) })),
    });

    expect(await countExpired(prisma, limited.id, { runDays: 30, auditDays: 30 })).toEqual({ tasks: 1, chats: 1, auditEvents: 1 });
    expect(await countExpired(prisma, limited.id, { runDays: null, auditDays: null })).toEqual({ tasks: 0, chats: 0, auditEvents: 0 });
    await deleteExpired(prisma);

    const titles = async (workspaceId: string) => (await prisma.task.findMany({ where: { project: { workspaceId } }, orderBy: { title: 'asc' } })).map(({ title }) => title);
    expect(await titles(limited.id)).toEqual(['new', 'old and waiting', 'old message in a new chat']);
    expect(await prisma.task.count()).toBe(3 + 5);
    expect(await prisma.conversation.count({ where: { workspaceId: limited.id } })).toBe(1);
    expect((await prisma.auditEvent.findMany({ where: { workspaceId: limited.id } })).map(({ action }) => action)).toEqual(['a.5']);
    expect((await prisma.notification.findMany()).map(({ title }) => title)).toEqual(['5']);
    expect(await prisma.executionLog.count()).toBe(8);
    // Usage stays, because budgets and reports need it.
    expect(await prisma.usageRecord.count()).toBe(10);
  });
});
