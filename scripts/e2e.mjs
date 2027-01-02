#!/usr/bin/env node
/**
 * Plays the whole journey of a new user in a real browser against a running stack:
 * account, team, AI connection, skill, agents, tool rules, workflow, team task, approvals, results, logs and usage.
 * It makes real model calls and real web searches with whatever the stack is connected to, and leaves its data behind.
 *
 *   npm run test:e2e
 *
 * E2E_WEB_URL             default http://127.0.0.1:3000
 * BROWSER_EXECUTABLE_PATH a Chromium or Chrome program. Without it, the installed Google Chrome is used.
 * E2E_SCREENSHOTS         folder for a picture of each step
 * E2E_RESTART_WORKER      a command that kills and restarts the worker. With it, the journey also checks that a run survives this.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const web = (process.env.E2E_WEB_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const folder = process.env.E2E_SCREENSHOTS;
if (folder) mkdirSync(folder, { recursive: true });
const executablePath = process.env.BROWSER_EXECUTABLE_PATH;
const browser = await chromium.launch(executablePath ? { executablePath, chromiumSandbox: false } : { channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
page.setDefaultTimeout(10_000);
const problems = [];
page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
page.on('pageerror', (error) => problems.push(error.message));

let number = 0;
const started = Date.now();
async function step(name, action) {
  const begin = Date.now();
  number += 1;
  const note = await action();
  if (folder) await page.screenshot({ path: `${folder}/${String(number).padStart(2, '0')}.png`, fullPage: true });
  console.log(`ok ${String(number).padStart(2)}  ${name}${note ? `: ${note}` : ''} (${((Date.now() - begin) / 1000).toFixed(1)} s)`);
}
const button = (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = () => page.getByRole('dialog');
const open = async (path, title) => {
  await page.goto(web + path);
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
};
const runStatus = () => page.getByTestId('run-status');

/** Approves what waits on this run until the run has ended. */
async function decideUntilDone(limitMs, onTick) {
  const end = Date.now() + limitMs;
  const url = page.url();
  let approvals = 0;
  while (Date.now() < end) {
    const label = async (locator) => (await locator.allInnerTexts()).map((text) => text.trim().toLowerCase());
    const status = (await label(runStatus()))[0];
    if (['completed', 'failed', 'rejected', 'cancelled'].includes(status)) return { status, approvals };
    await onTick?.(status);
    if ([status, ...(await label(page.getByTestId('plan-step-status')))].includes('awaiting approval')) {
      await open('/approvals', 'Approvals');
      // The list can be empty for a moment when someone else, or an earlier click, decided.
      const approve = button(/^Approve /).first();
      if (await approve.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
        await approve.click();
        await dialog().getByRole('button', { name: /Approve/ }).click();
        await dialog().waitFor({ state: 'hidden' });
        approvals += 1;
      }
      await page.goto(url);
      await runStatus().waitFor();
    }
    await page.waitForTimeout(700);
  }
  throw new Error(`The run did not end within ${limitMs / 1000} s. Status: ${await runStatus().innerText()}`);
}

