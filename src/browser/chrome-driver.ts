// BrowserDriver over Chrome extension APIs and CDP (spec 10). One instance per run; the
// CdpSessions and BrowserEvents it uses are created once when the service worker starts.

import type { BrowserDriver, ImageBudget, MouseButton, ScrollDirection } from '../core/interfaces';
import { clamp, frameFor } from '../core/geometry';
import type { ImageBlock, Modifier, Point, Rect, Screenshot, StateChange, TabInfo } from '../core/types';
import { ToolError, sleep } from '../shared/errors';
import { oneLine } from '../shared/text';
import { AgentTabs, type AgentTabsState } from './agent-tabs';
import type { CdpParams, CdpSessions } from './cdp';
import { DownloadGuard } from './downloads';
import { waitForAny, type BrowserEvents } from './events';
import { resizeImage } from './images';
import { InputController, type Platform } from './input';
import { OverlayControl } from './overlay-control';

export interface DriverOptions {
  platform: Platform;
  consoleLog: boolean;
  networkLog: boolean;
  showOverlay: boolean;
  overlayLabel: string;
  /** The user pressed Cancel on Chrome's "started debugging this browser" bar. */
  onUserCancel(): void;
  /** The agent's tab set changed (the orchestrator persists it). */
  onTabsChanged?(): void;
}

const NAV_TIMEOUT = 30_000;
const LOG_MAX = 500;
const SETTLE_START_MS = 1000;
const SETTLE_DONE_MS = 10_000;

interface NavState {
  startedAt: number;
  doneAt: number;
  historyAt: number;
}

export class ChromeBrowserDriver implements BrowserDriver {
  readonly tabs: AgentTabs;
  private readonly downloads: DownloadGuard;
  private readonly overlay: OverlayControl;
  private readonly input: InputController;
  private changes: StateChange[] = [];
  private readonly consoleLogs = new Map<number, string[]>();
  private readonly networkLogs = new Map<number, string[]>();
  private readonly requestUrls = new Map<string, string>();
  private readonly nav = new Map<number, NavState>();
  private readonly actionAt = new Map<number, number>();
  private readonly offs: Array<() => void> = [];

  constructor(
    private readonly cdp: CdpSessions,
    private readonly events: BrowserEvents,
    private readonly opts: DriverOptions,
  ) {
    const push = (c: StateChange): void => {
      this.changes.push(c);
    };
    this.tabs = new AgentTabs(events, push, opts.onTabsChanged);
    this.downloads = new DownloadGuard(events, push);
    this.overlay = new OverlayControl(opts.overlayLabel);
    this.input = new InputController(cdp, opts.platform);
    cdp.extraDomains = [...(opts.consoleLog ? ['Runtime'] : []), ...(opts.networkLog ? ['Network'] : [])];
    this.offs.push(
      cdp.onEvent((tabId, method, params) => this.onCdpEvent(tabId, method, params)),
      cdp.onDetach((tabId, reason) => {
        if (reason === 'canceled_by_user' && this.tabs.has(tabId)) opts.onUserCancel();
      }),
      events.on('navBefore', (e) => {
        if (e.frameId === 0 && this.tabs.has(e.tabId)) this.navState(e.tabId).startedAt = Date.now();
      }),
      events.on('navCompleted', (e) => {
        if (e.frameId === 0 && this.tabs.has(e.tabId)) this.navState(e.tabId).doneAt = Date.now();
      }),
      events.on('navError', (e) => {
        if (e.frameId === 0 && this.tabs.has(e.tabId)) this.navState(e.tabId).doneAt = Date.now();
      }),
      events.on('navHistoryState', (e) => {
        if (e.frameId === 0 && this.tabs.has(e.tabId)) this.navState(e.tabId).historyAt = Date.now();
      }),
    );
  }

  // ----------------------------------------------------------------------------------------------
  // Run setup

  async start(startTabId: number | undefined): Promise<void> {
    await this.tabs.start(startTabId);
    const current = this.tabs.activeTabId();
    if (current !== undefined) await this.showOverlay(current);
  }

  async restore(state: AgentTabsState): Promise<void> {
    await this.tabs.restore(state);
    const current = this.tabs.activeTabId();
    if (current !== undefined) await this.showOverlay(current);
  }

  private async showOverlay(tabId: number): Promise<void> {
    if (this.opts.showOverlay) await this.overlay.show(tabId);
  }

