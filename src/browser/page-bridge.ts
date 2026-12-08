// PageTools over chrome.scripting: injects content/page-tools.js once per document and calls it.

import type { PageTools } from '../core/interfaces';
import type { ElementSummary, Point, ResolvedRef } from '../core/types';
import { ToolError } from '../shared/errors';
import { NOT_INSTALLED, callInPage, injectFile } from './scripting';

const KEY = '__browserAgentPageTools';
const FILE = 'content/page-tools.js';

export class PageBridge implements PageTools {
  private async call<T>(tabId: number, method: string, args: unknown[]): Promise<T> {
    let r = await callInPage(tabId, KEY, method, args);
    if (!r.ok && r.error === NOT_INSTALLED) {
      await injectFile(tabId, FILE);
      r = await callInPage(tabId, KEY, method, args);
    }
    if (!r.ok) {
      throw new ToolError(r.error === NOT_INSTALLED ? 'Error: the page tools could not be loaded on this page.' : r.error);
    }
    return r.value as T;
  }

  readPage(tabId: number, o: { filter: 'visible' | 'interactive' | 'all'; depth: number; ref?: string; maxChars: number }): Promise<string> {
    return this.call(tabId, 'readPage', [o]);
  }

  find(tabId: number, query: string, maxResults: number): Promise<string> {
    return this.call(tabId, 'find', [query, maxResults]);
  }

  pageText(tabId: number, maxChars: number): Promise<string> {
    return this.call(tabId, 'pageText', [maxChars]);
  }

  resolveRef(tabId: number, ref: string): Promise<ResolvedRef & { element: ElementSummary }> {
    return this.call(tabId, 'resolveRef', [ref]);
  }

  elementAt(tabId: number, p: Point): Promise<ElementSummary | null> {
    return this.call(tabId, 'elementAt', [p.x, p.y]);
  }

  focusedElement(tabId: number): Promise<ElementSummary | null> {
    return this.call(tabId, 'focusedElement', []);
  }

  formInput(tabId: number, ref: string, value: string | boolean | number): Promise<string> {
    return this.call(tabId, 'formInput', [ref, value]);
  }

  async scrollTo(tabId: number, ref: string): Promise<void> {
    await this.call(tabId, 'scrollTo', [ref]);
  }
}
