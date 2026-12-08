import { describe, expect, it } from 'vitest';
import { BUILTIN_BLOCKED, isBlockedHost } from '../../../src/safety/domain-lists';
import {
  MAX_HOSTS,
  addHost,
  exceptions,
  parseHostInput,
  removeExtra,
  setSwitchedOff,
  type HostList,
  type ListEdit,
} from '../../../src/ui/options/site-lists';

const list = (p: Partial<HostList> = {}): HostList => ({ builtin: ['paypal.com', 'chase.com'], extra: [], removed: [], ...p });

/** The lists a successful edit produces. */
function ok(edit: ListEdit): { extra: string[]; removed: string[] } {
  if (!edit.ok) throw new Error(`expected success, got: ${edit.message}`);
  return { extra: edit.extra, removed: edit.removed };
}

describe('parseHostInput', () => {
  it.each([
    ['example.com', 'example.com'],
    ['  Example.COM  ', 'example.com'],
    ['www.example.com', 'example.com'],
    ['https://www.example.com/path?q=1#top', 'example.com'],
    ['http://user@shop.example.com:8443/', 'shop.example.com'],
    ['example.com:8080', 'example.com'],
    ['*.example.com', 'example.com'],
    ['example.com.', 'example.com'],
    ['bücher.de', 'xn--bcher-kva.de'],
    ['192.168.1.1', '192.168.1.1'],
    ['localhost', 'localhost'],
  ])('%s → %s', (raw, host) => {
    expect(parseHostInput(raw)).toEqual({ ok: true, host });
  });

  it.each(['', '   ', 'exa mple.com', 'ftp://example.com', 'chrome://settings', '[::1]', 'a..b', '-bad.com'])(
    'rejects %j',
    (raw) => {
      expect(parseHostInput(raw).ok).toBe(false);
    },
  );
});

describe('addHost', () => {
  it('adds a new site to the user’s entries without touching the input', () => {
    const before = list({ extra: ['a.org'] });
    expect(ok(addHost(before, 'example.com'))).toEqual({ extra: ['a.org', 'example.com'], removed: [] });
    expect(before.extra).toEqual(['a.org']);
  });

  it('refuses a site that is already listed or covered', () => {
    expect(addHost(list(), 'paypal.com')).toEqual({ ok: false, message: 'paypal.com is already on the list.' });
    expect(addHost(list(), 'business.paypal.com')).toEqual({
      ok: false,
      message: 'business.paypal.com is already covered by paypal.com.',
    });
    expect(addHost(list({ extra: ['example.com'] }), 'a.example.com')).toEqual({
      ok: false,
      message: 'a.example.com is already covered by example.com.',
    });
  });

  it('switches a switched-off built-in entry back on', () => {
    expect(ok(addHost(list({ removed: ['paypal.com'] }), 'paypal.com'))).toEqual({ extra: [], removed: [] });
  });

  it('refuses a subdomain of a switched-off entry, which could not take effect', () => {
    expect(addHost(list({ removed: ['paypal.com'] }), 'business.paypal.com')).toEqual({
      ok: false,
      message: 'business.paypal.com is part of paypal.com, which is switched off. Switch paypal.com back on instead.',
    });
  });

  it('turns an exception for a site that is not built in into an entry', () => {
    expect(ok(addHost(list({ removed: ['example.com'] }), 'example.com'))).toEqual({ extra: ['example.com'], removed: [] });
  });

  it('stops at the size the settings schema accepts', () => {
    const full = list({ extra: Array.from({ length: MAX_HOSTS }, (_, i) => `site${i}.example`) });
    expect(addHost(full, 'one-more.example')).toEqual({ ok: false, message: `This list is full (${MAX_HOSTS} sites).` });
  });
});

describe('removeExtra, setSwitchedOff, exceptions', () => {
  it('removes one of the user’s entries', () => {
    expect(ok(removeExtra(list({ extra: ['a.org', 'b.org'] }), 'a.org'))).toEqual({ extra: ['b.org'], removed: [] });
  });

  it('switches entries off and on without duplicates', () => {
    const offOnce = ok(setSwitchedOff(list(), 'chase.com', true));
    expect(offOnce.removed).toEqual(['chase.com']);
    expect(ok(setSwitchedOff({ ...list(), ...offOnce }, 'chase.com', true)).removed).toEqual(['chase.com']);
    expect(ok(setSwitchedOff({ ...list(), ...offOnce }, 'chase.com', false)).removed).toEqual([]);
  });

  it('lists switched-off hosts that are not built in', () => {
    expect(exceptions(list({ removed: ['chase.com', 'example.com'] }))).toEqual(['example.com']);
  });
});

describe('edits match what the safety layer enforces', () => {
  const blocked = (l: { extra: string[]; removed: string[] }, host: string): boolean => isBlockedHost(host, l.extra, l.removed);
  const start: HostList = { builtin: BUILTIN_BLOCKED, extra: [], removed: [] };

  it('a switched-off built-in entry is no longer blocked, and is again once switched on', () => {
    const off = ok(setSwitchedOff(start, 'lastpass.com', true));
    expect(blocked(off, 'lastpass.com')).toBe(false);
    expect(blocked(off, 'vault.lastpass.com')).toBe(false);
    const on = ok(addHost({ ...start, ...off }, 'lastpass.com'));
    expect(blocked(on, 'lastpass.com')).toBe(true);
  });

  it('an added site blocks it and its subdomains', () => {
    const added = ok(addHost(start, 'example.org'));
    expect(blocked(added, 'example.org')).toBe(true);
    expect(blocked(added, 'mail.example.org')).toBe(true);
    expect(blocked(added, 'example.net')).toBe(false);
  });
});
