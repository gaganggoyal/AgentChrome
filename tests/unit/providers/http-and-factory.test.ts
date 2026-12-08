import { describe, expect, it } from 'vitest';
import { kindForStatus, postJson, redactSecrets, retryAfterMs } from '../../../src/providers/http';
import { adapterConfig, checkEndpoint, createProvider, parseModelList } from '../../../src/providers/index';
import { resolveCaps } from '../../../src/providers/registry';
import type { ProviderError } from '../../../src/shared/errors';
import { jsonResponse, mockFetch, signal } from '../helpers';

describe('postJson', () => {
  it('retries a 429 after retry-after-ms and then succeeds', async () => {
    const calls = mockFetch(
      jsonResponse(429, { error: { message: 'slow down' } }, { 'retry-after-ms': '1' }),
      jsonResponse(200, { ok: true }),
    );
    const res = await postJson('https://x.example/a', {}, { a: 1 }, signal());
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body).toEqual({ a: 1 });
  });

  it('does not retry when the server says x-should-retry: false', async () => {
    const calls = mockFetch(jsonResponse(500, { error: { message: 'boom' } }, { 'x-should-retry': 'false' }));
    await expect(postJson('https://x.example/a', {}, {}, signal())).rejects.toMatchObject({ kind: 'server', status: 500 });
    expect(calls).toHaveLength(1);
  });

  it('retries a 408 after retry-after-ms and then succeeds', async () => {
    const calls = mockFetch(
      jsonResponse(408, { error: { message: 'timeout' } }, { 'retry-after-ms': '1' }),
      jsonResponse(200, { ok: true }),
    );
    const res = await postJson('https://x.example/a', {}, {}, signal());
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('retries a 409 after retry-after-ms and then succeeds', async () => {
    const calls = mockFetch(
      jsonResponse(409, { error: { message: 'conflict' } }, { 'retry-after-ms': '1' }),
      jsonResponse(200, { ok: true }),
    );
    const res = await postJson('https://x.example/a', {}, {}, signal());
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('does not retry a 400', async () => {
    const calls = mockFetch(jsonResponse(400, { error: { message: 'bad field' } }));
    await expect(postJson('https://x.example/a', {}, {}, signal())).rejects.toMatchObject({ kind: 'invalid_request' });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a 429 when quota or billing is exhausted', async () => {
    const calls = mockFetch(
      jsonResponse(429, { error: { message: 'quota exceeded; check billing' } }, { 'retry-after-ms': '1' }),
    );
    await expect(postJson('https://x.example/a', {}, {}, signal())).rejects.toMatchObject({ kind: 'permission', status: 429 });
    expect(calls).toHaveLength(1);
  });

  it('stops immediately when aborted', async () => {
    mockFetch(jsonResponse(200, {}));
    const ac = new AbortController();
    ac.abort();
    await expect(postJson('https://x.example/a', {}, {}, ac.signal)).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('redacts the key from error messages', async () => {
    const key = 'my-secret-key-123456';
    mockFetch(jsonResponse(403, { error: { message: `key ${key} lacks access` } }));
    const err = (await postJson('https://x.example/a', {}, {}, signal(), { secrets: [key] }).catch((e: unknown) => e)) as ProviderError;
    expect(err.message).not.toContain(key);
    expect(err.message).toContain('[redacted]');
  });
});

describe('error helpers', () => {
  it('classifies statuses', () => {
    expect(kindForStatus(401, '')).toBe('auth');
    expect(kindForStatus(429, 'You exceeded your current quota')).toBe('permission');
    expect(kindForStatus(429, 'Too many requests')).toBe('rate_limit');
    expect(kindForStatus(400, 'prompt is too long: 250000 tokens')).toBe('context_length');
    expect(kindForStatus(529, '')).toBe('overloaded');
  });

  it('reads retry hints', () => {
    expect(retryAfterMs(new Headers({ 'retry-after-ms': '250' }))).toBe(250);
    expect(retryAfterMs(new Headers({ 'retry-after': '2' }))).toBe(2000);
    expect(retryAfterMs(new Headers())).toBeUndefined();
  });

  it('masks well-known key shapes even when the key is unknown', () => {
    const out = redactSecrets('sk-proj-abcdefghijklmnopqrstuvwx and AIzaSyA1234567890abcdefghijklmnop', []);
    expect(out).not.toContain('ijklmnopqrstuvwx');
    expect(out).not.toContain('567890abcdefghijklmnop');
  });
});

describe('checkEndpoint', () => {
  it('accepts https and local http only', () => {
    expect(checkEndpoint('https://api.example.com/v1/')).toEqual({ ok: true, url: 'https://api.example.com/v1' });
    expect(checkEndpoint('http://localhost:11434/v1').ok).toBe(true);
    expect(checkEndpoint('http://192.168.1.20:1234/v1').ok).toBe(true);
    expect(checkEndpoint('http://api.example.com/v1').ok).toBe(false);
    expect(checkEndpoint('https://user:pw@api.example.com').ok).toBe(false);
    expect(checkEndpoint('https://api.example.com/v1?key=1').ok).toBe(false);
    expect(checkEndpoint('ftp://api.example.com').ok).toBe(false);
    expect(checkEndpoint('').ok).toBe(false);
  });
});

describe('registry and factory', () => {
  it('resolves capabilities with model and user overrides, but never images in xAI/compat tool results', () => {
    expect(resolveCaps('xai', 'grok-4.7').contextWindow).toBe(500_000);
    expect(resolveCaps('gemini', 'gemini-4-hydrogen').coordinateSpace).toBe('normalized_1000');
    expect(resolveCaps('anthropic', 'any-new-model', { contextWindow: 50_000 }).contextWindow).toBe(50_000);
    expect(resolveCaps('xai', 'grok-4.7', { imagesInToolResults: true }).imagesInToolResults).toBe(false);
    expect(resolveCaps('ollama', 'llava', { imagesInToolResults: true }).imagesInToolResults).toBe(false);
    expect(resolveCaps('openai', 'x', { maxImageLongEdge: 99_999 }).maxImageLongEdge).toBe(4096);
    expect(resolveCaps('xai', 'grok-4.7').xhighEffort).toBe(true);
    expect(resolveCaps('xai', 'grok-4.6').xhighEffort).toBe(true);
    expect(resolveCaps('xai', 'grok-4.3').xhighEffort).toBeUndefined();
    expect(resolveCaps('xai', 'grok-4.3', { xhighEffort: true }).xhighEffort).toBe(true);
    expect(resolveCaps('xai', 'grok-4.7', { xhighEffort: false }).xhighEffort).toBe(false);
  });

  it('creates the right client for each preset', () => {
    expect(createProvider({ presetId: 'anthropic', model: '', apiKey: 'k' }).kind).toBe('anthropic');
    expect(createProvider({ presetId: 'openai', model: 'gpt-x', apiKey: 'k' }).kind).toBe('openai');
    expect(createProvider({ presetId: 'xai', model: '', apiKey: 'k' }).kind).toBe('xai');
    expect(createProvider({ presetId: 'gemini', model: '', apiKey: 'k' }).kind).toBe('gemini');
    expect(createProvider({ presetId: 'ollama', model: 'qwen', apiKey: '' }).kind).toBe('openai-compat');
  });

  it('requires a key, a model and a usable base URL', () => {
    expect(() => createProvider({ presetId: 'anthropic', model: '', apiKey: '' })).toThrow(/API key/);
    expect(() => createProvider({ presetId: 'ollama', model: '', apiKey: '' })).toThrow(/model/);
    expect(() => createProvider({ presetId: 'custom', model: 'm', apiKey: 'k', baseUrl: 'http://remote.example/v1' })).toThrow(/https/);
  });

  it('refuses user headers that would replace authentication', () => {
    const cfg = adapterConfig({
      presetId: 'openrouter',
      model: 'a/b',
      apiKey: 'k',
      extraHeaders: { Authorization: 'Bearer evil', 'X-Api-Key': 'x', 'X-Custom': 'ok', 'Bad Header': 'no', 'X-Inject': 'a\r\nb' },
    });
    expect(cfg.extraHeaders).toEqual({ 'X-OpenRouter-Title': 'BrowserAgent', 'X-Custom': 'ok' });
  });

  it('parses OpenAI-style and Gemini-style model lists', () => {
    expect(
      parseModelList({
        data: [
          { id: 'a/vision', name: 'Vision', context_length: 128000, architecture: { input_modalities: ['text', 'image'] } },
          { id: 'claude-x', display_name: 'Claude X' },
          { nope: true },
        ],
      }),
    ).toEqual([
      { id: 'a/vision', label: 'Vision', contextWindow: 128000, vision: true },
      { id: 'claude-x', label: 'Claude X' },
    ]);
    expect(parseModelList({ models: [{ name: 'models/gemini-4-argon', displayName: 'Gemini 4 Argon', inputTokenLimit: 1048576 }] })).toEqual([
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon', contextWindow: 1048576 },
    ]);
  });
});
