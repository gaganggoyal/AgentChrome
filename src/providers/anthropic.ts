// Anthropic Messages API adapter (spec 8.2). Verified against @anthropic-ai/sdk 1.17.0 and the
// 2026-10-21 migration guide on 2026-12-07: no sampling parameters, adaptive thinking + effort,
// top-level automatic cache_control, browser-access header.

import type { ProviderClient } from '../core/interfaces';
import type {
  Block,
  Message,
  ModelRequest,
  ModelStreamEvent,
  ProviderCapabilities,
  StopReason,
  ToolResultBlock,
} from '../core/types';
import { ProviderError } from '../shared/errors';
import {
  assistantMessage,
  isReasoningRejection,
  isRecord,
  joinUrl,
  ownReasoning,
  parseArguments,
  type AdapterConfig,
} from './common';
import { postJson, streamError } from './http';
import { parseEventJson, parseSSE } from './sse';

export const ANTHROPIC_VERSION = '2026-10-21';

type AContent = Record<string, unknown>;
interface AMessage {
  role: 'user' | 'assistant';
  content: AContent[];
}

export function toAnthropicMessages(messages: Message[], model: string): AMessage[] {
  const out: AMessage[] = [];
  for (const m of messages) {
    const content: AContent[] = [];
    const results: AContent[] = [];
    for (const b of m.blocks) {
      switch (b.type) {
        case 'text':
          if (b.text) content.push({ type: 'text', text: b.text });
          break;
        case 'image':
          content.push({ type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } });
          break;
        case 'image_pruned':
          content.push({ type: 'text', text: b.note });
          break;
        case 'tool_call':
          content.push({ type: 'tool_use', id: b.id, name: b.name, input: isRecord(b.input) ? b.input : {} });
          break;
        case 'tool_result':
          results.push(toolResult(b));
          break;
        case 'reasoning':
          if (ownReasoning(b, 'anthropic', model) && isRecord(b.raw)) content.push(b.raw);
          break;
      }
    }
    // tool_result blocks must come first in a user message.
    const all = [...results, ...content];
    if (all.length === 0) all.push({ type: 'text', text: '(empty)' });
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) {
      // Consecutive same-role messages are merged; tool results still go first.
      const prevResults = prev.content.filter((c) => c.type === 'tool_result');
      const prevOther = prev.content.filter((c) => c.type !== 'tool_result');
      prev.content = [...prevResults, ...results, ...prevOther, ...content];
    } else {
      out.push({ role: m.role, content: all });
    }
  }
  return out;
}

function toolResult(r: ToolResultBlock): AContent {
  const content: AContent[] = [];
  for (const c of r.content) {
    if (c.type === 'text') {
      if (c.text) content.push({ type: 'text', text: c.text });
    } else if (c.type === 'image') {
      if (!r.isError) content.push({ type: 'image', source: { type: 'base64', media_type: c.mediaType, data: c.data } });
    } else {
      content.push({ type: 'text', text: c.note });
    }
  }
  if (content.length === 0) content.push({ type: 'text', text: '(empty)' });
  return { type: 'tool_result', tool_use_id: r.callId, content, ...(r.isError ? { is_error: true } : {}) };
}

export function buildAnthropicBody(req: ModelRequest, caps: ProviderCapabilities, withReasoning: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    system: req.system,
    messages: toAnthropicMessages(req.messages, req.model),
    stream: true,
    cache_control: { type: 'ephemeral' },
  };
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    body.tool_choice = { type: 'auto', ...(req.parallelToolCalls ? {} : { disable_parallel_tool_use: true }) };
  }
  if (withReasoning && caps.reasoning === 'effort') {
    body.thinking = { type: 'adaptive' };
    if (req.reasoningEffort) body.output_config = { effort: req.reasoningEffort };
  }
  return body;
}

const STOP: Record<string, StopReason> = {
  end_turn: 'end',
  tool_use: 'tool_calls',
  max_tokens: 'max_tokens',
  model_context_window_exceeded: 'max_tokens',
  refusal: 'refusal',
  stop_sequence: 'other',
  pause_turn: 'other',
};

type PartBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool_use'; id: string; name: string; json: string }
  | { kind: 'thinking'; thinking: string; signature: string }
  | { kind: 'redacted'; data: string }
  | { kind: 'other' };

export class AnthropicClient implements ProviderClient {
  readonly kind = 'anthropic' as const;
  readonly model: string;
  readonly caps: ProviderCapabilities;
  private reasoningRejected = false;

