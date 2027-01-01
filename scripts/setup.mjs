#!/usr/bin/env node
/**
 * One-time local setup:
 *   1. Creates .env from .env.example when missing
 *   2. Starts PostgreSQL and RabbitMQ with Docker Compose   (skip with --skip-infra)
 *   3. Generates the Prisma client, applies migrations and seeds demo data
 *
 * Usage: npm run setup
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skipInfra = process.argv.includes('--skip-infra');
const isWindows = process.platform === 'win32';

function run(command, args, options = {}) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWindows,
    ...options,
  });
  if (result.status !== 0) {
    console.error(`\nCommand failed: ${command} ${args.join(' ')}`);
    process.exit(result.status ?? 1);
  }
}

function runNpm(args) {
  run(isWindows ? 'npm.cmd' : 'npm', args);
}

// 1. .env -------------------------------------------------------------------
const envPath = resolve(root, '.env');
const examplePath = resolve(root, '.env.example');
if (!existsSync(envPath)) {
  if (!existsSync(examplePath)) {
    console.error('Missing .env.example. Cannot create .env.');
    process.exit(1);
  }
  copyFileSync(examplePath, envPath);
  const secret = randomBytes(32).toString('hex');
  const encryptionKey = randomBytes(32).toString('base64');
  const content = readFileSync(envPath, 'utf8')
    .replace(/^AUTH_SECRET=.*$/m, `AUTH_SECRET=${secret}`)
    .replace(/^CONNECTION_ENCRYPTION_KEY=.*$/m, `CONNECTION_ENCRYPTION_KEY=${encryptionKey}`);
  writeFileSync(envPath, content, 'utf8');
  console.log('Created .env from .env.example and generated local secrets.');
} else {
  console.log('.env already exists; keeping it.');
}

// 2. Infrastructure ---------------------------------------------------------
if (skipInfra) {
  console.log('\nSkipping Docker Compose (--skip-infra).');
} else {
  run('docker', ['compose', '-f', 'infra/docker/docker-compose.yml', '--env-file', '.env', 'up', '-d']);
  console.log('\nWaiting for PostgreSQL to accept connections...');
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const probe = spawnSync(
      'docker',
      ['exec', 'orchestai-postgres', 'pg_isready', '-U', 'orchestai', '-d', 'orchestai'],
      { cwd: root, stdio: 'ignore', shell: isWindows },
    );
    if (probe.status === 0) {
      ready = true;
      break;
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 2000));
  }
  if (!ready) {
    console.error('PostgreSQL did not become ready in time. Check "docker compose logs postgres".');
    process.exit(1);
  }
  console.log('PostgreSQL is ready.');
}

// 3. Database ----------------------------------------------------------------
if (!existsSync(resolve(root, 'node_modules'))) {
  console.log('\nInstalling npm dependencies...');
  runNpm(['install']);
}
runNpm(['run', 'db:generate']);
runNpm(['run', 'db:migrate']);
runNpm(['run', 'db:seed']);

console.log('\nSetup complete.');
console.log('Start the stack in three terminals:');
console.log('  npm run dev:api');
console.log('  npm run dev:worker');
console.log('  npm run dev:web');
console.log('Then open http://127.0.0.1:3000 and sign in with demo@orchestai.local / orchestai-demo');
