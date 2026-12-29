#!/usr/bin/env node
/**
 * Runs the Prisma CLI for apps/api with the root .env loaded.
 * Usage: node scripts/prisma.mjs <prisma args...>
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(root, '.env');

if (existsSync(envPath)) {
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
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const prismaCli = resolve(root, 'node_modules/prisma/build/index.js');
if (!existsSync(prismaCli)) {
  console.error('Prisma CLI not found. Run "npm install" first.');
  process.exit(1);
}

const child = spawn(process.execPath, [prismaCli, ...process.argv.slice(2)], {
  cwd: resolve(root, 'apps/api'),
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code) => process.exit(code ?? 1));