  private navState(tabId: number): NavState {
    let s = this.nav.get(tabId);
    if (!s) {
      s = { startedAt: 0, doneAt: 0, historyAt: 0 };
      this.nav.set(tabId, s);
    }
    return s;
  }

  private markAction(tabId: number): void {
    this.actionAt.set(tabId, Date.now());
    this.downloads.noteAgentAction();
  }

  // ----------------------------------------------------------------------------------------------
  // CDP events: dialogs and the optional console/network buffers

  private onCdpEvent(tabId: number, method: string, p: CdpParams): void {
    if (!this.tabs.has(tabId)) return;
    switch (method) {
      case 'Page.javascriptDialogOpening': {
        const kind = String(p.type ?? 'alert');
        const accept = kind === 'alert' || kind === 'beforeunload';
        void this.cdp.raw(tabId, 'Page.handleJavaScriptDialog', { accept }).catch(() => undefined);
        this.changes.push({ type: 'dialog', kind, message: String(p.message ?? ''), accepted: accept });
        break;
      }
      case 'Runtime.consoleAPICalled': {
        const args = Array.isArray(p.args) ? (p.args as CdpParams[]) : [];
        this.log(this.consoleLogs, tabId, `[${String(p.type ?? 'log')}] ${args.map(remoteText).join(' ')}`);
        break;
      }
      case 'Runtime.exceptionThrown': {
        const d = (p.exceptionDetails ?? {}) as CdpParams;
        const ex = (d.exception ?? {}) as CdpParams;
        this.log(this.consoleLogs, tabId, `[exception] ${String(ex.description ?? d.text ?? 'Uncaught error')}`);
        break;
      }
      case 'Network.requestWillBeSent': {
        const req = (p.request ?? {}) as CdpParams;
        if (typeof p.requestId === 'string' && typeof req.url === 'string') {
          this.requestUrls.set(p.requestId, req.url);
          if (this.requestUrls.size > 2000) this.requestUrls.delete(this.requestUrls.keys().next().value as string);
        }
        break;
      }
      case 'Network.responseReceived': {
        const r = (p.response ?? {}) as CdpParams;
        this.log(this.networkLogs, tabId, `${String(r.status ?? '?')} ${String(p.type ?? '')} ${String(r.url ?? '')}`);
        break;
      }
      case 'Network.loadingFailed': {
        const url = this.requestUrls.get(String(p.requestId)) ?? '';
        this.log(this.networkLogs, tabId, `FAILED ${String(p.errorText ?? '')} ${String(p.type ?? '')} ${url}`);
        break;
      }
    }
  }

  private log(map: Map<number, string[]>, tabId: number, line: string): void {
    let buf = map.get(tabId);
    if (!buf) {
      buf = [];
      map.set(tabId, buf);
    }
    buf.push(oneLine(line, 2000));
    if (buf.length > LOG_MAX) buf.splice(0, buf.length - LOG_MAX);
  }

  private drain(map: Map<number, string[]>, tabId: number, pattern?: string): string {
    const entries = map.get(tabId) ?? [];
    map.set(tabId, []);
    const re = pattern ? new RegExp(pattern, 'i') : undefined;
    const lines = re ? entries.filter((l) => re.test(l)) : entries;
    return lines.join('\n');
  }

  // ----------------------------------------------------------------------------------------------
  // Tabs

  listTabs(): Promise<TabInfo[]> {
    return this.tabs.list();
  }

  activeTabId(): number | undefined {
    return this.tabs.activeTabId();
  }

  async setActiveTab(tabId: number): Promise<void> {
    await this.tabs.setActive(tabId);
    await this.showOverlay(tabId);
  }

  newTab(): Promise<TabInfo> {
    return this.tabs.create();
  }

  async closeTab(tabId: number): Promise<void> {
    await this.overlay.remove(tabId);
    await this.cdp.detach(tabId);
    await this.tabs.close(tabId);
  }

  getTab(tabId: number): Promise<TabInfo | undefined> {
    return this.tabs.get(tabId);
  }

  // ----------------------------------------------------------------------------------------------
  // Navigation (spec 10.4)

