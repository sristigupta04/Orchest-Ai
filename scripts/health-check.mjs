#!/usr/bin/env node
/**
 * Checks the local OrchestAI stack.
 * - API liveness and readiness (PostgreSQL + RabbitMQ)
 * - Web app availability (optional)
 * - RabbitMQ management UI (optional)
 *
 * Exit code 0 when the API is live and ready, 1 otherwise.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile() {
  const envPath = resolve(root, '.env');
  const result = {};
  if (!existsSync(envPath)) return result;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    result[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return result;
}

const fileEnv = readEnvFile();
const env = { ...fileEnv, ...process.env };
const apiBase = `http://${env.API_HOST?.trim() || '127.0.0.1'}:${env.API_PORT || 4000}`;
const webBase = `http://127.0.0.1:${env.WEB_PORT || 3000}`;
const rabbitManagement = (env.RABBITMQ_MANAGEMENT_URL || 'http://127.0.0.1:15672').replace(/\/+$/, '');

async function checkHttp(url, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

function line(label, ok, detail) {
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${label.padEnd(22)} ${detail}`);
}

const results = [];

const health = await checkHttp(`${apiBase}/health`);
line('API /health', health.ok, health.ok ? `HTTP ${health.status}` : health.error || `HTTP ${health.status}`);
results.push({ name: 'api-live', ok: health.ok });

const ready = await checkHttp(`${apiBase}/health/ready`);
if (ready.ok) {
  const body = await fetch(`${apiBase}/health/ready`).then((response) => response.json());
  const db = body.checks?.database;
  const queue = body.checks?.queue;
  line('PostgreSQL (via API)', Boolean(db?.ok), db?.detail ?? 'no detail');
  line('RabbitMQ (via API)', Boolean(queue?.ok), queue?.detail ?? 'no detail');
  results.push({ name: 'database', ok: Boolean(db?.ok) });
  results.push({ name: 'queue', ok: Boolean(queue?.ok) });
} else {
  line('API /health/ready', false, ready.error || `HTTP ${ready.status} (is the API running? run "npm run dev:api")`);
  results.push({ name: 'api-ready', ok: false });
}

const web = await checkHttp(webBase);
line('Web app', web.ok, web.ok ? `HTTP ${web.status}` : `not reachable (optional in dev: npm run dev:web)`);

const rabbit = await checkHttp(`${rabbitManagement}/api/overview`);
line('RabbitMQ management', rabbit.ok || rabbit.status === 401, rabbit.ok || rabbit.status === 401 ? 'reachable' : 'not reachable');

const failed = results.filter((item) => !item.ok);
if (failed.length > 0) {
  console.log(`\n${failed.length} required check(s) failed: ${failed.map((item) => item.name).join(', ')}`);
  process.exit(1);
}
console.log('\nAll required checks passed.');
