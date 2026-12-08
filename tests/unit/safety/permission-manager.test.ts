import { describe, expect, it, vi } from 'vitest';
import type { PermissionMode } from '../../../src/core/types';
import { PermissionManager, type StoredGrant } from '../../../src/safety/permission-manager';
import type { PromptResponse, PromptSpec, Prompter } from '../../../src/shared/prompts';
import { CancelledError } from '../../../src/shared/errors';
import { signal } from '../helpers';

function setup(opts: {
  mode?: PermissionMode;
  answers?: PromptResponse[];
  grants?: StoredGrant[];
  startHost?: string;
  confirmConsequentialInAuto?: boolean;
  blockedExtra?: string[];
  forceExtra?: string[];
}) {
  const asked: PromptSpec[] = [];
  const answers = [...(opts.answers ?? [])];
  const prompter: Prompter = {
    ask: vi.fn(async (spec: PromptSpec) => {
      asked.push(spec);
      const a = answers.shift();
      if (!a) throw new Error(`unexpected prompt: ${JSON.stringify(spec)}`);
      return a as never;
    }),
  };
  const saved: StoredGrant[] = [];
  const pm = new PermissionManager({
    settings: {
      mode: opts.mode ?? 'ask',
      blocked: { extra: opts.blockedExtra ?? [], removed: [] },
      forcePrompt: { extra: opts.forceExtra ?? [], removed: [] },
      confirmConsequentialInAuto: opts.confirmConsequentialInAuto ?? true,
    },
    grants: opts.grants ?? [],
    saveGrant: async (g) => {
      saved.push(g);
    },
    prompter,
    startHost: opts.startHost,
    now: () => 1000,
  });
  return { pm, asked, saved };
}

const site = (host: string, access: 'read' | 'act' | 'navigate' = 'act') =>
  ({ kind: 'site', tool: 'click', host, url: `https://${host}/`, access }) as const;
const action = (reason: 'consequential' | 'javascript' | 'download' | 'exfiltration', host = 'shop.example') =>
  ({ kind: 'action', tool: 'click', host, url: `https://${host}/cart`, reason, summary: 'Click "Place order"' }) as const;

describe('PermissionManager: site access', () => {
  it('asks in ask mode, and "this task" covers later calls', async () => {
    const { pm, asked } = setup({ answers: [{ kind: 'site', decision: 'run' }] });
    expect(await pm.check(site('example.com'), signal())).toEqual({ allowed: true });
    expect(await pm.check(site('www.example.com', 'read'), signal())).toEqual({ allowed: true });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: 'site', host: 'example.com', allowLasting: true, sensitive: false });
    expect(pm.wouldAllow('example.com', 'act')).toBe(true);
    expect(pm.wouldAllow('sub.example.com', 'act')).toBe(false);
  });

  it('"once" allows only that call', async () => {
    const { pm, asked } = setup({ answers: [{ kind: 'site', decision: 'once' }, { kind: 'site', decision: 'deny' }] });
    expect((await pm.check(site('a.example'), signal())).allowed).toBe(true);
    expect(await pm.check(site('a.example'), signal())).toEqual({
      allowed: false,
      message: 'Error: The user did not allow the agent to act on a.example.',
    });
    expect(asked).toHaveLength(2);
  });

  it('"always" stores a grant, optionally with subdomains', async () => {
    const { pm, saved } = setup({ answers: [{ kind: 'site', decision: 'always', subdomains: true }] });
    await pm.check(site('docs.example'), signal());
    expect(saved).toEqual([{ host: 'docs.example', subdomains: true, createdAt: 1000 }]);
    expect(pm.wouldAllow('api.docs.example', 'act')).toBe(true);
  });

  it('honours stored grants without asking', async () => {
    const { pm, asked } = setup({ grants: [{ host: 'example.org', subdomains: false, createdAt: 0 }] });
    expect((await pm.check(site('example.org'), signal())).allowed).toBe(true);
    expect(pm.wouldAllow('x.example.org', 'read')).toBe(false);
    expect(asked).toHaveLength(0);
  });

  it('lets the agent read, but not act on, the tab the task started from', async () => {
    const { pm } = setup({ startHost: 'www.news.example' });
    expect(pm.wouldAllow('news.example', 'read')).toBe(true);
    expect(pm.wouldAllow('news.example', 'act')).toBe(false);
    expect((await pm.check(site('news.example', 'read'), signal())).allowed).toBe(true);
  });

  it('never asks in auto mode, except on sensitive sites', async () => {
    const { pm, asked } = setup({ mode: 'auto', answers: [{ kind: 'site', decision: 'once' }] });
    expect((await pm.check(site('anything.example'), signal())).allowed).toBe(true);
    expect((await pm.check(site('paypal.com', 'act'), signal())).allowed).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ host: 'paypal.com', sensitive: true, allowLasting: false });
  });

  it('asks on sensitive sites for every action even with a lasting grant, but reads follow the grant', async () => {
    const { pm, asked } = setup({
      forceExtra: ['mybank.example'],
      grants: [{ host: 'mybank.example', subdomains: false, createdAt: 0 }],
      answers: [{ kind: 'site', decision: 'once' }, { kind: 'site', decision: 'deny' }],
    });
    expect((await pm.check(site('mybank.example', 'read'), signal())).allowed).toBe(true);
    expect((await pm.check(site('mybank.example', 'act'), signal())).allowed).toBe(true);
    expect((await pm.check(site('mybank.example', 'navigate'), signal())).allowed).toBe(false);
    expect(asked).toHaveLength(2);
  });

  it('refuses blocked hosts without asking, in every mode', async () => {
    for (const mode of ['ask', 'plan', 'auto'] as const) {
      const { pm, asked } = setup({ mode, blockedExtra: ['evil.example'] });
      expect(await pm.check(site('login.evil.example'), signal())).toEqual({
        allowed: false,
        message: "Error: login.evil.example is blocked by the user's site settings.",
      });
      expect(pm.isBlocked('chromewebstore.google.com')).toBe(true);
      expect(asked).toHaveLength(0);
    }
  });

  it('plan approval grants exactly the listed hosts for the run', () => {
    const { pm } = setup({ mode: 'plan', blockedExtra: ['evil.example'] });
    pm.grantForRun(['www.shop.example', 'evil.example']);
    expect(pm.wouldAllow('shop.example', 'act')).toBe(true);
    expect(pm.wouldAllow('checkout.shop.example', 'act')).toBe(false);
    expect(pm.wouldAllow('evil.example', 'act')).toBe(false);
  });

  it('passes the abort through instead of resolving', async () => {
    const pm = new PermissionManager({
      settings: { mode: 'ask', blocked: { extra: [], removed: [] }, forcePrompt: { extra: [], removed: [] }, confirmConsequentialInAuto: true },
      grants: [],
      saveGrant: async () => {},
      prompter: { ask: () => Promise.reject(new CancelledError()) },
    });
    await expect(pm.check(site('x.example'), signal())).rejects.toBeInstanceOf(CancelledError);
  });
});

