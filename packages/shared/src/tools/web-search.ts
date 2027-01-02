import { z } from 'zod';
import { intEnv } from '../env.js';
import { ToolError, type OrchestTool, type ToolExecutionContext, type ToolResult } from './types.js';

export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const DEFAULT_TAVILY_API_URL = 'https://api.tavily.com';
export const DEFAULT_TAVILY_TIMEOUT_MS = 15000;

export const webSearchInputSchema = z.object({
  query: z.string().trim().min(1, 'query is required').max(400, 'query is too long'),
  // Models sometimes send odd values for optional fields. Use the default instead of failing the run.
  maxResults: z.number().int().min(1).max(10).optional().catch(undefined),
  topic: z.enum(['general', 'news']).optional().catch(undefined),
  timeRange: z.enum(['day', 'week', 'month', 'year']).optional().catch(undefined),
});

const webSearchOutputSchema = z.object({
  provider: z.literal('tavily'),
  query: z.string(),
  answer: z.string().nullable(),
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string(),
      score: z.number().nullable(),
      publishedDate: z.string().nullable(),
    }),
  ),
  note: z.string().optional(),
});

export type WebSearchInput = z.infer<typeof webSearchInputSchema>;

export interface TavilyResult {
  title: string;
  url: string;
  snippet: string;
  score: number | null;
  /** Only news searches return a date. */
  publishedDate: string | null;
}

export interface WebSearchOutput {
  provider: 'tavily';
  query: string;
  answer: string | null;
  results: TavilyResult[];
  note?: string;
}

interface TavilyRawResult {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
  published_date?: string | null;
}

interface TavilyRawResponse {
  query?: string;
  answer?: string | null;
  results?: TavilyRawResult[];
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/**
 * Real web search using the Tavily Search API.
 * When TAVILY_API_KEY is missing the tool reports TOOL_NOT_CONFIGURED and
 * never returns fabricated results.
 */
export const webSearchTool: OrchestTool = {
  name: WEB_SEARCH_TOOL_NAME,
  version: '1',
  owner: 'OrchestAI',
  access: 'read',
  timeoutMs: 60000,
  maxPerHour: 30,
  inputValidator: webSearchInputSchema,
  outputValidator: webSearchOutputSchema,
  description:
    'Search the public web and return ranked results with titles, URLs and short snippets. When the question is about news, announcements or a recent period, always set topic to "news" and timeRange to that period; those results include their publication date.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The search query.', minLength: 1, maxLength: 400 },
      maxResults: {
        type: 'integer',
        description: 'Number of results to return (1-10). Defaults to 5.',
        minimum: 1,
        maximum: 10,
        default: 5,
      },
      topic: {
        type: 'string',
        enum: ['general', 'news'],
        description: 'Use "news" for recent events and announcements. Defaults to "general".',
      },
      timeRange: {
        type: 'string',
        enum: ['day', 'week', 'month', 'year'],
        description: 'Only return pages from this recent period.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  permissions: ['network:outbound', 'provider:tavily'],
  requiresApproval: true,
  enabled: true,
  requiredEnv: ['TAVILY_API_KEY'],
  isConfigured: (env) => Boolean(env.TAVILY_API_KEY && env.TAVILY_API_KEY.trim().length > 0),

  async execute(input: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const parsed = webSearchInputSchema.safeParse(input);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
        .join('; ');
      throw new ToolError('TOOL_INVALID_INPUT', `Invalid input for web_search: ${details}`);
    }

    const apiKey = context.env.TAVILY_API_KEY?.trim();
    if (!apiKey) {
      throw new ToolError(
        'TOOL_NOT_CONFIGURED',
        'Web search provider (Tavily) is not configured. Set TAVILY_API_KEY in the environment to enable web_search.',
      );
    }

    const baseUrl = (context.env.TAVILY_API_URL?.trim() || DEFAULT_TAVILY_API_URL).replace(/\/+$/, '');
    const timeoutMs = intEnv('TAVILY_TIMEOUT_MS', DEFAULT_TAVILY_TIMEOUT_MS, context.env);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    context.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const fetchImpl = context.fetchImpl ?? fetch;

    try {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/search`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            query: parsed.data.query,
            max_results: parsed.data.maxResults ?? 5,
            search_depth: 'basic',
            ...(parsed.data.topic ? { topic: parsed.data.topic } : {}),
            ...(parsed.data.timeRange ? { time_range: parsed.data.timeRange } : {}),
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new ToolError('TOOL_TIMEOUT', `Web search timed out after ${timeoutMs} ms`, {
            retryable: true,
            cause: error,
          });
        }
        throw new ToolError(
          'TOOL_PROVIDER_ERROR',
          `Web search request failed: ${error instanceof Error ? error.message : String(error)}`,
          { retryable: true, cause: error },
        );
      }

      if (!response.ok) {
        // Tavily uses these two codes when the plan or the spending limit is used up.
        if (response.status === 432 || response.status === 433) {
          throw new ToolError('TOOL_QUOTA_EXHAUSTED', 'The Tavily search limit of this account is used up.');
        }
        const bodyText = await response.text().catch(() => '');
        throw new ToolError(
          'TOOL_PROVIDER_ERROR',
          `Tavily search failed with HTTP ${response.status}${bodyText ? `: ${truncate(bodyText, 300)}` : ''}`,
          { retryable: response.status >= 500 || response.status === 429 },
        );
      }

      const json = (await response.json()) as TavilyRawResponse;
      const results: TavilyResult[] = (json.results ?? []).map((item) => ({
        title: item.title ?? '',
        url: item.url ?? '',
        snippet: truncate(item.content ?? '', 600),
        score: typeof item.score === 'number' ? item.score : null,
        publishedDate: item.published_date ?? null,
      }));
      const output: WebSearchOutput = {
        provider: 'tavily',
        query: json.query ?? parsed.data.query,
        answer: typeof json.answer === 'string' ? json.answer : null,
        results,
        ...(results.length === 0 ? { note: 'Nothing was found. Try other words or a longer timeRange, or say that nothing was found.' } : {}),
      };
      return {
        output,
        summary: `Web search returned ${results.length} result(s) for "${parsed.data.query}".`,
      };
    } finally {
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', onExternalAbort);
    }
  },
};
