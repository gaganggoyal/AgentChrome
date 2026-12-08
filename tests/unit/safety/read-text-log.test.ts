import { describe, expect, it } from 'vitest';
import { ReadTextLog } from '../../../src/safety/read-text-log';

describe('ReadTextLog', () => {
  it('keeps the most recent 200,000 characters per host', () => {
    const log = new ReadTextLog();
    log.record('example.com', 'a'.repeat(150_000));
    log.record('example.com', 'b'.repeat(100_000));
    // 150k + 100k = 250k; the kept window is the last 200k, so 100k of the earlier text remains.
    expect(log.text('example.com')).toBe(`${'a'.repeat(100_000)}${'b'.repeat(100_000)}`);
    expect(log.text('example.com')).toHaveLength(200_000);

    log.record('WWW.Example.com', 'c');
    expect(log.size).toBe(1);
    expect(log.text('example.com')?.endsWith('c')).toBe(true);
    expect(log.text('example.com')).toHaveLength(200_000);
  });

  it('keeps at most 20 hosts, dropping the least recently written', () => {
    const log = new ReadTextLog();
    log.record('', 'ignored');
    for (let i = 0; i < 21; i++) log.record(`h${i}.test`, `t${i}`);
    expect(log.size).toBe(20);
    expect(log.text('h0.test')).toBeUndefined();
    expect(log.text('h1.test')).toBe('t1');
    expect(log.text('h20.test')).toBe('t20');

    log.record('h1.test', '!');
    log.record('newest.test', 'n');
    expect(log.size).toBe(20);
    expect(log.text('h1.test')).toBe('t1!');
    expect(log.text('h2.test')).toBeUndefined();
    expect(log.text('newest.test')).toBe('n');
    expect(log.text('h3.test')).toBe('t3');
  });
});
