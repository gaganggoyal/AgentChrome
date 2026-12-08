// Editing the block and force-prompt lists (spec 12.4) from Options. Built-in entries can be
// switched off (they are kept in `removed`), the user's own entries live in `extra`, and every
// entry covers its subdomains. `removed` wins over everything, as in safety/domain-lists.ts.
// Pure functions, so the rules are unit-tested.

import { inList } from '../../safety/domain-lists';
import { hostMatches, normalizeHost } from '../../shared/urls';

/** The settings schema keeps at most this many hosts per list, and drops a longer list whole. */
export const MAX_HOSTS = 1000;

export interface HostList {
  builtin: readonly string[];
  extra: readonly string[];
  removed: readonly string[];
}

export type HostInput = { ok: true; host: string } | { ok: false; message: string };
export type ListEdit = { ok: true; extra: string[]; removed: string[] } | { ok: false; message: string };

const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
const HOST_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);

/** Accepts "example.com", "*.example.com", "example.com:8080" or a pasted address. */
export function parseHostInput(raw: string): HostInput {
  const text = raw.trim();
  if (!text) return { ok: false, message: 'Enter a site, such as example.com.' };
  const bad: HostInput = { ok: false, message: `“${text}” is not a site address. Enter one such as example.com.` };
  // Entries already cover subdomains, so a leading wildcard adds nothing.
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text.replace(/^\*\./, '')}`;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return bad;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return bad;
  const host = normalizeHost(url.hostname);
  if (!host || host.length > 253 || !HOST_RE.test(host)) return bad;
  return { ok: true, host };
}

export function addHost(list: HostList, host: string): ListEdit {
  // An entry that was switched off is switched back on.
  const removed = list.removed.filter((h) => h !== host);
  const extra = [...list.extra];
  const off = removed.find((r) => hostMatches(host, r));
  if (off) {
    return { ok: false, message: `${host} is part of ${off}, which is switched off. Switch ${off} back on instead.` };
  }
  if (inList(host, list.builtin) || inList(host, extra)) {
    if (removed.length !== list.removed.length) return { ok: true, extra, removed };
    const by = [...list.builtin, ...extra].find((d) => hostMatches(host, d));
    return { ok: false, message: by === host ? `${host} is already on the list.` : `${host} is already covered by ${by}.` };
  }
  if (extra.length >= MAX_HOSTS) return { ok: false, message: `This list is full (${MAX_HOSTS} sites).` };
  extra.push(host);
  return { ok: true, extra, removed };
}

export function removeExtra(list: HostList, host: string): ListEdit {
  return { ok: true, extra: list.extra.filter((h) => h !== host), removed: [...list.removed] };
}

/** Switch an entry off (the list no longer applies to it or its subdomains) or back on. */
export function setSwitchedOff(list: HostList, host: string, off: boolean): ListEdit {
  const removed = list.removed.filter((h) => h !== host);
  if (off) {
    if (removed.length >= MAX_HOSTS) return { ok: false, message: `Too many switched-off entries (${MAX_HOSTS}).` };
    removed.push(host);
  }
  return { ok: true, extra: [...list.extra], removed };
}

/** Switched-off hosts that are not built-in: exceptions kept from older settings. */
export function exceptions(list: HostList): string[] {
  return list.removed.filter((h) => !list.builtin.includes(h));
}
