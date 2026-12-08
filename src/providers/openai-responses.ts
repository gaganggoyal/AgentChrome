// OpenAI Responses API adapter, also used for xAI (spec 8.2). Verified against openai-node 7.71.0
// (2026-12-07): function_call_output may hold input_image parts; stateless use needs store:false +
// include reasoning.encrypted_content, replaying reasoning items from response.output_item.done.

import type { ProviderClient } from '../core/interfaces';
import type {
  Block,
  ImageBlock,
  Message,
  ModelRequest,
  ModelStreamEvent,
  ProviderCapabilities,
  ProviderKind,
  StopReason,
} from '../core/types';
import { ProviderError } from '../shared/errors';
import {
  assistantMessage,
  dataUrl,
  isReasoningRejection,
  isRecord,
  joinUrl,
  ownReasoning,
  parseArguments,
  resultImages,
  resultText,
  type AdapterConfig,
} from './common';
import { postJson, streamError } from './http';
import { parseEventJson, parseSSE } from './sse';

type Item = Record<string, unknown>;

export type ImageDetail = 'original' | 'high';

/**
 * OpenAI gets `detail: "original"` so the model sees the screenshot at exactly the size we sent and
 * its pixel coordinates line up (we already resize to the image budget). xAI gets `high`.
 */
export function defaultImageDetail(kind: ProviderKind): ImageDetail {
  return kind === 'openai' ? 'original' : 'high';
}

export function toResponsesInput(
  messages: Message[],
  kind: ProviderKind,
  model: string,
  caps: ProviderCapabilities,
  detail: ImageDetail = defaultImageDetail(kind),
): Item[] {
  const items: Item[] = [];
  const image = (img: ImageBlock): Item => ({ type: 'input_image', image_url: dataUrl(img), detail });
  for (const m of messages) {
    if (m.role === 'user') {
      const parts: Item[] = [];
      const deferred: Item[] = [];
      for (const b of m.blocks) {
        if (b.type === 'tool_result') {
          const imgs = caps.vision ? resultImages(b) : [];
          if (caps.imagesInToolResults && imgs.length) {
            items.push({
              type: 'function_call_output',
              call_id: b.callId,
              output: [{ type: 'input_text', text: resultText(b, '') || '(see image)' }, ...imgs.map(image)],
            });
          } else {
            items.push({ type: 'function_call_output', call_id: b.callId, output: resultText(b) });
            for (const img of imgs) deferred.push({ type: 'input_text', text: `Image from tool call ${b.callId}:` }, image(img));
          }
        } else if (b.type === 'text') {
          if (b.text) parts.push({ type: 'input_text', text: b.text });
        } else if (b.type === 'image') {
          parts.push(caps.vision ? image(b) : { type: 'input_text', text: '[image omitted: this model cannot see images]' });
        } else if (b.type === 'image_pruned') {
          parts.push({ type: 'input_text', text: b.note });
        }
      }
      const content = [...deferred, ...parts];
      if (content.length) items.push({ role: 'user', content });
    } else {
      for (const b of m.blocks) {
        if (b.type === 'reasoning') {
          if (ownReasoning(b, kind, model) && isRecord(b.raw)) items.push(b.raw);
        } else if (b.type === 'text') {
          if (b.text) items.push({ role: 'assistant', content: b.text });
        } else if (b.type === 'tool_call') {
          items.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) });
        }
      }
    }
  }
  return items;
}

export function buildResponsesBody(
  req: ModelRequest,
  kind: ProviderKind,
  caps: ProviderCapabilities,
  withReasoning: boolean,
  detail: ImageDetail = defaultImageDetail(kind),
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    instructions: req.system,
    input: toResponsesInput(req.messages, kind, req.model, caps, detail),
    max_output_tokens: req.maxOutputTokens,
    store: false,
    stream: true,
  };
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      strict: false,
    }));
    body.tool_choice = 'auto';
    body.parallel_tool_calls = req.parallelToolCalls;
  }
  if (withReasoning && caps.reasoning === 'effort') {
    body.reasoning = { effort: req.reasoningEffort ?? 'medium', summary: 'auto' };
    body.include = ['reasoning.encrypted_content'];
  }
  return body;
}

function isDetailRejection(e: unknown): boolean {
  return e instanceof ProviderError && e.kind === 'invalid_request' && /detail|original/i.test(e.message);
}

export class OpenAIResponsesClient implements ProviderClient {
  readonly kind: ProviderKind;
  readonly model: string;
  readonly caps: ProviderCapabilities;
  private reasoningRejected = false;
  private detail: ImageDetail;

  constructor(private readonly cfg: AdapterConfig) {
    this.kind = cfg.kind;
    this.model = cfg.model;
    this.caps = cfg.caps;
    this.detail = defaultImageDetail(cfg.kind);
  }

