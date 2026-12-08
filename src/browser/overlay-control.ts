// Shows, hides and removes the "agent is working" overlay (spec 11.6). Failures are ignored: the
// overlay is a courtesy and must never break a tool call. It is re-injected after navigations.

import type { Point, Rect } from '../core/types';
import { NOT_INSTALLED, callInPage, injectFile } from './scripting';

const KEY = '__browserAgentOverlay';
const FILE = 'content/overlay.js';
const MARGIN = 8;

export class OverlayControl {
  private readonly wanted = new Set<number>();
  private readonly pills = new Map<number, Rect>();

  constructor(private readonly label: string) {}

  /** Show on this tab and keep it shown (re-injecting after navigations) until remove(). */
  async show(tabId: number): Promise<void> {
    this.wanted.add(tabId);
    await this.apply(tabId, 'show', [this.label]);
  }

  /** Temporarily hide (around screenshots and input on the pill). */
  async hide(tabId: number): Promise<boolean> {
    if (!this.wanted.has(tabId)) return false;
    try {
      const r = await callInPage(tabId, KEY, 'hide', []);
      return r.ok;
    } catch {
      return false;
    }
  }

  /** Undo hide(): shows again, injecting into a new document if the page navigated. */
  async restore(tabId: number): Promise<void> {
    if (this.wanted.has(tabId)) await this.apply(tabId, 'show', [this.label]);
  }

  async remove(tabId: number): Promise<void> {
    this.wanted.delete(tabId);
    this.pills.delete(tabId);
    try {
      await callInPage(tabId, KEY, 'remove', []);
    } catch {
      // The tab may be gone.
    }
  }

  async removeAll(): Promise<void> {
    await Promise.all([...this.wanted].map((t) => this.remove(t)));
  }

  /** Whether a point would land on the Stop pill. */
  covers(tabId: number, p: Point): boolean {
    const r = this.pills.get(tabId);
    if (!r || !this.wanted.has(tabId)) return false;
    return p.x >= r.x - MARGIN && p.x <= r.x + r.width + MARGIN && p.y >= r.y - MARGIN && p.y <= r.y + r.height + MARGIN;
  }

  private async apply(tabId: number, method: 'show', args: unknown[]): Promise<void> {
    try {
      let r = await callInPage(tabId, KEY, method, args);
      if (!r.ok && r.error === NOT_INSTALLED) {
        await injectFile(tabId, FILE);
        r = await callInPage(tabId, KEY, method, args);
      }
      if (r.ok && r.value && typeof r.value === 'object') {
        const v = r.value as { x: number; y: number; width: number; height: number };
        this.pills.set(tabId, { x: v.x, y: v.y, width: v.width, height: v.height });
      }
    } catch {
      // Uncontrollable page or navigation in progress.
    }
  }
}
