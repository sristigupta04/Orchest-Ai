import { describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  MOCK_MODEL,
  MockProvider,
  OpenAIProvider,
  ProviderError,
  activeRuntimeProvider,
  cloudflareEnv,
  createProvider,
  getProviderStatuses,
} from '../src/index.js';

describe('mock provider', () => {
  const provider = new MockProvider();

  it('is always configured and needs no credentials', () => {
    expect(provider.isConfigured()).toBe(true);
    expect(provider.configSummary().configured).toBe(true);
  });

  it('returns a deterministic response when no tool is requested', async () => {
    const response = await provider.complete({
      system: 'sys',
      model: '',
      messages: [{ role: 'user', content: 'Summarize orchestration' }],
    });
    expect(response.provider).toBe('mock');
    expect(response.model).toBe(MOCK_MODEL);
    expect(response.toolCalls).toEqual([]);
    expect(response.stopReason).toBe('end_turn');
    expect(response.content).toContain('Mock provider response');
    expect(response.content).toContain('Summarize orchestration');
  });

  it('requests web_search when the task asks for a search and the tool is offered', async () => {
    const response = await provider.complete({
      system: 'sys',
      model: MOCK_MODEL,
      tools: [
        {
          name: 'web_search',
          description: 'search',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      messages: [{ role: 'user', content: 'Search: latest AI orchestration trends' }],
    });
    expect(response.stopReason).toBe('tool_use');
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0].name).toBe('web_search');
    expect(response.toolCalls[0].input.query).toBe('latest AI orchestration trends');
  });

  it('does not request a tool when web_search is not offered', async () => {
    const response = await provider.complete({
      system: 'sys',
      model: MOCK_MODEL,
      messages: [{ role: 'user', content: 'Search: latest AI orchestration trends' }],
    });
    expect(response.toolCalls).toEqual([]);
    expect(response.stopReason).toBe('end_turn');
  });

  it('summarizes tool results in the follow-up response', async () => {
    const response = await provider.complete({
      system: 'sys',
      model: MOCK_MODEL,
      tools: [{ name: 'web_search', description: 'search', inputSchema: {} }],
      messages: [
        { role: 'user', content: 'Search: x' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'mock_call_1', name: 'web_search', input: { query: 'x' } }],
        },
        { role: 'tool', toolCallId: 'mock_call_1', name: 'web_search', content: '{"results":["a"]}' },
      ],
    });
    expect(response.toolCalls).toEqual([]);
    expect(response.content).toContain('Mock provider summary based on tool results');
    expect(response.content).toContain('{"results":["a"]}');
  });
});

