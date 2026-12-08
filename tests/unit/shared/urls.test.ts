import { describe, expect, it } from 'vitest';
import { hostMatches, hostOf, isControllableUrl, normalizeHost, uncontrollableLabel } from '../../../src/shared/urls';

describe('normalizeHost', () => {
  it('lowercases, drops a trailing dot, and drops one leading www', () => {
    expect(normalizeHost('WWW.Example.com.')).toBe('example.com');
    expect(normalizeHost('  www.shop.example.com  ')).toBe('shop.example.com');
    expect(normalizeHost('shop.example.com.')).toBe('shop.example.com');
    expect(normalizeHost('notwww.example.com')).toBe('notwww.example.com');
    expect(normalizeHost('')).toBe('');
  });
});

describe('hostOf', () => {
  it('returns the normalized host of an http(s) URL and nothing otherwise', () => {
    expect(hostOf('https://www.Example.com/a')).toBe('example.com');
    expect(hostOf('http://shop.example.com/x')).toBe('shop.example.com');
    expect(hostOf('about:blank')).toBe('');
    expect(hostOf('data:text/html,hi')).toBe('');
    expect(hostOf('chrome://settings')).toBe('');
    expect(hostOf('not a url')).toBe('');
  });
});

describe('hostMatches', () => {
  it('matches a host and its subdomains, not a lookalike', () => {
    expect(hostMatches('example.com', 'example.com')).toBe(true);
    expect(hostMatches('WWW.Shop.Example.com', 'example.com')).toBe(true);
    expect(hostMatches('a.b.example.com.', 'Example.com')).toBe(true);
    expect(hostMatches('evilexample.com', 'example.com')).toBe(false);
    expect(hostMatches('example.com.evil.test', 'example.com')).toBe(false);
    expect(hostMatches('notexample.com', 'example.com')).toBe(false);
    expect(hostMatches('', 'example.com')).toBe(false);
    expect(hostMatches('example.com', '')).toBe(false);
  });
});

describe('controllable pages', () => {
  it('allows ordinary http(s) pages', () => {
    expect(isControllableUrl('https://example.com/a')).toBe(true);
    expect(isControllableUrl('http://example.com/a')).toBe(true);
    expect(isControllableUrl('https://chrome.google.com/search?q=x')).toBe(true);
  });

  it('refuses browser pages, the Web Store, and file URLs', () => {
    // Decision 20: about:blank is not controllable, despite spec 7.3.
    expect(isControllableUrl('about:blank')).toBe(false);
    expect(isControllableUrl('about:srcdoc')).toBe(false);
    expect(isControllableUrl('chrome://settings')).toBe(false);
    expect(isControllableUrl('chrome-extension://abcdef/page.html')).toBe(false);
    expect(isControllableUrl('devtools://devtools/bundled/inspector.html')).toBe(false);
    expect(isControllableUrl('view-source:https://example.com/')).toBe(false);
    expect(isControllableUrl('file:///tmp/a.html')).toBe(false);
    expect(isControllableUrl('https://chromewebstore.google.com/detail/x')).toBe(false);
    expect(isControllableUrl('https://chrome.google.com/webstore/category/extensions')).toBe(false);
    expect(isControllableUrl('::::')).toBe(false);
  });

  it('names the page the agent cannot control', () => {
    expect(uncontrollableLabel('chrome://settings')).toBe('chrome://settings');
    expect(uncontrollableLabel('chrome-extension://abcdef/page.html')).toBe('chrome-extension://abcdef');
    expect(uncontrollableLabel('devtools://devtools/bundled/inspector.html')).toBe('devtools://devtools');
    expect(uncontrollableLabel('view-source:https://example.com/')).toBe('view-source:');
    expect(uncontrollableLabel('about:blank')).toBe('about:');
    expect(uncontrollableLabel('file:///tmp/a.html')).toBe('file:');
    expect(uncontrollableLabel('https://chromewebstore.google.com/detail/x')).toBe('the Chrome Web Store');
    expect(uncontrollableLabel('https://chrome.google.com/webstore/category/extensions')).toBe('the Chrome Web Store');
    expect(uncontrollableLabel('not a url')).toBe('this page');
  });
});
