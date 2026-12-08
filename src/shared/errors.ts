import type { ProviderErrorInfo, ProviderErrorKind } from '../core/types';

/** An error whose message the model reads as a tool result (spec 7.5: fixed, path-free texts). */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

/** A failure talking to a model provider, normalized across vendors (spec 8.1). */
export class ProviderError extends Error implements ProviderErrorInfo {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(info: ProviderErrorInfo) {
    super(info.message);
    this.name = 'ProviderError';
    this.kind = info.kind;
    this.status = info.status;
    this.retryAfterMs = info.retryAfterMs;
  }

  get retryable(): boolean {
    return ['rate_limit', 'overloaded', 'server', 'network'].includes(this.kind);
  }

  toInfo(): ProviderErrorInfo {
    return { kind: this.kind, status: this.status, message: this.message, retryAfterMs: this.retryAfterMs };
  }
}

/** Thrown when the user stopped the run. */
export class CancelledError extends Error {
  constructor() {
    super('Cancelled: the user stopped the agent.');
    this.name = 'CancelledError';
  }
}

export function isAbortError(e: unknown): boolean {
  return (
    e instanceof CancelledError ||
    (e instanceof DOMException && e.name === 'AbortError') ||
    (e instanceof ProviderError && e.kind === 'aborted') ||
    (e instanceof Error && e.name === 'AbortError')
  );
}

/** A message safe to show: an Error's message, never a stack, cut short. */
export function errorMessage(e: unknown, limit = 500): string {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : 'Unknown error';
  return msg.length > limit ? msg.slice(0, limit) + '…' : msg;
}

/** Resolve after `ms`, or reject with CancelledError when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
