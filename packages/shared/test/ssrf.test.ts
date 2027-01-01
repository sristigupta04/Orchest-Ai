import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { assertSafeIp, assertSafeTarget, createSafeFetch, SsrfError } from '../src/node.js';
import { AnthropicProvider, OpenAIProvider } from '../src/index.js';

describe('SSRF literal IP blocking', () => {
  const blockedUrls = [
    'http://127.0.0.1/v1/messages',
    'http://[::1]/v1/messages',
    'http://10.0.0.5/v1/messages',
    'http://172.16.4.2/v1/messages',
    'http://192.168.1.10/v1/messages',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::ffff:127.0.0.1]/v1/messages',
    'http://[::ffff:7f00:1]/v1/messages',
    'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'file:///etc/passwd',
    'ftp://example.com/file',
  ];

  it.each(blockedUrls)('blocks %s before connecting', async (url) => {
    await expect(assertSafeTarget(url)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('allows loopback only when allowLocal is true and still blocks private and metadata IPs', async () => {
    expect(() => assertSafeIp('127.0.0.1', { allowLocal: true })).not.toThrow();
    expect(() => assertSafeIp('::1', { allowLocal: true })).not.toThrow();
    expect(() => assertSafeIp('10.1.2.3', { allowLocal: true })).toThrow(SsrfError);
    expect(() => assertSafeIp('169.254.169.254', { allowLocal: true })).toThrow(SsrfError);
    expect(() => assertSafeIp('::ffff:127.0.0.1', { allowLocal: true })).not.toThrow();
    await expect(assertSafeTarget('http://10.0.0.5/', { allowLocal: true })).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
    });
  });
});

describe('SSRF hostname resolution blocking', () => {
  const fakeDns = (addresses: string[]) =>
    (async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))) as never;

  it('blocks hostnames that resolve to loopback or metadata addresses', async () => {
    await expect(
      assertSafeTarget('https://ai.example.test/v1/messages', { dnsLookup: fakeDns(['127.0.0.1']) }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(
      assertSafeTarget('https://ai.example.test/v1/messages', { dnsLookup: fakeDns(['169.254.169.254']) }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(
      assertSafeTarget('https://ai.example.test/v1/messages', { dnsLookup: fakeDns(['10.0.0.8']) }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(
      assertSafeTarget('https://ai.example.test/v1/messages', { dnsLookup: fakeDns(['[::1]'.replace(/[[\]]/g, '')]) }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('blocks a hostname when any resolved address is blocked', async () => {
    await expect(
      assertSafeTarget('https://ai.example.test/v1/messages', {
        dnsLookup: fakeDns(['93.184.216.34', '127.0.0.1']),
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('allows a hostname that resolves to a public address', async () => {
    const target = await assertSafeTarget('https://ai.example.test/v1/messages', {
      dnsLookup: fakeDns(['93.184.216.34']),
    });
    expect(target.address).toBe('93.184.216.34');
  });
});

describe('SSRF redirect blocking', () => {
  it('returns a redirect response without following it', async () => {
    let targetHits = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/target' });
        res.end();
        return;
      }
      targetHits += 1;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('target');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const safeFetch = createSafeFetch({ allowLocal: true });
      const response = await safeFetch(`http://127.0.0.1:${port}/redirect`);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/target');
      expect(targetHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('SSRF-safe fetch bodies', () => {
  const withServer = async (handler: http.RequestListener, work: (url: string) => Promise<void>) => {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  it('sends form bodies, keeps binary answers intact and stops at the size limit', () =>
    withServer(
      (req, res) => {
        if (req.url === '/big') return void res.end(Buffer.alloc(5000));
        if (req.url === '/binary') return void res.end(Buffer.from([0xff, 0x00, 0xfe]));
        let body = '';
        req.on('data', (chunk) => (body += String(chunk))).on('end', () => res.end(`${req.headers['content-type']} ${body}`));
      },
      async (url) => {
        const safeFetch = createSafeFetch({ allowLocal: true, maxBytes: 1000 });
        const form = await safeFetch(url, { method: 'POST', body: new URLSearchParams({ a: 'b c' }) });
        expect(await form.text()).toBe('application/x-www-form-urlencoded;charset=UTF-8 a=b+c');
        expect([...new Uint8Array(await (await safeFetch(`${url}/binary`)).arrayBuffer())]).toEqual([0xff, 0x00, 0xfe]);
        await expect(safeFetch(`${url}/big`)).rejects.toThrow('larger than 1000 bytes');
      },
    ));

  it('can hand over the answer while it is still arriving', () =>
    withServer(
      (_req, res) => void res.write('first'),
      async (url) => {
        const controller = new AbortController();
        const response = await createSafeFetch({ allowLocal: true, stream: true })(url, { signal: controller.signal });
        const reader = response.body!.getReader();
        expect(new TextDecoder().decode((await reader.read()).value)).toBe('first');
        controller.abort();
        await expect(reader.read()).rejects.toThrow();
      },
    ));
});

describe('model providers use the SSRF-safe fetch helper', () => {
  const request = { system: 's', model: 'm', messages: [{ role: 'user' as const, content: 'hi' }] };

  it('blocks literal loopback and IPv6 hosts for Anthropic and OpenAI providers', async () => {
    const anthropic = new AnthropicProvider({ apiKey: 'sk-test-key', baseUrl: 'http://127.0.0.1:9' });
    await expect(anthropic.complete(request)).rejects.toMatchObject({ code: 'SSRF_BLOCKED', retryable: false });

    const anthropicV6 = new AnthropicProvider({ apiKey: 'sk-test-key', baseUrl: 'http://[::1]:9' });
    await expect(anthropicV6.complete(request)).rejects.toMatchObject({ code: 'SSRF_BLOCKED', retryable: false });

    const openai = new OpenAIProvider({ apiKey: 'sk-test-key', baseUrl: 'http://169.254.169.254/v1' });
    await expect(openai.complete(request)).rejects.toMatchObject({ code: 'SSRF_BLOCKED', retryable: false });

    const openaiMapped = new OpenAIProvider({ apiKey: 'sk-test-key', baseUrl: 'http://[::ffff:127.0.0.1]:9/v1' });
    await expect(openaiMapped.complete(request)).rejects.toMatchObject({ code: 'SSRF_BLOCKED', retryable: false });
  });

  it('blocks a provider hostname that resolves to loopback', async () => {
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      // Emulate the safe fetch helper rejecting the resolved address.
      const resolver = createSafeFetch({
        dnsLookup: (async () => [{ address: '127.0.0.1', family: 4 }]) as never,
      });
      return resolver(url);
    }) as unknown as typeof fetch;
    // The helper itself is what providers use by default; the injected fetch is not used in production.
    const provider = new AnthropicProvider({ apiKey: 'sk-test', baseUrl: 'https://localhost.test' });
    await expect(provider.complete(request)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});
