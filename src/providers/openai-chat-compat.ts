// OpenAI-compatible Chat Completions adapter: OpenRouter, Ollama, LM Studio, vLLM, Groq and others
// (spec 8.2). Tool messages carry text only; images follow in one user message. OpenRouter's
// reasoning_details are sent back unchanged (verified on openrouter.ai/docs 2026-12-07).

import type { ProviderClient } from '../core/interfaces';
import type { Block, Message, ModelRequest, ModelStreamEvent, ProviderCapabilities, StopReason } from '../core/types';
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

type Obj = Record<string, unknown>;

export function toChatMessages(system: string, messages: Message[], model: string, caps: ProviderCapabilities): Obj[] {
  const out: Obj[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') {
      const parts: Obj[] = [];
      const deferred: Obj[] = [];
      for (const b of m.blocks) {
        if (b.type === 'tool_result') {
          out.push({ role: 'tool', tool_call_id: b.callId, content: resultText(b) });
          if (caps.vision) {
            for (const img of resultImages(b)) {
              deferred.push({ type: 'text', text: `Image from tool call ${b.callId}:` }, { type: 'image_url', image_url: { url: dataUrl(img) } });
            }
          }
        } else if (b.type === 'text') {
          if (b.text) parts.push({ type: 'text', text: b.text });
        } else if (b.type === 'image') {
          parts.push(
            caps.vision
              ? { type: 'image_url', image_url: { url: dataUrl(b) } }
              : { type: 'text', text: '[image omitted: this model cannot see images]' },
          );
        } else if (b.type === 'image_pruned') {
          parts.push({ type: 'text', text: b.note });
        }
      }
      const content = [...deferred, ...parts];
      if (content.length) {
        const onlyText = content.every((c) => c.type === 'text');
        out.push({ role: 'user', content: onlyText ? content.map((c) => String(c.text)).join('\n\n') : content });
      }
    } else {
      const text = m.blocks
        .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const calls = m.blocks.filter((b): b is Extract<Block, { type: 'tool_call' }> => b.type === 'tool_call');
      const reasoning = m.blocks.find(
        (b): b is Extract<Block, { type: 'reasoning' }> => b.type === 'reasoning' && ownReasoning(b, 'openai-compat', model),
      );
      const msg: Obj = { role: 'assistant', content: text || null };
      if (calls.length) {
        msg.tool_calls = calls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        }));
      }
      if (reasoning && Array.isArray(reasoning.raw)) msg.reasoning_details = reasoning.raw;
      if (msg.content === null && !msg.tool_calls) msg.content = '';
      out.push(msg);
    }
  }
  return out;
}

export function buildChatBody(req: ModelRequest, caps: ProviderCapabilities, withReasoning: boolean): Obj {
  const body: Obj = {
    model: req.model,
    messages: toChatMessages(req.system, req.messages, req.model, caps),
    max_tokens: req.maxOutputTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = 'auto';
    if (!req.parallelToolCalls) body.parallel_tool_calls = false;
  }
  if (withReasoning && caps.reasoning === 'effort' && req.reasoningEffort) {
    body.reasoning = { effort: req.reasoningEffort };
  }
  return body;
}

interface CallAcc {
  id: string;
  name: string;
  args: string;
}

const FINISH: Record<string, StopReason> = {
  stop: 'end',
  tool_calls: 'tool_calls',
  function_call: 'tool_calls',
  length: 'max_tokens',
  content_filter: 'refusal',
};

