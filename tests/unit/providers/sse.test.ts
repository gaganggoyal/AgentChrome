import { describe, expect, it } from 'vitest';
import { parseEventJson, parseSSE, type SSEEvent } from '../../../src/providers/sse';
import { streamOf } from '../helpers';

async function all(text: string, chunk = 3): Promise<SSEEvent[]> {
  const out: SSEEvent[] = [];
  for await (const ev of parseSSE(streamOf(text, chunk))) out.push(ev);
  return out;
}

describe('parseSSE', () => {
  it('parses event names, multi-line data and comments', async () => {
    const evs = await all(': keep-alive\nevent: a\ndata: line1\ndata: line2\n\ndata: {"x":1}\n\n');
    expect(evs).toEqual([
      { event: 'a', data: 'line1\nline2' },
      { event: undefined, data: '{"x":1}' },
    ]);
  });

  it('handles CRLF split across chunks at every boundary', async () => {
    const text = 'event: e\r\ndata: one\r\n\r\ndata: two\r\n\r\n';
    for (let chunk = 1; chunk <= text.length; chunk++) {
      expect(await all(text, chunk)).toEqual([
        { event: 'e', data: 'one' },
        { event: undefined, data: 'two' },
      ]);
    }
  });

  it('handles bare CR line endings', async () => {
    expect(await all('data: a\r\rdata: b\r\r', 2)).toEqual([
      { event: undefined, data: 'a' },
      { event: undefined, data: 'b' },
    ]);
  });

  it('flushes a final event without a trailing blank line', async () => {
    expect(await all('data: last')).toEqual([{ event: undefined, data: 'last' }]);
  });

  it('keeps multi-byte characters intact across chunk splits', async () => {
    const evs = await all('data: héllo — 世界\n\n', 1);
    expect(evs[0]?.data).toBe('héllo — 世界');
  });

  it('ignores events without data', async () => {
    expect(await all('event: ping\n\ndata: x\n\n')).toEqual([{ event: undefined, data: 'x' }]);
  });
});

describe('parseEventJson', () => {
  it('returns undefined for [DONE] and empty data', () => {
    expect(parseEventJson({ data: '[DONE]' })).toBeUndefined();
    expect(parseEventJson({ data: '  ' })).toBeUndefined();
    expect(parseEventJson({ data: '{"a":2}' })).toEqual({ a: 2 });
  });
});
