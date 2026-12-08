// Service worker entry (spec 16). Every listener is registered synchronously at the top level, so
// events that wake the worker are delivered.

import { CdpSessions } from '../browser/cdp';
import { BrowserEvents } from '../browser/events';
import { errorMessage } from '../shared/errors';
import { OVERLAY_STOP, OptionsRequestSchema, type OptionsResponse } from './messages';
import { Orchestrator } from './orchestrator';

const events = new BrowserEvents();
const cdp = new CdpSessions();
const orchestrator = new Orchestrator(cdp, events);

chrome.runtime.onConnect.addListener((port) => orchestrator.connect(port));

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  // The overlay's Stop pill: our content script, in one of the agent's tabs.
  if (
    sender.id === chrome.runtime.id &&
    sender.tab?.id !== undefined &&
    typeof msg === 'object' &&
    msg !== null &&
    (msg as { type?: unknown }).type === OVERLAY_STOP
  ) {
    orchestrator.stopFromTab(sender.tab.id);
    return false;
  }
  // Requests from the Options page (an extension page, never a content script).
  if (sender.id === chrome.runtime.id && (sender.url ?? '').startsWith(chrome.runtime.getURL('options.html'))) {
    const parsed = OptionsRequestSchema.safeParse(msg);
    if (!parsed.success) {
      sendResponse({ ok: false, error: 'Unknown request. Reload the Options page.' } satisfies OptionsResponse);
      return false;
    }
    orchestrator.deleteData(parsed.data.scope).then(
      () => sendResponse({ ok: true } satisfies OptionsResponse),
      (e: unknown) => sendResponse({ ok: false, error: errorMessage(e) } satisfies OptionsResponse),
    );
    return true; // The response is sent asynchronously.
  }
  return false;
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'stop-agent') orchestrator.stop();
});

chrome.notifications.onClicked.addListener((id) => orchestrator.onNotificationClicked(id));

// The toolbar button opens the side panel.
const openPanelOnClick = (): void => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
};
chrome.runtime.onInstalled.addListener(openPanelOnClick);
openPanelOnClick();
