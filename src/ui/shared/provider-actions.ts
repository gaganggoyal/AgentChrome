// Saving providers and keys from extension pages. Keys live in IndexedDB, which has no change
// events, so saving one also bumps a marker in chrome.storage.local that open pages listen to.

import { type PresetId } from '../../providers/registry';
import { setApiKey } from '../../storage/secrets';
import { loadSettings, updateSettings, type ProviderEntry } from '../../storage/settings';
import { newProviderId } from './models';

export const KEYS_SIGNAL = 'keysChangedAt';

export async function saveKey(providerId: string, key: string): Promise<void> {
  await setApiKey(providerId, key);
  await chrome.storage.local.set({ [KEYS_SIGNAL]: Date.now() });
}

export function onKeysChanged(cb: () => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && changes[KEYS_SIGNAL]) cb();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Adds a provider entry (and its key first, so pages never see it without one). Returns its id. */
export async function addProvider(presetId: PresetId, entry: ProviderEntry, apiKey: string): Promise<string> {
  const id = newProviderId(await loadSettings(), presetId);
  if (apiKey.trim()) await saveKey(id, apiKey);
  await updateSettings((s) => {
    s.providers[id] = entry;
    if (entry.model && (!s.defaultModel || !s.providers[s.defaultModel.providerId])) {
      s.defaultModel = { providerId: id, model: entry.model };
    }
  });
  return id;
}

export async function removeProvider(id: string): Promise<void> {
  await updateSettings((s) => {
    delete s.providers[id];
    if (s.defaultModel?.providerId === id) delete s.defaultModel;
  });
  await saveKey(id, '');
}
