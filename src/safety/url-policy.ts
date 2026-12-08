// Navigation URL policy (spec 12.3). Judges the address with a real URL parser, the way the
// browser will read it, never with prefix checks.

import { hostMatches, normalizeHost } from '../shared/urls';

export interface UrlPolicyOptions {
  allowLocalNetwork: boolean;
}

export type UrlPolicyResult = { ok: true; url: string; host: string } | { ok: false; message: string };

export const REFUSED_SCHEME = 'Error: Navigation refused. Only http and https URLs are allowed.';
const MAX_URL = 4096;

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
/** `localhost:3000/x` or `example.com:8080` read as host:port, not as a scheme. */
const HOST_PORT_RE = /^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i;

export function checkNavigationUrl(raw: string, opts: UrlPolicyOptions): UrlPolicyResult {
  const input = raw.trim();
  if (!input) return { ok: false, message: 'Error: Navigation refused. The URL is empty.' };
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\s\x00-\x1f\x7f]/.test(input)) {
    return { ok: false, message: 'Error: Navigation refused. The URL contains whitespace or control characters.' };
  }
  if (input.length > MAX_URL) return { ok: false, message: 'Error: Navigation refused. The URL is too long.' };
  if (input === 'about:blank') return { ok: true, url: 'about:blank', host: '' };

  const withScheme = SCHEME_RE.test(input) && !HOST_PORT_RE.test(input) ? input : `https://${input}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, message: 'Error: Navigation refused. The URL could not be parsed.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, message: REFUSED_SCHEME };
  if (u.username || u.password) {
    return { ok: false, message: 'Error: Navigation refused. URLs with embedded credentials are not allowed.' };
  }
  if (!u.hostname) return { ok: false, message: 'Error: Navigation refused. The URL has no host.' };
  if (!opts.allowLocalNetwork && isLocalHost(u.hostname)) {
    return {
      ok: false,
      message:
        'Error: Navigation refused. Local network addresses (localhost, private IP ranges) are blocked; the user can allow them in Options.',
    };
  }
  return { ok: true, url: u.href, host: normalizeHost(u.hostname) };
}

/** Loopback, private, link-local, unspecified and local-only names. `hostname` as URL parses it. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.startsWith('[')) return isLocalIPv6(h.slice(1, -1));
  const v4 = parseIPv4(h);
  if (v4) {
    const a = v4[0]!;
    const b = v4[1]!;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    );
  }
  return false;
}

function parseIPv4(h: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

function isLocalIPv6(h: string): boolean {
  const v = h.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('fc') || v.startsWith('fd')) return true; // unique local fc00::/7
  if (/^fe[89ab]/.test(v)) return true; // link-local fe80::/10
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isLocalHost(mapped[1]!);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return isLocalHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/** Query or fragment long enough to carry data out of the session (spec 13.5). */
export function looksLikeExfiltration(url: string): boolean {
  try {
    const u = new URL(url);
    const payload = decodeURIComponentSafe(u.search + u.hash);
    return payload.length > 300;
  } catch {
    return false;
  }
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * A hit from `embeddedReadText`. `many` means the URL has too many distinct data-like tokens
 * to search; there is then no single source (spec 13.5).
 */
export type EmbeddedReadMatch = { sourceHost: string; text: string } | { many: true };

const TOKEN_SPLIT = /[\s&=?#/,;:'"<>()[\]{}|\\]+/;
/** Past this many distinct data-like tokens, ask without searching. URLs are already capped at 4,096. */
const MAX_DATA_TOKENS = 50;
const MIN_TOKEN = 6;
const MIN_MIXED = 16;
const MIN_LONG_VALUE = 40;

/**
 * Text from another host that this URL would carry out (spec 13.5).
 * Narrow on purpose: an exfiltration prompt asks in every mode, including Auto.
 * A link the agent already saw is not a carry, and text the destination itself showed is not new to it.
 */
export function embeddedReadText(url: string, readByHost: ReadonlyMap<string, string>): EmbeddedReadMatch | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const dest = normalizeHost(u.hostname);
  if (!dest) return null;
  if (seenAsLink(u, dest, readByHost)) return null;

  const tokens: string[] = [];
  const longValues: string[] = [];
  const takeTokens = (decoded: string): void => {
    for (const tok of decoded.split(TOKEN_SPLIT)) if (tok) tokens.push(tok);
  };
  const considerLong = (decoded: string): void => {
    const collapsed = collapseWs(decoded);
    if (collapsed.length >= MIN_LONG_VALUE) longValues.push(collapsed);
  };

  for (const seg of u.pathname.split('/')) {
    if (seg) takeTokens(decodeURIComponentSafe(seg));
  }
  // A missing `=` still carries the address in the key (`?alice@example.com`).
  for (const [key, value] of new URLSearchParams(u.search).entries()) {
    const decodedKey = decodeURIComponentSafe(key);
    const decodedValue = decodeURIComponentSafe(value);
    considerLong(decodedKey);
    considerLong(decodedValue);
    takeTokens(decodedKey);
    takeTokens(decodedValue);
  }
  if (u.hash.length > 1) {
    const decoded = decodeURIComponentSafe(u.hash.slice(1));
    considerLong(decoded);
    takeTokens(decoded);
  }

  // Distinct, and only the data-like ones: counting every short path segment first let
  // `/a/a/a/...` push a secret in the query past the cap (spec 13.5).
  const dataTokens: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (!isDataLike(tok)) continue;
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dataTokens.push(tok);
  }
  if (dataTokens.length > MAX_DATA_TOKENS) return { many: true };
  if (dataTokens.length === 0 && longValues.length === 0) return null;

  const { other, own } = partition(readByHost, dest);
  for (const tok of dataTokens) {
    const needle = tok.toLowerCase();
    if (includesText(own, needle, false)) continue;
    const src = includesText(other, needle, false);
    if (src) return { sourceHost: sourceHost(src), text: tok };
  }
  for (const value of longValues) {
    const needle = value.toLowerCase();
    if (includesText(own, needle, true)) continue;
    const src = includesText(other, needle, true);
    if (src) return { sourceHost: sourceHost(src), text: value };
  }
  return null;
}

/** One is the other, or a subdomain of the other. Sibling subdomains are not the same host. */
function sameHost(a: string, b: string): boolean {
  return hostMatches(a, b) || hostMatches(b, a);
}

function seenAsLink(url: URL, dest: string, readByHost: ReadonlyMap<string, string>): boolean {
  const href = url.href;
  // A relative href resolves against the page that printed it, so only that host's text counts.
  // The full address is the same link wherever it was printed. Path-only links are not this check (spec 13.5).
  const relative = url.search ? url.pathname + url.search : '';
  for (const [host, text] of readByHost) {
    if (!text) continue;
    if (text.includes(href)) return true;
    if (relative && sameHost(host, dest) && text.includes(relative)) return true;
  }
  return false;
}

function isDataLike(token: string): boolean {
  if (token.length < MIN_TOKEN) return false;
  if (token.includes('@')) return true;
  let digits = 0;
  let letters = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    if (c >= 48 && c <= 57) digits += 1;
    else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) letters += 1;
  }
  if (digits * 2 >= token.length) return true;
  return token.length >= MIN_MIXED && letters > 0 && digits > 0;
}

function collapseWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

interface HostText {
  host: string;
  lower: string;
  collapsed?: string;
}

function partition(readByHost: ReadonlyMap<string, string>, dest: string): { other: HostText[]; own: HostText[] } {
  const other: HostText[] = [];
  const own: HostText[] = [];
  for (const [host, text] of readByHost) {
    if (!text) continue;
    const row: HostText = { host, lower: text.toLowerCase() };
    (sameHost(host, dest) ? own : other).push(row);
  }
  return { other, own };
}

function collapsedOf(row: HostText): string {
  if (row.collapsed === undefined) row.collapsed = collapseWs(row.lower);
  return row.collapsed;
}

function includesText(rows: HostText[], needleLower: string, collapse: boolean): HostText | undefined {
  for (const row of rows) {
    const hay = collapse ? collapsedOf(row) : row.lower;
    if (hay.includes(needleLower)) return row;
  }
  return undefined;
}

function sourceHost(row: HostText): string {
  return normalizeHost(row.host) || row.host;
}
