// Playwright fixtures for the extension. Every browser profile is a fresh temp directory.
// Settings go to chrome.storage.local; the API key goes to IndexedDB (DECISIONS 8, secrets.ts).
// The side panel is opened as a tab. It is not a page the agent can control, so a script starts
// with new_tab. M3 runs in Auto with confirmConsequentialInAuto off, so a multi-field form does
// not stop on a prompt. buildSettings turns that back on for the safety tests.

import {
  chromium,
  expect,
  test as base,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings } from '../../src/storage/settings';
import { startMockModel, type MockModel } from '../mock-llm/server';
import { startStaticSite, type StaticSite } from './static-server';

export { expect };

export const E2E_API_KEY = 'sk-e2e-mock-key-0123456789';

export type ProviderName = 'anthropic' | 'openai-compat';

export type PromptChoice =
  | 'once'
  | 'task'
  | 'always'
  | 'deny'
  | 'allow'
  | 'approve'
  | 'reject'
  | 'send'
  | 'continue'
  | 'stop';

export interface E2ESettingsOverrides {
  mode?: Settings['mode'];
  confirmConsequentialInAuto?: boolean;
  allowLocalNetwork?: boolean;
  showOverlay?: boolean;
  autoScreenshot?: boolean;
  strictInjection?: boolean;
}

interface Fixtures {
  site: StaticSite;
  mock: MockModel;
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  panel: Page;
  runTask: (task: string) => Promise<void>;
}

interface Options {
  providerName: ProviderName;
  /** Merged into `buildSettings`. M3 leaves this empty, so it stays on Auto with confirmations off. */
  settingsOverrides: E2ESettingsOverrides;
  /** False skips seeding, so the panel shows first-run setup. */
  configured: boolean;
}

export type WorkerStop = 'cdp-stop-worker' | 'cdp-stop-all' | 'reload';

const BUSY_PLACEHOLDER = 'The agent is working…';
const IDLE_PLACEHOLDER = 'Reply or give a new task';

export function providerIdFor(name: ProviderName): 'anthropic' | 'custom' {
  return name === 'anthropic' ? 'anthropic' : 'custom';
}

export function buildSettings(mockBase: string, provider: ProviderName, overrides: E2ESettingsOverrides = {}): Settings {
  const providerId = providerIdFor(provider);
  const baseUrl = provider === 'anthropic' ? mockBase : `${mockBase}/v1`;
  return {
    version: 1,
    providers: {
      [providerId]: {
        presetId: providerId,
        enabled: true,
        baseUrl,
        model: 'mock-model',
        models: ['mock-model'],
        capsOverride: {},
        extraHeaders: {},
      },
    },
    defaultModel: { providerId, model: 'mock-model' },
    mode: overrides.mode ?? 'auto',
    reasoningEffort: 'low',
    sites: { blockedExtra: [], blockedRemoved: [], forcePromptExtra: [], forcePromptRemoved: [] },
    advanced: {
      maxSteps: 60,
      autoScreenshot: overrides.autoScreenshot ?? true,
      keepImages: 3,
      maxOutputTokens: 16_000,
      contextBudget: 200_000,
      enabledOptional: [],
      allowLocalNetwork: overrides.allowLocalNetwork ?? true,
      strictInjection: overrides.strictInjection ?? false,
      confirmConsequentialInAuto: overrides.confirmConsequentialInAuto ?? false,
      showOverlay: overrides.showOverlay ?? true,
    },
    data: { retention: 50 },
  };
}

