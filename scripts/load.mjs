#!/usr/bin/env node
/**
 * Measures a running stack: 20 people read lists and pages at the same time while the worker works through queued runs.
 * It uses the mock model, so it makes no AI calls. It leaves one test account with its data behind.
 *
 *   npm run test:load
 *
 * Start the API with TRUST_PROXY=127.0.0.1 for this. Then each simulated person has an own address,
 * and the limit of 1,000 requests per minute and address works as it does for real people.
 *
 * LOAD_API_URL default http://127.0.0.1:4000   LOAD_PEOPLE default 20   LOAD_SECONDS default 20   LOAD_RUNS default 60
 */
const api = (process.env.LOAD_API_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const people = Number(process.env.LOAD_PEOPLE || 20);
const seconds = Number(process.env.LOAD_SECONDS || 20);
const runs = Number(process.env.LOAD_RUNS || 60);
let token = '';

async function call(method, path, { body, person = 0 } = {}) {
  const begin = performance.now();
  const response = await fetch(api + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      'x-forwarded-for': `10.0.${Math.floor(person / 250)}.${(person % 250) + 1}`,
    },
    body: body && JSON.stringify(body),
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json, ms: performance.now() - begin };
}
const create = async (path, body) => {
  const { status, json } = await call('POST', path, { body });
  if (status !== 201) throw new Error(`POST ${path} answered ${status}: ${JSON.stringify(json)}`);
  return json;
};
const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]?.toFixed(0) ?? '-';

const id = Date.now().toString(36);
token = (await create('/auth/register', { name: 'Load test', email: `load-${id}@example.com`, password: `pw-${id}-${id}` })).token;
const { project } = await create('/projects', { name: 'Load test' });
const { agent } = await create('/agents', { name: 'Load test', systemPrompt: 'You are a test agent.', provider: 'mock', model: 'mock-orchestrator', tools: [] });

const queueBegin = performance.now();
const queued = await Promise.all(
  Array.from({ length: runs }, (_, index) => create('/tasks', { projectId: project.id, agentId: agent.id, title: `Load ${index + 1}`, description: 'Say hello' })),
);
const queuedIn = performance.now() - queueBegin;
const ids = new Set(queued.map(({ run }) => run.id));

const paths = ['/dashboard/stats', '/tasks', '/runs?limit=50', '/projects', '/agents', '/approvals?status=pending&limit=50', '/notifications', '/usage', `/runs/${queued[0].run.id}`];
const times = new Map(paths.map((path) => [path, []]));
const bad = new Map();
let allDone = 0;
const stop = performance.now() + seconds * 1000;
const watch = async () => {
  while (allDone === 0 && performance.now() < stop + 60_000) {
    const { json } = await call('GET', '/runs?limit=100', { person: 9999 });
    const open = (json?.runs ?? []).filter((run) => ids.has(run.id) && !['completed', 'failed'].includes(run.status));
    if (json && open.length === 0) {
      allDone = performance.now();
      return json.runs.filter((run) => ids.has(run.id) && run.status === 'completed').length;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return 0;
};
const read = async (person) => {
  for (let turn = person; performance.now() < stop; turn += 1) {
    const path = paths[turn % paths.length];
    const { status, ms } = await call('GET', path, { person });
    times.get(path).push(ms);
    if (status !== 200) bad.set(`${status} ${path}`, (bad.get(`${status} ${path}`) ?? 0) + 1);
    // A person needs time to read. Without it, one address would pass the request limit.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const [completed] = await Promise.all([watch(), ...Array.from({ length: people }, (_, person) => read(person))]);

const all = [...times.values()].flat().sort((a, b) => a - b);
console.log(`${all.length} reads by ${people} people in ${seconds} s: ${(all.length / seconds).toFixed(0)} per second`);
console.log(`all pages: half under ${at(all, 0.5)} ms, 95% under ${at(all, 0.95)} ms, 99% under ${at(all, 0.99)} ms, slowest ${at(all, 1)} ms`);
for (const [path, list] of times) {
  list.sort((a, b) => a - b);
  console.log(`  ${path.replace(/c[a-z0-9]{20,}/, ':id').padEnd(40)} half ${at(list, 0.5)} ms, 95% ${at(list, 0.95)} ms`);
}
console.log(`${runs} runs queued in ${(queuedIn / 1000).toFixed(1)} s, ${completed} completed after ${((allDone - queueBegin) / 1000).toFixed(1)} s`);
for (const [what, count] of bad) console.log(`PROBLEM ${count} x ${what}`);
if (bad.size > 0 || completed !== runs) process.exitCode = 1;
