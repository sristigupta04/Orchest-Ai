import { z } from 'zod';
import { extractText, INJECTION_NOTE, looksLikeInjection, MAX_DOCUMENT_BYTES, UnreadableDocumentError } from '../documents.js';
import { createSafeFetch, type SafeFetch } from '../ssrf.js';
import { ToolError, type OrchestTool, type ToolExecutionContext } from './types.js';
import { assertAddressKnown, assertDomainAllowed, type WebAccess } from './web-access.js';

/** Long texts come in parts, because the model sees about 12,000 characters per tool result. */
export const PAGE_PART_CHARS = 8000;
const MAX_LINKS = 40;
const MAX_REDIRECTS = 5;
export const PAGE_READER_AGENT = 'OrchestAI-PageReader/1.0';

export const webAddressSchema = z
  .string()
  .trim()
  .max(2000)
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'Use an address that starts with https://');

const linkSchema = z.object({ text: z.string(), url: z.string() });
export const pageOutputSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
  publishedDate: z.string().nullable(),
  text: z.string(),
  totalChars: z.number(),
  /** Pass it as "offset" to read on. */
  nextOffset: z.number().nullable(),
  links: z.array(linkSchema),
  note: z.string().optional(),
});
export type PageOutput = z.infer<typeof pageOutputSchema>;

export function requireWeb(context: ToolExecutionContext): WebAccess {
  if (!context.web) throw new ToolError('TOOL_NOT_CONFIGURED', 'This tool works only inside a run.');
  return context.web;
}

export function shapePage(page: Omit<PageOutput, 'totalChars' | 'nextOffset' | 'note'>, offset = 0): PageOutput {
  const text = page.text.slice(offset, offset + PAGE_PART_CHARS);
  const end = offset + text.length;
  return {
    ...page,
    text,
    links: page.links.slice(0, MAX_LINKS),
    totalChars: page.text.length,
    nextOffset: end < page.text.length ? end : null,
    ...(looksLikeInjection(text) ? { note: INJECTION_NOTE } : {}),
  };
}

/** Opens an address and follows redirects. Each step has to pass the network and domain rules. */
export async function openAddress(
  address: string,
  web: WebAccess,
  options: { signal?: AbortSignal; fetchImpl?: SafeFetch } = {},
): Promise<{ url: string; response: Response }> {
  const fetchImpl = options.fetchImpl ?? createSafeFetch({ maxBytes: MAX_DOCUMENT_BYTES });
  let url = address;
  for (let step = 0; step <= MAX_REDIRECTS; step += 1) {
    assertDomainAllowed(url, web);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { 'user-agent': PAGE_READER_AGENT, accept: 'text/html,application/pdf,text/*;q=0.9,*/*;q=0.5' },
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new ToolError('PAGE_UNREADABLE', `The page could not be opened: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const next = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !next) return { url, response };
    url = new URL(next, url).href;
  }
  throw new ToolError('PAGE_UNREADABLE', 'The page redirects too many times.');
}

export function assertPageStatus(status: number): void {
  if (status === 401 || status === 403 || status === 407 || status === 451) {
    throw new ToolError('PAGE_UNREADABLE', `The site refused access (${status}). Do not try to get around it. Use another source.`);
  }
  if (status === 404 || status === 410) throw new ToolError('PAGE_UNREADABLE', 'This page does not exist.');
  if (status === 429) throw new ToolError('PAGE_UNREADABLE', 'The site asks for fewer requests. Use another source.');
  if (status >= 400) throw new ToolError('PAGE_UNREADABLE', `The site answered with the error ${status}.`);
}

const inputSchema = z.object({
  url: webAddressSchema,
  offset: z.number().int().min(0).max(5_000_000).optional().catch(undefined),
});

export const readWebPageTool: OrchestTool = {
  name: 'read_web_page',
  version: '1',
  owner: 'OrchestAI',
  access: 'read',
  timeoutMs: 30000,
  maxPerHour: 120,
  description:
    'Open a web page or PDF and return its text and links. Use it after web_search to read the source itself. The address must come from the task, a search result or a page you have opened. For long pages, call it again with the returned nextOffset.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Full address of the page.' },
      offset: { type: 'integer', minimum: 0, description: 'Where to go on reading. Leave it out the first time.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  inputValidator: inputSchema,
  outputValidator: pageOutputSchema,
  permissions: ['network:outbound'],
  requiresApproval: false,
  enabled: true,
  requiredEnv: [],
  isConfigured: () => true,
  authorize: (input, web) => assertAddressKnown((input as { url: string }).url, web),

  async execute(input, context) {
    const { url: address, offset } = inputSchema.parse(input);
    const web = requireWeb(context);
    const { url, response } = await openAddress(address, web, {
      signal: context.signal,
      fetchImpl: context.fetchImpl as unknown as SafeFetch | undefined,
    });
    assertPageStatus(response.status);
    try {
      const data = Buffer.from(await response.arrayBuffer());
      const page = await extractText(data, response.headers.get('content-type') ?? 'text/html', { url });
      const output = shapePage({ url, ...page }, offset);
      return { output, summary: `Read ${output.text.length} characters from ${new URL(url).hostname}.` };
    } catch (error) {
      if (!(error instanceof UnreadableDocumentError)) throw error;
      throw new ToolError('PAGE_UNREADABLE', `${error.message} If the page needs JavaScript, try browser_read when you have it.`, { cause: error });
    }
  },
};
