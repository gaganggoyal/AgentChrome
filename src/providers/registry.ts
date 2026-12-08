// Provider presets, default capabilities per kind and the built-in model list (spec 8.3, 8.4).
// Every list is a suggestion: any model id is accepted, and Options can fetch the live list.
// Unverified context sizes err low: compaction then starts early, which is safe.

import type { ProviderCapabilities, ProviderKind } from '../core/types';

export type PresetId = 'anthropic' | 'openai' | 'xai' | 'gemini' | 'openrouter' | 'ollama' | 'lmstudio' | 'custom';

export interface ModelPreset {
  id: string;
  label: string;
  caps?: Partial<ProviderCapabilities>;
}

export interface ProviderPreset {
  id: PresetId;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  /** False for local servers that accept requests without a key. */
  needsKey: boolean;
  defaultModel: string;
  models: ModelPreset[];
  caps: ProviderCapabilities;
  extraHeaders?: Record<string, string>;
  /** Path (relative to baseUrl) that lists models, when the provider has one. */
  modelsPath?: string;
  keyUrl?: string;
  setupHint?: string;
}

const IMAGE_BUDGET = { maxImageLongEdge: 1568, maxImagePixels: 1_150_000 };

const FIRST_PARTY: Omit<ProviderCapabilities, 'coordinateSpace' | 'contextWindow' | 'imagesInToolResults'> = {
  vision: true,
  parallelToolCalls: true,
  reasoning: 'effort',
  ...IMAGE_BUDGET,
  maxOutputTokens: 16_000,
};

export const COMPAT_CAPS: ProviderCapabilities = {
  vision: true,
  imagesInToolResults: false,
  parallelToolCalls: true,
  reasoning: 'none',
  coordinateSpace: 'pixels',
  ...IMAGE_BUDGET,
  contextWindow: 128_000,
  maxOutputTokens: 8192,
};

export const PRESETS: Record<PresetId, ProviderPreset> = {
  anthropic: {
    id: 'anthropic',
    kind: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    needsKey: true,
    defaultModel: 'claude-sonnet-5-5',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ],
    caps: { ...FIRST_PARTY, imagesInToolResults: true, coordinateSpace: 'pixels', contextWindow: 200_000 },
    modelsPath: '/v1/models',
    keyUrl: 'https://platform.claude.com/settings/keys',
  },
  openai: {
    id: 'openai',
    kind: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    needsKey: true,
    defaultModel: 'gpt-6.1-terra',
    models: [
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    ],
    caps: { ...FIRST_PARTY, imagesInToolResults: true, coordinateSpace: 'pixels', contextWindow: 200_000 },
    modelsPath: '/models',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  xai: {
    id: 'xai',
    kind: 'xai',
    label: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    needsKey: true,
    defaultModel: 'grok-4.7',
    models: [
      // xhigh is a grok-4.6+ effort (spec 8.2). Older Grok models do not list it.
      { id: 'grok-4.7', label: 'Grok 4.7', caps: { contextWindow: 500_000, xhighEffort: true } },
      { id: 'grok-4.6', label: 'Grok 4.6', caps: { xhighEffort: true } },
      { id: 'grok-4.3', label: 'Grok 4.3' },
    ],
    caps: { ...FIRST_PARTY, imagesInToolResults: false, coordinateSpace: 'pixels', contextWindow: 128_000 },
    modelsPath: '/models',
    keyUrl: 'https://console.x.ai',
  },
  gemini: {
    id: 'gemini',
    kind: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    needsKey: true,
    defaultModel: 'gemini-4-hydrogen',
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    ],
    caps: { ...FIRST_PARTY, imagesInToolResults: true, coordinateSpace: 'normalized_1000', contextWindow: 1_000_000 },
    modelsPath: '/v1beta/models',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  openrouter: {
    id: 'openrouter',
    kind: 'openai-compat',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    needsKey: true,
    defaultModel: '',
    models: [],
    // OpenRouter normalizes reasoning across models and accepts `reasoning: {effort}`.
    caps: { ...COMPAT_CAPS, reasoning: 'effort' },
    extraHeaders: { 'X-OpenRouter-Title': 'BrowserAgent' },
    modelsPath: '/models?supported_parameters=tools',
    keyUrl: 'https://openrouter.ai/settings/keys',
  },
  ollama: {
    id: 'ollama',
    kind: 'openai-compat',
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    defaultModel: '',
    models: [],
    caps: { ...COMPAT_CAPS, contextWindow: 32_000 },
    modelsPath: '/models',
    setupHint:
      'If requests fail with 403, start Ollama with OLLAMA_ORIGINS=chrome-extension://* so it accepts requests from the extension. Pick a model that supports tools and images.',
  },
  lmstudio: {
    id: 'lmstudio',
    kind: 'openai-compat',
    label: 'LM Studio (local)',
    baseUrl: 'http://localhost:1234/v1',
    needsKey: false,
    defaultModel: '',
    models: [],
    caps: { ...COMPAT_CAPS, contextWindow: 32_000 },
    modelsPath: '/models',
    setupHint: 'Start the LM Studio server and load a model that supports tool use.',
  },
  custom: {
    id: 'custom',
    kind: 'openai-compat',
    label: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    needsKey: false,
    defaultModel: '',
    models: [],
    caps: COMPAT_CAPS,
    modelsPath: '/models',
  },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export function isPresetId(v: unknown): v is PresetId {
  return typeof v === 'string' && Object.hasOwn(PRESETS, v);
}

/** Capabilities for a model: kind defaults, then the model entry, then the user's overrides. */
export function resolveCaps(
  presetId: PresetId,
  model: string,
  override?: Partial<ProviderCapabilities>,
): ProviderCapabilities {
  const preset = PRESETS[presetId];
  const entry = preset.models.find((m) => m.id === model);
  const caps: ProviderCapabilities = { ...preset.caps, ...entry?.caps, ...stripUndefined(override) };
  // A provider that cannot carry images in tool results never can, whatever the override says.
  if (preset.kind === 'xai' || preset.kind === 'openai-compat') caps.imagesInToolResults = false;
  caps.maxImageLongEdge = clampInt(caps.maxImageLongEdge, 256, 4096);
  caps.maxImagePixels = clampInt(caps.maxImagePixels, 65_536, 16_000_000);
  caps.contextWindow = clampInt(caps.contextWindow, 4096, 10_000_000);
  caps.maxOutputTokens = clampInt(caps.maxOutputTokens, 256, 200_000);
  return caps;
}

function stripUndefined<T extends object>(o: T | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function clampInt(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.round(v)));
}
