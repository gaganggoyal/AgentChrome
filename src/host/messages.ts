// The side panel ↔ service worker protocol (spec 17.3), over a long-lived runtime port.
// Messages from the UI are validated with Zod before the host acts on them.

import { z } from 'zod';
import type { Message, PermissionMode, Usage } from '../core/types';
import type { PromptResponse, PromptSpec } from '../shared/prompts';
import type { ConversationSummary } from '../storage/conversations';
import type { RunStatus, TimelineItem } from '../storage/db';
import type { ModelRef } from '../storage/settings';

export const PANEL_PORT = 'sidepanel';

/** Sent by the overlay's Stop pill (content script). */
export const OVERLAY_STOP = 'overlay.stop';

const Id = z.string().min(1).max(100);
const ModelRefSchema = z.object({ providerId: Id, model: z.string().min(1).max(200) });

export const PromptResponseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('site'),
    decision: z.enum(['once', 'run', 'always', 'deny']),
    subdomains: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('action'), allowed: z.boolean() }),
  z.object({ kind: z.literal('plan'), approved: z.boolean(), feedback: z.string().max(4000).optional() }),
  z.object({ kind: z.literal('question'), answer: z.string().max(8000) }),
  z.object({ kind: z.literal('continue'), proceed: z.boolean() }),
]);

export const UiToHostSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), conversationId: Id.optional() }),
  z.object({
    type: z.literal('run.start'),
    conversationId: Id.optional(),
    text: z.string().trim().min(1).max(100_000),
    modelRef: ModelRefSchema,
    mode: z.enum(['ask', 'plan', 'auto']),
    /** The panel's window: the agent starts from its active tab. */
    windowId: z.number().int().optional(),
  }),
  z.object({ type: z.literal('run.stop') }),
  /** Continue an interrupted run. */
  z.object({ type: z.literal('run.continue'), conversationId: Id, windowId: z.number().int().optional() }),
  z.object({ type: z.literal('prompt.respond'), promptId: Id, response: PromptResponseSchema }),
  z.object({ type: z.literal('conversation.open'), id: Id }),
  z.object({ type: z.literal('conversation.new') }),
  z.object({ type: z.literal('conversation.list') }),
  z.object({ type: z.literal('conversation.delete'), id: Id }),
]);

export type UiToHost = z.infer<typeof UiToHostSchema>;

/**
 * One-off requests from the Options page, sent with chrome.runtime.sendMessage. Not over the panel
 * port: an open port counts as an open panel, and the worker then holds back notifications.
 */
export const OptionsRequestSchema = z.discriminatedUnion('type', [
  /** "all" also removes API keys, settings and site permissions. */
  z.object({ type: z.literal('data.delete'), scope: z.enum(['conversations', 'all']) }),
]);

export type OptionsRequest = z.infer<typeof OptionsRequestSchema>;
export type OptionsResponse = { ok: true } | { ok: false; error: string };

/** Run status as the UI sees it: a stored status, or waiting for the user. */
export type RunPhase = RunStatus | 'awaiting_user';

export const ACTIVE_PHASES: ReadonlySet<RunPhase> = new Set(['running', 'awaiting_user']);

export interface RunView {
  id: string;
  conversationId: string;
  status: RunPhase;
  modelRef: ModelRef;
  mode: PermissionMode;
  step?: number;
  maxSteps?: number;
  usage?: Usage;
  /** Why the run ended, when it did not finish normally. */
  error?: string;
}

export interface PendingPrompt {
  id: string;
  spec: PromptSpec;
  createdAt: number;
}

export interface ConversationView {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelRef?: ModelRef;
  messages: Message[];
  /** Shown before `messages`: what compaction summarized away (display only). */
  archived?: Message[];
  timeline: TimelineItem[];
}

export type HostToUi =
  | {
      type: 'snapshot';
      /** The conversation this panel shows; null for a new chat. */
      conversation: ConversationView | null;
      /** The latest run of that conversation. */
      run: RunView | null;
      /** The run in progress anywhere (one at a time), if any. */
      activeRun: RunView | null;
      pendingPrompt: PendingPrompt | null;
    }
  | { type: 'message.added'; conversationId: string; message: Message }
  | { type: 'text.delta'; conversationId: string; text: string }
  | { type: 'reasoning.delta'; conversationId: string; text: string }
  /** A new model request began: drop any partly streamed text (e.g. from a retried stream). */
  | { type: 'stream.reset'; conversationId: string }
  | { type: 'tool.started'; conversationId: string; item: TimelineItem }
  | { type: 'tool.finished'; conversationId: string; item: TimelineItem }
  | { type: 'prompt.show'; prompt: PendingPrompt }
  | { type: 'prompt.closed'; promptId: string }
  | { type: 'run.status'; run: RunView }
  | { type: 'conversation.list'; conversations: ConversationSummary[] }
  | { type: 'warning'; conversationId: string; text: string }
  | { type: 'error'; message: string };

// Compile-time check that the schema matches the shared PromptResponse type.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const responseTypesMatch: Same<z.infer<typeof PromptResponseSchema>, PromptResponse> = true;
void responseTypesMatch;
