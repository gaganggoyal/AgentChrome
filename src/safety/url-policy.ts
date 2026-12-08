// Navigation URL policy (spec 12.3). Judges the address with a real URL parser, the way the
// browser will read it, never with prefix checks.

import { normalizeHost } from '../shared/urls';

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
