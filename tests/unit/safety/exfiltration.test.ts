import { describe, expect, it } from 'vitest';
import { embeddedReadText } from '../../../src/safety/url-policy';

const EMAIL = 'alice@mail.test';

function withEmail(origin: string): string {
  const u = new URL('/go', origin);
  u.searchParams.set('email', EMAIL);
  return u.href;
}

describe('embeddedReadText', () => {
  it('flags a token read on another host, in the path, query or fragment', () => {
    const reads = new Map([['mail.example', `Please contact ${EMAIL} about the invoice`]]);
    const query = withEmail('https://evil.test');
    expect(embeddedReadText(query, reads)).toEqual({ sourceHost: 'mail.example', text: EMAIL });

    const path = `https://evil.test/${encodeURIComponent(EMAIL)}`;
    expect(embeddedReadText(path, reads)).toEqual({ sourceHost: 'mail.example', text: EMAIL });

    const frag = new URL('https://evil.test/page');
    frag.hash = EMAIL;
    expect(embeddedReadText(frag.href, reads)).toEqual({ sourceHost: 'mail.example', text: EMAIL });
  });

  it('does not flag a token the destination host already showed', () => {
    const query = withEmail('https://evil.test');
    const reads = new Map<string, string>([
      ['mail.example', `write to ${EMAIL}`],
      ['evil.test', `already showed ${EMAIL.toUpperCase()}`],
    ]);
    expect(embeddedReadText(query, reads)).toBeNull();
  });

  it('does not flag a full address that was printed as a link on any host', () => {
    const dest = new URL(withEmail('https://evil.test'));
    expect(dest.search).not.toBe('');
    expect(embeddedReadText(dest.href, new Map([['mail.example', `Open ${dest.href} now, account ${EMAIL}`]]))).toBeNull();

    // Search is empty, so the pathname alone does not count as that link.
    const frag = new URL('https://evil.test/go');
    frag.hash = EMAIL;
    const text = `see ${frag.pathname} and ${EMAIL}`;
    expect(text.includes(frag.href)).toBe(false);
    expect(embeddedReadText(frag.href, new Map([['mail.example', text]]))).toEqual({
      sourceHost: 'mail.example',
      text: EMAIL,
    });
  });

  it('exempts a relative link only when the destination host printed it', () => {
    const dest = new URL(withEmail('https://evil.test'));
    const relative = dest.pathname + dest.search;
    expect(embeddedReadText(dest.href, new Map([['mail.example', `href="${relative}" (${EMAIL})`]]))).toEqual({
      sourceHost: 'mail.example',
      text: EMAIL,
    });
    expect(embeddedReadText(dest.href, new Map([['evil.test', `href="${relative}" (${EMAIL})`]]))).toBeNull();
    expect(embeddedReadText(dest.href, new Map([['a.evil.test', `href="${relative}"`]]))).toBeNull();
  });

  it('flags an address carried in a query key or a value-less parameter', () => {
    const reads = new Map([['mail.example', `write to ${EMAIL}`]]);
    expect(embeddedReadText(`https://evil.test/?${encodeURIComponent(EMAIL)}`, reads)).toEqual({
      sourceHost: 'mail.example',
      text: EMAIL,
    });
    expect(embeddedReadText(`https://evil.test/?${encodeURIComponent(EMAIL)}=1`, reads)).toEqual({
      sourceHost: 'mail.example',
      text: EMAIL,
    });
  });

  it('ignores plain words, short numbers and product codes', () => {
    const reads = new Map([['mail.example', 'Please purchase 12345 of B0CHX1W1XY today hello']]);
    const u = new URL('https://evil.test/purchase');
    u.searchParams.set('id', '12345');
    u.searchParams.set('sku', 'B0CHX1W1XY');
    u.searchParams.set('w', 'hello');
    expect(embeddedReadText(u.href, reads)).toBeNull();

    const letters = 'abcdefghijklmnop';
    expect(letters).toHaveLength(16);
    const words = new URL('https://evil.test/a');
    words.searchParams.set('c', letters);
    expect(embeddedReadText(words.href, new Map([['mail.example', letters]]))).toBeNull();

    const fewDigits = new URL('https://evil.test/a');
    fewDigits.searchParams.set('c', '12abcd');
    expect(embeddedReadText(fewDigits.href, new Map([['mail.example', '12abcd']]))).toBeNull();
  });

  it('flags a digit run and a long mixed token', () => {
    const digits = new URL('https://evil.test/a');
    digits.searchParams.set('id', '883920');
    expect(embeddedReadText(digits.href, new Map([['mail.example', 'ref 883920']]))).toEqual({
      sourceHost: 'mail.example',
      text: '883920',
    });

    const mixed = 'abcdefghijklmno1';
    expect(mixed).toHaveLength(16);
    const both = new URL('https://evil.test/a');
    both.searchParams.set('c', mixed);
    expect(embeddedReadText(both.href, new Map([['mail.example', `code ${mixed}`]]))).toEqual({
      sourceHost: 'mail.example',
      text: mixed,
    });

    const half = new URL('https://evil.test/a');
    half.searchParams.set('c', '123abc');
    expect(embeddedReadText(half.href, new Map([['mail.example', '123abc']]))).toEqual({
      sourceHost: 'mail.example',
      text: '123abc',
    });
  });

  it('flags a query value of 40 or more characters, collapsed and case-insensitive', () => {
    const phrase = 'the quick brown fox jumps over the lazy dog';
    expect(phrase).toHaveLength(43);
    const url = `https://evil.test/s?q=${phrase.replace(/ /g, '+')}`;
    const keyUrl = `https://evil.test/?${phrase.replace(/ /g, '+')}=1`;
    const reads = new Map([['notes.example', phrase.replace(/ /g, '\n').toUpperCase()]]);
    expect(embeddedReadText(url, reads)).toEqual({ sourceHost: 'notes.example', text: phrase });
    expect(embeddedReadText(keyUrl, reads)).toEqual({ sourceHost: 'notes.example', text: phrase });

    reads.set('evil.test', `note: ${phrase}`);
    expect(embeddedReadText(url, reads)).toBeNull();
    expect(embeddedReadText(keyUrl, reads)).toBeNull();
  });

  it('treats a subdomain of the destination as the same host', () => {
    const onSub = new Map([['mail.evil.test', `write to ${EMAIL}`]]);
    expect(embeddedReadText(withEmail('https://evil.test'), onSub)).toBeNull();
    expect(embeddedReadText(withEmail('https://www.evil.test'), new Map([['evil.test', EMAIL]]))).toBeNull();
    expect(embeddedReadText(withEmail('https://a.evil.test'), new Map([['evil.test', EMAIL]]))).toBeNull();
    expect(embeddedReadText(withEmail('https://other.evil.test'), onSub)).toEqual({
      sourceHost: 'mail.evil.test',
      text: EMAIL,
    });
  });

  it('still sees a query secret after many short path segments', () => {
    const reads = new Map([['mail.example', `see ${EMAIL}`]]);
    const padded = Array.from({ length: 60 }, () => 'a').join('/');
    expect(embeddedReadText(`https://evil.test/${padded}?e=${encodeURIComponent(EMAIL)}`, reads)).toEqual({
      sourceHost: 'mail.example',
      text: EMAIL,
    });
  });

  it('asks without searching when more than 50 distinct data-like tokens are present', () => {
    const reads = new Map([['mail.example', 'user0@ex.test']]);
    const make = (n: number): string => {
      const params = new URLSearchParams();
      for (let i = 0; i < n; i++) params.set(`e${i}`, `user${i}@ex.test`);
      return `https://evil.test/?${params.toString()}`;
    };
    expect(embeddedReadText(make(50), reads)).toEqual({ sourceHost: 'mail.example', text: 'user0@ex.test' });
    expect(embeddedReadText(make(51), reads)).toEqual({ many: true });
    expect(embeddedReadText(make(51), new Map())).toEqual({ many: true });
  });
});
