import { lookup as defaultLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

/**
 * SSRF protection helpers (Node only).
 *
 * - Literal IP hosts are checked before any socket is opened.
 * - Hostnames are resolved and every resolved address is checked.
 * - The connection is pinned to the validated address (custom DNS lookup).
 * - Redirects are never followed: 3xx responses are returned to the caller.
 */

export class SsrfError extends Error {
  readonly code = 'SSRF_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

export interface SafeTargetOptions {
  /** Allow loopback addresses only (127.0.0.0/8 and ::1). */
  allowLocal?: boolean;
  dnsLookup?: typeof defaultLookup;
}

export interface SafeTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function isLoopbackIpv4(bytes: number[]): boolean {
  return bytes[0] === 127;
}

function isBlockedIpv4(bytes: number[]): boolean {
  const [a, b, c] = bytes;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // loopback (handled separately)
  if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast and reserved
  return false;
}

function normalizeIpv6(ip: string): string {
  return ip.trim().toLowerCase().split('%')[0];
}

/** Extracts an embedded IPv4 address from IPv4-mapped/compatible IPv6 forms. */
function embeddedIpv4(ip: string): string | null {
  const mappedDotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedDotted) return mappedDotted[1];
  const compatDotted = ip.match(/^::(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (compatDotted) return compatDotted[1];
  const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
}

/** Throws SsrfError when an IP address is not allowed. Loopback is allowed only with allowLocal. */
export function assertSafeIp(address: string, options: { allowLocal?: boolean } = {}): void {
  const allowLocal = options.allowLocal === true;
  const version = isIP(address);
  if (version === 4) {
    const bytes = parseIpv4(address);
    if (!bytes) throw new SsrfError(`Invalid IPv4 address: ${address}`);
    if (isLoopbackIpv4(bytes)) {
      if (allowLocal) return;
      throw new SsrfError('Local and private network addresses are blocked');
    }
    if (isBlockedIpv4(bytes)) {
      throw new SsrfError('Local and private network addresses are blocked');
    }
    return;
  }
  if (version === 6) {
    const ip = normalizeIpv6(address);
    const embedded = embeddedIpv4(ip);
    if (embedded) {
      assertSafeIp(embedded, options);
      return;
    }
    if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
      if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') {
        if (allowLocal) return;
        throw new SsrfError('Local and private network addresses are blocked');
      }
      throw new SsrfError('Local and private network addresses are blocked');
    }
    const firstGroup = ip.split(':')[0] ?? '';
    if (/^f[cd][0-9a-f]{0,2}$/.test(firstGroup)) {
      throw new SsrfError('Local and private network addresses are blocked'); // fc00::/7 unique local
    }
    if (/^fe[89ab][0-9a-f]?$/.test(firstGroup)) {
      throw new SsrfError('Local and private network addresses are blocked'); // fe80::/10 link-local
    }
    if (/^ff/.test(firstGroup)) {
      throw new SsrfError('Local and private network addresses are blocked'); // multicast
    }
    if (ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8:') || ip.startsWith('100::')) {
      throw new SsrfError('Local and private network addresses are blocked');
    }
    return;
  }
  throw new SsrfError('Unsupported or invalid IP address');
}

/**
 * Validates a URL before any connection is made and resolves the address to use.
 * Throws SsrfError for non-HTTP(S) URLs, blocked literal IPs, and hostnames that
 * resolve to any blocked address.
 */
export async function assertSafeTarget(rawUrl: string, options: SafeTargetOptions = {}): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfError('Only http and https URLs are allowed');
  }
  const rawHost = url.hostname;
  const host = rawHost.replace(/^\[|\]$/g, '');
  if (!host) throw new SsrfError('URL has no host');

  const literalVersion = isIP(host);
  if (literalVersion !== 0) {
    assertSafeIp(host, { allowLocal: options.allowLocal });
    return { url, address: host, family: literalVersion === 4 ? 4 : 6 };
  }

  const lookup = options.dnsLookup ?? defaultLookup;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host, { all: true });
  } catch (error) {
    throw new SsrfError(
      `Could not resolve host "${host}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!records || records.length === 0) {
    throw new SsrfError(`Could not resolve host "${host}"`);
  }
  for (const record of records) {
    assertSafeIp(record.address, { allowLocal: options.allowLocal });
  }
  const chosen = records[0];
  return { url, address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

function headersToObject(headers: RequestInit['headers'] | undefined): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  if (!headers) return result;
  const normalized = new Headers(headers);
  normalized.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

export interface SafeFetchInit extends RequestInit {
  allowLocal?: boolean;
}

export interface SafeFetchDefaults {
  allowLocal?: boolean;
  dnsLookup?: typeof defaultLookup;
  /** Returns the response as soon as its headers arrive, for servers that keep a stream open. */
  stream?: boolean;
  /** Stops reading and fails when the body is larger. */
  maxBytes?: number;
}

function toHeaders(source: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(source)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(key, item);
  }
  return headers;
}

export type SafeFetch = (input: string | URL | Request, init?: SafeFetchInit) => Promise<Response>;

/**
 * Fetch replacement that enforces SSRF checks and pins DNS to the validated IP.
 * Redirects are not followed: a 3xx response is returned unchanged to the caller.
 */
export function createSafeFetch(
  defaults: SafeFetchDefaults = {},
): (input: string | URL | Request, init?: SafeFetchInit) => Promise<Response> {
  return async (input, init = {}) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const allowLocal = init.allowLocal ?? defaults.allowLocal ?? false;
    const target = await assertSafeTarget(rawUrl, { allowLocal, dnsLookup: defaults.dnsLookup });
    const { url } = target;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = headersToObject(init.headers);
    if (!('accept-encoding' in headers)) headers['accept-encoding'] = 'identity';
    if (init.body instanceof URLSearchParams && !('content-type' in headers)) {
      headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    }
    const body =
      init.body === undefined || init.body === null
        ? null
        : typeof init.body === 'string' || init.body instanceof URLSearchParams
          ? Buffer.from(String(init.body))
          : Buffer.isBuffer(init.body)
            ? init.body
            : Buffer.from(init.body as Uint8Array);
    if (body && !('content-length' in headers)) headers['content-length'] = String(body.length);

    const transport = url.protocol === 'https:' ? https : http;
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const request = transport.request(
        {
          protocol: url.protocol,
          hostname,
          port: url.port ? Number(url.port) : undefined,
          path: `${url.pathname}${url.search}`,
          method,
          headers,
          // Pin the socket to the validated address; TLS SNI still uses hostname.
          lookup: (_host, options, callback) => {
            if (typeof options === 'function') {
              callback = options as unknown as typeof callback;
            }
            if ((options as { all?: boolean } | undefined)?.all) {
              (callback as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(
                null,
                [{ address: target.address, family: target.family }],
              );
            } else {
              (callback as unknown as (err: null, address: string, family: number) => void)(
                null,
                target.address,
                target.family,
              );
            }
          },
          ...(url.protocol === 'https:' ? { servername: isIP(hostname) ? undefined : hostname } : {}),
        },
        (response) => {
          if (defaults.stream) {
            settled = true;
            const status = response.statusCode ?? 502;
            const empty = status === 204 || status === 304;
            if (empty) response.resume();
            resolve(
              new Response(empty ? null : (Readable.toWeb(response) as unknown as ConstructorParameters<typeof Response>[0]), {
                status,
                statusText: response.statusMessage ?? '',
                headers: toHeaders(response.headers),
              }),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (defaults.maxBytes && size > defaults.maxBytes) {
              if (!settled) {
                settled = true;
                reject(new Error(`The response is larger than ${defaults.maxBytes} bytes`));
              }
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', (error) => {
            if (!settled) {
              settled = true;
              reject(error);
            }
          });
          response.on('end', () => {
            if (settled) return;
            settled = true;
            const status = response.statusCode ?? 0;
            const noBody = status === 204 || status === 304 || status < 200;
            const responseBody = noBody ? null : Buffer.concat(chunks);
            resolve(
              new Response(responseBody, {
                status: status >= 200 ? status : 502,
                statusText: response.statusMessage ?? '',
                headers: toHeaders(response.headers),
              }),
            );
          });
        },
      );
      request.on('error', (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });

      const signal = init.signal;
      if (signal) {
        const abort = () => {
          const error = new Error('The request was aborted');
          error.name = 'AbortError';
          request.destroy(error);
          if (!settled) {
            settled = true;
            reject(error);
          }
        };
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener('abort', abort, { once: true });
        request.on('close', () => signal.removeEventListener('abort', abort));
      }

      if (body) request.write(body);
      request.end();
    });
  };
}
