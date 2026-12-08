import { describe, expect, it } from 'vitest';
import { checkNavigationUrl, looksLikeExfiltration } from '../../../src/safety/url-policy';

const off = { allowLocalNetwork: false };
const on = { allowLocalNetwork: true };
const SCHEME = 'Error: Navigation refused. Only http and https URLs are allowed.';
const WHITESPACE = 'Error: Navigation refused. The URL contains whitespace or control characters.';
const LOCAL = 'Local network';

describe('checkNavigationUrl schemes', () => {
  it('allows http and https and adds https to a scheme-less address', () => {
    expect(checkNavigationUrl('http://example.com/a', off)).toEqual({
      ok: true,
      url: 'http://example.com/a',
      host: 'example.com',
    });
    expect(checkNavigationUrl('https://www.Example.com/b', off)).toEqual({
      ok: true,
      url: 'https://www.example.com/b',
      host: 'example.com',
    });
    expect(checkNavigationUrl('example.com/docs', off)).toEqual({
      ok: true,
      url: 'https://example.com/docs',
      host: 'example.com',
    });
  });

  it('allows about:blank', () => {
    expect(checkNavigationUrl('about:blank', off)).toEqual({ ok: true, url: 'about:blank', host: '' });
    expect(checkNavigationUrl('  about:blank\n', off)).toEqual({ ok: true, url: 'about:blank', host: '' });
  });

  it.each(['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'chrome://settings'])(
    'refuses %s with the scheme error',
    (url) => {
      expect(checkNavigationUrl(url, off)).toEqual({ ok: false, message: SCHEME });
    },
  );

  it('reads the scheme after trimming, so a padded javascript URL is still the scheme error', () => {
    expect(checkNavigationUrl(' \tjavascript:alert(1)', off)).toEqual({ ok: false, message: SCHEME });
  });
});

describe('checkNavigationUrl whitespace and length', () => {
  it('trims leading and trailing whitespace and refuses what remains inside', () => {
    expect(checkNavigationUrl('  https://example.com/x \n', off)).toEqual({
      ok: true,
      url: 'https://example.com/x',
      host: 'example.com',
    });
    expect(checkNavigationUrl(' \texample.com/y  ', off)).toEqual({
      ok: true,
      url: 'https://example.com/y',
      host: 'example.com',
    });
    expect(checkNavigationUrl('   ', off)).toEqual({
      ok: false,
      message: 'Error: Navigation refused. The URL is empty.',
    });
    expect(checkNavigationUrl('https://example.com/a b', off)).toEqual({ ok: false, message: WHITESPACE });
    expect(checkNavigationUrl('https://exa\tmple.com/', off)).toEqual({ ok: false, message: WHITESPACE });
    expect(checkNavigationUrl('https://example.com/\u0001', off)).toEqual({ ok: false, message: WHITESPACE });
    expect(checkNavigationUrl('\u0000https://example.com/', off)).toEqual({ ok: false, message: WHITESPACE });
  });

  it('refuses a URL longer than 4,096 characters', () => {
    const head = 'https://example.com/';
    const okUrl = head + 'a'.repeat(4096 - head.length);
    expect(okUrl).toHaveLength(4096);
    expect(checkNavigationUrl(okUrl, off).ok).toBe(true);
    expect(checkNavigationUrl(okUrl + 'b', off)).toEqual({
      ok: false,
      message: 'Error: Navigation refused. The URL is too long.',
    });
  });
});

describe('checkNavigationUrl userinfo', () => {
  it.each(['https://user:pass@example.com/a', 'https://example.com@evil.test/'])('refuses %s', (url) => {
    expect(checkNavigationUrl(url, off)).toEqual({
      ok: false,
      message: 'Error: Navigation refused. URLs with embedded credentials are not allowed.',
    });
  });
});

describe('checkNavigationUrl local networks', () => {
  it.each([
    'http://127.0.0.1/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://0/',
    'http://[::1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:127.0.0.1]/',
  ])('refuses loopback %s unless local network is allowed', (url) => {
    const blocked = checkNavigationUrl(url, off);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toContain(LOCAL);
    expect(checkNavigationUrl(url, on).ok).toBe(true);
  });

  it.each([
    'http://10.0.0.1/',
    'http://10.255.255.254/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.20/',
    'http://169.254.1.1/',
    'http://printer.local/',
  ])('refuses private or local %s unless local network is allowed', (url) => {
    const blocked = checkNavigationUrl(url, off);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toContain(LOCAL);
    expect(checkNavigationUrl(url, on).ok).toBe(true);
  });

  it.each(['https://example.com/', 'http://1.2.3.4/', 'http://8.8.8.8/', 'http://172.15.255.255/', 'http://172.32.0.1/', 'http://192.169.1.1/'])(
    'allows public %s when local network is off',
    (url) => {
      expect(checkNavigationUrl(url, off).ok).toBe(true);
    },
  );
});

describe('looksLikeExfiltration', () => {
  it('flags a query or fragment only once it is longer than 300 characters', () => {
    const query = (n: number) => `https://example.com/?${'a'.repeat(n - 1)}`;
    const fragment = (n: number) => `https://example.com/#${'b'.repeat(n - 1)}`;
    expect(new URL(query(300)).search).toHaveLength(300);
    expect(looksLikeExfiltration(query(300))).toBe(false);
    expect(new URL(query(301)).search).toHaveLength(301);
    expect(looksLikeExfiltration(query(301))).toBe(true);
    expect(new URL(fragment(300)).hash).toHaveLength(300);
    expect(looksLikeExfiltration(fragment(300))).toBe(false);
    expect(new URL(fragment(301)).hash).toHaveLength(301);
    expect(looksLikeExfiltration(fragment(301))).toBe(true);
  });
});
