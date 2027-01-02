import type { PrismaClient } from '@prisma/client';

/** A new installation gets one agent for everybody. After the first account exists, people decide themselves. */
export async function createFirstAgent(prisma: PrismaClient): Promise<void> {
  if ((await prisma.user.count()) > 0) return;
  if ((await prisma.agentProfile.count({ where: { workspaceId: null, system: false } })) > 0) return;
  await prisma.agentProfile.create({
    data: {
      name: 'General Assistant',
      description: 'General-purpose assistant.',
      systemPrompt:
        'You are a helpful general-purpose assistant inside OrchestAI. Answer clearly and concisely. Use the web_search tool when the user asks for current web information.',
      provider: 'auto',
      model: 'auto',
      temperature: 0.2,
      tools: ['web_search'],
    },
  });
}
