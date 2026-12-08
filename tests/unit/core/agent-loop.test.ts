import { describe, expect, it } from 'vitest';
import { AgentLoop, LOOP_REMINDER, type AgentLoopDeps } from '../../../src/core/agent-loop';
import type { ProviderClient, UiBridge } from '../../../src/core/interfaces';
import type { ToolExecutor, TurnOutput } from '../../../src/core/tool-executor';
import type { Message, ModelRequest, ModelStreamEvent, ReasoningEffort, ToolCallBlock } from '../../../src/core/types';
import { CAPS, signal } from '../helpers';

const ui: UiBridge = {
  emit() {},
  async askUser() {
    return '';
  },
  async approvePlan() {
    return { approved: true };
  },
};

/** A provider that returns the same tool call on every turn, and an executor that records each run. */
function repeating(name: string, input: unknown, resultText: string): { deps: AgentLoopDeps; runs: () => number } {
  let step = 0;
  let runs = 0;
  const provider: ProviderClient = {
    kind: 'openai',
    model: 'model-a',
    caps: CAPS,
    async *stream(): AsyncIterable<ModelStreamEvent> {
      step += 1;
      const call: ToolCallBlock = { type: 'tool_call', id: `call-${step}`, name, input };
      const message: Message = { role: 'assistant', turnId: `a${step}`, createdAt: step, blocks: [call] };
      yield { type: 'message_done', message, stopReason: 'tool_calls', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const executor = {
    toolContext: {
      coordinateSpace: 'pixels' as const,
      vision: true,
      mode: 'ask' as const,
      enabledOptional: new Set<string>(),
    },
    async runTurn(calls: ToolCallBlock[]): Promise<TurnOutput> {
      runs += 1;
      return {
        results: calls.map((c) => ({
          type: 'tool_result' as const,
          callId: c.id,
          name: c.name,
          isError: false,
          content: [{ type: 'text' as const, text: resultText }],
        })),
        extra: [],
        cancelled: false,
      };
    },
  } as unknown as ToolExecutor;
  let id = 0;
  const deps: AgentLoopDeps = {
    provider,
    executor,
    ui,
    settings: { maxSteps: 20, maxOutputTokens: 1000, keepImages: 3 },
    systemPrompt: 'test',
    async persist() {},
    async askContinue() {
      return false;
    },
    newId: () => `u${++id}`,
  };
  return { deps, runs: () => runs };
}

function reminderOnThirdResult(messages: Message[]): boolean {
  const results = messages.filter((m) => m.kind === 'tool_results');
  const hasReminder = (m: Message) => m.blocks.some((b) => b.type === 'text' && b.text === LOOP_REMINDER);
  return results.length >= 3 && hasReminder(results[2]!) && results.filter(hasReminder).length === 1;
}

describe('repeated actions', () => {
  it('reminds on the third identical act and stops after the fifth run', async () => {
    const { deps, runs } = repeating('left_click', { x: 10, y: 20 }, 'Clicked.');
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'Click the button' }] },
    ];
    const outcome = await new AgentLoop(deps).run(messages, signal());
    expect(runs()).toBe(5);
    expect(reminderOnThirdResult(messages)).toBe(true);
    expect(outcome).toEqual({
      status: 'error',
      error: { kind: 'unknown', message: 'The agent kept repeating the same action without progress, so it was stopped.' },
    });
  });

  it('stops a repeated navigate the same way', async () => {
    const { deps, runs } = repeating('navigate', { url: 'https://example.com/' }, 'Navigated to https://example.com/.');
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'Open the site' }] },
    ];
    const outcome = await new AgentLoop(deps).run(messages, signal());
    expect(runs()).toBe(5);
    expect(reminderOnThirdResult(messages)).toBe(true);
    expect(outcome.status).toBe('error');
  });
});

describe('reasoning effort', () => {
  async function sent(effort: ReasoningEffort, xhighEffort: boolean | undefined): Promise<ReasoningEffort | undefined> {
    let got: ReasoningEffort | undefined;
    const provider: ProviderClient = {
      kind: 'xai',
      model: 'm',
      caps: xhighEffort === undefined ? CAPS : { ...CAPS, xhighEffort },
      async *stream(req: ModelRequest): AsyncIterable<ModelStreamEvent> {
        got = req.reasoningEffort;
        const message: Message = { role: 'assistant', turnId: 'a', createdAt: 1, blocks: [{ type: 'text', text: 'ok' }] };
        yield { type: 'message_done', message, stopReason: 'end', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const deps: AgentLoopDeps = {
      provider,
      executor: {
        toolContext: { coordinateSpace: 'pixels', vision: true, mode: 'ask', enabledOptional: new Set<string>() },
        async runTurn() {
          return { results: [], extra: [], cancelled: false };
        },
      } as unknown as ToolExecutor,
      ui,
      settings: { maxSteps: 3, maxOutputTokens: 1000, keepImages: 3, reasoningEffort: effort },
      systemPrompt: 'test',
      async persist() {},
      async askContinue() {
        return false;
      },
      newId: () => 'u',
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'hi' }] },
    ];
    await new AgentLoop(deps).run(messages, signal());
    return got;
  }

  it('sends high when the model has no xhigh effort and xhigh when it does', async () => {
    expect(await sent('medium', undefined)).toBe('medium');
    expect(await sent('xhigh', undefined)).toBe('high');
    expect(await sent('xhigh', false)).toBe('high');
    expect(await sent('xhigh', true)).toBe('xhigh');
  });
});
