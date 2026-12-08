// Side panel state (zustand) and the port to the service worker. The worker may stop while the
// panel is idle, which closes the port: the panel reconnects when it next needs the worker, or
// right away when a run was in progress.

import { create } from 'zustand';
import type { Message } from '../../core/types';
import {
  PANEL_PORT,
  type ConversationView,
  type HostToUi,
  type PendingPrompt,
  type RunView,
  type UiToHost,
} from '../../host/messages';
import type { ConversationSummary } from '../../storage/conversations';
import type { TimelineItem } from '../../storage/db';
import type { Settings } from '../../storage/settings';

export type Connection = 'connecting' | 'connected' | 'disconnected';

export interface PanelState {
  connection: Connection;
  windowId?: number;
  conversation: ConversationView | null;
  /** Latest run of the shown conversation. */
  run: RunView | null;
  /** The run in progress anywhere. */
  activeRun: RunView | null;
  prompt: PendingPrompt | null;
  streaming: string;
  reasoning: string;
  warnings: string[];
  error: string | null;
  history: ConversationSummary[] | null;
  historyOpen: boolean;
  settings: Settings | null;
  /** Provider ids with a stored API key. */
  keyed: ReadonlySet<string>;
  viewer: { src: string } | null;
}

export const usePanel = create<PanelState>(() => ({
  connection: 'connecting',
  conversation: null,
  run: null,
  activeRun: null,
  prompt: null,
  streaming: '',
  reasoning: '',
  warnings: [],
  error: null,
  history: null,
  historyOpen: false,
  settings: null,
  keyed: new Set(),
  viewer: null,
}));

const VIEWING_KEY = 'browserAgent.viewing';
let port: chrome.runtime.Port | null = null;

function connect(): chrome.runtime.Port {
  const p = chrome.runtime.connect({ name: PANEL_PORT });
  port = p;
  usePanel.setState({ connection: 'connecting' });
  p.onMessage.addListener((m: HostToUi) => onHostMessage(m));
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== p) return;
    port = null;
    usePanel.setState({ connection: 'disconnected' });
    // A run was going: the worker may have restarted. Reconnect to learn what happened.
    if (usePanel.getState().activeRun) setTimeout(() => ensurePort(), 300);
  });
  const viewing = usePanel.getState().conversation?.id ?? sessionStorage.getItem(VIEWING_KEY) ?? undefined;
  p.postMessage({ type: 'hello', ...(viewing ? { conversationId: viewing } : {}) } satisfies UiToHost);
  return p;
}

export function ensurePort(): chrome.runtime.Port {
  return port ?? connect();
}

export function send(msg: UiToHost): void {
  try {
    ensurePort().postMessage(msg);
  } catch {
    port = null;
    ensurePort().postMessage(msg);
  }
}

function remember(id: string | undefined): void {
  if (id) sessionStorage.setItem(VIEWING_KEY, id);
  else sessionStorage.removeItem(VIEWING_KEY);
}

const isActive = (r: RunView | null | undefined): boolean => r?.status === 'running' || r?.status === 'awaiting_user';

function upsertItem(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.callId === item.callId) {
      const next = items.slice();
      next[i] = item;
      return next;
    }
  }
  return [...items, item];
}

export function onHostMessage(m: HostToUi): void {
  const s = usePanel.getState();
  const viewing = (id: string): boolean => s.conversation?.id === id;
  switch (m.type) {
    case 'snapshot':
      usePanel.setState({
        connection: 'connected',
        conversation: m.conversation,
        run: m.run,
        activeRun: m.activeRun,
        prompt: m.pendingPrompt,
        streaming: '',
        reasoning: '',
        warnings: m.conversation?.id === s.conversation?.id ? s.warnings : [],
        historyOpen: false,
      });
      remember(m.conversation?.id);
      return;
    case 'message.added': {
      if (!s.conversation || !viewing(m.conversationId)) return;
      const messages: Message[] = [...s.conversation.messages, m.message];
      usePanel.setState({
        conversation: { ...s.conversation, messages },
        ...(m.message.role === 'assistant' ? { streaming: '', reasoning: '' } : {}),
      });
      return;
    }
    case 'text.delta':
      if (viewing(m.conversationId)) usePanel.setState({ streaming: s.streaming + m.text });
      return;
    case 'reasoning.delta':
      if (viewing(m.conversationId)) usePanel.setState({ reasoning: s.reasoning + m.text });
      return;
    case 'stream.reset':
      if (viewing(m.conversationId)) usePanel.setState({ streaming: '', reasoning: '' });
      return;
    case 'tool.started':
    case 'tool.finished':
      if (!s.conversation || !viewing(m.conversationId)) return;
      usePanel.setState({ conversation: { ...s.conversation, timeline: upsertItem(s.conversation.timeline, m.item) } });
      return;
    case 'prompt.show':
      usePanel.setState({ prompt: m.prompt });
      return;
    case 'prompt.closed':
      if (s.prompt?.id === m.promptId) usePanel.setState({ prompt: null });
      return;
    case 'run.status': {
      const r = m.run;
      usePanel.setState({
        activeRun: isActive(r) ? r : s.activeRun?.id === r.id ? null : s.activeRun,
        run: viewing(r.conversationId) ? r : s.run,
        ...(!isActive(r) && viewing(r.conversationId) ? { streaming: '', reasoning: '' } : {}),
      });
      return;
    }
    case 'conversation.list':
      usePanel.setState({ history: m.conversations });
      return;
    case 'warning':
      if (viewing(m.conversationId) && !s.warnings.includes(m.text)) usePanel.setState({ warnings: [...s.warnings, m.text] });
      return;
    case 'error':
      usePanel.setState({ error: m.message });
      return;
  }
}

// ------------------------------------------------------------------------------------------------
// Actions

export const actions = {
  newChat(): void {
    usePanel.setState({ warnings: [], error: null });
    send({ type: 'conversation.new' });
  },
  open(id: string): void {
    usePanel.setState({ warnings: [], error: null });
    send({ type: 'conversation.open', id });
  },
  openHistory(): void {
    usePanel.setState({ historyOpen: true });
    send({ type: 'conversation.list' });
  },
  closeHistory(): void {
    usePanel.setState({ historyOpen: false });
  },
  remove(id: string): void {
    send({ type: 'conversation.delete', id });
  },
  stop(): void {
    send({ type: 'run.stop' });
  },
  dismissError(): void {
    usePanel.setState({ error: null });
  },
  showImage(src: string | null): void {
    usePanel.setState({ viewer: src ? { src } : null });
  },
};
