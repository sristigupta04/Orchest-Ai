#!/usr/bin/env node
/**
 * Runs the full verification pipeline:
 *   typecheck -> lint -> build -> test
 *
 * Requirements: dependencies installed, Docker infrastructure running
 * (PostgreSQL + RabbitMQ) and a test database (orchestai_test).
 *
 * Usage: npm run verify           (all steps)
 *        npm run verify -- --fast (skip tests)
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const fast = process.argv.includes('--fast');

const steps = [
  { name: 'typecheck', args: ['run', 'typecheck'] },
  { name: 'lint', args: ['run', 'lint'] },
  { name: 'build', args: ['run', 'build'] },
  ...(fast ? [] : [{ name: 'test', args: ['run', 'test'] }]),
];

const results = [];
for (const step of steps) {
  console.log(`\n========== ${step.name} ==========`);
  const started = Date.now();
  const result = spawnSync(isWindows ? 'npm.cmd' : 'npm', step.args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWindows,
  });
  const ok = result.status === 0;
  results.push({ name: step.name, ok, seconds: ((Date.now() - started) / 1000).toFixed(1) });
  if (!ok && step.name !== 'lint') {
    // Stop on the first hard failure so the cause is easy to read.
    break;
  }
}

console.log('\n========== summary ==========');
for (const item of results) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name.padEnd(10)} ${item.seconds}s`);
}
const failed = results.filter((item) => !item.ok);
if (failed.length > 0) {
  console.log(`\nVerification failed: ${failed.map((item) => item.name).join(', ')}`);
  process.exit(1);
}
if (results.length < steps.length) {
  console.log('\nVerification stopped early.');
  process.exit(1);
}
console.log('\nAll verification steps passed.');
