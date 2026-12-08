// Text the agent has read, per host, so a later navigation can be checked for data carried off
// that page (spec 13.5). Bounded: a long task must not keep every page forever.

import { normalizeHost } from '../shared/urls';

const MAX_CHARS = 200_000;
const MAX_HOSTS = 20;

/**
 * Most recent page text per normalized host. Map order is least-recently written first, so
 * eviction drops `keys().next()` and a rewrite moves that host to the end.
 */
export class ReadTextLog {
  private readonly byHost = new Map<string, string>();

  record(host: string, text: string): void {
    const h = normalizeHost(host);
    if (!h) return;
    const prev = this.byHost.get(h) ?? '';
    this.byHost.delete(h);
    this.byHost.set(h, tail(prev, text));
    while (this.byHost.size > MAX_HOSTS) {
      const oldest = this.byHost.keys().next();
      if (oldest.done) break;
      this.byHost.delete(oldest.value);
    }
  }

  text(host: string): string | undefined {
    return this.byHost.get(normalizeHost(host));
  }

  get size(): number {
    return this.byHost.size;
  }

  /** Live view, oldest write first. Callers must not mutate it. */
  snapshot(): ReadonlyMap<string, string> {
    return this.byHost;
  }
}

/** Keep the most recent `MAX_CHARS` of `prev` with `text` appended. */
function tail(prev: string, text: string): string {
  if (text.length >= MAX_CHARS) return text.slice(text.length - MAX_CHARS);
  if (prev.length + text.length <= MAX_CHARS) return prev + text;
  return (prev + text).slice(prev.length + text.length - MAX_CHARS);
}
