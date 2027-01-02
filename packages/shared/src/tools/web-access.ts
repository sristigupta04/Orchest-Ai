import { ToolError } from './types.js';

/** What a workspace and a run allow when an agent opens an address. */
export interface WebAccess {
  /** Empty means every public site. */
  allowedDomains: string[];
  blockedDomains: string[];
  /** Written by the person who started the run or by the author of the agent. */
  trustedText: string;
  /** Everything else the agent has read in this run, such as search results. */
  seenText: string;
}

const ADDRESS = /https?:\/\/[^\s"'<>\\`|{}]+/gi;
const HOST = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi;

function normalize(address: string): string | null {
  try {
    const url = new URL(address);
    url.hash = '';
    return url.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** Addresses in running text, also when a bracket or a full stop follows them. */
export function findAddresses(text: string): Set<string> {
  const found = new Set<string>();
  for (const [match] of text.matchAll(ADDRESS)) {
    let address = match;
    for (;;) {
      const url = normalize(address);
      if (url) found.add(url);
      const shorter = address.replace(/[.,;:!?)\]*_]$/, '');
      if (shorter === address) break;
      address = shorter;
    }
  }
  return found;
}

const matches = (host: string, domains: string[]) => domains.some((domain) => host === domain || host.endsWith(`.${domain}`));

/** The rules of the workspace. Also applied to every redirect. */
export function assertDomainAllowed(address: string, web: WebAccess): void {
  let host: string;
  try {
    host = new URL(address).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    throw new ToolError('PAGE_NOT_ALLOWED', `"${address.slice(0, 200)}" is not a web address.`);
  }
  if (matches(host, web.blockedDomains)) throw new ToolError('PAGE_NOT_ALLOWED', `This workspace blocks ${host}.`);
  if (web.allowedDomains.length > 0 && !matches(host, web.allowedDomains)) {
    throw new ToolError('PAGE_NOT_ALLOWED', `This workspace allows only these sites: ${web.allowedDomains.join(', ')}.`);
  }
}

/**
 * An agent may open an address that it was given, but not one it made up. Otherwise a page with hidden
 * instructions could make it send private data away inside an address.
 */
export function assertAddressKnown(address: string, web: WebAccess): void {
  assertDomainAllowed(address, web);
  const url = normalize(address)!;
  if (findAddresses(`${web.trustedText}\n${web.seenText}`).has(url)) return;
  const { hostname, search } = new URL(url);
  const named = new Set([...web.trustedText.matchAll(HOST)].map(([host]) => host.toLowerCase().replace(/^www\./, '')));
  if (!search && named.has(hostname.toLowerCase().replace(/^www\./, ''))) return;
  throw new ToolError(
    'PAGE_NOT_ALLOWED',
    'You may only open addresses from the task, from search results or from pages you have opened. Search for the page first, or use a link exactly as it was given.',
  );
}
