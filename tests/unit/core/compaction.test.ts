import { describe, expect, it } from 'vitest';
import { Compactor, pruneImages, summaryCutIndex, transcriptOf, truncateOldText } from '../../../src/core/compaction';
import type { ProviderClient } from '../../../src/core/interfaces';
import type { Message, ModelRequest, ToolResultBlock } from '../../../src/core/types';
import { IMG, signal } from '../helpers';

function result(text: string, id: string): Message {
  return {
    role: 'user',
    kind: 'tool_results',
    turnId: id,
    createdAt: 0,
    blocks: [
      {
        type: 'tool_result',
        callId: id,
        name: 'read_page',
        isError: false,
        content: [{ type: 'text', text }],
      },
    ],
  };
}

function textOf(message: Message): string {
  const block = message.blocks[0] as ToolResultBlock;
  const content = block.content[0];
  if (!content || content.type !== 'text') throw new Error('expected a text result');
  return content.text;
}

describe('truncateOldText', () => {
  it('cuts an old long result once and leaves the latest two results intact', () => {
    const old = 'o'.repeat(2_500);
    const mid = 'm'.repeat(2_500);
    const newest = 'n'.repeat(2_500);
    const messages = [result(old, '1'), result(mid, '2'), result(newest, '3')];

    expect(truncateOldText(messages)).toBe(true);
    const truncated = `${'o'.repeat(2_000)}\n[Older output truncated]`;
    expect(textOf(messages[0]!)).toBe(truncated);
    expect(textOf(messages[1]!)).toBe(mid);
    expect(textOf(messages[2]!)).toBe(newest);

    expect(truncateOldText(messages)).toBe(false);
    expect(textOf(messages[0]!)).toBe(truncated);
    expect(textOf(messages[1]!)).toBe(mid);
    expect(textOf(messages[2]!)).toBe(newest);
  });
});

function textMessage(role: 'user' | 'assistant', text: string, id: string): Message {
  return { role, turnId: id, createdAt: 0, blocks: [{ type: 'text', text }] };
}

describe('summaryCutIndex', () => {
  it('cuts at the assistant message that keeps the requested number of turns', () => {
    const messages = ['U', 'A', 'U', 'A', 'U', 'A', 'U', 'A'].map((ch, i) =>
      textMessage(ch === 'A' ? 'assistant' : 'user', ch, String(i)),
    );
    expect(summaryCutIndex(messages, 1)).toBe(7);
    expect(summaryCutIndex(messages, 2)).toBe(5);
    expect(summaryCutIndex(messages, 4)).toBe(1);
    expect(summaryCutIndex(messages, 5)).toBe(-1);
    expect(summaryCutIndex([textMessage('assistant', 'only', '0'), textMessage('user', 'tail', '1')], 1)).toBe(-1);
  });
});

function imageMessage(id: string): Message {
  return { role: 'user', turnId: id, createdAt: 0, blocks: [{ ...IMG }] };
}

describe('pruneImages', () => {
  it('does nothing until there are more than six images, then keeps the newest three', () => {
    const six = Array.from({ length: 6 }, (_, i) => imageMessage(`i${i}`));
    expect(pruneImages(six, 3)).toBe(false);
    expect(six.every((m) => m.blocks[0]?.type === 'image')).toBe(true);

    const seven: Message[] = [
      imageMessage('0'),
      imageMessage('1'),
      imageMessage('2'),
      imageMessage('3'),
      imageMessage('4'),
      {
        role: 'user',
        kind: 'tool_results',
        turnId: '5',
        createdAt: 0,
        blocks: [
          {
            type: 'tool_result',
            callId: 's',
            name: 'screenshot',
            isError: false,
            content: [{ ...IMG }, { ...IMG }],
          },
        ],
      },
    ];
    expect(pruneImages(seven, 3)).toBe(true);
    expect(seven.slice(0, 4).every((m) => m.blocks[0]?.type === 'image_pruned')).toBe(true);
    expect(seven[0]?.blocks[0]).toEqual({ type: 'image_pruned', note: '[Screenshot removed to save context]' });
    expect(seven[4]?.blocks[0]?.type).toBe('image');
    const shot = seven[5]?.blocks[0];
    expect(shot?.type).toBe('tool_result');
    if (shot?.type === 'tool_result') expect(shot.content.map((c) => c.type)).toEqual(['image', 'image']);
  });
});

