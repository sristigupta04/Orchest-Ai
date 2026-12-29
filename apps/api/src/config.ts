import { intEnv, requiredEnv } from '@orchestai/shared';
import { loadRootEnv } from '@orchestai/shared/env-file';

export interface ApiConfig {
  nodeEnv: string;
  host: string;
  port: number;
  webOrigins: string[];
  databaseUrl: string;
  authSecret: string;
  tokenTtlSeconds: number;
  rabbitmqUrl: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ApiConfig {
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    host: env.API_HOST?.trim() || '127.0.0.1',
    port: intEnv('API_PORT', 4000, env),
    webOrigins: (env.WEB_ORIGIN ?? 'http://localhost:3000,http://127.0.0.1:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    databaseUrl: requiredEnv('DATABASE_URL', env),
    authSecret: requiredEnv('AUTH_SECRET', env),
    tokenTtlSeconds: intEnv('AUTH_TOKEN_TTL_SECONDS', 86400, env),
    rabbitmqUrl: env.RABBITMQ_URL?.trim() || 'amqp://orchestai:orchestai_dev_password@127.0.0.1:5672',
  };
}

export function loadConfigWithEnvFile(): ApiConfig {
  loadRootEnv();
  return loadConfig(process.env);
}