export const test = base.extend<Fixtures & Options>({
  providerName: ['anthropic', { option: true }],
  settingsOverrides: [{}, { option: true }],
  configured: [true, { option: true }],

  // Playwright requires the first argument to be an object pattern.
  // eslint-disable-next-line no-empty-pattern -- this fixture has no dependencies
  site: async ({}, use) => {
    const root = fileURLToPath(new URL('../fixtures/site/', import.meta.url));
    const site = await startStaticSite(root);
    try {
      await use(site);
    } finally {
      await site.close();
    }
  },

  // eslint-disable-next-line no-empty-pattern -- this fixture has no dependencies
  mock: async ({}, use) => {
    const mock = await startMockModel();
    try {
      await use(mock);
    } finally {
      await mock.close();
    }
  },

  // eslint-disable-next-line no-empty-pattern -- this fixture has no dependencies
  context: async ({}, use) => {
    const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
    await access(path.join(dist, 'manifest.json')).catch(() => {
      throw new Error('Run pnpm build before the e2e tests (dist/manifest.json is missing).');
    });
    const userDataDir = await mkdtemp(path.join(tmpdir(), 'agentchrome-e2e-'));
    const executable = process.env.E2E_CHROMIUM_PATH?.trim();
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: process.env.E2E_HEADED !== '1',
      viewport: null,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--window-size=1280,800'],
      ...(executable ? { executablePath: executable } : { channel: 'chromium' }),
    });
    try {
      await use(context);
    } finally {
      await context.close().catch(() => undefined);
      await rm(userDataDir, { recursive: true, force: true });
    }
  },

  serviceWorker: async ({ context }, use) => {
    await use(await waitForServiceWorker(context));
  },

  extensionId: async ({ serviceWorker }, use) => {
    const id = new URL(serviceWorker.url()).host;
    if (!id) throw new Error(`Could not read the extension id from ${serviceWorker.url()}`);
    await use(id);
  },

  panel: async ({ context, extensionId, serviceWorker, mock, providerName, settingsOverrides, configured }, use) => {
    if (configured) {
      const providerId = providerIdFor(providerName);
      await seedExtension(
        serviceWorker,
        buildSettings(mock.baseURL, providerName, settingsOverrides),
        providerId,
        E2E_API_KEY,
      );
    }
    const panel = context.pages()[0] ?? (await context.newPage());
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    if (!configured) {
      await expect(panel.getByRole('heading', { name: 'Set up a model' })).toBeVisible({ timeout: 20_000 });
    } else {
      const mode = settingsOverrides.mode ?? 'auto';
      const modeLabel = mode === 'ask' ? 'Ask' : mode === 'plan' ? 'Plan' : 'Auto';
      await expect(panel.getByRole('radio', { name: modeLabel })).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
      await expect(panel.getByRole('combobox', { name: 'Model' })).toContainText('mock-model');
      await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
    }
    await use(panel);
  },

  runTask: async ({ panel }, use) => {
    await use((task) => finishRun(panel, task));
  },
});

async function seedExtension(worker: Worker, settings: Settings, providerId: string, apiKey: string): Promise<void> {
  const stored = await worker.evaluate(
    async (arg) => {
      // Layout copied from src/storage/db.ts (DB_VERSION 1): database browser-agent,
      // stores secrets (keyPath id), conversations (keyPath id, index updatedAt), runs (keyPath id).
      const open = indexedDB.open('browser-agent', 1);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onupgradeneeded = () => {
          const database = open.result;
          if (!database.objectStoreNames.contains('secrets')) database.createObjectStore('secrets', { keyPath: 'id' });
          if (!database.objectStoreNames.contains('conversations')) {
            database.createObjectStore('conversations', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
          }
          if (!database.objectStoreNames.contains('runs')) database.createObjectStore('runs', { keyPath: 'id' });
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error ?? new Error('indexedDB open failed'));
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('secrets', 'readwrite');
        tx.objectStore('secrets').put({ id: `apiKey:${arg.providerId}`, value: arg.apiKey, updatedAt: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('secrets write failed'));
      });
      const keyLength = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction('secrets', 'readonly');
        const req = tx.objectStore('secrets').get(`apiKey:${arg.providerId}`);
        req.onsuccess = () => {
          const rec = req.result as { value?: string } | undefined;
          resolve(rec?.value?.length ?? 0);
        };
        req.onerror = () => reject(req.error ?? new Error('secrets read failed'));
      });
      db.close();
      await chrome.storage.local.set({ settings: arg.settings, keysChangedAt: Date.now() });
      const got = await chrome.storage.local.get('settings');
      const saved = got.settings as { mode?: string; advanced?: { allowLocalNetwork?: boolean } } | undefined;
      return { mode: saved?.mode ?? '', allowLocalNetwork: saved?.advanced?.allowLocalNetwork === true, keyLength };
    },
    { settings, providerId, apiKey },
  );
  if (stored.mode !== settings.mode || stored.allowLocalNetwork !== settings.advanced.allowLocalNetwork || stored.keyLength < 8) {
    throw new Error(`Extension settings were not stored (${JSON.stringify(stored)}).`);
  }
}