export class OpenAIChatCompatClient implements ProviderClient {
  readonly kind = 'openai-compat' as const;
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
    const headers: Record<string, string> = { accept: 'text/event-stream', ...this.cfg.extraHeaders };
    if (this.cfg.apiKey) headers.authorization = `Bearer ${this.cfg.apiKey}`;
    return postJson(joinUrl(this.cfg.baseUrl, '/chat/completions'), headers, buildChatBody(req, this.caps, withReasoning), signal, {
      secrets: [this.cfg.apiKey],
    });
  }

  private async *parse(res: Response, signal: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (!res.body) throw new ProviderError({ kind: 'server', message: 'The provider returned an empty response.' });
    let text = '';
    const calls = new Map<number, CallAcc>();
    const details: Obj[] = [];
    let finish: string | undefined;
    let usage: Obj = {};
    let sawData = false;
    try {
      for await (const ev of parseSSE(res.body)) {
        if (ev.data.trim() === '[DONE]') break;
        const data = parseEventJson(ev) as Obj | undefined;
        if (!data) continue;
        sawData = true;
        if (isRecord(data.error)) {
          throw streamError(String(data.error.code ?? data.error.type ?? ''), String(data.error.message ?? 'Stream error'), [this.cfg.apiKey]);
        }
        if (isRecord(data.usage)) usage = data.usage;
        const choice = Array.isArray(data.choices) ? (data.choices[0] as Obj | undefined) : undefined;
        if (!choice) continue;
        if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
        const delta = (choice.delta as Obj | undefined) ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          yield { type: 'text_delta', text: delta.content };
        }
        const r = typeof delta.reasoning === 'string' ? delta.reasoning : typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
        if (r) yield { type: 'reasoning_delta', text: r };
        if (Array.isArray(delta.reasoning_details)) mergeDetails(details, delta.reasoning_details as Obj[]);
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls as Obj[]) {
            const index = typeof tc.index === 'number' ? tc.index : calls.size;
            const fn = (tc.function as Obj | undefined) ?? {};
            let acc = calls.get(index);
            if (!acc) {
              acc = { id: String(tc.id ?? ''), name: String(fn.name ?? ''), args: '' };
              calls.set(index, acc);
              if (acc.name) yield { type: 'tool_call_started', id: acc.id, name: acc.name };
            } else {
              if (tc.id && !acc.id) acc.id = String(tc.id);
              if (fn.name && !acc.name) acc.name = String(fn.name);
            }
            if (typeof fn.arguments === 'string') acc.args += fn.arguments;
          }
        }
      }
    } catch (e) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      if (e instanceof ProviderError) throw e;
      throw new ProviderError({ kind: 'network', message: 'The response stream was interrupted.' });
    }
    if (!sawData) {
      if (signal.aborted) throw new ProviderError({ kind: 'aborted', message: 'Aborted.' });
      throw new ProviderError({ kind: 'server', message: 'The provider returned no data.' });
    }

    const blocks: Block[] = [];
    if (details.length) blocks.push({ type: 'reasoning', provider: 'openai-compat', model: this.model, raw: details });
    if (text) blocks.push({ type: 'text', text });
    let n = 0;
    for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      const { input, error } = parseArguments(c.args);
      blocks.push({
        type: 'tool_call',
        id: c.id || `call_${Date.now()}_${n++}`,
        name: c.name,
        input,
        ...(error ? { parseError: error } : {}),
      });
    }
    const hasCalls = blocks.some((b) => b.type === 'tool_call');
    const stopReason: StopReason = hasCalls ? 'tool_calls' : (FINISH[finish ?? 'stop'] ?? 'other');
    const promptDetails = (usage.prompt_tokens_details as Obj | undefined) ?? {};
    yield {
      type: 'message_done',
      message: assistantMessage(blocks),
      stopReason,
      usage: {
        inputTokens: Number(usage.prompt_tokens ?? 0),
        outputTokens: Number(usage.completion_tokens ?? 0),
        cachedInputTokens: Number(promptDetails.cached_tokens ?? 0),
      },
    };
  }
}

/** Accumulate streamed reasoning_details: same `index` merges, string fields concatenate. */
function mergeDetails(acc: Obj[], incoming: Obj[]): void {
  for (const d of incoming) {
    const idx = typeof d.index === 'number' ? d.index : undefined;
    const existing = idx !== undefined ? acc.find((a) => a.index === idx && a.type === d.type) : undefined;
    if (!existing) {
      acc.push({ ...d });
      continue;
    }
    for (const [k, v] of Object.entries(d)) {
      if ((k === 'text' || k === 'summary' || k === 'data') && typeof v === 'string') {
        existing[k] = String(existing[k] ?? '') + v;
      } else if (v !== null && v !== undefined) {
        existing[k] = v;
      }
    }
  }
}