  async navigate(tabId: number, url: string): Promise<{ url: string; title: string; status?: number }> {
    this.markAction(tabId);
    await this.cdp.ensure(tabId);
    const lifecycle: CdpParams[] = [];
    const off = this.cdp.onEvent((t, m, p) => {
      if (t === tabId && m === 'Page.lifecycleEvent') lifecycle.push(p);
    });
    try {
      const r = await this.cdp.send<{ frameId?: string; loaderId?: string; errorText?: string }>(
        tabId,
        'Page.navigate',
        { url, transitionType: 'typed' },
        NAV_TIMEOUT,
      );
      if (r.errorText && r.errorText !== 'net::ERR_ABORTED') {
        throw new ToolError(`Error: Navigation to ${oneLine(url, 500)} failed (${oneLine(r.errorText, 200)}).`);
      }
      if (r.loaderId && !r.errorText) {
        if (!(await waitLifecycle(lifecycle, r.loaderId, 'DOMContentLoaded', NAV_TIMEOUT))) {
          throw new ToolError(`Error: Navigation to ${oneLine(url, 500)} timed out after 30 seconds. The page may be unavailable.`);
        }
        await waitLifecycle(lifecycle, r.loaderId, 'load', 2000);
      } else if (r.errorText) {
        // Aborted: often the URL started a download (reported as a state change) or was replaced.
        await sleep(300);
      }
    } finally {
      off();
    }
    const tab = await this.tabs.get(tabId);
    await this.showOverlay(tabId);
    return { url: tab?.url ?? url, title: tab?.title ?? '' };
  }

  async history(tabId: number, direction: 'back' | 'forward' | 'reload'): Promise<{ url: string; title: string }> {
    this.markAction(tabId);
    const finished = waitForAny(
      this.events,
      ['navCompleted', 'navError', 'navHistoryState'],
      (e) => e.tabId === tabId && e.frameId === 0,
      15_000,
    );
    try {
      if (direction === 'back') await chrome.tabs.goBack(tabId);
      else if (direction === 'forward') await chrome.tabs.goForward(tabId);
      else await chrome.tabs.reload(tabId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/cannot find/i.test(msg)) {
        throw new ToolError(`Error: there is no ${direction === 'back' ? 'previous' : 'next'} page in this tab's history.`);
      }
      throw new ToolError(`Error: could not go ${direction} (${oneLine(msg, 200)}).`);
    }
    await finished;
    const tab = await this.tabs.get(tabId);
    await this.showOverlay(tabId);
    return { url: tab?.url ?? '', title: tab?.title ?? '' };
  }

  async historyTarget(tabId: number, direction: 'back' | 'forward'): Promise<string | undefined> {
    const h = await this.cdp.send<{ currentIndex?: number; entries?: Array<{ url?: string }> }>(tabId, 'Page.getNavigationHistory');
    if (typeof h.currentIndex !== 'number' || !Array.isArray(h.entries)) return undefined;
    return h.entries[h.currentIndex + (direction === 'back' ? -1 : 1)]?.url;
  }

  /** After a click or key: wait up to 1 s for a navigation to start, then up to 10 s for it to finish. */
  async settleAfterAction(tabId: number, urlBefore: string): Promise<{ navigated: boolean; url: string }> {
    const since = this.actionAt.get(tabId) ?? Date.now();
    const startDeadline = since + SETTLE_START_MS;
    let started = false;
    while (Date.now() < startDeadline) {
      const s = this.nav.get(tabId);
      if (s && s.startedAt >= since) {
        started = true;
        break;
      }
      if (s && s.historyAt >= since) break;
      await sleep(50);
    }
    if (started) {
      const doneDeadline = Date.now() + SETTLE_DONE_MS;
      while (Date.now() < doneDeadline) {
        const s = this.navState(tabId);
        if (s.doneAt >= s.startedAt) break;
        await sleep(100);
      }
    }
    const tab = await this.tabs.get(tabId);
    const url = tab?.url ?? urlBefore;
    const navigated = started || url !== urlBefore;
    if (navigated) await this.showOverlay(tabId);
    return { navigated, url };
  }

  // ----------------------------------------------------------------------------------------------
  // Screenshots (spec 10.2)

