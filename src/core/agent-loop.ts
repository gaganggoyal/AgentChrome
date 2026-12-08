// The agent loop (spec 9): build request → stream model → run tools → append results → repeat.
// Host-agnostic: everything it touches comes in through interfaces.

import { ProviderError, errorMessage, isAbortError, sleep } from '../shared/errors';
import { Compactor } from './compaction';
import type { ProviderClient, UiBridge } from './interfaces';
import { buildToolDefs } from './tool-registry';
import { TOOL_KIND, isToolName } from './tool-registry';
import type { ToolExecutor } from './tool-executor';
import type {
  Message,
  ModelRequest,
  ModelStreamEvent,
  ProviderErrorInfo,
  ProviderCapabilities,
  ReasoningEffort,
  StopReason,
  TextBlock,
  ToolCallBlock,
  ToolResultBlock,
  Usage,
} from './types';

export interface LoopSettings {
  maxSteps: number;
  maxOutputTokens: number;
  reasoningEffort?: ReasoningEffort;
  keepImages: number;
  /** Caps the context the loop lets grow before summarizing, whatever the model allows (cost guard). */
  contextBudget?: number;
}

export interface AgentLoopDeps {
  provider: ProviderClient;
  executor: ToolExecutor;
  ui: UiBridge;
  settings: LoopSettings;
  systemPrompt: string;
  /** Called after every change to the conversation. */
  persist(messages: Message[]): Promise<void>;
  /** Asked when maxSteps is reached; true continues for another maxSteps. */
  askContinue(signal: AbortSignal): Promise<boolean>;
  newId(): string;
}

export type RunOutcome =
  | { status: 'done'; stopReason: StopReason }
  | { status: 'stopped' }
  | { status: 'max_steps' }
  | { status: 'error'; error: ProviderErrorInfo };

// Spec 9.2 step 4, in the spec 4 `<system_reminder>` wrapper used for every reminder.
export const CUTOFF_REMINDER = '<system_reminder>Your last reply was cut off. Continue.</system_reminder>';
export const LOOP_REMINDER =
  '<system_reminder>You have repeated the same action several times with the same result. It is not working: try a different approach, or use ask_user.</system_reminder>';

const MAX_STREAM_RETRIES = 2;
const LOOP_WARN_AT = 3;
const LOOP_STOP_AT = 5;