async function waitForServiceWorker(context: BrowserContext): Promise<Worker> {
  const match = (): Worker | undefined => context.serviceWorkers().find((w) => w.url().endsWith('/service-worker.js'));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const existing = match();
    if (existing) return existing;
    const remaining = Math.max(1, deadline - Date.now());
    await context.waitForEvent('serviceworker', { timeout: Math.min(2_000, remaining) }).catch(() => undefined);
  }
  const seen = context.serviceWorkers().map((w) => w.url()).join('\n');
  throw new Error(`The extension service worker did not start.\nSeen:\n${seen || '(none)'}`);
}

/**
 * The idle placeholder is already showing after the first task, so a later task must not treat it
 * as "this run finished". Arm this before Send or Continue; it records the Stop button (or the
 * busy placeholder) the moment React paints it, including a flash between polls.
 */
export async function watchForBusy(panel: Page): Promise<void> {
  await panel.evaluate((busy) => {
    const w = window as Window & { __e2eObs?: MutationObserver; __e2eSawBusy?: boolean };
    w.__e2eObs?.disconnect();
    w.__e2eSawBusy = false;
    const mark = (): void => {
      const stop = document.querySelector('button[title="Stop the agent"]');
      const box = document.querySelector('textarea[aria-label="Message"]');
      const shown = stop instanceof HTMLElement && stop.offsetParent !== null;
      if (shown || box?.getAttribute('placeholder') === busy) w.__e2eSawBusy = true;
    };
    const obs = new MutationObserver(mark);
    obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['placeholder', 'title', 'class'] });
    w.__e2eObs = obs;
    mark();
  }, BUSY_PLACEHOLDER);
}

export async function waitUntilBusy(panel: Page): Promise<void> {
  await expect
    .poll(() => panel.evaluate(() => (window as Window & { __e2eSawBusy?: boolean }).__e2eSawBusy === true), {
      timeout: 15_000,
    })
    .toBe(true);
}

/** Fill the composer and wait until this run has actually started. */
export async function beginRun(panel: Page, task: string): Promise<void> {
  const box = panel.getByRole('textbox', { name: 'Message' });
  await box.fill(task);
  await watchForBusy(panel);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.getByText(task, { exact: true })).toBeVisible();
  await waitUntilBusy(panel);
}

/** The open prompt card. Throws if the run ended or failed before one appeared. */
export async function waitForPrompt(panel: Page, name?: string | RegExp): Promise<void> {
  const dialog = name === undefined ? panel.getByRole('dialog') : panel.getByRole('dialog', { name, exact: true });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if ((await dialog.count()) > 0 && (await dialog.first().isVisible())) return;
    const placeholder = (await panel.getByRole('textbox', { name: 'Message' }).getAttribute('placeholder')) ?? '';
    const running = (await panel.getByTitle('Stop the agent').count()) > 0;
    if (placeholder === IDLE_PLACEHOLDER && !running) {
      throw new Error(`The run ended before a prompt${name ? ` (${String(name)})` : ''} appeared.`);
    }
    const error = panel.locator('.border-red-300');
    if ((await panel.getByRole('dialog').count()) === 0 && (await error.count()) > 0) {
      throw new Error(`The run failed before a prompt:\n${(await error.first().innerText()).slice(0, 800)}`);
    }
    await panel.waitForTimeout(100);
  }
  const body = (await panel.locator('body').innerText()).slice(0, 1500);
  throw new Error(`No prompt card appeared${name ? ` (${String(name)})` : ''}.\n${body}`);
}

/** Poll until the agent finishes. A prompt or a red notice fails immediately, with its text. */
export async function waitForIdle(panel: Page): Promise<void> {
  const box = panel.getByRole('textbox', { name: 'Message' });
  const deadline = Date.now() + 55_000;
  let last = 'pending';
  while (Date.now() < deadline) {
    const dialog = panel.getByRole('dialog');
    if ((await dialog.count()) > 0) {
      throw new Error(`The run stopped on a prompt:\n${(await dialog.first().innerText()).slice(0, 800)}`);
    }
    const error = panel.locator('.border-red-300');
    if ((await error.count()) > 0) {
      throw new Error(`The run failed:\n${(await error.first().innerText()).slice(0, 800)}`);
    }
    last = (await box.getAttribute('placeholder')) ?? '';
    if (last === IDLE_PLACEHOLDER) return;
    await panel.waitForTimeout(200);
  }
  const body = (await panel.locator('body').innerText()).slice(0, 2000);
  throw new Error(`The run did not finish (placeholder: ${last}).\n${body}`);
}

