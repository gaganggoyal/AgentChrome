// "Always allow" site grants (spec 12.2, 15), in chrome.storage.local, listed and revocable in Options.

import { z } from 'zod';
import type { StoredGrant } from '../safety/permission-manager';
import { normalizeHost } from '../shared/urls';

const KEY = 'grants';

const GrantSchema = z.object({
  host: z.string().min(1).max(253),
  subdomains: z.boolean().catch(false),
  createdAt: z.number().catch(0),
});

export function parseGrants(raw: unknown): StoredGrant[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredGrant[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const r = GrantSchema.safeParse(item);
    if (!r.success) continue;
    const host = normalizeHost(r.data.host);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    out.push({ ...r.data, host });
  }
  return out;
}

export async function loadGrants(): Promise<StoredGrant[]> {
  const got = await chrome.storage.local.get(KEY);
  return parseGrants(got[KEY]);
}

export async function addGrant(g: StoredGrant): Promise<void> {
  const host = normalizeHost(g.host);
  const grants = (await loadGrants()).filter((x) => x.host !== host);
  grants.push({ ...g, host });
  await chrome.storage.local.set({ [KEY]: grants });
}

export async function removeGrant(host: string): Promise<void> {
  const h = normalizeHost(host);
  await chrome.storage.local.set({ [KEY]: (await loadGrants()).filter((g) => g.host !== h) });
}

export async function clearGrants(): Promise<void> {
  await chrome.storage.local.remove(KEY);
}

export function onGrantsChanged(cb: (grants: StoredGrant[]) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && changes[KEY]) cb(parseGrants(changes[KEY].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