  private async metrics(tabId: number): Promise<{ cssWidth: number; cssHeight: number; pageX: number; pageY: number }> {
    const r = await this.cdp.send<{ cssVisualViewport?: CdpParams; cssLayoutViewport?: CdpParams }>(tabId, 'Page.getLayoutMetrics');
    const v = r.cssVisualViewport ?? r.cssLayoutViewport ?? {};
    return {
      cssWidth: Math.max(1, Math.round(Number(v.clientWidth) || 0)),
      cssHeight: Math.max(1, Math.round(Number(v.clientHeight) || 0)),
      pageX: Number(v.pageX) || 0,
      pageY: Number(v.pageY) || 0,
    };
  }

  async viewport(tabId: number): Promise<{ cssWidth: number; cssHeight: number }> {
    const m = await this.metrics(tabId);
    return { cssWidth: m.cssWidth, cssHeight: m.cssHeight };
  }

  private async capture(tabId: number, params: CdpParams): Promise<string> {
    await this.tabs.ensureVisible(tabId);
    await this.overlay.hide(tabId);
    try {
      const r = await this.cdp.send<{ data?: string }>(tabId, 'Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
        fromSurface: true,
        ...params,
      });
      if (!r.data) throw new ToolError('Error: the browser returned no screenshot.');
      return r.data;
    } finally {
      await this.overlay.restore(tabId);
    }
  }

  async screenshot(tabId: number, budget: ImageBudget): Promise<Screenshot> {
    const m = await this.metrics(tabId);
    const frame = frameFor(m.cssWidth, m.cssHeight, budget);
    const png = await this.capture(tabId, {});
    const data = await resizeImage(png, frame.imageWidth, frame.imageHeight, 'image/jpeg', 0.8);
    const tab = await this.tabs.get(tabId);
    return {
      image: { type: 'image', mediaType: 'image/jpeg', data, width: frame.imageWidth, height: frame.imageHeight },
      frame,
      url: tab?.url ?? '',
      capturedAt: Date.now(),
    };
  }

  async zoom(tabId: number, region: Rect, budget: ImageBudget): Promise<ImageBlock> {
    const m = await this.metrics(tabId);
    const x = clamp(region.x, 0, m.cssWidth);
    const y = clamp(region.y, 0, m.cssHeight);
    const w = Math.min(region.width, m.cssWidth - x);
    const h = Math.min(region.height, m.cssHeight - y);
    if (w < 1 || h < 1) throw new ToolError('Error: the zoom region is outside the visible part of the page.');
    const png = await this.capture(tabId, { clip: { x: m.pageX + x, y: m.pageY + y, width: w, height: h, scale: 1 } });
    const s = Math.min(budget.maxLongEdge / Math.max(w, h), Math.sqrt(budget.maxPixels / (w * h)));
    const tw = Math.max(1, Math.round(w * s));
    const th = Math.max(1, Math.round(h * s));
    const data = await resizeImage(png, tw, th, 'image/png');
    return { type: 'image', mediaType: 'image/png', data, width: tw, height: th };
  }

  // ----------------------------------------------------------------------------------------------
  // Input (spec 10.3). Points that fall on the overlay's Stop pill hide it first.

  private async onPage<T>(tabId: number, points: Point[], fn: () => Promise<T>): Promise<T> {
    this.markAction(tabId);
    await this.tabs.ensureVisible(tabId);
    const onPill = points.some((p) => this.overlay.covers(tabId, p));
    if (onPill) await this.overlay.hide(tabId);
    try {
      return await fn();
    } finally {
      if (onPill) await this.overlay.restore(tabId);
    }
  }

  click(tabId: number, p: Point, o: { button: MouseButton; count: 1 | 2 | 3; modifiers: Modifier[] }): Promise<void> {
    return this.onPage(tabId, [p], () => this.input.click(tabId, p, o));
  }

  mouseMove(tabId: number, p: Point): Promise<void> {
    return this.onPage(tabId, [p], () => this.input.move(tabId, p));
  }

  mouseDown(tabId: number, p: Point): Promise<void> {
    return this.onPage(tabId, [p], () => this.input.down(tabId, p));
  }

  mouseUp(tabId: number, p: Point): Promise<void> {
    return this.onPage(tabId, [p], () => this.input.up(tabId, p));
  }

  drag(tabId: number, from: Point, to: Point): Promise<void> {
    return this.onPage(tabId, [from, to], () => this.input.drag(tabId, from, to));
  }

  async scroll(tabId: number, p: Point, dir: ScrollDirection, amount: number): Promise<{ moved: boolean }> {
    const before = await scrollSignature(tabId, p);
    await this.onPage(tabId, [p], () => this.input.wheel(tabId, p, dir, amount));
    await sleep(350);
    const after = await scrollSignature(tabId, p);
    return { moved: before === undefined || after === undefined || before !== after };
  }

  typeText(tabId: number, text: string): Promise<void> {
    return this.onPage(tabId, [], () => this.input.typeText(tabId, text));
  }

  pressKeys(tabId: number, sequence: string, repeat: number): Promise<void> {
    return this.onPage(tabId, [], () => this.input.pressKeys(tabId, sequence, repeat));
  }

  holdKeys(tabId: number, chord: string, durationMs: number, signal: AbortSignal): Promise<void> {
    return this.onPage(tabId, [], () => this.input.holdKeys(tabId, chord, durationMs, signal));
  }

  // ----------------------------------------------------------------------------------------------
  // Optional tools (spec 10.6)

  async evaluate(tabId: number, expression: string): Promise<string> {
    this.markAction(tabId);
    const r = await this.cdp.send<{ result?: CdpParams; exceptionDetails?: CdpParams }>(
      tabId,
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, replMode: true, userGesture: true, timeout: 15_000 },
      20_000,
    );
    if (r.exceptionDetails) {
      const ex = (r.exceptionDetails.exception ?? {}) as CdpParams;
      throw new ToolError(`Error: the script threw: ${oneLine(String(ex.description ?? r.exceptionDetails.text ?? 'an error'), 1000)}`);
    }
    return remoteValue(r.result ?? {});
  }

  async readConsole(tabId: number, pattern?: string): Promise<string> {
    await this.cdp.ensure(tabId);
    await this.cdp.enableDomain(tabId, 'Runtime');
    return this.drain(this.consoleLogs, tabId, pattern);
  }

  async readNetwork(tabId: number, pattern?: string): Promise<string> {
    await this.cdp.ensure(tabId);
    await this.cdp.enableDomain(tabId, 'Network');
    return this.drain(this.networkLogs, tabId, pattern);
  }

  // ----------------------------------------------------------------------------------------------
  // Downloads, state changes, teardown

  resumeDownload(downloadId: number): Promise<void> {
    return this.downloads.resume(downloadId);
  }

  cancelDownload(downloadId: number): Promise<void> {
    return this.downloads.cancel(downloadId);
  }

  takeStateChanges(): StateChange[] {
    const out = this.changes;
    this.changes = [];
    return out;
  }

  async release(): Promise<void> {
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.tabs.dispose();
    this.downloads.dispose();
    await this.overlay.removeAll();
    await this.cdp.detachAll();
  }
}