const id = Date.now().toString(36);
let taskUrl = '';
try {
  await step('Create an account', async () => {
    await page.goto(`${web}/login`);
    await page.getByRole('button', { name: 'Create account' }).first().click();
    await page.getByLabel('Name').fill('Journey Tester');
    await page.getByLabel('Email').fill(`journey-${id}@example.com`);
    await page.getByLabel('Password').fill(`pw-${id}-${id}`);
    await page.locator('form').getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();
  });
  await step('Create a team workspace', async () => {
    await button('New team').click();
    await dialog().getByLabel('Name').fill(`Cafe ${id}`);
    await button('Create workspace', dialog()).click();
    await dialog().waitFor({ state: 'hidden' });
    await page.locator('#workspace-switcher option:checked', { hasText: `Cafe ${id}` }).waitFor({ state: 'attached' });
  });
  await step('Test the AI connection', async () => {
    await open('/settings', 'Settings');
    await page.getByText(/^Set on the server/).waitFor();
    // Only the admin of the installation may test the shared account. The runs below prove it for everybody else.
    const test = button('Test shared account');
    if ((await test.count()) === 0) return 'the server has a shared account';
    await test.click();
    const result = page.getByText(/^Works\. \d+ models found/);
    await result.waitFor({ timeout: 40_000 });
    return result.innerText();
  });
  await step('Create a skill', async () => {
    await open('/skills', 'Skills');
    await button('New skill').first().click();
    await page.getByLabel('Name', { exact: true }).fill('short-report');
    await page.getByLabel('Description', { exact: true }).fill('How to write the final report. Use it when a task asks for a report or a summary.');
    await page.getByLabel('Instructions', { exact: true }).fill('Start with a heading "Answer" and one sentence. Then a heading "Facts" with at most five bullets. Each bullet ends with its source link. End with the line REPORT-FORMAT-1.');
    await button('Create skill').click();
    await dialog().waitFor({ state: 'hidden' });
    await page.getByText('short-report').first().waitFor();
  });
  const agent = (name, description, prompt, pick) =>
    step(`Create the agent ${name}`, async () => {
      await open('/agents', 'Agents');
      await button('New agent').first().click();
      await dialog().getByLabel('Name', { exact: true }).fill(name);
      await dialog().getByLabel('Description', { exact: true }).fill(description);
      await dialog().getByLabel('System instructions').fill(prompt);
      await pick(dialog());
      await dialog().getByRole('button', { name: /^(Create|Save)/ }).click();
      await dialog().waitFor({ state: 'hidden' });
      await page.getByText(name).first().waitFor();
    });
  await agent('Researcher', 'Finds facts on the web and names the sources.', 'You find facts with web_search. Search once or twice. Name the address of every source.', async (form) => {
    await form.getByLabel('Provider', { exact: true }).selectOption('auto');
    await form.getByRole('checkbox', { name: /^web_search/ }).check();
  });
  await agent('Writer', 'Writes reports from facts that others found. Has no web access.', 'You write clear, short texts. Use only facts you were given.', async (form) => {
    await form.getByLabel('Provider', { exact: true }).selectOption('auto');
    await form.getByRole('checkbox', { name: /short-report/ }).check();
  });
  await step('Set the rules for a tool', async () => {
    await open('/tools', 'Tools');
    const tool = page.getByTestId('tool-web_search');
    await tool.getByLabel('Calls per hour').first().fill('6');
    await button('Save', tool).click();
    await button('Save', tool).waitFor({ state: 'hidden' });
    if (!(await tool.getByRole('checkbox', { name: /Require approval/ }).first().isChecked())) throw new Error('Web search should need approval');
    return 'six searches per hour, each one approved by a person';
  });
  await step('Create a project', async () => {
    await open('/projects', 'Projects');
    await button('New project').first().click();
    await page.getByLabel('Name', { exact: true }).fill('New bakery');
    await page.getByRole('button', { name: /^Create/ }).last().click();
    await page.getByText('New bakery').first().waitFor();
  });
  await step('Create and publish a workflow', async () => {
    await open('/workflows', 'Workflows');
    await button('New workflow').first().click();
    await page.getByRole('radio', { name: /Meeting notes to tasks/ }).check();
    await dialog().getByRole('textbox', { name: 'Name' }).fill('Meeting notes');
    await button('Create', dialog()).click();
    await page.waitForURL(/workflows\/c/);
    await button('Publish').click();
    await dialog().getByRole('button', { name: 'Publish' }).click();
    await dialog().waitFor({ state: 'hidden' });
  });
  await step('Run the workflow with two parallel steps', async () => {
    await button('Run version 1').click();
    await page.getByLabel('Notes', { exact: true }).fill('Team call, 4 January. We open the bakery on 1 March. Ana orders the oven before 15 January. Ben asks the city about the permit, no date yet. Cara writes the menu by 20 January.');
    await dialog().getByRole('button', { name: /^(Run|Start)/ }).click();
    await page.waitForURL(/runs\//);
    await runStatus().waitFor();
    const { status } = await decideUntilDone(90_000);
    if (status !== 'completed') throw new Error(`Workflow run: ${status}`);
    const text = await page.locator('main').innerText();
    for (const word of ['Ana', 'Ben', 'Cara', '1 March']) if (!text.includes(word)) throw new Error(`The result does not mention ${word}`);
  });
  await step('Give a task to the team', async () => {
    await open('/tasks/new', 'New task');
    await page.getByRole('radio', { name: /A team of agents/ }).check();
    await page.getByLabel('Lead agent', { exact: true }).selectOption({ label: 'Writer (automatic model)' });
    for (const name of ['Researcher', 'Writer']) await page.getByRole('checkbox', { name, exact: true }).check();
    await page.getByLabel('Title (required)', { exact: true }).fill('VAT for a bakery');
    await page.getByLabel('Instructions (required)', { exact: true }).fill('We open a bakery in Lisbon. Find the VAT rate for bread in Portugal and the VAT rate for bread in Spain. Look up the two countries separately. Then write a short report that compares them and names the sources.');
    await button('Create task and run').click();
    await page.waitForURL(/runs\//);
    taskUrl = page.url();
    await runStatus().waitFor();
  });
  await step('Approve the plan, then each search, and watch the steps', async () => {
    const seen = new Set();
    let restarted = false;
    const { status, approvals } = await decideUntilDone(420_000, async (current) => {
      seen.add(current);
      const steps = await page.getByTestId('plan-step-status').allInnerTexts();
      for (const text of steps) seen.add(`step ${text.trim().toLowerCase()}`);
      if (process.env.E2E_RESTART_WORKER && !restarted && steps.some((text) => /running/i.test(text))) {
        restarted = true;
        const result = spawnSync(process.env.E2E_RESTART_WORKER, { shell: true, stdio: 'ignore' });
        seen.add(result.status === 0 ? 'worker killed and restarted' : 'worker restart failed');
      }
    });
    if (status !== 'completed') throw new Error(`Team run: ${status}`);
    return `${approvals} approvals. Seen: ${[...seen].join(', ')}`;
  });
  await step('Check the result', async () => {
    const text = await page.getByTestId('run-result').innerText();
    if (!/Portugal/.test(text) || !/Spain/.test(text) || !/\d+\s?%/.test(text)) throw new Error(`The result has no comparison: ${text.slice(0, 300)}`);
    // Models write a source as a link or as the plain name of a site.
    const links = await page.getByTestId('run-result').getByRole('link').evaluateAll((all) => all.map((link) => link.hostname));
    const sources = new Set([...links, ...(text.match(/[\w-]+\.(?:com|eu|org|net|es|pt|gov|global|app|co|info)\b/g) ?? [])]);
    if (sources.size === 0) throw new Error(`The result names no source: ${text.slice(0, 300)}`);
    return `${text.length} characters, ${sources.size} sources, ${text.includes('REPORT-FORMAT-1') ? 'followed the skill' : 'did not follow the skill'}`;
  });
  await step('Look at the logs', async () => {
    await open('/logs', 'Logs');
    await page.getByLabel(/^Search/).fill('VAT');
    await page.getByText(/VAT for a bakery/).first().waitFor();
  });
  await step('Look at the usage', async () => {
    await open('/usage', 'Usage');
    await page.getByLabel('Group by').selectOption('agent');
    await page.getByRole('rowheader', { name: 'Researcher' }).waitFor();
    return (await page.locator('main').innerText()).match(/[\d,.K]+ in, [\d,.K]+ out/)?.[0];
  });
  await step('Read the notifications', async () => {
    await open('/notifications', 'Notifications');
    await page.getByText('Finished: VAT for a bakery').waitFor();
  });
  await step('Sign out and in again, and find the result', async () => {
    await button('Sign out').click();
    await page.locator('form').getByLabel('Email').fill(`journey-${id}@example.com`);
    await page.getByLabel('Password').fill(`pw-${id}-${id}`);
    await page.locator('form').getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();
    await page.goto(taskUrl);
    await page.getByTestId('run-result').waitFor();
  });
  if (problems.length > 0) throw new Error(`The browser reported errors:\n${problems.join('\n')}`);
  console.log(`\nAll ${number} steps passed in ${Math.round((Date.now() - started) / 1000)} s.`);
} catch (error) {
  if (folder) await page.screenshot({ path: `${folder}/failed.png`, fullPage: true });
  console.error(`\nFAILED at step ${number}: ${error instanceof Error ? error.message : error}\nPage: ${page.url()}`);
  if (problems.length > 0) console.error(`Browser errors:\n${problems.join('\n')}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
