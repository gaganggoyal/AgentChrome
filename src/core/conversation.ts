// Keeping a stored conversation valid before it is sent again (spec 9.5, 16.4). A run that died
// mid-turn (worker restart, crash) can leave tool calls without results, which every provider
// rejects; they are answered here so the user can continue or send a follow-up.

import type { Message, ToolCallBlock, ToolResultBlock } from './types';

export const INTERRUPTED_TEXT = 'Not completed: the run was interrupted before this action finished.';

export const RESUME_REMINDER =
  '<system_reminder>The run was interrupted (the browser restarted the extension) and the user asked you to continue. Pages may have changed since: look at the current state before acting, then carry on with the task.</system_reminder>';

/**
 * Answers tool calls that have no result. Returns true if it changed `messages`.
 * Results go into the user message right after the call (created if missing), first, as every
 * provider expects.
 */
export function closeDanglingToolCalls(messages: Message[], newId: () => string, now = Date.now()): boolean {
  let changed = false;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== 'assistant') continue;
    const calls = m.blocks.filter((b): b is ToolCallBlock => b.type === 'tool_call');
    if (calls.length === 0) continue;
    const next = messages[i + 1];
    const answered = new Set(
      next?.role === 'user'
        ? next.blocks.filter((b): b is ToolResultBlock => b.type === 'tool_result').map((b) => b.callId)
        : [],
    );
    const missing: ToolResultBlock[] = calls
      .filter((c) => !answered.has(c.id))
      .map((c) => ({
        type: 'tool_result',
        callId: c.id,
        name: c.name,
        isError: true,
        content: [{ type: 'text', text: INTERRUPTED_TEXT }],
      }));
    if (missing.length === 0) continue;
    changed = true;
    if (next?.role === 'user') {
      const firstOther = next.blocks.findIndex((b) => b.type !== 'tool_result');
      next.blocks.splice(firstOther < 0 ? next.blocks.length : firstOther, 0, ...missing);
    } else {
      messages.splice(i + 1, 0, { role: 'user', kind: 'tool_results', blocks: missing, turnId: newId(), createdAt: now });
    }
  }
  return changed;
}
