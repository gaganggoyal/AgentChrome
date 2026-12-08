// Gemini Interactions API adapter (spec 8.2). Verified against @google/genai 3.7.0 (2026-12-07):
// step-based input, store:false with client-held history (every returned step resent unchanged),
// SSE events keyed by `event_type`, images allowed inside function_result.

import type { ProviderClient } from '../core/interfaces';
import type {
  Block,
  ImageBlock,
  Message,
  ModelRequest,
  ModelStreamEvent,
  ProviderCapabilities,
  StopReason,
} from '../core/types';
import { ProviderError } from '../shared/errors';
import {
  assistantMessage,
  isReasoningRejection,
  isRecord,
  joinUrl,
  newTurnId,
  ownReasoning,
  parseArguments,
  type AdapterConfig,
} from './common';
import { postJson, streamError } from './http';
import { parseEventJson, parseSSE } from './sse';

type Step = Record<string, unknown>;

export interface GeminiConfig extends AdapterConfig {
  apiVersion?: string;
}

function imageContent(img: ImageBlock): Step {
  return { type: 'image', data: img.data, mime_type: img.mediaType };
}

export function toGeminiSteps(messages: Message[], model: string, caps: ProviderCapabilities): Step[] {
  const steps: Step[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const content: Step[] = [];
      for (const b of m.blocks) {
        if (b.type === 'tool_result') {
          const result: Step[] = [];
          for (const c of b.content) {
            if (c.type === 'text') {
              if (c.text) result.push({ type: 'text', text: c.text });
            } else if (c.type === 'image') {
              if (!b.isError && caps.vision) result.push(imageContent(c));
            } else result.push({ type: 'text', text: c.note });
          }
          if (result.length === 0) result.push({ type: 'text', text: '(empty)' });
          steps.push({ type: 'function_result', call_id: b.callId, name: b.name, result, ...(b.isError ? { is_error: true } : {}) });
        } else if (b.type === 'text') {
          if (b.text) content.push({ type: 'text', text: b.text });
        } else if (b.type === 'image') {
          content.push(caps.vision ? imageContent(b) : { type: 'text', text: '[image omitted: this model cannot see images]' });
        } else if (b.type === 'image_pruned') {
          content.push({ type: 'text', text: b.note });
        }
      }
      if (content.length) steps.push({ type: 'user_input', content });
    } else {
      for (const b of m.blocks) {
        if (b.type === 'reasoning') {
          if (ownReasoning(b, 'gemini', model) && isRecord(b.raw)) steps.push(b.raw);
        } else if (b.type === 'text') {
          if (b.text) steps.push({ type: 'model_output', content: [{ type: 'text', text: b.text }] });
        } else if (b.type === 'tool_call') {
          steps.push({ type: 'function_call', id: b.id, name: b.name, arguments: isRecord(b.input) ? b.input : {} });
        }
      }
    }
  }
  return steps;
}

export function buildGeminiBody(req: ModelRequest, caps: ProviderCapabilities, withReasoning: boolean): Record<string, unknown> {
  const generation: Record<string, unknown> = { max_output_tokens: req.maxOutputTokens };
  if (withReasoning && caps.reasoning === 'effort') {
    generation.thinking_level = req.reasoningEffort ?? 'medium';
    generation.thinking_summaries = 'auto';
  }
  const body: Record<string, unknown> = {
    model: req.model,
    input: toGeminiSteps(req.messages, req.model, caps),
    system_instruction: req.system,
    generation_config: generation,
    stream: true,
    store: false,
  };
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
    generation.tool_choice = 'auto';
  }
  return body;
}

export class GeminiInteractionsClient implements ProviderClient {
  readonly kind = 'gemini' as const;
  readonly model: string;
  readonly caps: ProviderCapabilities;
  private reasoningRejected = false;

  constructor(private readonly cfg: GeminiConfig) {
    this.model = cfg.model;
    this.caps = cfg.caps;
  }