describe('transcriptOf', () => {
  it('returns the tail when the transcript is over the limit', () => {
    const text = 'x'.repeat(80);
    const messages = [textMessage('user', text, 't')];
    const full = transcriptOf(messages, 10_000);
    expect(full).toBe(`User: ${text}`);
    const limited = transcriptOf(messages, 25);
    expect(limited).toHaveLength(25);
    expect(limited).toBe(full.slice(-25));
  });
});

function pairedHistory(): Message[] {
  const messages: Message[] = [textMessage('user', 'Find the invoice', 'task')];
  for (let i = 1; i <= 4; i++) {
    messages.push({
      role: 'assistant',
      turnId: `a${i}`,
      createdAt: i,
      blocks: [
        ...(i === 1
          ? [{ type: 'reasoning' as const, provider: 'openai' as const, model: 'model-a', raw: 'REASONING_SECRET' }]
          : []),
        { type: 'tool_call', id: `c${i}`, name: 'navigate', input: { url: `https://example.com/${i}` } },
      ],
    });
    messages.push({
      role: 'user',
      kind: 'tool_results',
      turnId: `r${i}`,
      createdAt: i,
      blocks: [
        {
          type: 'tool_result',
          callId: `c${i}`,
          name: 'navigate',
          isError: false,
          content: [{ type: 'text', text: `landed ${i}` }],
        },
      ],
    });
  }
  return messages;
}

describe('Compactor.summarize', () => {
  it('keeps tool calls paired with their results', async () => {
    let request: ModelRequest | undefined;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: {
        vision: false,
        imagesInToolResults: false,
        parallelToolCalls: false,
        reasoning: 'none',
        coordinateSpace: 'pixels',
        maxImageLongEdge: 100,
        maxImagePixels: 100,
        contextWindow: 200_000,
        maxOutputTokens: 1000,
      },
      async *stream(req) {
        request = req;
        yield {
          type: 'message_done',
          message: {
            role: 'assistant',
            turnId: 'sum',
            createdAt: 1,
            blocks: [{ type: 'text', text: 'The user asked for the invoice.' }],
          },
          stopReason: 'end',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const messages = pairedHistory();
    const done = await new Compactor({
      keepImages: 3,
      contextWindow: 200_000,
      summarizeAt: 0.7,
      keepRecentTurns: 2,
    }).summarize(messages, provider, signal());
    expect(done).toBe(true);

    const transcript = request?.messages[0]?.blocks[0];
    expect(transcript?.type).toBe('text');
    if (transcript?.type === 'text') {
      expect(transcript.text).toContain('Find the invoice');
      expect(transcript.text).toContain('landed 1');
      expect(transcript.text).toContain('landed 2');
      expect(transcript.text).not.toContain('landed 3');
      expect(transcript.text).not.toContain('REASONING_SECRET');
    }

    expect(messages[0]).toMatchObject({ role: 'user', kind: 'summary' });
    const summary = messages[0]?.blocks[0];
    expect(summary?.type).toBe('text');
    if (summary?.type === 'text') {
      expect(summary.text).toContain('<conversation_summary>');
      expect(summary.text).toContain('The user asked for the invoice.');
      expect(summary.text).toContain('</conversation_summary>');
    }

    const kept = messages.slice(1);
    expect(kept[0]?.role).toBe('assistant');
    expect(kept[0]?.blocks.some((b) => b.type === 'tool_result')).toBe(false);
    const calls = new Map<string, number>();
    const results = new Map<string, number>();
    kept.forEach((m, i) => {
      for (const b of m.blocks) {
        if (b.type === 'tool_call') calls.set(b.id, i);
        if (b.type === 'tool_result') results.set(b.callId, i);
      }
    });
    expect([...calls.keys()].sort()).toEqual(['c3', 'c4']);
    for (const [id, at] of results) {
      expect(calls.has(id)).toBe(true);
      expect(calls.get(id)!).toBeLessThan(at);
    }
    for (const [id, at] of calls) {
      expect(results.has(id)).toBe(true);
      expect(results.get(id)!).toBeGreaterThan(at);
    }
    expect(JSON.stringify(messages)).not.toContain('REASONING_SECRET');
  });
});
