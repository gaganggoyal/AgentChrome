// Shows the agent's questions to the user one at a time and routes the answers back (spec 17.1
// cards). No chrome.* here: the orchestrator supplies the show/close hooks.

import { CancelledError } from '../shared/errors';
import type { PromptResponse, PromptSpec, Prompter, ResponseFor } from '../shared/prompts';
import type { PendingPrompt } from './messages';

export interface PromptBrokerHooks {
  onShow(p: PendingPrompt): void;
  onClose(id: string): void;
  newId(): string;
  now?(): number;
}

interface Entry {
  prompt: PendingPrompt;
  resolve(r: PromptResponse): void;
  reject(e: Error): void;
  cleanup(): void;
}

export class PromptBroker implements Prompter {
  /** queue[0] is the prompt on screen; the rest wait their turn. */
  private readonly queue: Entry[] = [];

  constructor(private readonly hooks: PromptBrokerHooks) {}

  current(): PendingPrompt | null {
    return this.queue[0]?.prompt ?? null;
  }

  ask<S extends PromptSpec>(spec: S, signal: AbortSignal): Promise<ResponseFor<S['kind']>> {
    return new Promise<ResponseFor<S['kind']>>((resolve, reject) => {
      if (signal.aborted) {
        reject(new CancelledError());
        return;
      }
      const prompt: PendingPrompt = { id: this.hooks.newId(), spec, createdAt: (this.hooks.now ?? Date.now)() };
      const onAbort = (): void => this.finish(entry, null);
      const entry: Entry = {
        prompt,
        resolve: (r) => resolve(r as ResponseFor<S['kind']>),
        reject,
        cleanup: () => signal.removeEventListener('abort', onAbort),
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(entry);
      if (this.queue.length === 1) this.hooks.onShow(prompt);
    });
  }

  /** Answer the prompt on screen. False if it is not open or the answer does not fit it. */
  respond(id: string, response: PromptResponse): boolean {
    const entry = this.queue[0];
    if (!entry || entry.prompt.id !== id) return false;
    const r = normalizeResponse(entry.prompt.spec, response);
    if (!r) return false;
    this.finish(entry, r);
    return true;
  }

  /** Close every prompt; their callers get CancelledError. */
  cancelAll(): void {
    for (const e of [...this.queue]) this.finish(e, null);
  }

  private finish(entry: Entry, response: PromptResponse | null): void {
    const i = this.queue.indexOf(entry);
    if (i < 0) return;
    this.queue.splice(i, 1);
    entry.cleanup();
    if (i === 0) this.hooks.onClose(entry.prompt.id);
    if (response) entry.resolve(response);
    else entry.reject(new CancelledError());
    const next = this.queue[0];
    if (i === 0 && next) this.hooks.onShow(next.prompt);
  }
}

/**
 * The answer must be for this kind of prompt. A lasting grant on a card that did not offer one
 * (sensitive sites) becomes "allow once": the user did allow, but only this time.
 */
export function normalizeResponse(spec: PromptSpec, r: PromptResponse): PromptResponse | null {
  if (r.kind !== spec.kind) return null;
  if (r.kind === 'site' && spec.kind === 'site' && !spec.allowLasting && r.decision !== 'deny' && r.decision !== 'once') {
    return { kind: 'site', decision: 'once' };
  }
  if (r.kind === 'question') return { kind: 'question', answer: r.answer.slice(0, 8000) };
  if (r.kind === 'plan' && r.feedback !== undefined) {
    const feedback = r.feedback.trim().slice(0, 4000);
    return feedback ? { kind: 'plan', approved: r.approved, feedback } : { kind: 'plan', approved: r.approved };
  }
  return r;
}
