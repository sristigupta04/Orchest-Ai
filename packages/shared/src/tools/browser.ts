import { tmpdir } from 'node:os';
import type { Locator, Page, Route } from 'playwright-core';
import { z } from 'zod';
import { createSafeFetch } from '../ssrf.js';
import { ToolError, type OrchestTool, type ToolExecutionContext } from './types.js';
import { assertAddressKnown, assertDomainAllowed, type WebAccess } from './web-access.js';
import { assertPageStatus, pageOutputSchema, requireWeb, shapePage, webAddressSchema, type PageOutput } from './web-page.js';

const SESSION_MS = 45000;
const MAX_REQUESTS = 300;
const READING = new Set(['GET', 'HEAD', 'OPTIONS']);

const describeError = (error: unknown) => (error instanceof Error ? error.message.split('\n')[0]!.slice(0, 200) : String(error));

interface Session {
  page: Page;
  /** Lets requests through that can change something. */
  allowChanges(): void;
  blocked(): number;
}

/**
 * Starts a fresh browser for one call, so nothing is shared between runs. The browser itself has no network:
 * its proxy leads nowhere, and every request is answered by our own protected fetch. So private addresses,
 * the domain rules and the ban on changes also hold for what a page does by itself.
 */
async function withBrowser<T>(context: ToolExecutionContext, work: (session: Session) => Promise<T>): Promise<T> {
  const web = requireWeb(context);
  const executablePath = context.env.BROWSER_EXECUTABLE_PATH?.trim();
  if (!executablePath) throw new ToolError('TOOL_NOT_CONFIGURED', 'No browser is set up. Set BROWSER_EXECUTABLE_PATH on the worker.');
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({
      executablePath,
      headless: true,
      chromiumSandbox: context.env.BROWSER_NO_SANDBOX !== 'true',
      proxy: { server: 'http://127.0.0.1:9', bypass: '<-loopback>' },
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
      // The browser must not see the keys of the worker.
      env: { HOME: tmpdir(), PATH: process.env.PATH ?? '' },
    })
    .catch((error: unknown) => {
      throw new ToolError('TOOL_NOT_CONFIGURED', `The browser did not start: ${describeError(error)}`, { cause: error });
    });
  const close = () => void browser.close().catch(() => undefined);
  context.signal?.addEventListener('abort', close, { once: true });
  const timer = setTimeout(close, SESSION_MS);
  try {
    const session = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
      locale: 'en-US',
    });
    let changesAllowed = false;
    let requests = 0;
    let blocked = 0;
    const fetchImpl =
      (context.fetchImpl as unknown as ReturnType<typeof createSafeFetch> | undefined) ??
      createSafeFetch({ maxBytes: 5_000_000 });

    const answer = async (route: Route): Promise<void> => {
      const request = route.request();
      const method = request.method();
      requests += 1;
      if (requests > MAX_REQUESTS || ['media', 'font'].includes(request.resourceType())) return route.abort();
      if (!READING.has(method) && !changesAllowed) {
        blocked += 1;
        return route.abort();
      }
      const isPage = request.isNavigationRequest();
      if (isPage) assertDomainAllowed(request.url(), web);
      const headers = Object.fromEntries(
        Object.entries(await request.allHeaders()).filter(([name]) => !name.startsWith(':') && name !== 'accept-encoding' && name !== 'host'),
      );
      let url = request.url();
      let response = await fetchImpl(url, {
        method,
        headers,
        body: READING.has(method) ? undefined : (request.postDataBuffer() as unknown as Uint8Array<ArrayBuffer> | null),
      });
      let setCookie = response.headers.getSetCookie().join('\n');
      for (let step = 0; response.status >= 300 && response.status < 400 && response.headers.get('location') && step < 5; step += 1) {
        url = new URL(response.headers.get('location')!, url).href;
        if (isPage) {
          // The browser opens the next address itself, which brings it back here with the right origin.
          const target = JSON.stringify(url).replaceAll('<', '\\u003c');
          return route.fulfill({
            status: 200,
            headers: { 'content-type': 'text/html', ...(setCookie ? { 'set-cookie': setCookie } : {}) },
            body: `<script>location.replace(${target})</script>`,
          });
        }
        response = await fetchImpl(url, { headers });
        setCookie = response.headers.getSetCookie().join('\n');
      }
      const answerHeaders = Object.fromEntries(
        [...response.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie'].includes(name)),
      );
      await route.fulfill({
        status: response.status,
        headers: { ...answerHeaders, ...(setCookie ? { 'set-cookie': setCookie } : {}) },
        body: Buffer.from(await response.arrayBuffer()),
      });
    };
    await session.route('**/*', (route) => answer(route).catch(() => route.abort().catch(() => undefined)));
    await session.routeWebSocket(/.*/, (socket) => void socket.close());

    const page = await session.newPage();
    page.setDefaultTimeout(8000);
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined));
    session.on('page', (popup) => popup !== page && void popup.close().catch(() => undefined));
    return await work({ page, allowChanges: () => (changesAllowed = true), blocked: () => blocked });
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (context.signal?.aborted) throw error;
    throw new ToolError('PAGE_UNREADABLE', `The browser could not finish: ${describeError(error)}`, { cause: error });
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener('abort', close);
    await browser.close().catch(() => undefined);
  }
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
}

