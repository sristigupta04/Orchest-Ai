import { describe, expect, it, vi } from 'vitest';
import { ToolError, defaultToolRegistry, webSearchTool } from '../src/index.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const okTavilyBody = {
  query: 'ai orchestration',
  answer: 'Short answer',
  results: [
    { title: 'Result A', url: 'https://example.com/a', content: 'Snippet A', score: 0.91 },
    { title: 'Result B', url: 'https://example.com/b', content: 'Snippet B' },
  ],
};

describe('web_search tool', () => {
  it('is registered with approval required and Tavily configuration', () => {
    expect(webSearchTool.name).toBe('web_search');
    expect(webSearchTool.requiresApproval).toBe(true);
    expect(webSearchTool.requiredEnv).toEqual(['TAVILY_API_KEY']);
    expect(defaultToolRegistry.get('web_search')).toBe(webSearchTool);
    expect(defaultToolRegistry.missingConfig('web_search', {})).toEqual(['TAVILY_API_KEY']);
    expect(defaultToolRegistry.missingConfig('web_search', { TAVILY_API_KEY: 'tvly-key' })).toEqual([]);
  });

  it('validates its input schema before calling the network', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(
      webSearchTool.execute({ query: '' }, { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl }),
    ).rejects.toMatchObject({ code: 'TOOL_INVALID_INPUT', retryable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns TOOL_NOT_CONFIGURED without a TAVILY_API_KEY and never fabricates results', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(
      webSearchTool.execute({ query: 'anything' }, { env: {}, fetchImpl }),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_CONFIGURED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('calls the Tavily API and normalizes the results', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, okTavilyBody);
    }) as unknown as typeof fetch;

    const result = await webSearchTool.execute(
      { query: 'ai orchestration', maxResults: 2 },
      { env: { TAVILY_API_KEY: 'tvly-test-key' }, fetchImpl },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.tavily.com/search');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tvly-test-key');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      query: 'ai orchestration',
      max_results: 2,
      search_depth: 'basic',
    });

    expect(result.output).toEqual({
      provider: 'tavily',
      query: 'ai orchestration',
      answer: 'Short answer',
      results: [
        { title: 'Result A', url: 'https://example.com/a', snippet: 'Snippet A', score: 0.91 },
        { title: 'Result B', url: 'https://example.com/b', snippet: 'Snippet B', score: null },
      ],
    });
    expect(result.summary).toContain('2 result(s)');
  });

  it('reports provider HTTP errors and empty results as tool errors', async () => {
    const failing = vi.fn(async () => jsonResponse(502, { detail: 'bad gateway' })) as unknown as typeof fetch;
    await expect(
      webSearchTool.execute({ query: 'x' }, { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl: failing }),
    ).rejects.toMatchObject({ code: 'TOOL_PROVIDER_ERROR', retryable: true });

    const empty = vi.fn(async () => jsonResponse(200, { results: [] })) as unknown as typeof fetch;
    await expect(
      webSearchTool.execute({ query: 'x' }, { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl: empty }),
    ).rejects.toMatchObject({ code: 'TOOL_EMPTY_RESULT' });
  });

  it('maps network failures to a retryable ToolError', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const error = await webSearchTool
      .execute({ query: 'x' }, { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    expect(error).toMatchObject({ code: 'TOOL_PROVIDER_ERROR', retryable: true });
  });
});
