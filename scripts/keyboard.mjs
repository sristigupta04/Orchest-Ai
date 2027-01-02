#!/usr/bin/env node
/**
 * Checks in a real browser what an automatic accessibility checker cannot see:
 * the focus stays where people work, no key does more than it should, and every page fits a narrow screen.
 * It uses the mock model, so it costs nothing. It makes one account and leaves it behind.
 *
 *   npm run test:keyboard
 *
 * E2E_WEB_URL             default http://127.0.0.1:3000
 * E2E_API_URL             default http://127.0.0.1:4000
 * BROWSER_EXECUTABLE_PATH a Chromium or Chrome program. Without it, the installed Google Chrome is used.
 */
import { chromium } from 'playwright-core';

const web = (process.env.E2E_WEB_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const api = (process.env.E2E_API_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const executablePath = process.env.BROWSER_EXECUTABLE_PATH;

let token = '';
async function call(path, body) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(answer)}`);
  return answer;
}

const session = await call('/auth/register', { name: 'Keyboard check', email: `keyboard-${Date.now().toString(36)}@example.com`, password: crypto.randomUUID() });
token = session.token;
const { agent } = await call('/agents', { name: 'Echo', description: 'Answers at once.', systemPrompt: 'Answer with one sentence.', provider: 'mock', model: 'mock', temperature: 0, tools: [] });
const { project } = await call('/projects', { name: 'Keyboard check', description: '' });
const { workflow } = await call('/workflows', { projectId: project.id, name: 'Keyboard check', templateId: 'meeting-notes' });
const { run } = await call('/tasks', { projectId: project.id, agentId: agent.id, title: 'Keyboard check', description: 'Say hello.' });

const browser = await chromium.launch(executablePath ? { executablePath, chromiumSandbox: false } : { channel: 'chrome' });
let failed = 0;
const result = (name, ok, note = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !note ? '' : `: ${note}`}`);
};
/** Each part has its own page, and all parts run at the same time. */
async function part(name, size, action) {
  const context = await browser.newContext({ viewport: size, reducedMotion: 'reduce' });
  await context.addInitScript(([key, user]) => {
    localStorage.setItem('orchestai.token', key);
    localStorage.setItem('orchestai.user', JSON.stringify(user));
  }, [token, session.user]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  try {
    await action(page);
  } catch (error) {
    result(name, false, error.message.split('\n')[0]);
  }
  await context.close();
}
const focus = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return 'nothing';
    return element.getAttribute('aria-label') || element.id || element.textContent.trim().slice(0, 40);
  });
/** Does something, waits for the page to settle, and checks that the focus is not lost. */
async function keeps(page, name, action, expected) {
  await action();
  await page.waitForTimeout(500);
  const where = await focus(page);
  result(name, where !== 'nothing' && (!expected || expected.test(where)), `focus is on ${where}`);
}
const DESKTOP = { width: 1360, height: 900 };

