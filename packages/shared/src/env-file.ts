import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseEnv } from './env.js';

/**
 * Node-only .env file helpers (server and worker). Kept out of the main
 * barrel so the browser bundle never imports node:fs or node:path.
 */

export function findEnvFile(startDir: string = process.cwd()): string | null {
  let dir = resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Loads the nearest .env file (walking up from cwd) without overriding existing env vars. */
export function loadRootEnv(startDir: string = process.cwd()): string | null {
  const envPath = findEnvFile(startDir);
  if (!envPath) return null;
  const parsed = parseEnv(readFileSync(envPath, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return envPath;
}
