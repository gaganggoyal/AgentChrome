// Downloads started by the agent are paused until the user confirms (spec 12.6). Chrome does not
// say which tab started a download, so a download that begins within a few seconds of an agent
// action during a run is treated as the agent's; the user's own downloads are left alone.

import type { StateChange } from '../core/types';
import type { BrowserEvents } from './events';

const ATTRIBUTION_WINDOW_MS = 5000;

export class DownloadGuard {
  private lastAgentAction = 0;
  private readonly tracked = new Map<number, string>();
  /** Waiting for the user's decision. */
  private readonly pending = new Set<number>();
  /** Finished before the pause took effect; reported only if the user allows the download. */
  private readonly finishedEarly = new Map<number, number | undefined>();
  private readonly offs: Array<() => void> = [];

  constructor(
    events: BrowserEvents,
    private readonly push: (c: StateChange) => void,
  ) {
    this.offs.push(
      events.on('downloadCreated', (item) => void this.onCreated(item)),
      events.on('downloadChanged', (delta) => void this.onChanged(delta)),
    );
  }

  noteAgentAction(): void {
    this.lastAgentAction = Date.now();
  }

  private async onCreated(item: chrome.downloads.DownloadItem): Promise<void> {
    if (Date.now() - this.lastAgentAction > ATTRIBUTION_WINDOW_MS) return;
    const url = item.finalUrl || item.url;
    // Saved by one of our own pages (Options → Export), never by the agent, which acts only in web pages.
    const own = chrome.runtime.getURL('');
    if (url.startsWith(own) || url.startsWith(`blob:${own}`)) return;
    this.tracked.set(item.id, url);
    this.pending.add(item.id);
    if (item.state === 'in_progress') await chrome.downloads.pause(item.id).catch(() => undefined);
    this.push({ type: 'download_blocked', downloadId: item.id, url });
  }

  private async onChanged(delta: chrome.downloads.DownloadDelta): Promise<void> {
    const url = this.tracked.get(delta.id);
    if (url === undefined) return;
    if (delta.state?.current === 'complete') {
      const [item] = await chrome.downloads.search({ id: delta.id }).catch(() => []);
      if (this.pending.has(delta.id)) {
        this.finishedEarly.set(delta.id, item?.fileSize);
        return;
      }
      this.tracked.delete(delta.id);
      this.push({ type: 'download_completed', downloadId: delta.id, url, sizeBytes: item?.fileSize });
    } else if (delta.state?.current === 'interrupted') {
      this.tracked.delete(delta.id);
      if (delta.error?.current === 'USER_CANCELED') return;
      this.push({ type: 'download_failed', downloadId: delta.id, url, error: delta.error?.current });
    }
  }

  async resume(id: number): Promise<void> {
    this.pending.delete(id);
    if (this.finishedEarly.has(id)) {
      const sizeBytes = this.finishedEarly.get(id);
      this.finishedEarly.delete(id);
      const url = this.tracked.get(id) ?? '';
      this.tracked.delete(id);
      this.push({ type: 'download_completed', downloadId: id, url, sizeBytes });
      return;
    }
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (item?.state === 'in_progress' && item.paused) await chrome.downloads.resume(id);
  }

  /** Cancel; a file that already finished (small files can beat the pause) is deleted. */
  async cancel(id: number): Promise<void> {
    this.tracked.delete(id);
    this.pending.delete(id);
    this.finishedEarly.delete(id);
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (item?.state === 'complete') {
      await chrome.downloads.removeFile(id).catch(() => undefined);
      await chrome.downloads.erase({ id }).catch(() => undefined);
      return;
    }
    await chrome.downloads.cancel(id).catch(() => undefined);
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
  }
}