/** Start a task that is not expected to stop on a card, and wait until it is idle. */
export async function finishRun(panel: Page, task: string): Promise<void> {
  await beginRun(panel, task);
  await waitForIdle(panel);
}

/** Conversations and runs as stored by the panel's extension origin. */
export async function storedAgentData(panel: Page): Promise<{ conversations: string; runs: string }> {
  return panel.evaluate(async () => {
    const open = indexedDB.open('browser-agent');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('indexedDB open failed'));
    });
    const dump = (store: string) =>
      new Promise<unknown[]>((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result as unknown[]);
        req.onerror = () => reject(req.error ?? new Error(`${store} read failed`));
      });
    const conversations = await dump('conversations');
    const runs = await dump('runs');
    db.close();
    return { conversations: JSON.stringify(conversations), runs: JSON.stringify(runs) };
  });
}

const PROMPT_BUTTONS: Record<Exclude<PromptChoice, 'continue' | 'reject'>, string> = {
  once: 'Allow once',
  task: 'Allow for this task',
  always: 'Always allow',
  deny: 'Deny',
  allow: 'Allow',
  approve: 'Approve plan',
  send: 'Send',
  stop: 'Stop here',
};

/** Answer the side panel's open prompt card. Used by the safety-prompt batch; M3 does not call it. */
export async function respondToPrompt(
  panel: Page,
  choice: PromptChoice,
  extra?: { feedback?: string; answer?: string },
): Promise<void> {
  const dialog = panel.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const before = (await dialog.getAttribute('aria-label')) ?? '';
  if (extra?.feedback) {
    await dialog.getByPlaceholder('Changes you want (optional, sent if you ask for changes)').fill(extra.feedback);
  }
  if (extra?.answer) await dialog.getByPlaceholder(/answer/i).fill(extra.answer);
  if (choice === 'continue') {
    await dialog.getByRole('button', { name: /Continue for \d+ more steps/ }).click();
  } else {
    const name = choice === 'reject' ? (extra?.feedback?.trim() ? 'Ask for changes' : 'Reject') : PROMPT_BUTTONS[choice];
    await dialog.getByRole('button', { name, exact: true }).click();
  }
  // The next card can replace this one without a frame where no dialog exists.
  await expect
    .poll(async () => {
      if ((await panel.getByRole('dialog').count()) === 0) return 'gone';
      return (await panel.getByRole('dialog').first().getAttribute('aria-label')) ?? '';
    })
    .not.toBe(before);
}

/**
 * Stop the service worker the way Chrome's idle timeout does, so extension pages stay open.
 * CDP on the panel page is tried first (`ServiceWorker.stopWorker`, then `stopAllWorkers`).
 * A browser-level CDP session is the second try. `chrome.runtime.reload()` is only the fallback:
 * it reloads the whole extension and closes the side panel.
 */
export async function restartServiceWorker(context: BrowserContext, panel: Page): Promise<{ worker: Worker; via: WorkerStop }> {
  const previous = extensionWorker(context);
  if (!previous) throw new Error('No extension service worker is running.');
  await previous
    .evaluate(() => {
      (globalThis as { __e2eGen?: number }).__e2eGen = 1;
    })
    .catch(() => undefined);

  const openers = [() => openPageSession(context, panel), () => openBrowserSession(context)];
  for (const open of openers) {
    const session = await open().catch(() => null);
    if (!session) continue;
    const via = await stopOnSession(session);
    await session.detach().catch(() => undefined);
    if (!via) continue;
    if (await waitUntilStopped(context, previous, 4_000)) {
      return { worker: await waitForReplacement(context, panel, previous), via };
    }
  }

  const again = context.waitForEvent('serviceworker', { timeout: 20_000 });
  await previous.evaluate(() => chrome.runtime.reload()).catch(() => undefined);
  return { worker: await again, via: 'reload' };
}

