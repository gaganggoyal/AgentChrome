import { describe, expect, it } from 'vitest';
import { isBlockedHost, isForcePrompt } from '../../../src/safety/domain-lists';

describe('isForcePrompt bank labels', () => {
  const force = (host: string) => isForcePrompt(host, [], []);

  it('matches bank names anchored to a label boundary', () => {
    expect(force('bankofamerica.com')).toBe(true);
    expect(force('examplebank.com')).toBe(true);
    expect(force('bank.example.com')).toBe(true);
    expect(force('Bank.Example.com')).toBe(true);
    expect(force('my-bank.com')).toBe(true);
    expect(force('bankrate.com')).toBe(true);
    expect(force('embankment.com')).toBe(false);
    expect(force('foo.embankment.com')).toBe(false);
    // The exchange, kept on the built-in list on purpose.
    expect(force('gemini.com')).toBe(true);
  });
});

describe('isBlockedHost', () => {
  it('blocks built-in hosts and extras, including subdomains, until they are removed', () => {
    expect(isBlockedHost('chromewebstore.google.com', [], [])).toBe(true);
    expect(isBlockedHost('www.passwords.google.com', [], [])).toBe(true);
    expect(isBlockedHost('myaccount.google.com', [], [])).toBe(true);
    expect(isBlockedHost('vault.bitwarden.com', [], [])).toBe(true);
    expect(isBlockedHost('example.com', [], [])).toBe(false);
    expect(isBlockedHost('a.evil.example', ['evil.example'], [])).toBe(true);
    expect(isBlockedHost('evilexample.com', ['example.com'], [])).toBe(false);
    expect(isBlockedHost('chromewebstore.google.com', [], ['chromewebstore.google.com'])).toBe(false);
    expect(isBlockedHost('shop.chromewebstore.google.com', [], ['chromewebstore.google.com'])).toBe(false);
    expect(isBlockedHost('evil.example', ['evil.example'], ['evil.example'])).toBe(false);
    expect(isBlockedHost('', [], [])).toBe(false);
  });
});

describe('isForcePrompt list edits', () => {
  it('includes built-ins and extras, including subdomains, until they are removed', () => {
    expect(isForcePrompt('paypal.com', [], [])).toBe(true);
    expect(isForcePrompt('www.paypal.com', [], [])).toBe(true);
    expect(isForcePrompt('login.paypal.com', [], [])).toBe(true);
    expect(isForcePrompt('irs.gov', [], [])).toBe(true);
    expect(isForcePrompt('notpaypal.com', [], [])).toBe(false);
    expect(isForcePrompt('example.com', [], [])).toBe(false);
    expect(isForcePrompt('a.shop.example', ['shop.example'], [])).toBe(true);
    expect(isForcePrompt('paypal.com', [], ['paypal.com'])).toBe(false);
    expect(isForcePrompt('login.paypal.com', [], ['paypal.com'])).toBe(false);
    expect(isForcePrompt('paypal.com', [], ['login.paypal.com'])).toBe(true);
    expect(isForcePrompt('shop.example', ['shop.example'], ['shop.example'])).toBe(false);
    expect(isForcePrompt('', ['example.com'], [])).toBe(false);
  });
});
