import { describe, expect, it } from 'vitest';
import { isForcePrompt } from '../../../src/safety/domain-lists';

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