interface CdpSessionLike {
  on(event: string, listener: (payload: unknown) => void): void;
  off(event: string, listener: (payload: unknown) => void): void;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach(): Promise<void>;
}

function extensionWorker(context: BrowserContext): Worker | undefined {
  return context.serviceWorkers().find((w) => w.url().endsWith('/service-worker.js'));
}

async function openPageSession(context: BrowserContext, panel: Page): Promise<CdpSessionLike> {
  return (await context.newCDPSession(panel)) as CdpSessionLike;
}

async function openBrowserSession(context: BrowserContext): Promise<CdpSessionLike | null> {
  const browser = context.browser() as { newBrowserCDPSession?: () => Promise<CdpSessionLike> } | null;
  if (!browser?.newBrowserCDPSession) return null;
  return browser.newBrowserCDPSession();
}

async function stopOnSession(session: CdpSessionLike): Promise<Exclude<WorkerStop, 'reload'> | null> {
  let versionId = '';
  const onUpdated = (payload: unknown): void => {
    const versions = (payload as { versions?: unknown }).versions;
    if (!Array.isArray(versions)) return;
    for (const raw of versions) {
      if (!raw || typeof raw !== 'object') continue;
      const v = raw as { versionId?: unknown; scriptURL?: unknown; runningStatus?: unknown };
      const script = typeof v.scriptURL === 'string' ? v.scriptURL : '';
      const id = typeof v.versionId === 'string' ? v.versionId : '';
      if (!script.includes('service-worker.js') || !id) continue;
      if (v.runningStatus === 'running' || !versionId) versionId = id;
    }
  };
  session.on('ServiceWorker.workerVersionUpdated', onUpdated);
  try {
    await session.send('ServiceWorker.enable');
    const deadline = Date.now() + 2_000;
    while (!versionId && Date.now() < deadline) await delay(50);
    if (versionId) {
      await session.send('ServiceWorker.stopWorker', { versionId });
      return 'cdp-stop-worker';
    }
    await session.send('ServiceWorker.stopAllWorkers');
    return 'cdp-stop-all';
  } catch {
    try {
      await session.send('ServiceWorker.stopAllWorkers');
      return 'cdp-stop-all';
    } catch {
      return null;
    }
  } finally {
    session.off('ServiceWorker.workerVersionUpdated', onUpdated);
  }
}

async function waitUntilStopped(context: BrowserContext, previous: Worker, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await workerStillRunning(context, previous))) return true;
    await delay(100);
  }
  return false;
}

async function workerStillRunning(context: BrowserContext, previous: Worker): Promise<boolean> {
  if (!context.serviceWorkers().includes(previous)) return false;
  try {
    const mark = await previous.evaluate(() => (globalThis as { __e2eGen?: number }).__e2eGen ?? 0);
    return mark === 1;
  } catch {
    return false;
  }
}

async function waitForReplacement(context: BrowserContext, panel: Page, previous: Worker): Promise<Worker> {
  const started = Date.now();
  let woke = false;
  while (Date.now() - started < 10_000) {
    const fresh = context.serviceWorkers().find((w) => w !== previous && w.url().endsWith('/service-worker.js'));
    if (fresh) return fresh;
    if (context.serviceWorkers().includes(previous)) {
      try {
        const mark = await previous.evaluate(() => (globalThis as { __e2eGen?: number }).__e2eGen ?? 0);
        if (mark !== 1) return previous;
      } catch {
        // The old worker is still going away.
      }
    }
    if (!woke && Date.now() - started > 1_500) {
      woke = true;
      await panel.evaluate(() => chrome.runtime.getPlatformInfo()).catch(() => undefined);
    }
    await delay(100);
  }
  throw new Error('The service worker did not start again after it was stopped.');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The fixture tab Playwright attached, once its URL contains `urlPart`. */
export async function fixturePage(context: BrowserContext, urlPart: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      () => {
        found = context.pages().find((p) => p.url().includes(urlPart));
        return found ? found.url() : context.pages().map((p) => p.url()).join(' | ');
      },
      { timeout: 15_000 },
    )
    .toContain(urlPart);
  if (!found) throw new Error(`No Playwright page whose URL contains ${urlPart}.`);
  return found;
}
