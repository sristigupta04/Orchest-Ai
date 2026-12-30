import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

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
  'ToolDefinition',
  'ProviderSetting',
  'WorkerHeartbeat',
  'User',
];

/** Removes all rows from the test database tables. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const list = TEST_TABLES.map((table) => `"${table}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export const TEST_AUTH_SECRET = 'integration-test-secret-0123456789abcdef0123456789abcdef';
