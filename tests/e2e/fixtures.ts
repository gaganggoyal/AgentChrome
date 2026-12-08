// Playwright fixtures for the extension. Every browser profile is a fresh temp directory.
// Settings go to chrome.storage.local; the API key goes to IndexedDB (DECISIONS 8, secrets.ts).
// The side panel is opened as a tab. It is not a page the agent can control, so a script starts
// with new_tab. M3 runs in Auto with confirmConsequentialInAuto off, so a multi-field form does
// not stop on a prompt (those prompts are the next batch). buildSettings can turn that back on.

import { chromium, expect, test as base, type BrowserContext, type Page, type Worker } from '@playwright/test';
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
}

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

  panel: async ({ context, extensionId, serviceWorker, mock, providerName }, use) => {
    const providerId = providerIdFor(providerName);
    await seedExtension(serviceWorker, buildSettings(mock.baseURL, providerName), providerId, E2E_API_KEY);
    const panel = context.pages()[0] ?? (await context.newPage());
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
    await expect(panel.getByRole('combobox', { name: 'Model' })).toContainText('mock-model');
    await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await use(panel);
  },

  runTask: async ({ panel }, use) => {
    await use((task) => finishRun(panel, task));
  },
});

async function seedExtension(worker: Worker, settings: Settings, providerId: string, apiKey: string): Promise<void> {
  const stored = await worker.evaluate(
    async (arg) => {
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

/** Poll until the agent finishes. A prompt or a red notice fails immediately, with its text. */
export async function finishRun(panel: Page, task: string): Promise<void> {
  const box = panel.getByRole('textbox', { name: 'Message' });
  await box.fill(task);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.getByText(task, { exact: true })).toBeVisible();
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
    if (last === 'Reply or give a new task') return;
    await panel.waitForTimeout(200);
  }
  const body = (await panel.locator('body').innerText()).slice(0, 2000);
  throw new Error(`The run did not finish (placeholder: ${last}).\n${body}`);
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
  if (extra?.feedback) {
    await dialog.getByPlaceholder('Changes you want (optional, sent if you ask for changes)').fill(extra.feedback);
  }
  if (extra?.answer) await dialog.getByPlaceholder(/answer/i).fill(extra.answer);
  if (choice === 'continue') {
    await dialog.getByRole('button', { name: /Continue for \d+ more steps/ }).click();
    return;
  }
  const name = choice === 'reject' ? (extra?.feedback?.trim() ? 'Ask for changes' : 'Reject') : PROMPT_BUTTONS[choice];
  await dialog.getByRole('button', { name, exact: true }).click();
}

/** Reload the extension. The temp profile (and its storage) stays. Used by the resume batch. */
export async function restartServiceWorker(context: BrowserContext): Promise<Worker> {
  const current = context.serviceWorkers().find((w) => w.url().endsWith('/service-worker.js'));
  if (!current) throw new Error('No extension service worker is running.');
  const again = context.waitForEvent('serviceworker', { timeout: 20_000 });
  await current.evaluate(() => chrome.runtime.reload()).catch(() => undefined);
  return await again;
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
