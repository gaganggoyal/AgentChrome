// URL helpers shared by the executor, the safety layer and the browser host. No chrome.* here.

/** Hostname in lower case without a trailing dot or a leading `www.`; '' when there is none. */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase().replace(/\.$/, '');
  if (h.startsWith('www.')) h = h.slice(4);
  return h;
}

/** The normalized host of a URL, or '' for URLs without a host (about:blank, data:, invalid). */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return normalizeHost(u.hostname);
  } catch {
    return '';
  }
}

/** True when `host` equals `domain` or is a subdomain of it (both normalized). */
export function hostMatches(host: string, domain: string): boolean {
  const h = normalizeHost(host);
  const d = normalizeHost(domain);
  if (!h || !d) return false;
  return h === d || h.endsWith('.' + d);
}

const WEB_STORE_HOSTS = ['chromewebstore.google.com', 'chrome.google.com'];

/**
 * Whether the extension can script and debug a page at this URL. Chrome refuses extensions on
 * its own pages, other extensions' pages and the Chrome Web Store.
 */
export function isControllableUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com') return false;
  if (host === 'chrome.google.com' && u.pathname.startsWith('/webstore')) return false;
  return true;
}

/** A short label for a page the agent cannot control, for error messages. */
export function uncontrollableLabel(url: string): string {
  try {
    const u = new URL(url);
    if (WEB_STORE_HOSTS.includes(u.hostname)) return 'the Chrome Web Store';
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname;
    return `${u.protocol}//${u.host}`.replace(/\/\/$/, '');
  } catch {
    return 'this page';
  }
}
