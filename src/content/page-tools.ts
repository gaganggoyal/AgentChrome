// Content-script entry (classic IIFE, isolated world, top frame). Installs the page tools once per
// document; a newer extension version replaces an older copy (spec 11.1). The service worker calls
// them with chrome.scripting.executeScript({func}) — see browser/page-bridge.ts.

import { PAGE_TOOLS_VERSION, createPageTools, type PageToolsApi } from './page-tools-core';

const KEY = '__browserAgentPageTools';
const holder = globalThis as unknown as Record<string, PageToolsApi | undefined>;

function shadowRootOf(el: Element): ShadowRoot | null {
  try {
    // Reaches closed shadow roots too; content scripts only.
    return chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
  } catch {
    return el.shadowRoot;
  }
}

if (holder[KEY]?.version !== PAGE_TOOLS_VERSION) {
  const hasDomApi = typeof chrome !== 'undefined' && typeof chrome.dom?.openOrClosedShadowRoot === 'function';
  holder[KEY] = createPageTools(window, hasDomApi ? { shadowRootOf } : {});
}