async function openPage(page: Page, url: string, web: WebAccess): Promise<void> {
  assertDomainAllowed(url, web);
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch((error: unknown) => {
    throw new ToolError('PAGE_UNREADABLE', `The page could not be opened: ${describeError(error)}`, { cause: error });
  });
  await settle(page);
  assertPageStatus(response?.status() ?? 200);
}

const formSchema = z.object({
  fields: z.array(z.object({ label: z.string(), type: z.string(), options: z.array(z.string()).optional() })),
  buttons: z.array(z.string()),
});
interface Snapshot {
  title: string;
  text: string;
  links: Array<{ text: string; url: string }>;
  forms: Array<z.infer<typeof formSchema>>;
  challenge: boolean;
}

/** Runs inside the page, and reads only what a person would see. */
const SNAPSHOT = `(() => {
  const seen = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const clean = (t) => (t || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const own = (l) => { const c = l.cloneNode(true); c.querySelectorAll('input,select,textarea,button').forEach((x) => x.remove()); return c.textContent; };
  const label = (e) => clean([...(e.labels || [])].map(own).join(' ') || e.getAttribute('aria-label') || e.placeholder || e.name);
  const links = new Map();
  for (const a of document.querySelectorAll('a[href]')) {
    const url = a.href.split('#')[0];
    if (/^https?:/.test(url) && seen(a) && clean(a.innerText) && !links.has(url)) links.set(url, { text: clean(a.innerText), url });
  }
  const forms = [...document.querySelectorAll('form')].filter(seen).slice(0, 5).map((form) => ({
    fields: [...form.elements].filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|image|reset)$/.test(e.type) && seen(e)).slice(0, 30)
      .map((e) => ({ label: label(e), type: e.type, ...(e.tagName === 'SELECT' ? { options: [...e.options].slice(0, 30).map((o) => clean(o.text)) } : {}) })),
    buttons: [...form.querySelectorAll('button,input[type=submit]')].filter(seen).slice(0, 5).map((b) => clean(b.innerText || b.value)),
  }));
  const challenge = Boolean(document.querySelector('iframe[src*="captcha"],iframe[src*="challenges.cloudflare.com"],.g-recaptcha,.h-captcha,.cf-turnstile'));
  return { title: document.title, text: document.body ? document.body.innerText : '', links: [...links.values()], forms, challenge };
})()`;

export const browserOutputSchema = pageOutputSchema.extend({
  forms: z.array(formSchema),
  /** Stored file of the run. */
  screenshotFileId: z.string().optional(),
});
type BrowserOutput = z.infer<typeof browserOutputSchema>;

async function describePage(session: Session, context: ToolExecutionContext, options: { offset?: number; screenshot?: boolean }): Promise<BrowserOutput> {
  const { page } = session;
  const snapshot = (await page.evaluate(SNAPSHOT)) as Snapshot;
  const shaped: PageOutput = shapePage(
    {
      url: page.url(),
      title: snapshot.title || null,
      publishedDate: null,
      text: snapshot.text.replace(/\n{3,}/g, '\n\n').trim(),
      links: snapshot.links,
    },
    options.offset,
  );
  const notes = [
    shaped.note,
    snapshot.challenge && 'This page asks for a check that a person must do. Do not try to get around it.',
    session.blocked() > 0 && 'The page tried to send data. That was blocked, so a part may be missing.',
  ].filter(Boolean);
  let screenshotFileId: string | undefined;
  if (options.screenshot && context.saveFile) {
    const data = await page.screenshot({ type: 'jpeg', quality: 70 });
    screenshotFileId = await context.saveFile({ name: `${new URL(page.url()).hostname}.jpg`, mimeType: 'image/jpeg', data });
  }
  return { ...shaped, forms: snapshot.forms, ...(notes.length ? { note: notes.join(' ') } : {}), ...(screenshotFileId ? { screenshotFileId } : {}) };
}

async function firstVisible(candidates: Locator[]): Promise<Locator | null> {
  for (const candidate of candidates) {
    for (const match of (await candidate.all()).slice(0, 5)) if (await match.isVisible()) return match;
  }
  return null;
}

const common = {
  owner: 'OrchestAI',
  timeoutMs: SESSION_MS + 15000,
  enabled: true,
  requiredEnv: ['BROWSER_EXECUTABLE_PATH'],
  isConfigured: (env: Record<string, string | undefined>) => Boolean(env.BROWSER_EXECUTABLE_PATH?.trim()),
  outputValidator: browserOutputSchema,
};

const readSchema = z.object({
  url: webAddressSchema,
  clicks: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
  screenshot: z.boolean().optional().catch(undefined),
  offset: z.number().int().min(0).max(5_000_000).optional().catch(undefined),
});

