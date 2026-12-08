// Rough token estimates for compaction decisions (spec 14). Deliberately conservative.

import type { Block, Message, ToolDef } from './types';

export function estimateImageTokens(width: number, height: number): number {
  return Math.ceil((width * height) / 750);
}

export function estimateBlockTokens(b: Block): number {
  switch (b.type) {
    case 'text':
      return Math.ceil(b.text.length / 4);
    case 'image':
      return estimateImageTokens(b.width, b.height);
    case 'image_pruned':
      return 10;
    case 'tool_call':
      return 10 + Math.ceil(JSON.stringify(b.input ?? {}).length / 4);
    case 'tool_result':
      return 10 + b.content.reduce((sum, c) => sum + estimateBlockTokens(c), 0);
    case 'reasoning':
      return Math.ceil(JSON.stringify(b.raw ?? '').length / 4);
  }
}

export function estimateMessagesTokens(messages: readonly Message[]): number {
  return messages.reduce((sum, m) => sum + 4 + m.blocks.reduce((s, b) => s + estimateBlockTokens(b), 0), 0);
}

export function estimateRequestTokens(system: string, messages: readonly Message[], tools: readonly ToolDef[]): number {
  return Math.ceil(system.length / 4) + Math.ceil(JSON.stringify(tools).length / 4) + estimateMessagesTokens(messages);
}
