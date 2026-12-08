// Shared test helpers: SSE bodies, a recording fetch mock, canonical message builders.

import { vi } from 'vitest';
import type {
  Block,
  ImageBlock,
  Message,
  ModelRequest,
  ModelStreamEvent,
  ProviderCapabilities,
} from '../../src/core/types';

/** A byte stream that delivers `text` in pieces of `chunk` bytes (to exercise split boundaries). */
export function streamOf(text: string, chunk = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let pos = 0;
  return new ReadableStream({
    pull(controller) {
      if (pos >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(pos, pos + chunk));
      pos += chunk;
    },
  });
}

export interface SseEvent {
  event?: string;
  data: unknown;
}

export function sseText(events: SseEvent[]): string {
  return events
    .map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`)
    .join('');
}

export function sseResponse(events: SseEvent[], chunk = 11): Response {
  return new Response(streamOf(sseText(events), chunk), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

/** Replace global fetch with a queue of responses; returns the recorded requests. */
export function mockFetch(...responses: Array<Response | (() => Response) | Error>): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const queue = [...responses];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
      });
      const next = queue.shift();
      if (!next) throw new Error('mockFetch: no response queued');
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next() : next;
    }),
  );
  return calls;
}

export const CAPS: ProviderCapabilities = {
  vision: true,
  imagesInToolResults: true,
  parallelToolCalls: false,
  reasoning: 'effort',
  coordinateSpace: 'pixels',
  maxImageLongEdge: 1568,
  maxImagePixels: 1_150_000,
  contextWindow: 200_000,
  maxOutputTokens: 4096,
};

export const IMG: ImageBlock = { type: 'image', mediaType: 'image/jpeg', data: 'QUJD', width: 10, height: 8 };

let n = 0;
export function msg(role: 'user' | 'assistant', ...blocks: Block[]): Message {
  return { role, blocks, turnId: `t${++n}`, createdAt: 0 };
}

export function request(messages: Message[], extra: Partial<ModelRequest> = {}): ModelRequest {
  return {
    model: 'model-a',
    system: 'You are a test.',
    messages,
    tools: [
      {
        name: 'click',
        description: 'Click a point.',
        parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
      },
    ],
    maxOutputTokens: 1000,
    reasoningEffort: 'low',
    parallelToolCalls: false,
    ...extra,
  };
}

export async function collect(gen: AsyncGenerator<ModelStreamEvent>): Promise<ModelStreamEvent[]> {
  const out: ModelStreamEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

export function done(events: ModelStreamEvent[]): Extract<ModelStreamEvent, { type: 'message_done' }> {
  const last = events[events.length - 1];
  if (!last || last.type !== 'message_done') throw new Error('stream did not end with message_done');
  return last;
}

export function signal(): AbortSignal {
  return new AbortController().signal;
}