export const browserReadTool: OrchestTool = {
  ...common,
  name: 'browser_read',
  version: '1',
  access: 'read',
  maxPerHour: 40,
  description:
    'Open a page in a real browser and return its visible text, links and forms. Slower than read_web_page, so use it only when a page needs JavaScript, when something must be clicked first, or for a screenshot. It cannot send data.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Full address of the page.' },
      clicks: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 5,
        description: 'Visible texts of links, tabs or buttons to click one after the other before reading.',
      },
      screenshot: { type: 'boolean', description: 'Also save a picture of the page for the people who read this run.' },
      offset: { type: 'integer', minimum: 0, description: 'Where to go on reading a long page.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  inputValidator: readSchema,
  permissions: ['network:outbound', 'browser:read'],
  requiresApproval: false,
  authorize: (input, web) => assertAddressKnown((input as { url: string }).url, web),

  async execute(input, context) {
    const { url, clicks = [], screenshot, offset } = readSchema.parse(input);
    return withBrowser(context, async (session) => {
      const { page } = session;
      await openPage(page, url, requireWeb(context));
      for (const text of clicks) {
        const target = await firstVisible([
          page.getByRole('button', { name: text }),
          page.getByRole('tab', { name: text }),
          page.getByRole('link', { name: text }),
          page.getByText(text),
        ]);
        if (!target) throw new ToolError('PAGE_UNREADABLE', `There is nothing to click with the text "${text}".`);
        await target.click();
        await settle(page);
      }
      const output = await describePage(session, context, { offset, screenshot });
      return { output, summary: `Read ${new URL(output.url).hostname} in the browser${clicks.length ? ` after ${clicks.length} clicks` : ''}.` };
    });
  },
};

const submitSchema = z.object({
  url: webAddressSchema,
  fields: z.array(z.object({ label: z.string().trim().min(1).max(120), value: z.string().max(5000) })).min(1).max(30),
  button: z.string().trim().min(1).max(120),
});

export const browserSubmitFormTool: OrchestTool = {
  ...common,
  name: 'browser_submit_form',
  version: '1',
  access: 'write',
  maxPerHour: 20,
  description:
    'Fill in a form on a public page and send it. A person sees the address and every value first and has to agree. Call browser_read first to get the exact field labels and the button text. It does not work with passwords, payment data or checks for humans.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Address of the page with the form.' },
      fields: {
        type: 'array',
        items: {
          type: 'object',
          properties: { label: { type: 'string' }, value: { type: 'string', description: 'For checkboxes: yes or no.' } },
          required: ['label', 'value'],
          additionalProperties: false,
        },
      },
      button: { type: 'string', description: 'Text of the button that sends the form.' },
    },
    required: ['url', 'fields', 'button'],
    additionalProperties: false,
  },
  inputValidator: submitSchema,
  permissions: ['network:outbound', 'browser:submit'],
  requiresApproval: true,
  // A person reads the address before it is opened, so the domain rules are enough.
  authorize: (input, web) => assertDomainAllowed((input as { url: string }).url, web),

  async execute(input, context) {
    const { url, fields, button } = submitSchema.parse(input);
    return withBrowser(context, async (session) => {
      const { page } = session;
      await openPage(page, url, requireWeb(context)).catch((error: unknown) => {
        throw error instanceof ToolError ? new ToolError('PAGE_NOT_SENT', `${error.message} Nothing was sent.`, { cause: error }) : error;
      });
      const snapshot = (await page.evaluate(SNAPSHOT)) as Snapshot;
      if (snapshot.challenge) throw new ToolError('PAGE_NOT_SENT', 'This form asks for a check that only a person may do. Nothing was sent.');
      for (const { label, value } of fields) {
        const field = await firstVisible([
          page.getByLabel(label, { exact: true }),
          page.getByLabel(label),
          page.getByPlaceholder(label),
          page.locator(`[name=${JSON.stringify(label)}]`),
        ]);
        if (!field) throw new ToolError('PAGE_NOT_SENT', `The form has no field "${label}". Nothing was sent.`);
        const kind = await field.evaluate((element: unknown) => {
          const { tagName, type, autocomplete } = element as { tagName: string; type?: string; autocomplete?: string };
          return `${tagName} ${type} ${autocomplete}`.toLowerCase();
        });
        if (/password|file|cc-|one-time-code/.test(kind)) {
          throw new ToolError('PAGE_NOT_SENT', `"${label}" asks for a password, a file or payment data. Agents may not fill that in. Nothing was sent.`);
        }
        if (kind.startsWith('select')) await field.selectOption({ label: value });
        else if (/checkbox|radio/.test(kind)) await field.setChecked(/^(yes|true|on|1)$/i.test(value));
        else await field.fill(value);
      }
      const send = await firstVisible([page.getByRole('button', { name: button, exact: true }), page.getByRole('button', { name: button })]);
      if (!send) throw new ToolError('PAGE_NOT_SENT', `There is no button "${button}". Nothing was sent.`);
      session.allowChanges();
      await send.click();
      await settle(page);
      const output = await describePage(session, context, { screenshot: true });
      return { output, summary: `Sent the form on ${new URL(url).hostname}.` };
    });
  },
};
