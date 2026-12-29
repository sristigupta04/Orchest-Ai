import type { Prisma, PrismaClient } from '@prisma/client';
import { defaultToolRegistry } from '@orchestai/shared';

/**
 * Ensures every tool registered in code has a ToolDefinition row.
 * Admin overrides (enabled / requiresApproval) are preserved on update.
 */
export async function syncToolDefinitions(prisma: PrismaClient): Promise<void> {
  for (const tool of defaultToolRegistry.list()) {
    const inputSchema = tool.inputSchema as Prisma.InputJsonValue;
    await prisma.toolDefinition.upsert({
      where: { name: tool.name },
      create: {
        name: tool.name,
        description: tool.description,
        inputSchema,
        permissions: tool.permissions,
        requiresApproval: tool.requiresApproval,
        enabled: tool.enabled,
        requiredEnv: tool.requiredEnv,
      },
      update: {
        description: tool.description,
        inputSchema,
        permissions: tool.permissions,
        requiredEnv: tool.requiredEnv,
      },
    });
  }
}