async function waitLifecycle(buffer: CdpParams[], loaderId: string, name: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (buffer.some((e) => e.loaderId === loaderId && e.name === name)) return true;
    await sleep(50);
  }
  return false;
}

function remoteText(o: CdpParams): string {
  if (typeof o.value === 'string') return o.value;
  if (o.value !== undefined) {
    try {
      return JSON.stringify(o.value);
    } catch {
      return String(o.value);
    }
  }
  return String(o.description ?? o.unserializableValue ?? o.type ?? '');
}

function remoteValue(o: CdpParams): string {
  if (o.type === 'undefined') return 'undefined';
  if ('value' in o) {
    if (typeof o.value === 'string') return o.value;
    try {
      return JSON.stringify(o.value, null, 2) ?? 'undefined';
    } catch {
      return String(o.value);
    }
  }
  return String(o.description ?? o.unserializableValue ?? o.type ?? '');
}

/** Scroll positions of the window and of every scrollable ancestor of the element at the point. */
function scrollProbe(x: number, y: number): string | null {
  let el: Element | null = document.elementFromPoint(x, y);
  if (el && (el.localName === 'iframe' || el.localName === 'frame')) return null;
  const parts: number[] = [Math.round(window.scrollX), Math.round(window.scrollY)];
  for (let i = 0; el && i < 40; i++) {
    if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) {
      parts.push(Math.round(el.scrollTop), Math.round(el.scrollLeft));
    }
    el = el.parentElement;
  }
  return parts.join(',');
}

async function scrollSignature(tabId: number, p: Point): Promise<string | undefined> {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: scrollProbe, args: [p.x, p.y] });
    return typeof r?.result === 'string' ? r.result : undefined;
  } catch {
    return undefined;
  }
}
