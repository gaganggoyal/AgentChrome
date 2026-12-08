// Which models the user can pick, from settings and the providers that have keys. Shared by the
// side panel's model picker and the Options page.

import { PRESETS, type PresetId } from '../../providers/registry';
import type { ModelRef, ProviderEntry, Settings } from '../../storage/settings';

export interface ModelChoice {
  ref: ModelRef;
  label: string;
  provider: string;
}

export function providerLabel(entry: ProviderEntry): string {
  return entry.label?.trim() || PRESETS[entry.presetId].label;
}

/** The provider's default model first, then the built-in list, then models the user added. */
export function modelIds(entry: ProviderEntry): string[] {
  const preset = PRESETS[entry.presetId];
  const ids = [entry.model, ...preset.models.map((m) => m.id), ...entry.models].map((s) => s.trim()).filter(Boolean);
  return [...new Set(ids)];
}

export function modelLabel(entry: ProviderEntry, id: string): string {
  return PRESETS[entry.presetId].models.find((m) => m.id === id)?.label ?? id;
}

/** A provider can run when it is enabled and has a key (or needs none). */
export function isUsable(id: string, entry: ProviderEntry, keyed: ReadonlySet<string>): boolean {
  return entry.enabled && (!PRESETS[entry.presetId].needsKey || keyed.has(id));
}

export function modelChoices(s: Settings, keyed: ReadonlySet<string>): ModelChoice[] {
  const out: ModelChoice[] = [];
  for (const [id, entry] of Object.entries(s.providers)) {
    if (!isUsable(id, entry, keyed)) continue;
    for (const m of modelIds(entry)) {
      out.push({ ref: { providerId: id, model: m }, label: modelLabel(entry, m), provider: providerLabel(entry) });
    }
  }
  return out;
}

export function sameRef(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
  return !!a && !!b && a.providerId === b.providerId && a.model === b.model;
}

/** The saved default if it can still run, else the first choice. */
export function pickModel(s: Settings, choices: readonly ModelChoice[]): ModelRef | null {
  if (s.defaultModel && choices.some((c) => sameRef(c.ref, s.defaultModel))) return s.defaultModel;
  return choices[0]?.ref ?? null;
}

export function newEntry(presetId: PresetId, model: string, baseUrl?: string): ProviderEntry {
  return {
    presetId,
    enabled: true,
    model,
    models: [],
    capsOverride: {},
    extraHeaders: {},
    ...(baseUrl ? { baseUrl } : {}),
  };
}

/** A settings key for a new provider entry: the preset id when free, else a numbered one. */
export function newProviderId(s: Settings, presetId: PresetId): string {
  if (presetId !== 'custom' && !s.providers[presetId]) return presetId;
  for (let n = 2; ; n++) {
    const id = `${presetId}-${n}`;
    if (!s.providers[id]) return id;
  }
}
