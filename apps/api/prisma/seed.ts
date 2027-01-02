/**
 * Development seed script. Safe to run repeatedly (upserts only).
 * Contains no real credentials: the demo account password is local-only
 * and can be overridden with SEED_USER_PASSWORD.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { activeRuntimeProvider, cloudflareEnv, defaultToolRegistry, MOCK_MODEL } from '@orchestai/shared';
import { loadRootEnv } from '@orchestai/shared/env-file';

loadRootEnv();

const prisma = new PrismaClient();

const useCloudflare = activeRuntimeProvider() === 'cloudflare';
const cloudflare = cloudflareEnv();
const agentModel = useCloudflare
  ? { provider: 'cloudflare', model: cloudflare.model }
  : { provider: 'mock', model: MOCK_MODEL };

async function seedTools(): Promise<void> {
  for (const tool of defaultToolRegistry.list()) {
    await prisma.toolDefinition.upsert({
      where: { name: tool.name },
      create: {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Prisma.InputJsonValue,
        permissions: tool.permissions,
        requiresApproval: tool.requiresApproval,
        enabled: tool.enabled,
        requiredEnv: tool.requiredEnv,
      },
      update: {
        description: tool.description,
        inputSchema: tool.inputSchema as Prisma.InputJsonValue,
        permissions: tool.permissions,
        requiredEnv: tool.requiredEnv,
      },
    });
  }
}

async function seedProviders(): Promise<void> {
  const setting = {
    label: 'Cloudflare Workers AI',
    model: cloudflare.model,
    apiKeyEnv: 'CLOUDFLARE_API_TOKEN',
    isDefault: useCloudflare,
  };
  await prisma.providerSetting.upsert({
    where: { provider: 'cloudflare' },
    create: { provider: 'cloudflare', enabled: true, notes: 'Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.', ...setting },
    update: setting,
  });
  await prisma.providerSetting.upsert({
    where: { provider: 'mock' },
    create: {
      provider: 'mock',
      label: 'Mock provider (local development)',
      baseUrl: null,
      model: MOCK_MODEL,
      apiKeyEnv: null,
      enabled: true,
      isDefault: !useCloudflare,
      notes: 'Deterministic local provider. No credentials or network calls are needed.',
    },
    update: { isDefault: !useCloudflare },
  });
  await prisma.providerSetting.upsert({
    where: { provider: 'anthropic' },
    create: {
      provider: 'anthropic',
      label: 'Anthropic-compatible Messages API',
      baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
      model: process.env.ANTHROPIC_MODEL || null,
      apiKeyEnv: 'ANTHROPIC_API_KEY',
      enabled: true,
      isDefault: false,
      notes: 'Real provider. Set ANTHROPIC_API_KEY to enable. Model and base URL can be changed per agent profile.',
    },
    update: {},
  });
}

async function main(): Promise<void> {
  await seedTools();
  await seedProviders();

  const email = (process.env.SEED_USER_EMAIL || 'demo@orchestai.local').trim().toLowerCase();
  const password = process.env.SEED_USER_PASSWORD || 'orchestai-demo';
  if (process.env.NODE_ENV === 'production' && !process.env.SEED_USER_PASSWORD) {
    throw new Error('The demo password is public. Set SEED_USER_PASSWORD, or skip the seed and create the first account in the web app.');
  }
  const existingUser = await prisma.user.findUnique({ where: { email } });
  const user =
    existingUser ??
    (await prisma.user.create({
      data: {
        email,
        name: 'Demo User',
        passwordHash: await bcrypt.hash(password, 10),
        role: 'admin',
      },
    }));

  const membership = await prisma.workspaceMember.findFirst({
    where: { userId: user.id, workspace: { kind: 'personal' } },
  });
  const workspaceId =
    membership?.workspaceId ??
    (
      await prisma.workspace.create({
        data: {
          name: `${user.name}'s workspace`,
          kind: 'personal',
          members: { create: { userId: user.id, role: 'owner' } },
        },
      })
    ).id;

  let agent = await prisma.agentProfile.findFirst({ where: { name: 'General Assistant', workspaceId: null } });
  if (!agent) {
    agent = await prisma.agentProfile.create({
      data: {
        name: 'General Assistant',
        description:
          'General-purpose assistant.',
        systemPrompt:
          'You are a helpful general-purpose assistant inside OrchestAI. Answer clearly and concisely. Use the web_search tool when the user asks for current web information.',
        ...agentModel,
        temperature: 0.2,
        tools: ['web_search'],
        enabled: true,
      },
    });
  }

  // An installation seeded before Cloudflare was the default still has this agent on the mock provider.
  if (useCloudflare && cloudflare.credentials && agent.provider === 'mock') {
    agent = await prisma.agentProfile.update({ where: { id: agent.id }, data: agentModel });
  }

  const existingProject = await prisma.project.findFirst({
    where: { userId: user.id, name: 'Getting Started' },
  });
  const project =
    existingProject ??
    (await prisma.project.create({
      data: {
        name: 'Getting Started',
        description: 'Sample project for trying tasks, approvals and execution monitoring.',
        config: { defaultAgentId: agent.id, maxAttempts: 3 },
        userId: user.id,
        workspaceId,
      },
    }));

  console.log('Seed complete:');
  console.log(`  User:    ${user.email} (password: ${existingUser ? 'unchanged' : password})`);
  console.log(`  Agent:   ${agent.name} (${agent.provider}/${agent.model})`);
  console.log(`  Project: ${project.name} (${project.id})`);
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