export class AgentLoop {
  private readonly compactor: Compactor;
  private repeatSig = '';
  private repeatCount = 0;
  readonly usage: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };

  constructor(private readonly deps: AgentLoopDeps) {
    this.compactor = new Compactor({
      keepImages: deps.settings.keepImages,
      contextWindow: Math.min(deps.provider.caps.contextWindow, deps.settings.contextBudget ?? Infinity),
      summarizeAt: 0.7,
      keepRecentTurns: 4,
    });
  }

  async run(messages: Message[], signal: AbortSignal): Promise<RunOutcome> {
    const { provider, executor, ui, settings } = this.deps;
    let steps = 0;
    let cutoffRetries = 0;
    let streamRetries = 0;
    let contextRetried = false;

    while (true) {
      if (signal.aborted) return { status: 'stopped' };
      if (steps >= settings.maxSteps) {
        const go = await this.deps.askContinue(signal).catch(() => false);
        if (!go || signal.aborted) return signal.aborted ? { status: 'stopped' } : { status: 'max_steps' };
        steps = 0;
      }
      steps++;
      ui.emit({ type: 'step', step: steps, maxSteps: settings.maxSteps });

      const tools = buildToolDefs(executor.toolContext);
      if (this.compactor.prune(messages)) await this.deps.persist(messages);
      if (this.compactor.needsSummary(this.deps.systemPrompt, messages, tools)) {
        try {
          if (await this.compactor.summarize(messages, provider, signal)) await this.deps.persist(messages);
        } catch (e) {
          if (signal.aborted || isAbortError(e)) return { status: 'stopped' };
          // A failed summary is not fatal: the request may still fit.
        }
      }

      const req: ModelRequest = {
        model: provider.model,
        system: this.deps.systemPrompt,
        messages,
        tools,
        maxOutputTokens: Math.min(settings.maxOutputTokens, provider.caps.maxOutputTokens),
        reasoningEffort: effortFor(settings.reasoningEffort, provider.caps),
        parallelToolCalls: provider.caps.parallelToolCalls,
      };

      let done: Extract<ModelStreamEvent, { type: 'message_done' }> | undefined;
      try {
        for await (const ev of provider.stream(req, signal)) {
          if (ev.type === 'text_delta') ui.emit({ type: 'text_delta', text: ev.text });
          else if (ev.type === 'reasoning_delta') ui.emit({ type: 'reasoning_delta', text: ev.text });
          else if (ev.type === 'message_done') done = ev;
        }
      } catch (e) {
        if (signal.aborted || isAbortError(e)) return { status: 'stopped' };
        if (e instanceof ProviderError) {
          if (e.kind === 'context_length' && !contextRetried) {
            contextRetried = true;
            steps--;
            try {
              await this.compactor.summarize(messages, provider, signal, true);
            } catch {
              return { status: 'error', error: e.toInfo() };
            }
            continue;
          }
          if (e.retryable && streamRetries < MAX_STREAM_RETRIES) {
            streamRetries++;
            steps--;
            await sleep(e.retryAfterMs ?? 1000 * 2 ** streamRetries, signal).catch(() => undefined);
            continue;
          }
          return { status: 'error', error: e.toInfo() };
        }
        return { status: 'error', error: { kind: 'unknown', message: errorMessage(e) } };
      }
      streamRetries = 0;
      if (!done) return { status: 'error', error: { kind: 'unknown', message: 'The model returned no response.' } };

      this.addUsage(done.usage);
      messages.push(done.message);
      ui.emit({ type: 'message', message: done.message });
      await this.deps.persist(messages);

      const calls = done.message.blocks.filter((b): b is ToolCallBlock => b.type === 'tool_call');
      if (calls.length === 0) {
        if (done.stopReason === 'max_tokens' && cutoffRetries < 2) {
          cutoffRetries++;
          this.pushUser(messages, [{ type: 'text', text: CUTOFF_REMINDER }], 'reminder');
          await this.deps.persist(messages);
          continue;
        }
        return { status: 'done', stopReason: done.stopReason };
      }
      cutoffRetries = 0;

      const turn = await executor
        .runTurn(calls, signal, { outputLimited: done.stopReason === 'max_tokens' })
        .catch((e: unknown) => {
          if (isAbortError(e) || signal.aborted) return null;
          throw e;
        });
      if (!turn) {
        // The turn aborted before the executor returned. Store a cancellation so the conversation stays valid.
        this.pushUser(messages, calls.map(cancelledResult), 'tool_results');
        await this.deps.persist(messages);
        return { status: 'stopped' };
      }
      const reminders: TextBlock[] = [];
      const loop = this.trackRepeats(calls, turn.results);
      if (loop === 'warn') reminders.push({ type: 'text', text: LOOP_REMINDER });
      const msg = this.pushUser(messages, [...turn.results, ...turn.extra, ...reminders], 'tool_results');
      ui.emit({ type: 'message', message: msg });
      await this.deps.persist(messages);
      if (turn.cancelled || signal.aborted) return { status: 'stopped' };
      if (loop === 'stop') {
        return {
          status: 'error',
          error: { kind: 'unknown', message: 'The agent kept repeating the same action without progress, so it was stopped.' },
        };
      }
    }
  }

  private pushUser(messages: Message[], blocks: Message['blocks'], kind: Message['kind']): Message {
    const msg: Message = { role: 'user', blocks, kind, turnId: this.deps.newId(), createdAt: Date.now() };
    messages.push(msg);
    return msg;
  }

  private addUsage(u: Usage): void {
    this.usage.inputTokens += u.inputTokens;
    this.usage.outputTokens += u.outputTokens;
    this.usage.cachedInputTokens = (this.usage.cachedInputTokens ?? 0) + (u.cachedInputTokens ?? 0);
    this.deps.ui.emit({ type: 'usage', usage: { ...this.usage } });
  }

  /** Same act or navigate call with the same result, turn after turn → warn, then stop (spec 9.4). */
  private trackRepeats(calls: ToolCallBlock[], results: ToolResultBlock[]): 'ok' | 'warn' | 'stop' {
    // observe, tabs and meta are excluded: their text result does not reflect what changed (two screenshots have the same text and different images), so they would trip the detector falsely.
    const acts = calls.filter(
      (c) => isToolName(c.name) && (TOOL_KIND[c.name] === 'act' || TOOL_KIND[c.name] === 'navigate'),
    );
    if (acts.length === 0) return 'ok';
    const sig = acts
      .map((c) => {
        const r = results.find((x) => x.callId === c.id);
        const t = r?.content.find((x): x is TextBlock => x.type === 'text')?.text.slice(0, 200) ?? '';
        return `${c.name}:${stableJson(c.input)}=>${t}`;
      })
      .join('|');
    if (sig === this.repeatSig) this.repeatCount++;
    else {
      this.repeatSig = sig;
      this.repeatCount = 1;
    }
    if (this.repeatCount >= LOOP_STOP_AT) return 'stop';
    if (this.repeatCount === LOOP_WARN_AT) return 'warn';
    return 'ok';
  }
}

/** xhigh is only defined for models that advertise it (spec 8.2). Others get high so the request stays valid. */
function effortFor(effort: ReasoningEffort | undefined, caps: ProviderCapabilities): ReasoningEffort | undefined {
  if (caps.reasoning !== 'effort' || effort === undefined) return undefined;
  if (effort === 'xhigh' && caps.xhighEffort !== true) return 'high';
  return effort;
}

function cancelledResult(c: ToolCallBlock): ToolResultBlock {
  return {
    type: 'tool_result',
    callId: c.id,
    name: c.name,
    isError: true,
    content: [{ type: 'text', text: 'Cancelled: the user stopped the agent.' }],
  };
}

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}