describe('anthropic provider', () => {
  const okBody = {
    model: 'claude-test-model',
    stop_reason: 'tool_use',
    content: [
      { type: 'text', text: 'Let me search.' },
      { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: { query: 'orchestration' } },
    ],
    usage: { input_tokens: 12, output_tokens: 8 },
  };

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }

  it('reports not configured when API key is missing', async () => {
    const provider = new AnthropicProvider({ baseUrl: 'https://example.invalid' });
    expect(provider.isConfigured()).toBe(false);
    expect(provider.configSummary().missing).toEqual(['API key connection']);
    await expect(
      provider.complete({ system: 's', model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', retryable: false });
  });

  it('sends an Anthropic Messages request and maps the response', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, okBody);
    }) as unknown as typeof fetch;

    const provider = new AnthropicProvider({
      apiKey: 'sk-test-key',
      baseUrl: 'https://gateway.example.test/',
      defaultModel: 'fallback-model',
      fetchImpl,
    });
    expect(provider.isConfigured()).toBe(true);

    const response = await provider.complete({
      system: 'You are a test agent.',
      model: 'claude-from-agent',
      temperature: 0.2,
      maxTokens: 256,
      tools: [{ name: 'web_search', description: 'Search the web', inputSchema: { type: 'object' } }],
      messages: [
        { role: 'user', content: 'Search orchestration' },
        {
          role: 'assistant',
          content: 'ok',
          toolCalls: [{ id: 'call_1', name: 'web_search', input: { query: 'a' } }],
        },
        { role: 'tool', toolCallId: 'call_1', name: 'web_search', content: 'result text' },
      ],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://gateway.example.test/v1/messages');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test-key');
    expect(headers['anthropic-version']).toBe('2023-06-01');

    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe('claude-from-agent');
    expect(body.max_tokens).toBe(256);
    expect(body.temperature).toBe(0.2);
    expect(body.system).toBe('You are a test agent.');
    expect(body.tools).toEqual([{ name: 'web_search', description: 'Search the web', input_schema: { type: 'object' } }]);
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Search orchestration' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 'call_1', name: 'web_search', input: { query: 'a' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'result text' }] },
    ]);

    expect(response.content).toBe('Let me search.');
    expect(response.stopReason).toBe('tool_use');
    expect(response.provider).toBe('anthropic');
    expect(response.model).toBe('claude-test-model');
    expect(response.usage).toEqual({ inputTokens: 12, outputTokens: 8 });
    expect(response.toolCalls).toEqual([{ id: 'toolu_1', name: 'web_search', input: { query: 'orchestration' } }]);
  });

  it('marks 5xx and 429 errors as retryable and 4xx as permanent', async () => {
    const make = (status: number) =>
      new AnthropicProvider({
        apiKey: 'sk-test-key',
        baseUrl: 'https://gateway.example.test',
        fetchImpl: vi.fn(async () => jsonResponse(status, { error: 'nope' })) as unknown as typeof fetch,
      });
    const request = { system: 's', model: 'm', messages: [{ role: 'user' as const, content: 'hi' }] };

    await expect(make(500).complete(request)).rejects.toMatchObject({ retryable: true, status: 500 });
    await expect(make(429).complete(request)).rejects.toMatchObject({ retryable: true, status: 429 });
    await expect(make(401).complete(request)).rejects.toMatchObject({ retryable: false, status: 401 });
    await expect(make(400).complete(request)).rejects.toBeInstanceOf(ProviderError);
  });

  it('reports network failures as retryable', async () => {
    const provider = new AnthropicProvider({
      apiKey: 'sk-test-key',
      baseUrl: 'https://gateway.example.test',
      fetchImpl: vi.fn(async () => {
        throw new Error('connect ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    await expect(
      provider.complete({ system: 's', model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NETWORK_ERROR', retryable: true });
  });
});

describe('openai-compatible provider', () => {
  it('sends a chat completion request with a per-user key and maps tool calls', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          model: 'gpt-test',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'github_read_file', arguments: '{"path":"README.md"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const provider = new OpenAIProvider({
      apiKey: 'sk-user-key',
      baseUrl: 'https://llm.example.test/v1/',
      fetchImpl,
    });
    const response = await provider.complete({
      system: 'sys',
      model: 'gpt-test',
      maxTokens: 128,
      messages: [
        { role: 'user', content: 'read the readme' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c0', name: 'github_list_files', input: { path: 'src' } }] },
        { role: 'tool', toolCallId: 'c0', name: 'github_list_files', content: '{"entries":[]}' },
      ],
      tools: [{ name: 'github_read_file', description: 'Read', inputSchema: { type: 'object' } }],
    });
    expect(calls[0].url).toBe('https://llm.example.test/v1/chat/completions');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer sk-user-key');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe('gpt-test');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'read the readme' });
    expect(body.messages[2].tool_calls[0].function.name).toBe('github_list_files');
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c0', content: '{"entries":[]}' });
    expect(body.tools[0].type).toBe('function');
    expect(response.stopReason).toBe('tool_use');
    expect(response.toolCalls).toEqual([{ id: 'call_1', name: 'github_read_file', input: { path: 'README.md' } }]);
    expect(response.usage).toEqual({ inputTokens: 20, outputTokens: 5 });
    expect(response.provider).toBe('openai');
  });

  it('reports not configured when the key is missing', async () => {
    const provider = new OpenAIProvider({ baseUrl: 'https://llm.example.test/v1' });
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.complete({ system: 's', model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
  });
});

describe('provider factory', () => {
  it('defaults to Cloudflare at runtime and needs an explicit key for real providers', () => {
    expect(activeRuntimeProvider({})).toBe('cloudflare');
    expect(activeRuntimeProvider({ LLM_PROVIDER: 'mock' })).toBe('mock');
    expect(activeRuntimeProvider({ LLM_PROVIDER: 'anthropic' })).toBe('anthropic');
    expect(activeRuntimeProvider({ LLM_PROVIDER: 'openai' })).toBe('openai');
    const anthropic = createProvider('anthropic', { env: {} });
    expect(anthropic).toBeInstanceOf(AnthropicProvider);
    expect(anthropic.isConfigured()).toBe(false);
    expect(createProvider('mock', { env: {} })).toBeInstanceOf(MockProvider);
    // An env key alone never configures a run provider.
    expect(createProvider('anthropic', { env: { ANTHROPIC_API_KEY: 'sk-env-key' } }).isConfigured()).toBe(false);
    expect(createProvider('anthropic', { env: {}, apiKey: 'sk-user-key' }).isConfigured()).toBe(true);
  });

  it('reports provider status without leaking secrets', () => {
    const statuses = getProviderStatuses({ ANTHROPIC_API_KEY: 'sk-secret-value' });
    const anthropic = statuses.find((status) => status.name === 'anthropic');
    expect(anthropic?.configured).toBe(true);
    expect(JSON.stringify(statuses)).not.toContain('sk-secret-value');
    expect(getProviderStatuses({}).find((status) => status.name === 'anthropic')?.missing).toEqual([
      'API key connection',
    ]);
    expect(statuses.map((status) => status.name)).toEqual(['cloudflare', 'mock', 'anthropic', 'openai']);
  });
});

describe('Cloudflare Workers AI', () => {
  const accountId = '0123456789abcdef0123456789abcdef';
  const env = { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: 'cf-secret-token' };
  const ask = { system: '', model: '@cf/google/gemma-4-26b-a4b-it', messages: [{ role: 'user' as const, content: 'hi' }] };
  const withReply = (status: number, body: unknown) => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
    const provider = createProvider('cloudflare', {
      ...cloudflareEnv(env).credentials!,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    return { provider, fetchImpl };
  };

  it('needs a valid account ID and a token, and names what is missing', () => {
    expect(cloudflareEnv({}).missing).toEqual(['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
    expect(cloudflareEnv({ ...env, CLOUDFLARE_ACCOUNT_ID: '../../other' }).credentials).toBeNull();
    expect(cloudflareEnv(env).credentials?.baseUrl).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`);
    expect(JSON.stringify(getProviderStatuses(env))).not.toContain('cf-secret-token');
  });

  // Reply shapes below were copied from real Workers AI responses.
  it('reads a tool call and the neurons used', async () => {
    const { provider, fetchImpl } = withReply(200, {
      model: ask.model,
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: 't1', type: 'function', function: { name: 'web_search', arguments: '{"query": "capital of Peru"}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 71, completion_tokens: 55, neurons: 2.145 },
    });
    const response = await provider.complete(ask);
    expect(response.toolCalls[0]).toMatchObject({ name: 'web_search', input: { query: 'capital of Peru' } });
    expect(response.usage).toEqual({ inputTokens: 71, outputTokens: 55, neurons: 2.145 });
    expect(fetchImpl.mock.calls[0][0]).toMatch(/\/ai\/v1\/chat\/completions$/);
  });

  it('does not retry when the free allowance is used up, but does when Cloudflare is busy', async () => {
    const error = (code: number, message: string) => ({ errors: [{ message, code }], success: false, result: {}, messages: [] });
    await expect(
      withReply(429, error(3036, 'you have used up your daily free allocation of 10,000 neurons')).provider.complete(ask),
    ).rejects.toMatchObject({ code: 'PROVIDER_QUOTA_EXHAUSTED', retryable: false });
    await expect(withReply(429, error(3040, 'Capacity temporarily exceeded')).provider.complete(ask)).rejects.toMatchObject({
      retryable: true,
    });
    await expect(withReply(403, error(5035, 'not available on the Workers Free plan')).provider.complete(ask)).rejects.toMatchObject({
      code: 'PROVIDER_PAID_MODEL',
      retryable: false,
    });
  });

  it('lists only models that can use tools', async () => {
    const { provider, fetchImpl } = withReply(200, {
      result: [
        { name: '@cf/a', properties: [{ property_id: 'function_calling', value: 'true' }] },
        { name: '@cf/guard', properties: [{ property_id: 'context_window', value: '8000' }] },
      ],
    });
    expect((await provider.testConnection()).models).toEqual(['@cf/a']);
    expect(fetchImpl.mock.calls[0][0]).toContain(`/accounts/${accountId}/ai/models/search?`);
  });
});
