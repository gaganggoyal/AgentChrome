// Helpers shared by the adapters.

import type {
  ImageBlock,
  Message,
  ProviderCapabilities,
  ProviderKind,
  ReasoningBlock,
  ToolResultBlock,
} from '../core/types';
import { ProviderError } from '../shared/errors';

export interface AdapterConfig {
  kind: ProviderKind;
  model: string;
  apiKey: string;
  baseUrl: string;
  caps: ProviderCapabilities;
  extraHeaders?: Record<string, string>;
}

export function dataUrl(img: ImageBlock): string {
  return `data:${img.mediaType};base64,${img.data}`;
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** Reasoning is replayed only to the exact provider kind and model that produced it (spec 8.1). */
export function ownReasoning(b: ReasoningBlock, kind: ProviderKind, model: string): boolean {
  return b.provider === kind && b.model === model;
}

/** All text of a tool result (images become a note), never empty. */
export function resultText(r: ToolResultBlock, imageNote = '[image attached below]'): string {
  const parts = r.content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? imageNote : c.note));
  const t = parts.join('\n').trim();
  return t || '(empty)';
}

export function resultImages(r: ToolResultBlock): ImageBlock[] {
  return r.isError ? [] : r.content.filter((c): c is ImageBlock => c.type === 'image');
}

export function parseArguments(raw: string): { input: unknown; error?: string } {
  const s = raw.trim();
  if (!s) return { input: {} };
  try {
    return { input: JSON.parse(s) };
  } catch (e) {
    return { input: {}, error: e instanceof Error ? e.message : 'invalid JSON' };
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function newTurnId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** A provider rejected our reasoning/thinking parameters: worth one retry without them. */
export function isReasoningRejection(e: unknown): boolean {
  return (
    e instanceof ProviderError &&
    e.kind === 'invalid_request' &&
    /thinking|reasoning|effort|thinking_level|output_config/i.test(e.message)
  );
}

export function assistantMessage(blocks: Message['blocks']): Message {
  return { role: 'assistant', blocks, turnId: newTurnId(), createdAt: Date.now(), kind: 'answer' };
}
