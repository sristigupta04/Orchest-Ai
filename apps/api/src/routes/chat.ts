import type { FastifyInstance } from 'fastify';
import { chatMessageSchema, createConversationSchema, idParamSchema, updateConversationSchema } from '@orchestai/shared';
import { parseInput } from '../lib/parse.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { currentWorkspace, requireProject, requireWorkspace, visibleAgents } from '../services/access.js';
import { startTask } from '../services/tasks.js';

const names = { agent: { select: { id: true, name: true, enabled: true } }, project: { select: { id: true, name: true } } } as const;

/** Chats with one agent. Each message is a task, so tools, approvals, limits and logs work as in other runs. */
export async function chatRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  /** Only the person who started a chat can read it, and only while they are in the workspace. */
  const requireChat = async (userId: string, id: string, permission: 'workspace.read' | 'tasks.create' = 'workspace.read') => {
    const chat = await app.prisma.conversation.findFirst({ where: { id, userId }, include: { ...names, project: true } });
    if (!chat) throw notFound('Chat');
    await requireWorkspace(app, userId, chat.workspaceId, permission, 'Chat');
    return chat;
  };
  const requireAgent = async (workspaceId: string, id: string) => {
    const agent = await app.prisma.agentProfile.findFirst({ where: { id, ...visibleAgents(workspaceId) } });
    if (!agent) throw badRequest('AGENT_REQUIRED', 'This agent does not exist');
    if (!agent.enabled) throw badRequest('AGENT_DISABLED', 'The selected agent is disabled');
    return agent;
  };
  const activeRun = (conversationId: string) =>
    app.prisma.agentRun.findFirst({ where: { task: { conversationId }, status: { in: ['queued', 'running', 'awaiting_approval'] } }, select: { id: true } });

  app.get('/conversations', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const conversations = await app.prisma.conversation.findMany({
      where: { workspaceId: workspace.id, userId: request.user!.id },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: names,
    });
    return { conversations };
  });

  app.post('/conversations', auth, async (request, reply) => {
    const body = parseInput(createConversationSchema, request.body);
    const userId = request.user!.id;
    const workspace = await currentWorkspace(app, request, 'tasks.create');
    const agent = await requireAgent(workspace.id, body.agentId);
    const project = body.projectId
      ? await requireProject(app, userId, body.projectId, 'tasks.create')
      : ((await app.prisma.project.findFirst({ where: { workspaceId: workspace.id }, orderBy: { createdAt: 'asc' } })) ??
        (await app.prisma.project.create({ data: { name: 'General', workspaceId: workspace.id, userId } })));
    if (project.workspaceId !== workspace.id) throw notFound('Project');
    const title = body.message.split('\n')[0]!.slice(0, 80);
    const conversation = await app.prisma.conversation.create({ data: { workspaceId: workspace.id, projectId: project.id, agentId: agent.id, userId, title } });
    const { run } = await startTask(app, project, { agentId: agent.id, title, description: body.message, userId, conversationId: conversation.id });
    return reply.code(201).send({ conversation, runId: run.id });
  });

  app.get('/conversations/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const chat = await requireChat(request.user!.id, id);
    const tasks = await app.prisma.task.findMany({
      where: { conversationId: id },
      // The newest 100 messages, oldest first.
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        agent: { select: { name: true } },
        runs: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            status: true,
            output: true,
            error: true,
            createdAt: true,
            finishedAt: true,
            toolExecutions: { orderBy: { createdAt: 'asc' }, select: { id: true, toolName: true, status: true } },
            approvals: { where: { status: 'pending' }, select: { id: true, toolName: true, toolInput: true, reason: true } },
            files: { select: { id: true, name: true, mimeType: true, size: true } },
          },
        },
      },
    });
    const { project, ...conversation } = chat;
    return {
      conversation: { ...conversation, project: { id: project.id, name: project.name } },
      messages: tasks.reverse().map(({ id: taskId, description, createdAt, agent, runs }) => {
        const run = runs[0]!;
        const output = run.output as { content?: string; partial?: boolean } | null;
        return { id: taskId, text: description, createdAt, agentName: agent.name, run: { ...run, output: undefined, answer: output?.content ?? null, partial: output?.partial ?? false } };
      }),
    };
  });

  app.post('/conversations/:id/messages', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { message } = parseInput(chatMessageSchema, request.body);
    const userId = request.user!.id;
    const chat = await requireChat(userId, id, 'tasks.create');
    await requireAgent(chat.workspaceId, chat.agentId);
    // Takes a lock on the chat, so two messages sent at once cannot both start.
    const claimed = await app.prisma.conversation.updateMany({ where: { id, updatedAt: chat.updatedAt }, data: { updatedAt: new Date() } });
    if (claimed.count === 0 || (await activeRun(id))) throw conflict('CHAT_BUSY', 'The agent is still answering. Wait for the answer or stop it.');
    const { run } = await startTask(app, chat.project, { agentId: chat.agentId, title: message.split('\n')[0]!.slice(0, 80), description: message, userId, conversationId: id });
    return reply.code(201).send({ runId: run.id });
  });

  app.patch('/conversations/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateConversationSchema, request.body);
    const chat = await requireChat(request.user!.id, id, 'tasks.create');
    if (body.agentId) await requireAgent(chat.workspaceId, body.agentId);
    return { conversation: await app.prisma.conversation.update({ where: { id }, data: body, include: names }) };
  });

  app.delete('/conversations/:id', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    await requireChat(request.user!.id, id);
    if (await activeRun(id)) throw conflict('CHAT_BUSY', 'The agent is still answering. Stop it first.');
    await app.prisma.conversation.delete({ where: { id } });
    return reply.code(204).send();
  });
}