describe('PermissionManager: actions', () => {
  it('confirms consequential actions in ask and plan mode', async () => {
    for (const mode of ['ask', 'plan'] as const) {
      const { pm, asked } = setup({ mode, answers: [{ kind: 'action', allowed: false }] });
      expect(await pm.check(action('consequential'), signal())).toEqual({
        allowed: false,
        message: 'Error: The user did not confirm this action: Click "Place order".',
      });
      expect(asked[0]).toMatchObject({ kind: 'action', reason: 'consequential', host: 'shop.example' });
    }
  });

  it('in auto mode, skips consequential confirmations only when the user turned them off', async () => {
    const on = setup({ mode: 'auto', answers: [{ kind: 'action', allowed: true }] });
    expect((await on.pm.check(action('consequential'), signal())).allowed).toBe(true);
    expect(on.asked).toHaveLength(1);
    const off = setup({ mode: 'auto', confirmConsequentialInAuto: false });
    expect((await off.pm.check(action('consequential'), signal())).allowed).toBe(true);
    expect(off.asked).toHaveLength(0);
  });

  it('always asks before JavaScript, downloads and exfiltration-like navigation', async () => {
    for (const reason of ['javascript', 'download', 'exfiltration'] as const) {
      const { pm, asked } = setup({ mode: 'auto', confirmConsequentialInAuto: false, answers: [{ kind: 'action', allowed: true }] });
      expect((await pm.check(action(reason), signal())).allowed).toBe(true);
      expect(asked).toHaveLength(1);
    }
  });

  it('escapes invisible characters in what the approver reads', async () => {
    const { pm, asked } = setup({ answers: [{ kind: 'action', allowed: true }] });
    await pm.check(
      {
        kind: 'action',
        tool: 'navigate',
        host: 'a.example',
        url: 'https://a.example/\u202Egnp.exe',
        reason: 'exfiltration',
        summary: 'Open\u200Bthis',
      },
      signal(),
    );
    const spec = asked[0] as Extract<PromptSpec, { kind: 'action' }>;
    expect(spec.url).not.toMatch(/[\u202E\u200B]/);
    expect(spec.summary).not.toMatch(/[\u202E\u200B]/);
  });
});
