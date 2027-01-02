import { z } from 'zod';
import { createSafeFetch } from '../ssrf.js';
import { ToolError, type OrchestTool, type ToolExecutionContext } from './types.js';
import { assertAddressKnown, assertDomainAllowed } from './web-access.js';
import { requireWeb, webAddressSchema } from './web-page.js';

const MAX_ANSWER_BYTES = 1_000_000;

const common = {
  version: '1',
  owner: 'OrchestAI',
  timeoutMs: 30000,
  maxPerHour: 120,
  enabled: true,
  requiredEnv: [],
  isConfigured: () => true,
  permissions: ['network:outbound'],
  outputValidator: z.object({ status: z.number(), contentType: z.string().nullable(), body: z.unknown() }),
};

const getInput = z.object({ url: webAddressSchema, key: z.string().trim().max(60).optional().catch(undefined) });
const sendInput = getInput.extend({
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
  /** JSON, or a text that is sent as it is. */
  body: z.unknown().optional(),
});

async function request(input: z.infer<typeof getInput> & { method?: string; body?: unknown }, context: ToolExecutionContext) {
  const url = new URL(input.url);
  assertDomainAllowed(input.url, requireWeb(context));
  let hide = (text: string) => text;
  const headers: Record<string, string> = { accept: 'application/json, text/*;q=0.8', 'user-agent': 'OrchestAI/1.0' };
  if (input.key) {
    const key = await context.workspace?.apiKey(input.key);
    if (!key) throw new ToolError('PAGE_NOT_ALLOWED', `This workspace has no API key named "${input.key}".`);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== key.host) {
      throw new ToolError('PAGE_NOT_ALLOWED', `The API key "${input.key}" may only be sent to https://${key.host}.`);
    }
    headers[key.header] = key.value;
    // Some services repeat the request in their answer.
    const secret = key.value.replace(/^(Bearer|Basic|Token)\s+/i, '');
    hide = (text) => text.replaceAll(secret, '[hidden]');
  }
  let body: string | undefined;
  if (input.body !== undefined && input.body !== null && input.body !== '') {
    body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
    headers['content-type'] = typeof input.body !== 'string' || /^\s*[[{]/.test(body) ? 'application/json' : 'text/plain; charset=utf-8';
  }
  const fetchImpl = (context.fetchImpl ?? createSafeFetch({ maxBytes: MAX_ANSWER_BYTES })) as typeof fetch;
  let response: Response;
  try {
    response = await fetchImpl(input.url, { method: input.method ?? 'GET', headers, body, redirect: 'manual', signal: context.signal });
  } catch (error) {
    if (context.signal?.aborted) throw error;
    throw new ToolError('HTTP_FAILED', `The request failed: ${error instanceof Error ? error.message : String(error)}`, { retryable: true, cause: error });
  }
  if (response.status >= 300 && response.status < 400) {
    throw new ToolError('HTTP_FAILED', `The address moved to ${response.headers.get('location') ?? 'another place'}. Use the new address.`);
  }
  const text = hide(await response.text()).slice(0, MAX_ANSWER_BYTES);
  if (!response.ok) {
    throw new ToolError('HTTP_FAILED', `The service answered with the error ${response.status}: ${text.slice(0, 500)}`, {
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON. The text itself is the answer.
  }
  return {
    output: { status: response.status, contentType: response.headers.get('content-type'), body: parsed },
    summary: `${url.hostname} answered with ${response.status}.`,
  };
}

const urlProperty = { type: 'string', description: 'Full address, including the query.' };
const keyProperty = { type: 'string', description: 'Name of a saved API key, if the task names one.' };

export const httpGetTool: OrchestTool = {
  ...common,
  name: 'http_get',
  access: 'read',
  requiresApproval: false,
  description: 'Read data from a web service (API) with a GET request. For normal web pages use read_web_page. The address must come from the task.',
  inputSchema: { type: 'object', properties: { url: urlProperty, key: keyProperty }, required: ['url'], additionalProperties: false },
  inputValidator: getInput,
  authorize: (input, web) => assertAddressKnown((input as { url: string }).url, web),
  execute: (input, context) => request(getInput.parse(input), context),
};

export const httpSendTool: OrchestTool = {
  ...common,
  name: 'http_send',
  access: 'write',
  requiresApproval: true,
  description: 'Send data to a web service (API), or change or delete something there. A person has to approve each request.',
  inputSchema: {
    type: 'object',
    properties: {
      method: { type: 'string', enum: ['POST', 'PUT', 'PATCH', 'DELETE'] },
      url: urlProperty,
      body: { description: 'JSON object or text to send.' },
      key: keyProperty,
    },
    required: ['method', 'url'],
    additionalProperties: false,
  },
  inputValidator: sendInput,
  authorize: (input, web) => assertAddressKnown((input as { url: string }).url, web),
  execute: (input, context) => request(sendInput.parse(input), context),
};
