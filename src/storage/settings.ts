// Settings (spec 15): Zod-validated, versioned, in chrome.storage.local. Never secrets.
// Every field has a default and bad stored values fall back to it, so a corrupt or older
// settings object can never stop the extension from starting.

import { z } from 'zod';
import { PRESET_IDS, type PresetId } from '../providers/registry';

export const SETTINGS_VERSION = 1;
const STORAGE_KEY = 'settings';

const hostList = z.array(z.string().trim().toLowerCase().min(1).max(253)).max(1000).catch([]);

const CapsOverride = z
  .object({
    vision: z.boolean().optional(),
    imagesInToolResults: z.boolean().optional(),
    parallelToolCalls: z.boolean().optional(),
    reasoning: z.enum(['none', 'effort']).optional(),
    xhighEffort: z.boolean().optional(),
    coordinateSpace: z.enum(['pixels', 'normalized_1000']).optional(),
    maxImageLongEdge: z.number().int().min(256).max(4096).optional(),
    maxImagePixels: z.number().int().min(65_536).max(16_000_000).optional(),
    contextWindow: z.number().int().min(4096).max(10_000_000).optional(),
    maxOutputTokens: z.number().int().min(256).max(200_000).optional(),
  })
  .catch({});

const ProviderEntry = z.object({
  presetId: z.enum(PRESET_IDS as [PresetId, ...PresetId[]]),
  enabled: z.boolean().catch(true).default(true),
  /** Display name, for custom endpoints. */
  label: z.string().max(60).optional().catch(undefined),
  baseUrl: z.string().max(500).optional().catch(undefined),
  /** The model chosen by default for this provider. */
  model: z.string().max(200).catch('').default(''),
  /** Extra model ids the user added or fetched. */
  models: z.array(z.string().max(200)).max(500).catch([]).default([]),
  /** Per-model capability overrides, keyed by model id. */
  capsOverride: z.record(z.string(), CapsOverride).catch({}).default({}),
  extraHeaders: z.record(z.string(), z.string().max(512)).catch({}).default({}),
  apiVersion: z.string().max(20).optional().catch(undefined),
});
export type ProviderEntry = z.infer<typeof ProviderEntry>;

const ModelRef = z.object({ providerId: z.string().min(1).max(100), model: z.string().min(1).max(200) });
export type ModelRef = z.infer<typeof ModelRef>;

export const OPTIONAL_TOOL_NAMES = ['javascript_exec', 'read_console', 'read_network'] as const;

export const SettingsSchema = z.object({
  version: z.literal(SETTINGS_VERSION).catch(SETTINGS_VERSION),
  providers: z
    .record(z.string().min(1).max(100), ProviderEntry.nullable().catch(null))
    .catch({})
    .default({})
    .transform((r) => Object.fromEntries(Object.entries(r).filter((e): e is [string, ProviderEntry] => e[1] !== null))),
  defaultModel: ModelRef.optional().catch(undefined),
  mode: z.enum(['ask', 'plan', 'auto']).catch('ask').default('ask'),
  reasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh']).catch('medium').default('medium'),
  sites: z
    .object({
      blockedExtra: hostList.default([]),
      blockedRemoved: hostList.default([]),
      forcePromptExtra: hostList.default([]),
      forcePromptRemoved: hostList.default([]),
    })
    .prefault({}),
  advanced: z
    .object({
      maxSteps: z.number().int().min(5).max(500).catch(60).default(60),
      autoScreenshot: z.boolean().catch(true).default(true),
      keepImages: z.number().int().min(1).max(10).catch(3).default(3),
      maxOutputTokens: z.number().int().min(1024).max(128_000).catch(16_000).default(16_000),
      contextBudget: z.number().int().min(16_000).max(2_000_000).catch(200_000).default(200_000),
      enabledOptional: z.array(z.enum(OPTIONAL_TOOL_NAMES)).catch([]).default([]),
      allowLocalNetwork: z.boolean().catch(false).default(false),
      strictInjection: z.boolean().catch(false).default(false),
      confirmConsequentialInAuto: z.boolean().catch(true).default(true),
      showOverlay: z.boolean().catch(true).default(true),
    })
    .prefault({}),
  data: z
    .object({
      retention: z.number().int().min(1).max(1000).catch(50).default(50),
    })
    .prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

/** Parse whatever is stored (older versions included). Never throws. */
export function parseSettings(raw: unknown): Settings {
  const migrated = migrate(raw);
  const r = SettingsSchema.safeParse(migrated);
  return r.success ? r.data : defaultSettings();
}

function migrate(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return {};
  // Version 1 is the first stored format; later versions add steps here.
  return raw;
}

export async function loadSettings(): Promise<Settings> {
  const got = await chrome.storage.local.get(STORAGE_KEY);
  return parseSettings(got[STORAGE_KEY]);
}

export async function saveSettings(s: Settings): Promise<Settings> {
  const clean = parseSettings(s);
  await chrome.storage.local.set({ [STORAGE_KEY]: clean });
  return clean;
}

/** Read-modify-write. `fn` may mutate the draft or return a new object. */
export async function updateSettings(fn: (draft: Settings) => Settings | void): Promise<Settings> {
  const current = await loadSettings();
  const draft = structuredClone(current);
  const next = fn(draft) ?? draft;
  return saveSettings(next);
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && changes[STORAGE_KEY]) cb(parseSettings(changes[STORAGE_KEY].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Which providers can run: enabled entries. Keys are checked separately (they live in IndexedDB). */
export function enabledProviders(s: Settings): Array<[string, ProviderEntry]> {
  return Object.entries(s.providers).filter(([, p]) => p.enabled);
}
