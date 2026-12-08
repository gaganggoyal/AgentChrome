// One place that registers Chrome event listeners, synchronously, when the service worker starts
// (spec 16.1), and fans them out to whoever is interested during a run.

type Handler<T> = (e: T) => void;

export interface BrowserEventMap {
  tabCreated: chrome.tabs.Tab;
  tabRemoved: { tabId: number };
  tabUpdated: { tabId: number; changeInfo: chrome.tabs.OnUpdatedInfo; tab: chrome.tabs.Tab };
  navBefore: { tabId: number; frameId: number; url: string };
  navCommitted: { tabId: number; frameId: number; url: string };
  navCompleted: { tabId: number; frameId: number; url: string };
  navError: { tabId: number; frameId: number; url: string; error: string };
  navHistoryState: { tabId: number; frameId: number; url: string };
  navCreatedTarget: { sourceTabId: number; tabId: number; url: string };
  downloadCreated: chrome.downloads.DownloadItem;
  downloadChanged: chrome.downloads.DownloadDelta;
}

export class BrowserEvents {
  private readonly handlers = new Map<keyof BrowserEventMap, Set<Handler<never>>>();

  constructor() {
    chrome.tabs.onCreated.addListener((tab) => this.emit('tabCreated', tab));
    chrome.tabs.onRemoved.addListener((tabId) => this.emit('tabRemoved', { tabId }));
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => this.emit('tabUpdated', { tabId, changeInfo, tab }));
    chrome.webNavigation.onBeforeNavigate.addListener((d) => this.emit('navBefore', { tabId: d.tabId, frameId: d.frameId, url: d.url }));
    chrome.webNavigation.onCommitted.addListener((d) => this.emit('navCommitted', { tabId: d.tabId, frameId: d.frameId, url: d.url }));
    chrome.webNavigation.onCompleted.addListener((d) => this.emit('navCompleted', { tabId: d.tabId, frameId: d.frameId, url: d.url }));
    chrome.webNavigation.onErrorOccurred.addListener((d) =>
      this.emit('navError', { tabId: d.tabId, frameId: d.frameId, url: d.url, error: d.error }),
    );
    chrome.webNavigation.onHistoryStateUpdated.addListener((d) =>
      this.emit('navHistoryState', { tabId: d.tabId, frameId: d.frameId, url: d.url }),
    );
    chrome.webNavigation.onReferenceFragmentUpdated.addListener((d) =>
      this.emit('navHistoryState', { tabId: d.tabId, frameId: d.frameId, url: d.url }),
    );
    chrome.webNavigation.onCreatedNavigationTarget.addListener((d) =>
      this.emit('navCreatedTarget', { sourceTabId: d.sourceTabId, tabId: d.tabId, url: d.url }),
    );
    chrome.downloads.onCreated.addListener((item) => this.emit('downloadCreated', item));
    chrome.downloads.onChanged.addListener((delta) => this.emit('downloadChanged', delta));
  }

  on<K extends keyof BrowserEventMap>(type: K, handler: Handler<BrowserEventMap[K]>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as Handler<never>);
    return () => set.delete(handler as Handler<never>);
  }

  /** Resolves with the first event that matches, or undefined after `timeoutMs`. */
  waitFor<K extends keyof BrowserEventMap>(
    type: K,
    match: (e: BrowserEventMap[K]) => boolean,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserEventMap[K] | undefined> {
    return waitForAny(this, [type], match as (e: BrowserEventMap[keyof BrowserEventMap]) => boolean, timeoutMs, signal).then(
      (r) => r?.event as BrowserEventMap[K] | undefined,
    );
  }

  private emit<K extends keyof BrowserEventMap>(type: K, e: BrowserEventMap[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const h of [...set]) {
      try {
        (h as Handler<BrowserEventMap[K]>)(e);
      } catch (err) {
        console.warn('BrowserEvents handler failed', type, err);
      }
    }
  }
}

/** The first of several event types that matches. Subscribe before triggering the action. */
export function waitForAny<K extends keyof BrowserEventMap>(
  events: BrowserEvents,
  types: K[],
  match: (e: BrowserEventMap[K], type: K) => boolean,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ type: K; event: BrowserEventMap[K] } | undefined> {
  return new Promise((resolve) => {
    const offs: Array<() => void> = [];
    const finish = (r: { type: K; event: BrowserEventMap[K] } | undefined): void => {
      clearTimeout(timer);
      for (const off of offs) off();
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const onAbort = (): void => finish(undefined);
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    for (const type of types) {
      offs.push(
        events.on(type, (e) => {
          if (match(e, type)) finish({ type, event: e });
        }),
      );
    }
  });
}
