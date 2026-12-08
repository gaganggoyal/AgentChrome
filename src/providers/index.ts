// Provider factory, endpoint check and model listing. The rest of the extension only sees
// ProviderClient; nothing outside this folder knows a vendor's wire format.

import type { ProviderClient } from '../core/interfaces';
import type { ProviderCapabilities } from '../core/types';
import { isLocalHost } from '../safety/url-policy';
import { ProviderError } from '../shared/errors';
import { AnthropicClient, ANTHROPIC_VERSION } from './anthropic';
import { isRecord, joinUrl, type AdapterConfig } from './common';
import { GeminiInteractionsClient } from './gemini-interactions';
import { errorFromResponse } from './http';
import { OpenAIChatCompatClient } from './openai-chat-compat';
import { OpenAIResponsesClient } from './openai-responses';
import { PRESETS, resolveCaps, type PresetId, type ProviderPreset } from './registry';
import { createXaiClient } from './xai';

export { PRESETS, PRESET_IDS, isPresetId, resolveCaps } from './registry';
export type { ModelPreset, PresetId, ProviderPreset } from './registry';

export interface ProviderConfig {
  presetId: PresetId;
  model: string;
  apiKey: string;
  /** Overrides the preset's base URL (required for "custom"). */
  baseUrl?: string;
  capsOverride?: Partial<ProviderCapabilities>;
  extraHeaders?: Record<string, string>;
  /** Gemini only: API version path segment, default v1beta. */
  apiVersion?: string;
}

export type EndpointCheck = { ok: true; url: string } | { ok: false; message: string };

/**
 * An API key may only travel over HTTPS, or over plain HTTP to this machine or the local network
 * (Ollama, LM Studio). URLs with credentials, queries or fragments are refused.
 */
export function checkEndpoint(raw: string): EndpointCheck {
  const input = raw.trim();
  if (!input) return { ok: false, message: 'Enter the provider base URL.' };
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, message: 'The base URL could not be parsed.' };
  }
  if (u.username || u.password) return { ok: false, message: 'The base URL must not contain a user name or password.' };
  if (u.search || u.hash) return { ok: false, message: 'The base URL must not contain a query or fragment.' };
  if (u.protocol === 'https:') return { ok: true, url: stripSlash(u.href) };
  if (u.protocol === 'http:' && isLocalHost(u.hostname)) return { ok: true, url: stripSlash(u.href) };
  if (u.protocol === 'http:') {
    return { ok: false, message: 'Plain http is allowed only for local servers (localhost or a private address). Use https.' };
  }
  return { ok: false, message: 'The base URL must start with https://.' };
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function adapterConfig(c: ProviderConfig): AdapterConfig {
  const preset = PRESETS[c.presetId];
  const endpoint = checkEndpoint(c.baseUrl?.trim() || preset.baseUrl);
  if (!endpoint.ok) throw new ProviderError({ kind: 'invalid_request', message: endpoint.message });
  const model = c.model.trim() || preset.defaultModel;
  if (!model) throw new ProviderError({ kind: 'invalid_request', message: 'Choose a model in Options.' });
  if (preset.needsKey && !c.apiKey) {
    throw new ProviderError({ kind: 'auth', message: `Add your ${preset.label} API key in Options.` });
  }
  return {
    kind: preset.kind,
    model,
    apiKey: c.apiKey,
    baseUrl: endpoint.url,
    caps: resolveCaps(c.presetId, model, c.capsOverride),
    extraHeaders: { ...preset.extraHeaders, ...safeHeaders(c.extraHeaders) },
  };
}

export function createProvider(c: ProviderConfig): ProviderClient {
  const cfg = adapterConfig(c);
  switch (cfg.kind) {
    case 'anthropic':
      return new AnthropicClient(cfg);
    case 'openai':
      return new OpenAIResponsesClient(cfg);
    case 'xai':
      return createXaiClient(cfg);
    case 'gemini':
      return new GeminiInteractionsClient({ ...cfg, apiVersion: c.apiVersion });
    case 'openai-compat':
      return new OpenAIChatCompatClient(cfg);
  }
}

/** User-supplied headers may not replace authentication or framing headers. */
const RESERVED_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'anthropic-version',
  'content-type',
  'content-length',
  'host',
  'cookie',
]);

function safeHeaders(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) {
    const name = k.trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) continue;
    if (/[\r\n]/.test(v) || v.length > 512) continue;
    out[name] = v;
  }
  return out;
}

export interface ListedModel {
  id: string;
  label: string;
  contextWindow?: number;
  vision?: boolean;
}

function listHeaders(preset: ProviderPreset, apiKey: string): Record<string, string> {
  switch (preset.kind) {
    case 'anthropic':
      return {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
      };
    case 'gemini':
      return { 'x-goog-api-key': apiKey };
    default:
      return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  }
}

/** Fetch the provider's live model list (also serves as a connection test). */
export async function listModels(
  presetId: PresetId,
  apiKey: string,
  baseUrl: string | undefined,
  signal: AbortSignal,
): Promise<ListedModel[]> {
  const preset = PRESETS[presetId];
  if (!preset.modelsPath) return preset.models.map((m) => ({ id: m.id, label: m.label }));
  const endpoint = checkEndpoint(baseUrl?.trim() || preset.baseUrl);
  if (!endpoint.ok) throw new ProviderError({ kind: 'invalid_request', message: endpoint.message });
  const timeout = AbortSignal.timeout(20_000);
  let res: Response;
  try {
    res = await fetch(joinUrl(endpoint.url, preset.modelsPath), {
      headers: { ...listHeaders(preset, apiKey), ...preset.extraHeaders },
      signal: AbortSignal.any([signal, timeout]),
    });
  } catch (e) {
    if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
    throw new ProviderError({
      kind: 'network',
      message: timeout.aborted
        ? 'The provider did not respond in time.'
        : `Could not reach ${endpoint.url} (${e instanceof Error ? e.message : 'network error'}).`,
    });
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new ProviderError(errorFromResponse(res.status, text, res.headers, [apiKey]));
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProviderError({ kind: 'server', message: 'The model list was not valid JSON.' });
  }
  return parseModelList(json).sort((a, b) => a.id.localeCompare(b.id));
}

/** Accepts the OpenAI/Anthropic/OpenRouter `{data:[…]}` shape and Gemini's `{models:[…]}`. */
export function parseModelList(json: unknown): ListedModel[] {
  if (!isRecord(json)) return [];
  const out: ListedModel[] = [];
  const rows = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const rawId = typeof row.id === 'string' ? row.id : typeof row.name === 'string' ? row.name : '';
    const id = rawId.replace(/^models\//, '');
    if (!id) continue;
    const label =
      typeof row.display_name === 'string'
        ? row.display_name
        : typeof row.displayName === 'string'
          ? row.displayName
          : typeof row.name === 'string' && row.name !== rawId
            ? row.name
            : id;
    const ctx = Number(row.context_length ?? row.inputTokenLimit ?? row.context_window ?? NaN);
    const arch = isRecord(row.architecture) ? row.architecture : undefined;
    const modalities = Array.isArray(arch?.input_modalities) ? (arch.input_modalities as unknown[]) : undefined;
    out.push({
      id,
      label,
      ...(Number.isFinite(ctx) && ctx > 0 ? { contextWindow: ctx } : {}),
      ...(modalities ? { vision: modalities.includes('image') } : {}),
    });
  }
  return out;
}