  async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    const withReasoning = !this.reasoningRejected;
    let res: Response;
    try {
      res = await this.post(req, signal, withReasoning);
    } catch (e) {
      if (withReasoning && this.caps.reasoning === 'effort' && isReasoningRejection(e)) {
        this.reasoningRejected = true;
        res = await this.post(req, signal, false);
      } else throw e;
    }
    yield* this.parse(res, signal);
  }

  private post(req: ModelRequest, signal: AbortSignal, withReasoning: boolean): Promise<Response> {
    const version = this.cfg.apiVersion ?? 'v1beta';
    return postJson(
      joinUrl(this.cfg.baseUrl, `/${version}/interactions`),
      { 'x-goog-api-key': this.cfg.apiKey, accept: 'text/event-stream', ...this.cfg.extraHeaders },
      buildGeminiBody(req, this.caps, withReasoning),
      signal,
      { secrets: [this.cfg.apiKey] },
    );
  }

  private async *parse(res: Response, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (!res.body) throw new ProviderError({ kind: 'server', message: 'The provider returned an empty response.' });
    const steps = new Map<number, Step>();
    const argBuffers = new Map<number, string>();
    let status = '';
    let usage: Record<string, number> = {};
    let completed = false;
    let completedSteps: Step[] | undefined;
    try {
      for await (const ev of parseSSE(res.body)) {
        const data = parseEventJson(ev) as Step | undefined;
        if (!data) continue;
        const type = (data.event_type ?? ev.event) as string | undefined;
        switch (type) {
          case 'step.start': {
            const index = data.index as number;
            const step = structuredClone(data.step as Step);
            steps.set(index, step);
            if (step.type === 'function_call') {
              yield { type: 'tool_call_started', id: String(step.id ?? ''), name: String(step.name ?? '') };
            } else if (step.type === 'model_output' && Array.isArray(step.content)) {
              for (const c of step.content as Step[]) if (c.type === 'text' && c.text) yield { type: 'text_delta', text: String(c.text) };
            }
            break;
          }
          case 'step.delta': {
            const index = data.index as number;
            const delta = data.delta as Step;
            let step = steps.get(index);
            if (delta.type === 'text') {
              if (!step) {
                step = { type: 'model_output', content: [] };
                steps.set(index, step);
              }
              const content = (step.content as Step[] | undefined) ?? [];
              step.content = content;
              const last = content[content.length - 1];
              if (last && last.type === 'text') last.text = String(last.text ?? '') + String(delta.text ?? '');
              else content.push({ type: 'text', text: String(delta.text ?? '') });
              yield { type: 'text_delta', text: String(delta.text ?? '') };
            } else if (delta.type === 'arguments_delta') {
              argBuffers.set(index, (argBuffers.get(index) ?? '') + String(delta.arguments ?? ''));
            } else if (delta.type === 'thought_signature') {
              if (!step) {
                step = { type: 'thought' };
                steps.set(index, step);
              }
              step.signature = String(step.signature ?? '') + String(delta.signature ?? '');
            } else if (delta.type === 'thought_summary') {
              if (!step) {
                step = { type: 'thought' };
                steps.set(index, step);
              }
              const c = delta.content as Step | undefined;
              if (c && c.type === 'text') {
                const summary = (step.summary as Step[] | undefined) ?? [];
                summary.push({ type: 'text', text: String(c.text ?? '') });
                step.summary = summary;
                yield { type: 'reasoning_delta', text: String(c.text ?? '') };
              }
            }
            break;
          }
          case 'step.stop': {
            const index = data.index as number;
            const buf = argBuffers.get(index);
            const step = steps.get(index);
            if (buf !== undefined && step && step.type === 'function_call') {
              const { input, error } = parseArguments(buf);
              step.arguments = input;
              if (error) step.__parseError = error;
            }
            break;
          }
          case 'interaction.status_update':
            if (typeof data.status === 'string') status = data.status;
            break;
          case 'interaction.completed': {
            const it = data.interaction as Step | undefined;
            if (it) {
              status = String(it.status ?? status);
              usage = (it.usage as Record<string, number> | undefined) ?? usage;
              if (Array.isArray(it.steps) && it.steps.length) completedSteps = it.steps as Step[];
            }
            completed = true;
            break;
          }
          case 'error': {
            const err = data.error as Step | undefined;
            throw streamError(String(err?.code ?? err?.status ?? ''), String(err?.message ?? 'Stream error'), [this.cfg.apiKey]);
          }
        }
      }
    } catch (e) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      if (e instanceof ProviderError) throw e;
      throw new ProviderError({ kind: 'network', message: 'The response stream was interrupted.' });
    }
    if (!completed) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      throw new ProviderError({ kind: 'network', message: 'The response stream ended early.' });
    }
    if (status === 'failed') throw new ProviderError({ kind: 'server', message: 'The model provider reported a failed response.' });

    const assembled = [...steps.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s);
    const output = assembled.length ? assembled : (completedSteps ?? []);
    const blocks: Block[] = [];
    for (const s of output) {
      if (s.type === 'thought') {
        const { __parseError: _ignored, ...raw } = s;
        const summary = Array.isArray(s.summary) ? (s.summary as Step[]).map((c) => String(c.text ?? '')).join('') : undefined;
        blocks.push({ type: 'reasoning', provider: 'gemini', model: this.model, raw, summary });
      } else if (s.type === 'model_output') {
        for (const c of (s.content as Step[] | undefined) ?? []) {
          if (c.type === 'text' && c.text) blocks.push({ type: 'text', text: String(c.text) });
        }
      } else if (s.type === 'function_call') {
        const parseError = typeof s.__parseError === 'string' ? s.__parseError : undefined;
        blocks.push({
          type: 'tool_call',
          id: String(s.id || newTurnId()),
          name: String(s.name ?? ''),
          input: isRecord(s.arguments) ? s.arguments : {},
          ...(parseError ? { parseError } : {}),
        });
      }
    }
    const hasCalls = blocks.some((b) => b.type === 'tool_call');
    const stopReason: StopReason = hasCalls
      ? 'tool_calls'
      : status === 'incomplete' || status === 'budget_exceeded'
        ? 'max_tokens'
        : 'end';
    yield {
      type: 'message_done',
      message: assistantMessage(blocks),
      stopReason,
      usage: {
        inputTokens: Number(usage.total_input_tokens ?? 0),
        outputTokens: Number(usage.total_output_tokens ?? 0) + Number(usage.total_thought_tokens ?? 0),
        cachedInputTokens: Number(usage.total_cached_tokens ?? 0),
      },
    };
  }
}