  constructor(private readonly cfg: AdapterConfig) {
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
    return postJson(
      joinUrl(this.cfg.baseUrl, '/v1/messages'),
      {
        'x-api-key': this.cfg.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
        accept: 'text/event-stream',
        ...this.cfg.extraHeaders,
      },
      buildAnthropicBody(req, this.caps, withReasoning),
      signal,
      { secrets: [this.cfg.apiKey] },
    );
  }

  private async *parse(res: Response, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (!res.body) throw new ProviderError({ kind: 'server', message: 'The provider returned an empty response.' });
    const parts: PartBlock[] = [];
    let stopReason: StopReason = 'other';
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let finished = false;
    try {
      for await (const ev of parseSSE(res.body)) {
        const data = parseEventJson(ev) as Record<string, unknown> | undefined;
        if (!data) continue;
        switch (data.type) {
          case 'message_start': {
            const usage = (data.message as Record<string, unknown> | undefined)?.usage as Record<string, number> | undefined;
            if (usage) {
              cachedInputTokens = usage.cache_read_input_tokens ?? 0;
              inputTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + cachedInputTokens;
              outputTokens = usage.output_tokens ?? 0;
            }
            break;
          }
          case 'content_block_start': {
            const index = data.index as number;
            const cb = data.content_block as Record<string, unknown>;
            if (cb.type === 'text') {
              parts[index] = { kind: 'text', text: (cb.text as string) ?? '' };
              if (cb.text) yield { type: 'text_delta', text: cb.text as string };
            } else if (cb.type === 'tool_use') {
              parts[index] = { kind: 'tool_use', id: cb.id as string, name: cb.name as string, json: '' };
              yield { type: 'tool_call_started', id: cb.id as string, name: cb.name as string };
            } else if (cb.type === 'thinking') {
              parts[index] = { kind: 'thinking', thinking: (cb.thinking as string) ?? '', signature: (cb.signature as string) ?? '' };
            } else if (cb.type === 'redacted_thinking') {
              parts[index] = { kind: 'redacted', data: cb.data as string };
            } else {
              parts[index] = { kind: 'other' };
            }
            break;
          }
          case 'content_block_delta': {
            const p = parts[data.index as number];
            const d = data.delta as Record<string, unknown>;
            if (!p) break;
            if (d.type === 'text_delta' && p.kind === 'text') {
              p.text += d.text as string;
              yield { type: 'text_delta', text: d.text as string };
            } else if (d.type === 'input_json_delta' && p.kind === 'tool_use') {
              p.json += d.partial_json as string;
            } else if (d.type === 'thinking_delta' && p.kind === 'thinking') {
              p.thinking += d.thinking as string;
              yield { type: 'reasoning_delta', text: d.thinking as string };
            } else if (d.type === 'signature_delta' && p.kind === 'thinking') {
              p.signature += d.signature as string;
            }
            break;
          }
          case 'message_delta': {
            const d = data.delta as Record<string, unknown> | undefined;
            if (d?.stop_reason) stopReason = STOP[d.stop_reason as string] ?? 'other';
            const usage = data.usage as Record<string, number> | undefined;
            if (usage?.output_tokens !== undefined) outputTokens = usage.output_tokens;
            break;
          }
          case 'message_stop':
            finished = true;
            break;
          case 'error': {
            const err = data.error as Record<string, unknown> | undefined;
            throw streamError(err?.type as string, (err?.message as string) ?? 'Stream error', [this.cfg.apiKey]);
          }
        }
      }
    } catch (e) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      if (e instanceof ProviderError) throw e;
      throw new ProviderError({ kind: 'network', message: 'The response stream was interrupted.' });
    }
    if (!finished && signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
    if (!finished) throw new ProviderError({ kind: 'network', message: 'The response stream ended early.' });

    const blocks: Block[] = [];
    for (const p of parts) {
      if (!p) continue;
      if (p.kind === 'text' && p.text) blocks.push({ type: 'text', text: p.text });
      else if (p.kind === 'tool_use') {
        const { input, error } = parseArguments(p.json);
        blocks.push({ type: 'tool_call', id: p.id, name: p.name, input, ...(error ? { parseError: error } : {}) });
      } else if (p.kind === 'thinking') {
        blocks.push({
          type: 'reasoning',
          provider: 'anthropic',
          model: this.model,
          raw: { type: 'thinking', thinking: p.thinking, signature: p.signature },
          summary: p.thinking,
        });
      } else if (p.kind === 'redacted') {
        blocks.push({ type: 'reasoning', provider: 'anthropic', model: this.model, raw: { type: 'redacted_thinking', data: p.data } });
      }
    }
    yield {
      type: 'message_done',
      message: assistantMessage(blocks),
      stopReason,
      usage: { inputTokens, outputTokens, cachedInputTokens },
    };
  }
}
