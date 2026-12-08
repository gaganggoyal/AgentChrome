import { describe, expect, it } from 'vitest';
import { AgentLoop, LOOP_REMINDER, type AgentLoopDeps } from '../../../src/core/agent-loop';
import type { ProviderClient, UiBridge } from '../../../src/core/interfaces';
import type { ToolExecutor, TurnOutput } from '../../../src/core/tool-executor';
import type { Message, ModelRequest, ModelStreamEvent, ProviderErrorKind, ReasoningEffort, ToolCallBlock } from '../../../src/core/types';
import { ProviderError } from '../../../src/shared/errors';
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

  it('sends no reasoningEffort when the model cannot reason', async () => {
    let got: ReasoningEffort | undefined = 'low';
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'm',
      caps: { ...CAPS, reasoning: 'none' },
      async *stream(req: ModelRequest) {
        got = req.reasoningEffort;
        yield doneText('ok', 'a');
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'hi' }] },
    ];
    await new AgentLoop(depsFor(provider, { reasoningEffort: 'high' })).run(messages, signal());
    expect(got).toBeUndefined();
  });
});

function doneText(text: string, id: string, stopReason: 'end' | 'max_tokens' = 'end'): ModelStreamEvent {
  return {
    type: 'message_done',
    message: { role: 'assistant', turnId: id, createdAt: 1, blocks: [{ type: 'text', text }] },
    stopReason,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

function turns(n: number): Message[] {
  const messages: Message[] = [
    { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'task' }] },
  ];
  for (let i = 1; i <= n; i++) {
    messages.push({ role: 'assistant', turnId: `a${i}`, createdAt: i, blocks: [{ type: 'text', text: `step ${i}` }] });
    messages.push({ role: 'user', turnId: `u${i}`, createdAt: i, blocks: [{ type: 'text', text: 'continue' }] });
  }
  return messages;
}

function depsFor(
  provider: ProviderClient,
  options: {
    maxSteps?: number;
    reasoningEffort?: ReasoningEffort;
    askContinue?: () => boolean;
    runs?: { n: number };
  } = {},
): AgentLoopDeps {
  let id = 0;
  return {
    provider,
    executor: {
      toolContext: { coordinateSpace: 'pixels', vision: true, mode: 'ask', enabledOptional: new Set<string>() },
      async runTurn(calls: ToolCallBlock[]): Promise<TurnOutput> {
        if (options.runs) options.runs.n += 1;
        return {
          results: calls.map((c) => ({
            type: 'tool_result' as const,
            callId: c.id,
            name: c.name,
            isError: false,
            content: [{ type: 'text' as const, text: 'ok' }],
          })),
          extra: [],
          cancelled: false,
        };
      },
    } as unknown as ToolExecutor,
    ui,
    settings: {
      maxSteps: options.maxSteps ?? 8,
      maxOutputTokens: 1000,
      keepImages: 3,
      reasoningEffort: options.reasoningEffort,
    },
    systemPrompt: 'test',
    async persist() {},
    async askContinue() {
      return options.askContinue ? options.askContinue() : false;
    },
    newId: () => `n${++id}`,
  };
}

describe('agent loop limits', () => {
  it('nudges a max_tokens reply with no tool call at most twice, then ends', async () => {
    let calls = 0;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      async *stream() {
        calls += 1;
        yield doneText(`part ${calls}`, `a${calls}`, 'max_tokens');
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'Write a long answer' }] },
    ];
    const outcome = await new AgentLoop(depsFor(provider)).run(messages, signal());
    expect(calls).toBe(3);
    expect(messages.filter((m) => m.kind === 'reminder')).toHaveLength(2);
    expect(outcome).toEqual({ status: 'done', stopReason: 'max_tokens' });
  });

  it.todo(
    'a reply cut off at max_tokens is nudged with "Your last reply was cut off. Continue." - the code appends "<system_reminder>Your last reply was cut off by the output limit. Continue from where you stopped.</system_reminder>"',
  );

  it.each(['auth', 'permission', 'invalid_request'] as const)('ends on the first %s error', async (kind: ProviderErrorKind) => {
    let calls = 0;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      stream(): AsyncIterable<ModelStreamEvent> {
        calls += 1;
        throw new ProviderError({ kind, message: 'no' });
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'hi' }] },
    ];
    const outcome = await new AgentLoop(depsFor(provider)).run(messages, signal());
    expect(calls).toBe(1);
    expect(outcome).toMatchObject({ status: 'error', error: { kind, message: 'no' } });
  });

  it('retries a retryable provider error at most twice', async () => {
    let calls = 0;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      stream(): AsyncIterable<ModelStreamEvent> {
        calls += 1;
        throw new ProviderError({ kind: 'overloaded', message: 'busy', retryAfterMs: 0 });
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'hi' }] },
    ];
    const outcome = await new AgentLoop(depsFor(provider)).run(messages, signal());
    expect(calls).toBe(3);
    expect(outcome).toMatchObject({ status: 'error', error: { kind: 'overloaded', message: 'busy' } });
  });

  it('forces one summary after a context_length error and does not summarize again', async () => {
    let modelCalls = 0;
    let summaries = 0;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      async *stream(req: ModelRequest) {
        if (req.system.startsWith('You summarize')) {
          summaries += 1;
          yield doneText('Summarized progress.', 'sum');
          return;
        }
        modelCalls += 1;
        throw new ProviderError({ kind: 'context_length', message: 'too long' });
      },
    };
    const messages = turns(4);
    const outcome = await new AgentLoop(depsFor(provider)).run(messages, signal());
    expect(summaries).toBe(1);
    expect(modelCalls).toBe(2);
    expect(messages[0]?.kind).toBe('summary');
    expect(outcome).toMatchObject({ status: 'error', error: { kind: 'context_length', message: 'too long' } });
  });

  it('asks to continue at maxSteps and ends max_steps when the user says no', async () => {
    let calls = 0;
    let asks = 0;
    const runs = { n: 0 };
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      async *stream() {
        calls += 1;
        yield {
          type: 'message_done',
          message: {
            role: 'assistant',
            turnId: `a${calls}`,
            createdAt: calls,
            blocks: [{ type: 'tool_call', id: `c${calls}`, name: 'list_tabs', input: {} }],
          },
          stopReason: 'tool_calls',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'Keep going' }] },
    ];
    const outcome = await new AgentLoop(
      depsFor(provider, {
        maxSteps: 2,
        runs,
        askContinue: () => {
          asks += 1;
          return false;
        },
      }),
    ).run(messages, signal());
    expect(asks).toBe(1);
    expect(calls).toBe(2);
    expect(runs.n).toBe(2);
    expect(outcome).toEqual({ status: 'max_steps' });
  });

  it('ends stopped when the signal is already aborted', async () => {
    let calls = 0;
    const provider: ProviderClient = {
      kind: 'openai',
      model: 'model-a',
      caps: CAPS,
      async *stream() {
        calls += 1;
        yield doneText('nope', 'a');
      },
    };
    const messages: Message[] = [
      { role: 'user', kind: 'task', turnId: 'task', createdAt: 0, blocks: [{ type: 'text', text: 'hi' }] },
    ];
    const controller = new AbortController();
    controller.abort();
    const outcome = await new AgentLoop(depsFor(provider)).run(messages, controller.signal);
    expect(calls).toBe(0);
    expect(outcome).toEqual({ status: 'stopped' });
  });
});
