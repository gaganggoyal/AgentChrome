// POST with retry, backoff and error normalization (spec 8.1). Retries happen only before the
// response stream is handed to the adapter.

import { ProviderError, sleep } from '../shared/errors';
import type { ProviderErrorInfo, ProviderErrorKind } from '../core/types';

export interface PostOptions {
  maxAttempts?: number;
  /** Time allowed for response headers to arrive. */
  headersTimeoutMs?: number;
  /** Strings that must never appear in an error message (the API key). */
  secrets?: string[];
}

const DEFAULT_ATTEMPTS = 4;
const DEFAULT_HEADERS_TIMEOUT = 60_000;
const MAX_RETRY_WAIT = 60_000;

/** Statuses retried before the stream starts (spec 8.1): 408, 409, 429, 529 and 500–599. */
function retryableHttpStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status === 529 || (status >= 500 && status <= 599);
}

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  opts: PostOptions = {},
): Promise<Response> {
  const maxAttempts = opts.maxAttempts ?? DEFAULT_ATTEMPTS;
  const payload = JSON.stringify(body);
  for (let attempt = 1; ; attempt++) {
    if (signal.aborted) throw aborted();
    const headerTimeout = new AbortController();
    const timer = setTimeout(() => headerTimeout.abort(), opts.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: payload,
        signal: AbortSignal.any([signal, headerTimeout.signal]),
      });
    } catch (e) {
      clearTimeout(timer);
      if (signal.aborted) throw aborted();
      const message = headerTimeout.signal.aborted
        ? 'The model provider did not respond in time.'
        : `Could not reach the model provider (${e instanceof Error ? e.message : 'network error'}).`;
      if (attempt < maxAttempts) {
        await sleep(backoff(attempt), signal);
        continue;
      }
      throw new ProviderError({ kind: 'network', message });
    }
    clearTimeout(timer);
    if (res.ok) return res;

    const text = await res.text().catch(() => '');
    const info = errorFromResponse(res.status, text, res.headers, opts.secrets ?? []);
    const shouldRetry = res.headers.get('x-should-retry');
    // A 429 for exhausted quota or billing is a permission error: retrying cannot succeed.
    const quotaExhausted = res.status === 429 && info.kind === 'permission';
    const retryable =
      shouldRetry === 'true' || (shouldRetry !== 'false' && !quotaExhausted && retryableHttpStatus(res.status));
    const wait = info.retryAfterMs ?? backoff(attempt);
    if (retryable && attempt < maxAttempts && wait <= MAX_RETRY_WAIT) {
      await sleep(wait, signal);
      continue;
    }
    throw new ProviderError(info);
  }
}

function aborted(): ProviderError {
  return new ProviderError({ kind: 'aborted', message: 'Aborted.' });
}

export function backoff(attempt: number): number {
  return Math.min(8_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
}

export function retryAfterMs(headers: Headers): number | undefined {
  const ms = headers.get('retry-after-ms');
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms));
  const ra = headers.get('retry-after');
  if (!ra) return undefined;
  if (Number.isFinite(Number(ra))) return Math.max(0, Number(ra) * 1000);
  const date = Date.parse(ra);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

const CONTEXT_RE = /context (length|window)|too long|maximum context|token limit|too many tokens|prompt is too long|input is too long|exceeds the (maximum|limit)/i;

export function kindForStatus(status: number, message: string): ProviderErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return /api key/i.test(message) ? 'auth' : 'permission';
  if (status === 404) return 'not_found';
  if (status === 408) return 'network';
  if (status === 413) return 'context_length';
  if (status === 429) return /quota|billing|credit|insufficient/i.test(message) ? 'permission' : 'rate_limit';
  if (status === 529 || status === 503) return 'overloaded';
  if (status >= 500) return 'server';
  if (status === 400 || status === 422) {
    if (CONTEXT_RE.test(message)) return 'context_length';
    if (/api key not valid|invalid api key|invalid x-api-key|incorrect api key/i.test(message)) return 'auth';
    return 'invalid_request';
  }
  return 'unknown';
}

/** Pull a human message out of any vendor's error body. */
export function extractErrorMessage(text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const err = j.error;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object') {
      const e = err as Record<string, unknown>;
      const parts = [e.message, e.code && typeof e.code === 'string' ? `(${e.code})` : undefined].filter(
        (p): p is string => typeof p === 'string' && p.length > 0,
      );
      if (parts.length) return parts.join(' ');
    }
    if (typeof j.message === 'string') return j.message;
    if (typeof j.detail === 'string') return j.detail;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 500) || 'No error details.';
}

export function redactSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[redacted]');
  return out
    .replace(/\b(sk-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]{8,}/g, '$1…')
    .replace(/\b(AIza[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{20,}/g, '$1…')
    .replace(/\b(xai-[A-Za-z0-9]{4})[A-Za-z0-9]{12,}/g, '$1…');
}

export function errorFromResponse(status: number, text: string, headers: Headers, secrets: string[]): ProviderErrorInfo {
  const raw = extractErrorMessage(text);
  const message = redactSecrets(raw, secrets).slice(0, 1000);
  return {
    kind: kindForStatus(status, raw),
    status,
    message: `${statusLabel(status)}: ${message}`,
    retryAfterMs: retryAfterMs(headers),
  };
}

function statusLabel(status: number): string {
  const labels: Record<number, string> = {
    400: 'Bad request',
    401: 'Invalid API key',
    403: 'Permission denied',
    404: 'Not found',
    413: 'Request too large',
    429: 'Rate limited',
    500: 'Provider error',
    502: 'Provider error',
    503: 'Provider unavailable',
    529: 'Provider overloaded',
  };
  return `${labels[status] ?? 'HTTP error'} (${status})`;
}

/** Error that arrived inside an open stream (e.g. Anthropic `overloaded_error`). */
export function streamError(type: string | undefined, message: string, secrets: string[]): ProviderError {
  const t = (type ?? '').toLowerCase();
  const kind: ProviderErrorKind = /overload/.test(t)
    ? 'overloaded'
    : /rate|429|resource_exhausted/.test(t)
      ? 'rate_limit'
      : /context|length/.test(t) || CONTEXT_RE.test(message)
        ? 'context_length'
        : /auth|401|permission|403/.test(t)
          ? 'auth'
          : /invalid|400/.test(t)
            ? 'invalid_request'
            : 'server';
  return new ProviderError({ kind, message: redactSecrets(message, secrets).slice(0, 1000) });
}
