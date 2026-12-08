import { describe, expect, it } from 'vitest';
import { truncateOldText } from '../../../src/core/compaction';
import type { Message, ToolResultBlock } from '../../../src/core/types';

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
