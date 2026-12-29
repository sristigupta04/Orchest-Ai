import { z } from 'zod';
import { intEnv } from '../env.js';
import { ToolError, type OrchestTool, type ToolExecutionContext, type ToolResult } from './types.js';

export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const DEFAULT_TAVILY_API_URL = 'https://api.tavily.com';
export const DEFAULT_TAVILY_TIMEOUT_MS = 15000;

export const webSearchInputSchema = z.object({
  query: z.string().trim().min(1, 'query is required').max(400, 'query is too long'),
  maxResults: z.number().int().min(1).max(10).optional(),
});

export type WebSearchInput = z.infer<typeof webSearchInputSchema>;

export interface TavilyResult {
  title: string;
  url: string;
  snippet: string;
  score: number | null;
}

export interface WebSearchOutput {
  provider: 'tavily';
  query: string;
  answer: string | null;
  results: TavilyResult[];
}

interface TavilyRawResult {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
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
  description:
    'Search the public web with Tavily and return ranked results with titles, URLs and short snippets.',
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
      }));
      if (results.length === 0) {
        throw new ToolError('TOOL_EMPTY_RESULT', `Tavily returned no results for query "${parsed.data.query}".`);
      }

      const output: WebSearchOutput = {
        provider: 'tavily',
        query: json.query ?? parsed.data.query,
        answer: typeof json.answer === 'string' ? json.answer : null,
        results,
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