  async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    let res: Response | undefined;
    // At most one fallback per rejected feature: reasoning parameters, then image detail.
    for (let attempt = 0; !res; attempt++) {
      try {
        res = await this.post(req, signal, !this.reasoningRejected);
      } catch (e) {
        if (attempt < 2 && !this.reasoningRejected && this.caps.reasoning === 'effort' && isReasoningRejection(e)) {
          this.reasoningRejected = true;
        } else if (attempt < 2 && this.detail === 'original' && isDetailRejection(e)) {
          this.detail = 'high';
        } else throw e;
      }
    }
    yield* this.parse(res, signal);
  }

  private post(req: ModelRequest, signal: AbortSignal, withReasoning: boolean): Promise<Response> {
    return postJson(
      joinUrl(this.cfg.baseUrl, '/responses'),
      { authorization: `Bearer ${this.cfg.apiKey}`, accept: 'text/event-stream', ...this.cfg.extraHeaders },
      buildResponsesBody(req, this.kind, this.caps, withReasoning, this.detail),
      signal,
      { secrets: [this.cfg.apiKey] },
    );
  }

  private async *parse(res: Response, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (!res.body) throw new ProviderError({ kind: 'server', message: 'The provider returned an empty response.' });
    const items = new Map<number, Item>();
    let final: Item | undefined;
    try {
      for await (const ev of parseSSE(res.body)) {
        const data = parseEventJson(ev) as Item | undefined;
        if (!data) continue;
        switch (data.type) {
          case 'response.output_item.added': {
            const item = data.item as Item;
            if (item?.type === 'function_call') {
              yield { type: 'tool_call_started', id: String(item.call_id ?? item.id), name: String(item.name) };
            }
            break;
          }
          case 'response.output_text.delta':
            if (typeof data.delta === 'string') yield { type: 'text_delta', text: data.delta };
            break;
          case 'response.reasoning_summary_text.delta':
            if (typeof data.delta === 'string') yield { type: 'reasoning_delta', text: data.delta };
            break;
          case 'response.output_item.done':
            items.set(data.output_index as number, data.item as Item);
            break;
          case 'response.completed':
          case 'response.incomplete':
            final = data.response as Item;
            break;
          case 'response.failed': {
            const r = data.response as Item | undefined;
            const err = r?.error as Item | undefined;
            throw streamError(err?.code as string, (err?.message as string) ?? 'The response failed.', [this.cfg.apiKey]);
          }
          case 'error':
            throw streamError(
              (data.code as string) ?? (isRecord(data.error) ? (data.error.code as string) : undefined),
              (data.message as string) ?? (isRecord(data.error) ? (data.error.message as string) : 'Stream error'),
              [this.cfg.apiKey],
            );
        }
      }
    } catch (e) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      if (e instanceof ProviderError) throw e;
      throw new ProviderError({ kind: 'network', message: 'The response stream was interrupted.' });
    }
    if (!final) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      throw new ProviderError({ kind: 'network', message: 'The response stream ended early.' });
    }

    const output = Array.isArray(final.output) && final.output.length
      ? (final.output as Item[])
      : [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, it]) => it);
    const blocks: Block[] = [];
    let refused = false;
    for (const item of output) {
      if (item.type === 'reasoning') {
        if (typeof item.encrypted_content !== 'string' || !item.encrypted_content) continue;
        const summary = Array.isArray(item.summary)
          ? (item.summary as Item[]).map((s) => String(s.text ?? '')).join('\n')
          : '';
        blocks.push({
          type: 'reasoning',
          provider: this.kind,
          model: this.model,
          raw: { type: 'reasoning', id: item.id, summary: item.summary ?? [], encrypted_content: item.encrypted_content },
          summary,
        });
      } else if (item.type === 'message') {
        for (const part of (item.content as Item[] | undefined) ?? []) {
          if (part.type === 'output_text' && typeof part.text === 'string' && part.text) {
            blocks.push({ type: 'text', text: part.text });
          } else if (part.type === 'refusal' && typeof part.refusal === 'string') {
            refused = true;
            blocks.push({ type: 'text', text: part.refusal });
          }
        }
      } else if (item.type === 'function_call') {
        const { input, error } = parseArguments(String(item.arguments ?? ''));
        blocks.push({
          type: 'tool_call',
          id: String(item.call_id ?? item.id),
          name: String(item.name),
          input,
          ...(error ? { parseError: error } : {}),
        });
      }
    }
    const usage = (final.usage as Item | undefined) ?? {};
    const details = (usage.input_tokens_details as Item | undefined) ?? {};
    const hasCalls = blocks.some((b) => b.type === 'tool_call');
    const incomplete = (final.incomplete_details as Item | undefined)?.reason;
    const stopReason: StopReason = hasCalls
      ? 'tool_calls'
      : final.status === 'incomplete'
        ? incomplete === 'content_filter'
          ? 'refusal'
          : 'max_tokens'
        : refused
          ? 'refusal'
          : 'end';
    yield {
      type: 'message_done',
      message: assistantMessage(blocks),
      stopReason,
      usage: {
        inputTokens: Number(usage.input_tokens ?? 0),
        outputTokens: Number(usage.output_tokens ?? 0),
        cachedInputTokens: Number(details.cached_tokens ?? 0),
      },
    };
  }
}
