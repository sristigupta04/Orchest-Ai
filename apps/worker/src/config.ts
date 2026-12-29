import { intEnv, requiredEnv } from '@orchestai/shared';
import { loadRootEnv } from '@orchestai/shared/env-file';

export interface WorkerConfig {
  workerId: string;
  databaseUrl: string;
  rabbitmqUrl: string;
  concurrency: number;
  heartbeatMs: number;
  maxAttempts: number;
}

export function loadWorkerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  return {
    workerId: env.WORKER_ID?.trim() || 'worker-1',
    databaseUrl: requiredEnv('DATABASE_URL', env),
    rabbitmqUrl: env.RABBITMQ_URL?.trim() || 'amqp://orchestai:orchestai_dev_password@127.0.0.1:5672',
    concurrency: Math.min(10, Math.max(1, intEnv('WORKER_CONCURRENCY', 1, env))),
    heartbeatMs: Math.max(1000, intEnv('WORKER_HEARTBEAT_MS', 5000, env)),
    maxAttempts: Math.min(10, Math.max(1, intEnv('MAX_JOB_ATTEMPTS', 3, env))),
  };
}

export function loadWorkerConfigWithEnvFile(): WorkerConfig {
  loadRootEnv();
  return loadWorkerConfig(process.env);
}
