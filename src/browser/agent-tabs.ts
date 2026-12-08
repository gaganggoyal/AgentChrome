// The agent's tabs (spec 4, 7.3 tab tools): the tab the task started in plus every tab the agent
// opened or that an agent tab opened. A Chrome tab group shows them; our own set is the source of
// truth, so a user's existing group is never taken apart.

import type { StateChange, TabInfo } from '../core/types';
import { ToolError } from '../shared/errors';
import type { BrowserEvents } from './events';

const GROUP_TITLE = 'BrowserAgent';

export interface AgentTabsState {
  tabIds: number[];
  current?: number;
  groupId?: number;
  windowId?: number;
}

export class AgentTabs {
  private readonly ids = new Set<number>();
  private current: number | undefined;
  private groupId: number | undefined;
  private windowId: number | undefined;
  /** Tabs the agent closed itself (not reported back as a state change). */
  private readonly closing = new Set<number>();
  private readonly offs: Array<() => void> = [];

  constructor(
    events: BrowserEvents,
    private readonly push: (c: StateChange) => void,
    private readonly onChange: () => void = () => {},
  ) {
    this.offs.push(
      events.on('navCreatedTarget', (e) => {
        if (this.ids.has(e.sourceTabId) && !this.ids.has(e.tabId)) void this.adopt(e.tabId, e.url);
      }),
      events.on('tabCreated', (tab) => {
        if (tab.id !== undefined && tab.openerTabId !== undefined && this.ids.has(tab.openerTabId) && !this.ids.has(tab.id)) {
          void this.adopt(tab.id, tab.pendingUrl ?? tab.url ?? '');
        }
      }),
      events.on('tabRemoved', ({ tabId }) => {
        if (!this.ids.delete(tabId)) return;
        if (this.closing.delete(tabId)) return;
        this.push({ type: 'tab_closed', tabId });
        if (this.current === tabId) this.current = [...this.ids].pop();
        this.onChange();
      }),
    );
  }

  /** Start with the tab the user was on when they sent the task. */
  async start(tabId: number | undefined): Promise<void> {
    if (tabId === undefined) return;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab?.id) return;
    this.ids.add(tab.id);
    this.current = tab.id;
    this.windowId = tab.windowId;
    if (tab.groupId === undefined || tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) await this.group(tab.id);
    this.onChange();
  }

  /** Restore after a service-worker restart. */
  async restore(state: AgentTabsState): Promise<void> {
    for (const id of state.tabIds) {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      if (tab?.id !== undefined) this.ids.add(tab.id);
    }
    this.current = state.current !== undefined && this.ids.has(state.current) ? state.current : [...this.ids].pop();
    this.groupId = state.groupId;
    this.windowId = state.windowId;
  }

  state(): AgentTabsState {
    return { tabIds: [...this.ids], current: this.current, groupId: this.groupId, windowId: this.windowId };
  }

  has(tabId: number): boolean {
    return this.ids.has(tabId);
  }

  activeTabId(): number | undefined {
    return this.current;
  }

  async list(): Promise<TabInfo[]> {
    const out: TabInfo[] = [];
    for (const id of [...this.ids]) {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      if (!tab || tab.id === undefined) {
        this.ids.delete(id);
        continue;
      }
      out.push({ tabId: tab.id, url: tab.url ?? tab.pendingUrl ?? '', title: tab.title ?? '', active: false });
    }
    if (this.current === undefined || !this.ids.has(this.current)) this.current = out[out.length - 1]?.tabId;
    for (const t of out) t.active = t.tabId === this.current;
    return out;
  }

  async get(tabId: number): Promise<TabInfo | undefined> {
    if (!this.ids.has(tabId)) return undefined;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab || tab.id === undefined) return undefined;
    return { tabId: tab.id, url: tab.url ?? tab.pendingUrl ?? '', title: tab.title ?? '', active: tab.id === this.current };
  }

  async setActive(tabId: number): Promise<void> {
    if (!this.ids.has(tabId)) throw new ToolError(`Error: tab_id ${tabId} is not one of the agent's tabs.`);
    this.current = tabId;
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    this.onChange();
  }

  /** Bring the agent's tab to the front of its window: background tabs do not paint. */
  async ensureVisible(tabId: number): Promise<void> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab && !tab.active) await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  }

  async create(): Promise<TabInfo> {
    const props: chrome.tabs.CreateProperties = { url: 'about:blank', active: true };
    if (this.windowId !== undefined) props.windowId = this.windowId;
    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.create(props);
    } catch {
      tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    }
    if (tab.id === undefined) throw new ToolError('Error: could not open a new tab.');
    this.ids.add(tab.id);
    this.current = tab.id;
    this.windowId ??= tab.windowId;
    await this.group(tab.id);
    this.onChange();
    return { tabId: tab.id, url: tab.url ?? 'about:blank', title: tab.title ?? '', active: true };
  }

  async close(tabId: number): Promise<void> {
    if (!this.ids.has(tabId)) throw new ToolError(`Error: tab_id ${tabId} is not one of the agent's tabs.`);
    this.closing.add(tabId);
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      this.closing.delete(tabId);
    }
    this.ids.delete(tabId);
    if (this.current === tabId) this.current = [...this.ids].pop();
    this.onChange();
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
  }

  private async adopt(tabId: number, url: string): Promise<void> {
    this.ids.add(tabId);
    this.push({ type: 'tab_opened', tabId, url });
    await this.group(tabId);
    this.onChange();
  }

  private async group(tabId: number): Promise<void> {
    const tabIds: [number] = [tabId];
    try {
      if (this.groupId !== undefined) {
        const exists = await chrome.tabGroups.get(this.groupId).catch(() => undefined);
        if (exists) {
          await chrome.tabs.group({ tabIds, groupId: this.groupId });
          return;
        }
      }
      const opts: chrome.tabs.GroupOptions = { tabIds };
      if (this.windowId !== undefined) opts.createProperties = { windowId: this.windowId };
      this.groupId = await chrome.tabs.group(opts);
      await chrome.tabGroups.update(this.groupId, { title: GROUP_TITLE, color: 'purple' });
    } catch {
      // Grouping is cosmetic (e.g. the tab is in another window or a PWA window).
    }
  }
}
