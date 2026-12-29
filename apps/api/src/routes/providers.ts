import type { FastifyInstance } from 'fastify';
import { activeRuntimeProvider, getProviderStatuses } from '@orchestai/shared';

export async function providerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/providers', { preHandler: app.authenticate }, async () => {
    const settings = await app.prisma.providerSetting.findMany({ orderBy: { provider: 'asc' } });
    return {
      providers: getProviderStatuses(process.env),
      activeRuntimeProvider: activeRuntimeProvider(process.env),
      settings: settings.map((setting) => ({
        provider: setting.provider,
        label: setting.label,
        baseUrl: setting.baseUrl,
        model: setting.model,
        apiKeyEnv: setting.apiKeyEnv,
        enabled: setting.enabled,
        isDefault: setting.isDefault,
        notes: setting.notes,
      })),
    };
  });
}
