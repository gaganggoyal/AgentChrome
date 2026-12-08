// chrome.debugger sessions (spec 10.1): lazy attach per tab, a 30 s timeout per command, commands
// per tab serialized, and detach handling (the infobar's Cancel stops the run).

import { ToolError } from '../shared/errors';

export type CdpParams = Record<string, unknown>;
export type CdpListener = (tabId: number, method: string, params: CdpParams) => void;
export type DetachListener = (tabId: number, reason: string) => void;

const PROTOCOL = '1.3';
export const COMMAND_TIMEOUT = 30_000;

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e);
}

export class CdpSessions {
  private readonly attached = new Set<number>();
  private readonly attaching = new Map<number, Promise<void>>();
  private readonly queues = new Map<number, Promise<unknown>>();
  private readonly domains = new Map<number, Set<string>>();
  private readonly listeners = new Set<CdpListener>();
  private readonly detachListeners = new Set<DetachListener>();
  /** Domains to enable right after attaching (Runtime/Network when the optional tools are on). */
  extraDomains: string[] = [];

  constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      const tabId = source.tabId;
      if (tabId === undefined || !this.attached.has(tabId)) return;
      for (const l of [...this.listeners]) {
        try {
          l(tabId, method, (params ?? {}) as CdpParams);
        } catch (err) {
          console.warn('CDP listener failed', method, err);
        }
      }
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      const tabId = source.tabId;
      if (tabId === undefined || !this.attached.has(tabId)) return;
      this.forget(tabId);
      for (const l of [...this.detachListeners]) l(tabId, String(reason));
    });
  }

  onEvent(l: CdpListener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onDetach(l: DetachListener): () => void {
    this.detachListeners.add(l);
    return () => this.detachListeners.delete(l);
  }

  isAttached(tabId: number): boolean {
    return this.attached.has(tabId);
  }

  attachedTabs(): number[] {
    return [...this.attached];
  }

  ensure(tabId: number): Promise<void> {
    if (this.attached.has(tabId)) return Promise.resolve();
    let p = this.attaching.get(tabId);
    if (!p) {
      p = this.attach(tabId).finally(() => this.attaching.delete(tabId));
      this.attaching.set(tabId, p);
    }
    return p;
  }

  private async attach(tabId: number): Promise<void> {
    try {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (e) {
      const msg = messageOf(e);
      if (/already attached/i.test(msg) && (await this.attachedByUs(tabId))) {
        // Still attached from before a service-worker restart.
      } else if (/already attached/i.test(msg)) {
        throw new ToolError('Error: another debugger (for example DevTools) is attached to this tab. Close it and try again.');
      } else if (/no tab with/i.test(msg)) {
        throw new ToolError(`Error: tab ${tabId} no longer exists.`);
      } else if (/cannot (access|attach)|chrome:\/\/|chrome-extension:\/\/|devtools:\/\//i.test(msg)) {
        throw new ToolError('Error: the agent cannot control this page.');
      } else {
        throw new ToolError(`Error: could not attach to the tab (${msg.slice(0, 200)}).`);
      }
    }
    this.attached.add(tabId);
    this.domains.set(tabId, new Set());
    await this.raw(tabId, 'Page.enable');
    await this.raw(tabId, 'Page.setLifecycleEventsEnabled', { enabled: true });
    for (const d of this.extraDomains) await this.enableDomain(tabId, d).catch(() => undefined);
  }

  /**
   * A session this extension opened before a service-worker restart is still ours: Chrome keeps
   * debugger sessions per extension, not per worker. `TargetInfo` does not say which client is
   * attached (its `extensionId` names an extension *target*), so probe with a harmless command:
   * it only succeeds on our own session.
   */
  private async attachedByUs(tabId: number): Promise<boolean> {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Page.getFrameTree');
      return true;
    } catch {
      return false;
    }
  }

  async enableDomain(tabId: number, domain: string): Promise<void> {
    const set = this.domains.get(tabId);
    if (!set || set.has(domain)) return;
    set.add(domain);
    await this.raw(tabId, `${domain}.enable`);
  }

  /** Queued per tab, attaching first when needed. */
  send<T = CdpParams>(tabId: number, method: string, params?: CdpParams, timeoutMs = COMMAND_TIMEOUT): Promise<T> {
    const run = async (): Promise<T> => {
      await this.ensure(tabId);
      return this.raw<T>(tabId, method, params, timeoutMs);
    };
    const prev = this.queues.get(tabId) ?? Promise.resolve();
    const next = prev.then(run, run);
    this.queues.set(
      tabId,
      next.catch(() => undefined),
    );
    return next;
  }

  /** Not queued: for commands that must not wait behind others (closing a dialog). */
  async raw<T = CdpParams>(tabId: number, method: string, params?: CdpParams, timeoutMs = COMMAND_TIMEOUT): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ToolError(`Error: the browser did not answer ${method} within ${Math.round(timeoutMs / 1000)} seconds.`)),
        timeoutMs,
      );
    });
    try {
      const result = await Promise.race([chrome.debugger.sendCommand({ tabId }, method, params), timeout]);
      return (result ?? {}) as T;
    } catch (e) {
      if (e instanceof ToolError) throw e;
      const msg = messageOf(e);
      if (/not attached|detached/i.test(msg)) {
        this.forget(tabId);
        throw new ToolError('Error: the browser connection to this tab was lost. Try again.');
      }
      throw new ToolError(`Error: ${method} failed (${msg.slice(0, 300)}).`);
    } finally {
      clearTimeout(timer);
    }
  }

  async detach(tabId: number): Promise<void> {
    if (!this.attached.has(tabId)) return;
    this.forget(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Already gone.
    }
  }

  async detachAll(): Promise<void> {
    await Promise.all([...this.attached].map((t) => this.detach(t)));
  }

  private forget(tabId: number): void {
    this.attached.delete(tabId);
    this.queues.delete(tabId);
    this.domains.delete(tabId);
  }
}
