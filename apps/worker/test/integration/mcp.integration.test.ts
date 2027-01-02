import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { checkIntegrations, parseEncryptionKey, refreshMcpServer, sealJson, type IntegrationContext } from '@orchestai/shared/node';
import { OrchestrationEngine } from '../../src/engine.js';
import { createTestPrisma, prepareTestDatabase, resetDatabase, TEST_ENCRYPTION_KEY } from './helpers.js';
import { startMcpServer } from '../../../api/test/integration/mcp-server.js';

const env = { CONNECTION_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY, ALLOW_LOCAL_MCP_SERVERS: 'true' };
let prisma: PrismaClient;
let mcp: Awaited<ReturnType<typeof startMcpServer>>;
beforeAll(async () => {
  prepareTestDatabase();
  prisma = createTestPrisma();
  await resetDatabase(prisma);
  mcp = await startMcpServer('t');
});
afterAll(async () => {
  await mcp.close();
  await prisma.$disconnect();
});

/** A model server that asks for the tool once and then answers. */
const model = (async (_url: string | URL, init?: RequestInit) => {
  const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ role: string }> };
  const done = messages.some((message) => message.role === 'tool');
  const message = done
    ? { role: 'assistant', content: 'The sum is 5.' }
    : { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp_maths_add', arguments: '{"a":2,"b":3}' } }] };
  return new Response(JSON.stringify({ choices: [{ message, finish_reason: done ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

it('runs MCP tools through the gateway: approval first, and trust only from an admin', async () => {
  const context: IntegrationContext = { prisma, env, key: parseEncryptionKey(TEST_ENCRYPTION_KEY) };
  const engine = new OrchestrationEngine({ prisma, env, fetchImpl: model });
  const user = await prisma.user.create({ data: { email: 'a@example.com', name: 'A', passwordHash: 'x' } });
  const other = await prisma.user.create({ data: { email: 'b@example.com', name: 'B', passwordHash: 'x' } });
  const workspace = await prisma.workspace.create({
    data: { name: 'W', members: { create: [{ userId: user.id, role: 'owner' }, { userId: other.id, role: 'member' }] } },
  });
  for (const userId of [user.id, other.id]) {
    await prisma.aiProviderConnection.create({
      data: { userId, provider: 'openrouter', apiKeyCiphertext: sealJson(context, { k: 1 }), apiKeyLast4: 'xxxx', status: 'connected' },
    });
  }
  const server = await prisma.mcpServer.create({
    data: {
      workspaceId: workspace.id, userId: user.id, name: 'Maths', slug: 'maths', transport: 'http', url: mcp.url, auth: 'header',
      secretCiphertext: sealJson(context, { headers: { authorization: 'Bearer t' } }), createdById: user.id,
    },
  });
  await refreshMcpServer(context, server.id);
  const project = await prisma.project.create({ data: { name: 'P', userId: user.id, workspaceId: workspace.id } });
  const agent = await prisma.agentProfile.create({
    data: { workspaceId: workspace.id, name: 'Calculator', systemPrompt: 'x', tools: ['mcp_maths_add'], provider: 'openrouter', model: 'm' },
  });
  const start = async (createdById: string) => {
    const task = await prisma.task.create({ data: { projectId: project.id, agentId: agent.id, title: 'T', description: 'Add 2 and 3', createdById } });
    const run = await prisma.agentRun.create({
      data: { taskId: task.id, projectId: project.id, agentId: agent.id, createdById, input: { title: 'T', description: 'Add 2 and 3', params: {} } },
    });
    return { id: run.id, outcome: await engine.processJob({ runId: run.id, kind: 'start', attempt: 0 }) };
  };

  const first = await start(user.id);
  expect(first.outcome.status).toBe('awaiting_approval');
  expect(mcp.state.calls).toHaveLength(0);
  await prisma.approvalRequest.updateMany({ where: { runId: first.id }, data: { status: 'approved', decidedByUserId: user.id } });
  await prisma.agentRun.update({ where: { id: first.id }, data: { status: 'running' } });
  expect((await engine.processJob({ runId: first.id, kind: 'resume', attempt: 0 })).status).toBe('completed');
  expect(mcp.state.calls).toEqual([{ a: 2, b: 3 }]);
  expect(await prisma.toolExecution.findFirstOrThrow({ where: { runId: first.id } })).toMatchObject({ status: 'succeeded', output: { text: '5' } });
  expect((await prisma.mcpServer.findUniqueOrThrow({ where: { id: server.id } })).testedAt).not.toBeNull();

  // The approval was for the old description of the tool.
  const second = await start(user.id);
  mcp.state.description = 'Something else';
  await refreshMcpServer(context, server.id);
  await prisma.approvalRequest.updateMany({ where: { runId: second.id }, data: { status: 'approved', decidedByUserId: user.id } });
  await prisma.agentRun.update({ where: { id: second.id }, data: { status: 'running' } });
  expect((await engine.processJob({ runId: second.id, kind: 'resume', attempt: 0 })).status).toBe('failed');
  expect(mcp.state.calls).toHaveLength(1);

  await prisma.mcpTool.updateMany({ data: { readOnly: true } });
  expect((await start(user.id)).outcome.status).toBe('completed');
  // The server is personal, so the run of someone else cannot use it.
  const foreign = await start(other.id);
  expect(foreign.outcome.status).toBe('failed');
  expect(mcp.state.calls).toHaveLength(2);
});

it('withdraws the tools of a server that stopped answering and brings them back later', async () => {
  const context: IntegrationContext = { prisma, env: { ...env }, key: parseEncryptionKey(TEST_ENCRYPTION_KEY) };
  const old = { lastCheckedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) };
  expect(await checkIntegrations(context)).toBe(0);
  const { url } = await prisma.mcpServer.findFirstOrThrow();
  await prisma.mcpServer.updateMany({ data: { ...old, url: 'http://127.0.0.1:9/mcp' } });
  expect(await checkIntegrations(context)).toBe(1);
  expect(await prisma.mcpServer.findFirstOrThrow()).toMatchObject({ connectedAt: null, lastError: expect.any(String) as string });
  await prisma.mcpServer.updateMany({ data: { ...old, url } });
  await checkIntegrations(context);
  const server = await prisma.mcpServer.findFirstOrThrow();
  expect(server.connectedAt).not.toBeNull();
  expect(server.lastError).toBeNull();
});
