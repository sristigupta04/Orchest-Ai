#!/usr/bin/env node
/**
 * Removes build output and caches from the workspace.
 * Usage: npm run clean
 */
import { existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const targets = [
  'apps/api/dist',
  'apps/worker/dist',
  'apps/web/.next',
  'packages/shared/dist',
  'packages/config/dist',
  'apps/api/.tsbuildinfo',
  'apps/worker/.tsbuildinfo',
  'apps/web/.tsbuildinfo',
  'packages/shared/.tsbuildinfo',
  'packages/config/.tsbuildinfo',
  'apps/web/out',
  'coverage',
  'apps/api/coverage',
  'apps/worker/coverage',
  'packages/shared/coverage',
];

let removed = 0;
for (const target of targets) {
  const fullPath = resolve(root, target);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { recursive: true, force: true });
    console.log(`removed ${target}`);
    removed += 1;
  }
}

console.log(removed === 0 ? 'Nothing to clean.' : `Clean complete. Removed ${removed} path(s).`);
