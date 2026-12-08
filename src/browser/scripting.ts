// chrome.scripting helpers shared by the page-tools bridge and the overlay (spec 11.1).

import { ToolError } from '../shared/errors';

export const NOT_INSTALLED = '__not_installed__';

export type CallResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Turn chrome.scripting failures into the texts the model reads. */
export function scriptingError(e: unknown): ToolError {
  const msg = e instanceof Error ? e.message : String(e);
  if (/no tab with id/i.test(msg)) return new ToolError('Error: the tab no longer exists.');
  if (/frame with id \d+ (was removed|is showing error page)|frame was removed|document.*(unloaded|changed)/i.test(msg)) {
    return new ToolError('Error: the page changed while the agent was reading it. Try again.');
  }
  if (/error page/i.test(msg)) return new ToolError('Error: the tab shows an error page. Navigate somewhere else first.');
  if (/cannot access|cannot be scripted|extensions gallery|chrome:\/\/|missing host permission/i.test(msg)) {
    return new ToolError('Error: the extension cannot read or control this page.');
  }
  return new ToolError(`Error: the page script failed (${msg.slice(0, 200)}).`);
}

export async function injectFile(tabId: number, file: string): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [file], world: 'ISOLATED' });
  } catch (e) {
    throw scriptingError(e);
  }
}

/**
 * Call `globalThis[key][method](...args)` in the page's isolated world. Runs serialized in the
 * page, so it may use nothing from this module's scope.
 */
function invoke(key: string, method: string, args: unknown[], notInstalled: string): CallResult {
  const api = (globalThis as unknown as Record<string, Record<string, (...a: unknown[]) => unknown> | undefined>)[key];
  if (!api || typeof api[method] !== 'function') return { ok: false, error: notInstalled };
  try {
    return { ok: true, value: api[method](...args) };
  } catch (e) {
    const err = e as { name?: string; message?: string } | null;
    if (err && err.name === 'PageToolError') return { ok: false, error: String(err.message) };
    return { ok: false, error: `Error: the page tool failed (${String(err?.message ?? e).slice(0, 200)}).` };
  }
}

export async function callInPage(tabId: number, key: string, method: string, args: unknown[]): Promise<CallResult> {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: 'ISOLATED',
      func: invoke,
      args: [key, method, args, NOT_INSTALLED],
    });
    const r = res?.result as CallResult | undefined;
    return r ?? { ok: false, error: 'Error: the page did not answer. It may still be loading; try again.' };
  } catch (e) {
    throw scriptingError(e);
  }
}
