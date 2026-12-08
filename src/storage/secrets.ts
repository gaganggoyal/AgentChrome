// API keys, one per provider entry, in IndexedDB (spec 15, DECISIONS 8). Never logged, never sent
// anywhere except the provider they belong to.

import { db } from './db';

const PREFIX = 'apiKey:';

export async function getApiKey(providerId: string): Promise<string> {
  const rec = await (await db()).get('secrets', PREFIX + providerId);
  return rec?.value ?? '';
}

export async function setApiKey(providerId: string, key: string): Promise<void> {
  const d = await db();
  const value = key.trim();
  if (!value) await d.delete('secrets', PREFIX + providerId);
  else await d.put('secrets', { id: PREFIX + providerId, value, updatedAt: Date.now() });
}

export async function providersWithKeys(): Promise<Set<string>> {
  const keys = await (await db()).getAllKeys('secrets');
  return new Set(keys.filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)));
}

export async function deleteAllSecrets(): Promise<void> {
  await (await db()).clear('secrets');
}

/** "sk-ant-…7f3a": enough to recognize a key without exposing it. */
export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, Math.min(7, key.length - 4))}…${key.slice(-4)}`;
}
