import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import type { RunJobPayload } from '@orchestai/shared';
import { buildApp } from '../../src/app.js';
import type { JobPublisher } from '../../src/rabbit.js';

/** Repository root (apps/api/test/integration -> repo root). */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** Reads the root .env file without overriding variables that are already set. */
export function readRootEnvFile(): Record<string, string> {
  const envPath = resolve(repoRoot, '.env');
  const result: Record<string, string> = {};
  if (!existsSync(envPath)) return result;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function mergedEnv(): Record<string, string | undefined> {
  return { ...readRootEnvFile(), ...process.env };
}

export function getTestDatabaseUrl(): string {
  const url = mergedEnv().TEST_DATABASE_URL;
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Copy .env.example to .env or export TEST_DATABASE_URL.');
  }
  if (!/\/[^/?]*test[^/?]*(\?|$)/i.test(url)) {
    throw new Error('TEST_DATABASE_URL must point to a dedicated test database (its name must contain "test").');
  }
  return url;
}

/** Applies Prisma migrations to the test database. */
export function prepareTestDatabase(): void {
  const result = spawnSync(process.execPath, ['scripts/prisma.mjs', 'migrate', 'deploy'], {
    cwd: repoRoot,
    env: { ...process.env, ...readRootEnvFile(), DATABASE_URL: getTestDatabaseUrl() },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed for the test database:\n${result.stdout}\n${result.stderr}`);
  }
}

export function createTestPrisma(): PrismaClient {
  return new PrismaClient({ datasourceUrl: getTestDatabaseUrl() });
}

const TEST_TABLES = [
  'GitHubOAuthState',
  'GitHubRepoSelection',
  'GitHubConnection',
  'AiProviderConnection',
  'ApprovalRequest',
  'ExecutionLog',
  'ToolExecution',
  'AgentRun',
  'Task',
  'Project',
  'AgentProfile',
  'Skill',
  'IntegrationSignIn',
  'McpServer',
  'PluginInstallation',
  'ToolDefinition',
  'ProviderSetting',
  'WorkerHeartbeat',
  'AuditEvent',
  'Workspace',
  'User',
];

/** Removes all rows from the test database tables. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const list = TEST_TABLES.map((table) => `"${table}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export const TEST_AUTH_SECRET = 'integration-test-secret-0123456789abcdef0123456789abcdef';

/** App with a fake queue, plus helpers to register people and call the API as them. */
export async function createTestApp(options: { fetchImpl?: typeof fetch; openSignUp?: boolean } = {}) {
  prepareTestDatabase();
  const prisma = createTestPrisma();
  await resetDatabase(prisma);
  const jobs: RunJobPayload[] = [];
  const app = await buildApp({
    config: {
      nodeEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      webOrigins: [],
      webUrl: 'http://web.test',
      databaseUrl: getTestDatabaseUrl(),
      authSecret: TEST_AUTH_SECRET,
      tokenTtlSeconds: 3600,
      rabbitmqUrl: 'amqp://unused',
      encryptionKey: Buffer.alloc(32, 5).toString('base64'),
      allowLocalAiEndpoints: false,
      openSignUp: options.openSignUp ?? true,
      trustProxy: false,
      github: null,
    },
    prisma,
    publisher: {
      publish: async (job: RunJobPayload) => void jobs.push(job),
      check: async () => ({ ok: true, detail: 'fake' }),
      close: async () => undefined,
    } as unknown as JobPublisher,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  await app.ready();

  async function person(name: string) {
    const email = `${name}@example.com`;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { name: `${name} test`, email, password: 'password-123' },
    });
    const { token, user } = response.json() as { token: string; user: { id: string } };
    return {
      id: user.id,
      email,
      token,
      async call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object, workspaceId?: string) {
        const result = await app.inject({
          method,
          url,
          headers: { authorization: `Bearer ${token}`, ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}) },
          ...(payload ? { payload } : {}),
        });
        return { status: result.statusCode, body: result.json() };
      },
    };
  }
  return { app, prisma, jobs, person, close: async () => { await app.close(); await prisma.$disconnect(); } };
}
export type TestApp = Awaited<ReturnType<typeof createTestApp>>;
export type Person = Awaited<ReturnType<TestApp['person']>>;