await Promise.all([
  part('Small-screen menu', { width: 640, height: 450 }, async (page) => {
    await page.goto(`${web}/dashboard`);
    const opener = page.getByRole('button', { name: 'Open navigation menu' });
    await opener.waitFor();
    const hidden = [];
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab');
      const box = await page.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
      if (box.right <= 0 || box.width === 0) hidden.push(await focus(page));
    }
    result('The closed menu takes no focus', hidden.length === 0, hidden.join(', '));
    await opener.focus();
    await keeps(page, 'The open menu has the focus', () => page.keyboard.press('Enter'), /Close navigation menu/);
    result('The page behind the menu is blocked', await page.locator('div[inert]').count() === 1);
    await keeps(page, 'Escape closes the menu and returns to its button', () => page.keyboard.press('Escape'), /Open navigation menu/);
    await page.keyboard.press('Enter');
    await keeps(page, 'A link in the menu leads into the page', async () => {
      await page.getByRole('link', { name: 'Tasks', exact: true }).focus();
      await page.keyboard.press('Enter');
      await page.waitForURL('**/tasks');
    }, /^main$/);
  }),

  part('Skip link and links in a page', DESKTOP, async (page) => {
    await page.goto(`${web}/runs`);
    await page.getByRole('link', { name: /Keyboard check/ }).first().waitFor();
    await page.keyboard.press('Tab');
    result('The first stop skips the menu', (await focus(page)) === 'Skip to content');
    await keeps(page, 'The skip link leads to the content', () => page.keyboard.press('Enter'), /^main$/);
    await keeps(page, 'The focus moves into a page opened from a list', async () => {
      await page.locator(`a[href="/runs/${run.id}"]`).first().focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(`**/runs/${run.id}`);
    });
    const status = page.getByRole('status').filter({ hasText: 'Run status' });
    await status.filter({ hasText: /completed/i }).waitFor({ timeout: 20_000 });
    result('The status of a run is announced', true);
  }),

  part('Chat', DESKTOP, async (page) => {
    await page.goto(`${web}/chat`);
    await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Echo' });
    await keeps(page, 'A new chat keeps the focus', async () => {
      await page.getByLabel('Your message').fill('Hello');
      await page.getByRole('button', { name: 'Send' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForURL('**/chat/*');
      await page.getByRole('log').getByText('Hello').first().waitFor();
    });
    await page.getByLabel('Your message', { exact: true }).waitFor({ timeout: 20_000 });
    await keeps(page, 'Send returns to the message field', async () => {
      await page.getByLabel('Your message').fill('Again');
      await page.getByRole('button', { name: 'Send' }).focus();
      await page.keyboard.press('Enter');
      await page.getByRole('log').getByText('Again').first().waitFor();
    }, /chat-message/);
    await page.getByLabel('Your message', { exact: true }).waitFor({ timeout: 20_000 });
    await page.route('**/conversations/*', (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"X","message":"Test failure"}}' }) : route.continue()));
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete chat' }).click();
    await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Test failure' }).waitFor();
    result('A failed delete is shown in its dialog', true);
  }),

  part('Workflow editor', DESKTOP, async (page) => {
    await page.goto(`${web}/workflows/${workflow.id}`);
    const steps = page.locator('.react-flow__node');
    await steps.first().waitFor();
    const before = await steps.count();
    const panel = page.getByRole('region', { name: /^(Steps|Settings of)/ });

    const add = page.getByLabel('Add a step');
    await add.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    result('One arrow key does not add a step', (await steps.count()) === before);
    await page.keyboard.press('Escape');

    await keeps(page, 'Opening a step moves to its settings', async () => {
      await panel.getByRole('button').nth(1).focus();
      await page.keyboard.press('Enter');
    }, /^Settings of/);
    const details = page.getByRole('button', { name: 'Details' });
    await details.focus();
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(300);
    result('Backspace outside the canvas deletes nothing', (await steps.count()) === before);
    await keeps(page, 'A step can be moved with a button', async () => {
      const place = () => steps.nth(1).evaluate((element) => element.style.transform);
      const old = await place();
      await page.getByRole('button', { name: 'Move right' }).click();
      await page.waitForTimeout(200);
      if ((await place()) === old) throw new Error('The step did not move.');
    });
    await keeps(page, 'Delete step keeps the focus', async () => {
      await page.getByRole('button', { name: 'Delete step' }).focus();
      await page.keyboard.press('Enter');
    }, /^Steps$/);
    result('The step is deleted', (await steps.count()) === before - 1);
    await keeps(page, 'The last Undo keeps the focus', async () => {
      const undo = page.getByRole('button', { name: 'Undo' });
      await undo.focus();
      while (await undo.isEnabled()) await page.keyboard.press('Enter');
    });
    result('Undo brings the step back', (await steps.count()) === before);

    await steps.nth(1).focus();
    await page.keyboard.press('Shift+Tab');
    const plain = await steps.nth(1).screenshot();
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    result('A step with the focus has an outline', outline === 'solid' && plain.length > 0, outline);
    await page.keyboard.press('Enter');
    await keeps(page, 'Escape on a step stays on the step', () => page.keyboard.press('Escape'), /:/);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Delete');
    await page.waitForTimeout(400);
    result('Delete on a step deletes it', (await steps.count()) === before - 1);
  }),

  ...['/dashboard /tasks/new /tasks /projects /runs /approvals /chat /workflows /notifications', `/agents /skills /knowledge /memory /tools /models /integrations /mcp /workflows/${workflow.id}`, `/usage /logs /workspace /settings /system /runs/${run.id} /projects/${project.id} /login /invite /does-not-exist`].map((paths) =>
    part('Narrow screen', { width: 320, height: 640 }, async (page) => {
      for (const path of paths.split(' ')) {
        await page.goto(web + path);
        await page.locator('h1').first().waitFor();
        await page.waitForTimeout(400);
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        const wide = await page.evaluate(() => [...document.querySelectorAll('main *')].filter((element) => element.getBoundingClientRect().right > innerWidth).slice(0, 3).map((element) => `${element.tagName} "${element.textContent.trim().slice(0, 30)}"`).join(', '));
        const title = await page.title();
        result(`${path.replace(/\/c[a-z0-9]{20,}$/, '/…')} fits 320 pixels and has a title`, width <= 320 && title.endsWith('| OrchestAI'), `${width} pixels, "${title}", too wide: ${wide}`);
      }
    }),
  ),
]);
await browser.close();
console.log(failed === 0 ? 'All checks passed.' : `${failed} checks failed.`);
process.exit(failed === 0 ? 0 : 1);
