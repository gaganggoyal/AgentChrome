// The host side of a run (spec 9, 16, 17): builds the provider, browser driver, permissions and
// agent loop for each task, talks to the side panels over ports, and keeps run state in storage.
// One run at a time (spec 16.6).

import { AgentLoop, type RunOutcome } from '../core/agent-loop';
import { RESUME_REMINDER, closeDanglingToolCalls } from '../core/conversation';
import type { AgentEvent, ProviderClient, UiBridge } from '../core/interfaces';
import { buildSystemPrompt, type PromptContext } from '../core/system-prompt';
import { ToolExecutor } from '../core/tool-executor';
import type { Message, PermissionMode, ProviderErrorInfo, ProviderErrorKind, TextBlock, Usage } from '../core/types';
import type { CdpSessions } from '../browser/cdp';
import { ChromeBrowserDriver } from '../browser/chrome-driver';
import type { BrowserEvents } from '../browser/events';
import { OverlayControl } from '../browser/overlay-control';
import { PageBridge } from '../browser/page-bridge';
import { PRESETS, createProvider } from '../providers';
import { PermissionManager } from '../safety/permission-manager';
import { errorMessage } from '../shared/errors';
import { promptTitle } from '../shared/prompts';
import { oneLine } from '../shared/text';
import { hostOf } from '../shared/urls';
import {
  deleteAllConversations,
  deleteConversation,
  deleteRun,
  getConversation,
  getRuns,
  listConversations,
  pruneConversations,
  putConversation,
  putRun,
  titleFrom,
} from '../storage/conversations';
import type { ConversationRecord, RunRecord, TimelineItem } from '../storage/db';
import { addGrant, loadGrants } from '../storage/grants';
import { deleteAllSecrets, getApiKey } from '../storage/secrets';
import { loadSettings, type ModelRef, type Settings } from '../storage/settings';
import {
  PANEL_PORT,
  UiToHostSchema,
  type ConversationView,
  type HostToUi,
  type PendingPrompt,
  type RunPhase,
  type RunView,
  type UiToHost,
} from './messages';
import { PromptBroker } from './prompt-broker';

export const AGENT_NAME = 'BrowserAgent';
const HEARTBEAT_MS = 20_000;
/** A question nobody answers for this long stops the run: no debugger left attached for hours. */
const PROMPT_TIMEOUT_MS = 30 * 60_000;

type Port = chrome.runtime.Port;

interface PortState {
  /** The conversation the panel shows; null for a new chat. */
  viewing: string | null;
  /** Messages from one panel are handled in order (a hello's snapshot must not land after a run.start's). */
  queue: Promise<void>;
}

interface ActiveRun {
  record: RunRecord;
  conversation: ConversationRecord;
  phase: RunPhase;
  step?: number;
  maxSteps?: number;
  usage?: Usage;
  abort: AbortController;
  driver: ChromeBrowserDriver;
  windowId?: number;
  released?: Promise<void>;
  /** The messages panels have been sent, by identity, to send only what is new. */
  sent: Message[];
  writes: Promise<void>;
  storageWarned?: boolean;
  heartbeat: ReturnType<typeof setInterval>;
  /** Why the run was stopped, when not by the Stop button. */
  stopNote?: string;
  redact(text: string): string;
}

interface LaunchOptions {
  port: Port;
  conversationId?: string;
  /** The user's task; absent when continuing an interrupted run. */
  text?: string;
  modelRef: ModelRef;
  mode: PermissionMode;
  windowId?: number;
  resume?: RunRecord;
}

export const newId = (): string => crypto.randomUUID();

export class Orchestrator {
  private readonly ports = new Map<Port, PortState>();
  private readonly prompts: PromptBroker;
  private active: ActiveRun | null = null;
  private starting = false;
  /** Options → Data is deleting: no run may start. */
  private deleting = false;
  private promptTimer: ReturnType<typeof setTimeout> | undefined;
  private lastWindowId: number | undefined;
  /** Start-up recovery; runs and snapshots wait for it. */
  private readonly ready: Promise<void>;

  constructor(
    private readonly cdp: CdpSessions,
    private readonly events: BrowserEvents,
  ) {
    this.prompts = new PromptBroker({
      newId,
      onShow: (p) => this.onPromptShown(p),
      onClose: (id) => this.onPromptClosed(id),
    });
    this.ready = recoverInterrupted();
  }

  // ----------------------------------------------------------------------------------------------
  // Ports

  connect(port: Port): void {
    if (port.name !== PANEL_PORT || !isOwnPage(port.sender)) {
      port.disconnect();
      return;
    }
    const state: PortState = { viewing: null, queue: Promise.resolve() };
    this.ports.set(port, state);
    port.onMessage.addListener((raw: unknown) => {
      state.queue = state.queue.then(() => this.handle(port, raw));
    });
    port.onDisconnect.addListener(() => {
      this.ports.delete(port);
    });
  }

  private async handle(port: Port, raw: unknown): Promise<void> {
    const parsed = UiToHostSchema.safeParse(raw);
    if (!parsed.success) {
      this.send(port, { type: 'error', message: 'The side panel sent a message the extension did not understand. Reload the panel.' });
      return;
    }
    try {
      await this.dispatch(port, parsed.data);
    } catch (e) {
      this.send(port, { type: 'error', message: errorMessage(e) });
    }
  }

  private async dispatch(port: Port, msg: UiToHost): Promise<void> {
    switch (msg.type) {
      case 'hello': {
        await this.ready;
        const id = this.active?.conversation.id ?? msg.conversationId ?? (await latestInterrupted())?.conversationId ?? null;
        await this.sendSnapshot(port, id);
        return;
      }
      case 'run.start':
        await this.launch({
          port,
          conversationId: msg.conversationId,
          text: msg.text,
          modelRef: msg.modelRef,
          mode: msg.mode,
          windowId: msg.windowId,
        });
        return;
      case 'run.continue': {
        await this.ready;
        const prev = (await runsOf(msg.conversationId)).find((r) => r.status === 'interrupted');
        if (!prev) throw new Error('There is no interrupted task to continue in this conversation.');
        await this.launch({
          port,
          conversationId: msg.conversationId,
          modelRef: prev.modelRef,
          mode: prev.mode,
          windowId: msg.windowId,
          resume: prev,
        });
        return;
      }
      case 'run.stop':
        this.stop();
        return;
      case 'prompt.respond':
        if (!this.prompts.respond(msg.promptId, msg.response)) {
          this.send(port, { type: 'error', message: 'That question is no longer open.' });
        }
        return;
      case 'conversation.open':
        await this.sendSnapshot(port, msg.id);
        return;
      case 'conversation.new':
        await this.sendSnapshot(port, null);
        return;
      case 'conversation.list':
        this.send(port, { type: 'conversation.list', conversations: await listConversations() });
        return;
      case 'conversation.delete': {
        if (this.active?.conversation.id === msg.id || (this.starting && msg.id)) {
          throw new Error('Stop the task before deleting its conversation.');
        }
        await deleteConversation(msg.id);
        const conversations = await listConversations();
        for (const [p, s] of this.ports) {
          if (s.viewing === msg.id) await this.sendSnapshot(p, null);
          this.send(p, { type: 'conversation.list', conversations });
        }
        return;
      }
    }
  }

  private send(port: Port, msg: HostToUi): void {
    try {
      port.postMessage(msg);
    } catch {
      this.ports.delete(port);
    }
  }

  private broadcast(msg: HostToUi): void {
    for (const port of [...this.ports.keys()]) this.send(port, msg);
  }

  /** Messages about one conversation go only to the panels showing it. */
  private toViewers(conversationId: string, msg: HostToUi): void {
    for (const [port, s] of [...this.ports]) if (s.viewing === conversationId) this.send(port, msg);
  }

  private async sendSnapshot(port: Port, conversationId: string | null): Promise<void> {
    const state = this.ports.get(port);
    if (!state) return;
    const a = this.active;
    let conversation: ConversationView | null = null;
    let run: RunView | null = null;
    if (conversationId && a?.conversation.id === conversationId) {
      conversation = a.conversation;
      run = this.view(a);
    } else if (conversationId) {
      const c = await getConversation(conversationId);
      if (c) {
        conversation = c;
        const latest = (await runsOf(c.id))[0];
        run = latest ? recordView(latest) : null;
      }
    }
    state.viewing = conversation?.id ?? null;
    this.send(port, {
      type: 'snapshot',
      conversation,
      run,
      activeRun: this.active ? this.view(this.active) : null,
      pendingPrompt: this.prompts.current(),
    });
  }

  // ----------------------------------------------------------------------------------------------
  // Options → Data

  /**
   * Deletes every conversation and run; "all" also deletes API keys, settings and site grants.
   * Refused while a task runs, because the task saves its conversation after every step and would
   * bring it back. Open panels move to a new chat.
   */
  async deleteData(scope: 'conversations' | 'all'): Promise<void> {
    await this.ready;
    if (this.deleting) throw new Error('Your data is already being deleted.');
    if (this.active || this.starting) throw new Error('A task is running. Stop it, then try again.');
    this.deleting = true;
    try {
      await deleteAllConversations();
      if (scope === 'all') {
        await deleteAllSecrets();
        // Settings, grants and the keys-changed marker; open pages see the change and reload.
        await chrome.storage.local.clear();
      }
    } finally {
      this.deleting = false;
    }
    for (const port of [...this.ports.keys()]) {
      await this.sendSnapshot(port, null);
      this.send(port, { type: 'conversation.list', conversations: [] });
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Runs

  private async launch(o: LaunchOptions): Promise<void> {
    await this.ready;
    if (this.deleting) throw new Error('Your data is being deleted. Try again in a moment.');
    if (this.active || this.starting) throw new Error('A task is already running. Stop it or wait for it to finish.');
    this.starting = true;
    let driver: ChromeBrowserDriver | undefined;
    try {
      const settings = await loadSettings();
      const { provider, apiKey } = await makeProvider(settings, o.modelRef);
      const now = Date.now();

      const existing = o.conversationId ? await getConversation(o.conversationId) : undefined;
      if (o.conversationId && !existing) throw new Error('That conversation no longer exists.');
      const conversation: ConversationRecord = existing ?? {
        id: newId(),
        title: titleFrom(o.text ?? ''),
        createdAt: now,
        updatedAt: now,
        messages: [],
        timeline: [],
      };
      conversation.modelRef = o.modelRef;
      closeDanglingToolCalls(conversation.messages, newId, now);

      const previousRuns = await runsOf(conversation.id);
      const startTab = await activeTab(o.windowId);
      const platform = await chrome.runtime.getPlatformInfo();
      const optional = new Set(settings.advanced.enabledOptional);

      // eslint-disable-next-line prefer-const -- assigned once below; the closures need it declared first
      let a: ActiveRun | undefined;
      driver = new ChromeBrowserDriver(this.cdp, this.events, {
        platform: platform.os === 'mac' ? 'mac' : 'other',
        consoleLog: optional.has('read_console'),
        networkLog: optional.has('read_network'),
        showOverlay: settings.advanced.showOverlay,
        overlayLabel: `${AGENT_NAME} is working`,
        onUserCancel: () => this.stop('Stopped: the debugging session was cancelled in Chrome’s infobar.'),
        onTabsChanged: () => {
          if (a && this.active === a) void this.persist(a);
        },
      });
      // A follow-up keeps the tabs of the conversation's last run; the tab the user is looking at
      // joins them and becomes current. Continuing an interrupted run restores its tabs only.
      const prevTabs = o.resume?.tabs ?? previousRuns[0]?.tabs;
      if (prevTabs) await driver.restore(prevTabs);
      if (!o.resume || driver.tabs.activeTabId() === undefined) await driver.start(startTab?.id);

      const permissions = new PermissionManager({
        settings: {
          mode: o.mode,
          blocked: { extra: settings.sites.blockedExtra, removed: settings.sites.blockedRemoved },
          forcePrompt: { extra: settings.sites.forcePromptExtra, removed: settings.sites.forcePromptRemoved },
          confirmConsequentialInAuto: settings.advanced.confirmConsequentialInAuto,
        },
        grants: await loadGrants(),
        saveGrant: addGrant,
        prompter: this.prompts,
        // The implicit read grant (DECISIONS) is for the tab the user started a task from.
        startHost: !o.resume && startTab?.url ? hostOf(startTab.url) : undefined,
      });

      const ui: UiBridge = {
        emit: (e) => {
          if (a) this.onAgentEvent(a, e);
        },
        askUser: async (q, signal) => {
          const r = await this.prompts.ask(
            { kind: 'question', question: q.question, ...(q.options?.length ? { options: q.options } : {}) },
            signal,
          );
          return r.answer;
        },
        approvePlan: async (p, signal) => {
          const r = await this.prompts.ask({ kind: 'plan', domains: p.domains, approach: p.approach }, signal);
          return r.feedback !== undefined ? { approved: r.approved, feedback: r.feedback } : { approved: r.approved };
        },
      };

      const executor = new ToolExecutor({
        driver,
        page: new PageBridge(),
        permissions,
        ui,
        caps: provider.caps,
        settings: {
          autoScreenshot: settings.advanced.autoScreenshot,
          allowLocalNetwork: settings.advanced.allowLocalNetwork,
          enabledOptional: optional,
          strictInjection: settings.advanced.strictInjection,
        },
      });
      if (!o.resume && startTab?.id !== undefined && startTab.url) executor.noteObserved(startTab.id, startTab.url);

      const context = await executor.taskContext().catch(() => '');
      const blocks: TextBlock[] = [{ type: 'text', text: o.text ?? RESUME_REMINDER }];
      if (context) blocks.push({ type: 'text', text: context });
      conversation.messages.push({
        role: 'user',
        kind: o.resume ? 'reminder' : 'task',
        blocks,
        turnId: newId(),
        createdAt: Date.now(),
      });

      // Only the newest run of a conversation is kept: it is what "Continue" and the tabs use.
      for (const r of previousRuns) await deleteRun(r.id);
      const record: RunRecord = {
        id: newId(),
        conversationId: conversation.id,
        status: 'running',
        modelRef: o.modelRef,
        mode: o.mode,
        startedAt: now,
        updatedAt: now,
        tabs: driver.tabs.state(),
      };

      a = {
        record,
        conversation,
        phase: 'running',
        abort: new AbortController(),
        driver,
        windowId: startTab?.windowId,
        sent: [...conversation.messages],
        writes: Promise.resolve(),
        heartbeat: setInterval(() => {
          // An extension API call resets the worker's idle timer (spec 16.2).
          void chrome.runtime.getPlatformInfo().catch(() => undefined);
        }, HEARTBEAT_MS),
        redact: (t) => (apiKey.length >= 8 ? t.split(apiKey).join('••••') : t),
      };
      const run = a;
      const loop = new AgentLoop({
        provider,
        executor,
        ui,
        settings: {
          maxSteps: settings.advanced.maxSteps,
          maxOutputTokens: settings.advanced.maxOutputTokens,
          reasoningEffort: settings.reasoningEffort,
          keepImages: settings.advanced.keepImages,
          contextBudget: settings.advanced.contextBudget,
        },
        systemPrompt: buildSystemPrompt({
          agentName: AGENT_NAME,
          now: new Date(),
          platform: promptPlatform(platform.os),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          mode: o.mode,
          coordinateSpace: provider.caps.coordinateSpace,
          vision: provider.caps.vision,
          autoScreenshot: settings.advanced.autoScreenshot,
        }),
        persist: () => this.persist(run),
        askContinue: async (signal) =>
          (await this.prompts.ask({ kind: 'continue', steps: settings.advanced.maxSteps }, signal)).proceed,
        newId,
      });

      this.active = run;
      this.starting = false;
      this.lastWindowId = run.windowId;
      this.badge('running');
      for (const [p, s] of [...this.ports]) {
        if (p === o.port || s.viewing === conversation.id) await this.sendSnapshot(p, conversation.id);
      }
      this.broadcast({ type: 'run.status', run: this.view(run) });
      await this.persist(run);
      void this.execute(run, loop);
    } catch (e) {
      this.starting = false;
      if (driver && !this.active) await driver.release().catch(() => undefined);
      throw e;
    }
  }

  private async execute(a: ActiveRun, loop: AgentLoop): Promise<void> {
    let outcome: RunOutcome;
    try {
      outcome = await loop.run(a.conversation.messages, a.abort.signal);
    } catch (e) {
      outcome = { status: 'error', error: { kind: 'unknown', message: errorMessage(e) } };
    }
    clearInterval(a.heartbeat);
    this.clearPromptTimer();
    this.prompts.cancelAll();
    await this.release(a);

    a.record.status = outcome.status;
    const note = outcome.status === 'error' ? a.redact(describeError(outcome.error)) : outcome.status === 'stopped' ? a.stopNote : undefined;
    if (note) a.record.error = note;
    else delete a.record.error;
    a.phase = a.record.status;
    await this.persist(a);

    this.active = null;
    this.badge(null);
    this.broadcast({ type: 'run.status', run: this.view(a) });
    const settings = await loadSettings().catch(() => null);
    if (settings) await pruneConversations(settings.data.retention, a.conversation.id).catch(() => 0);
    if (this.ports.size === 0 && outcome.status !== 'stopped') {
      notify(
        `run:${a.record.id}`,
        outcome.status === 'done' ? `${AGENT_NAME} finished the task` : `${AGENT_NAME} stopped`,
        a.conversation.title,
        false,
      );
    }
  }

  /** Stop button, overlay pill, keyboard command, infobar Cancel, prompt timeout (spec 9.5). */
  stop(note?: string): void {
    const a = this.active;
    if (!a || a.abort.signal.aborted) return;
    if (note) a.stopNote = note;
    a.abort.abort();
    this.prompts.cancelAll();
    // Detach and remove overlays now, without waiting for the loop to unwind.
    void this.release(a);
  }

  /** The overlay's Stop pill, in one of the agent's tabs. */
  stopFromTab(tabId: number): void {
    if (this.active?.driver.tabs.has(tabId)) this.stop();
  }

  private release(a: ActiveRun): Promise<void> {
    a.released ??= a.driver.release().catch((e: unknown) => {
      console.warn(`${AGENT_NAME}: releasing the browser failed:`, errorMessage(e));
    });
    return a.released;
  }

  private persist(a: ActiveRun): Promise<void> {
    const now = Date.now();
    a.conversation.updatedAt = now;
    a.record.updatedAt = now;
    a.record.tabs = a.driver.tabs.state();
    this.syncMessages(a);
    a.writes = a.writes.then(async () => {
      try {
        await putConversation(a.conversation);
        await putRun(a.record);
      } catch (e) {
        if (!a.storageWarned) {
          a.storageWarned = true;
          this.toViewers(a.conversation.id, {
            type: 'warning',
            conversationId: a.conversation.id,
            text: `The conversation could not be saved: ${errorMessage(e, 200)}`,
          });
        }
      }
    });
    return a.writes;
  }

  /** Send panels the messages they do not have; after compaction rewrote history, a snapshot. */
  private syncMessages(a: ActiveRun): void {
    const msgs = a.conversation.messages;
    const prev = a.sent;
    const prefixSame = prev.length <= msgs.length && prev.every((m, i) => m === msgs[i]);
    const added = prefixSame ? msgs.slice(prev.length) : [];
    a.sent = [...msgs];
    const id = a.conversation.id;
    if (!prefixSame) {
      // Compaction replaced older messages with a summary: keep them for display.
      const kept = new Set(msgs);
      const removed = prev.filter((m) => !kept.has(m));
      if (removed.length) (a.conversation.archived ??= []).push(...removed);
      for (const [port, s] of [...this.ports]) if (s.viewing === id) void this.sendSnapshot(port, id);
      return;
    }
    for (const message of added) this.toViewers(id, { type: 'message.added', conversationId: id, message });
  }

  private onAgentEvent(a: ActiveRun, e: AgentEvent): void {
    const conversationId = a.conversation.id;
    switch (e.type) {
      case 'text_delta':
        this.toViewers(conversationId, { type: 'text.delta', conversationId, text: e.text });
        return;
      case 'reasoning_delta':
        this.toViewers(conversationId, { type: 'reasoning.delta', conversationId, text: e.text });
        return;
      case 'message':
        // Panels get messages from persist(), which sees every change to the conversation.
        return;
      case 'tool_started': {
        const item: TimelineItem = {
          callId: e.callId,
          turnId: this.currentTurn(a),
          name: e.name,
          description: e.description,
          status: 'running',
          at: Date.now(),
        };
        a.conversation.timeline.push(item);
        this.toViewers(conversationId, { type: 'tool.started', conversationId, item });
        return;
      }
      case 'tool_finished': {
        let item = findLast(a.conversation.timeline, (i) => i.callId === e.callId);
        if (!item) {
          item = { callId: e.callId, turnId: this.currentTurn(a), name: e.name, description: e.name, status: 'running', at: Date.now() };
          a.conversation.timeline.push(item);
        }
        item.status = e.isError ? 'error' : 'done';
        item.summary = e.summary;
        this.toViewers(conversationId, { type: 'tool.finished', conversationId, item });
        return;
      }
      case 'warning':
        this.toViewers(conversationId, { type: 'warning', conversationId, text: e.text });
        return;
      case 'usage':
        a.usage = e.usage;
        return;
      case 'step':
        a.step = e.step;
        a.maxSteps = e.maxSteps;
        this.toViewers(conversationId, { type: 'stream.reset', conversationId });
        this.broadcast({ type: 'run.status', run: this.view(a) });
        return;
    }
  }

  /** turnId of the assistant message whose tool calls are running. */
  private currentTurn(a: ActiveRun): string {
    const last = a.conversation.messages[a.conversation.messages.length - 1];
    return last?.role === 'assistant' ? last.turnId : '';
  }

  private view(a: ActiveRun): RunView {
    return {
      id: a.record.id,
      conversationId: a.record.conversationId,
      status: a.phase,
      modelRef: a.record.modelRef,
      mode: a.record.mode,
      ...(a.step !== undefined ? { step: a.step } : {}),
      ...(a.maxSteps !== undefined ? { maxSteps: a.maxSteps } : {}),
      ...(a.usage ? { usage: { ...a.usage } } : {}),
      ...(a.record.error ? { error: a.record.error } : {}),
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Prompts, badge, notifications

  private onPromptShown(p: PendingPrompt): void {
    const a = this.active;
    if (a) {
      a.phase = 'awaiting_user';
      this.broadcast({ type: 'run.status', run: this.view(a) });
    }
    this.badge('awaiting_user');
    this.broadcast({ type: 'prompt.show', prompt: p });
    // Page-derived text stays out of notifications: the title names only the kind and the host.
    if (this.ports.size === 0) notify(`prompt:${p.id}`, `${AGENT_NAME} needs your input`, promptTitle(p.spec), true);
    this.clearPromptTimer();
    this.promptTimer = setTimeout(() => this.stop('Stopped after waiting 30 minutes for your answer.'), PROMPT_TIMEOUT_MS);
  }

  private onPromptClosed(id: string): void {
    this.clearPromptTimer();
    void chrome.notifications.clear(`prompt:${id}`).catch(() => undefined);
    this.broadcast({ type: 'prompt.closed', promptId: id });
    const a = this.active;
    if (a && !a.abort.signal.aborted) {
      a.phase = 'running';
      this.badge('running');
      this.broadcast({ type: 'run.status', run: this.view(a) });
    }
  }

  private clearPromptTimer(): void {
    if (this.promptTimer !== undefined) clearTimeout(this.promptTimer);
    this.promptTimer = undefined;
  }

  onNotificationClicked(id: string): void {
    const windowId = this.active?.windowId ?? this.lastWindowId;
    if (windowId !== undefined) {
      // sidePanel.open() needs the user's gesture: call it before anything asynchronous.
      chrome.sidePanel.open({ windowId }).catch(() => undefined);
      void chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
    }
    void chrome.notifications.clear(id).catch(() => undefined);
  }

  private badge(phase: 'running' | 'awaiting_user' | null): void {
    const text = phase === 'awaiting_user' ? '!' : phase === 'running' ? '…' : '';
    void chrome.action.setBadgeText({ text }).catch(() => undefined);
    if (phase) {
      void chrome.action
        .setBadgeBackgroundColor({ color: phase === 'awaiting_user' ? '#b45309' : '#6d28d9' })
        .catch(() => undefined);
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Helpers

/** Only this extension's own pages may drive runs; content scripts report the page's URL instead. */
function isOwnPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  return !!sender && sender.id === chrome.runtime.id && (sender.url ?? '').startsWith(chrome.runtime.getURL(''));
}

async function makeProvider(settings: Settings, ref: ModelRef): Promise<{ provider: ProviderClient; apiKey: string }> {
  const entry = settings.providers[ref.providerId];
  if (!entry) throw new Error('This model’s provider is not set up. Add it in Options.');
  const preset = PRESETS[entry.presetId];
  const name = entry.label || preset.label;
  if (!entry.enabled) throw new Error(`${name} is turned off in Options.`);
  const apiKey = await getApiKey(ref.providerId);
  if (preset.needsKey && !apiKey) throw new Error(`Add an API key for ${name} in Options.`);
  const provider = createProvider({
    presetId: entry.presetId,
    model: ref.model,
    apiKey,
    baseUrl: entry.baseUrl,
    capsOverride: entry.capsOverride[ref.model],
    extraHeaders: entry.extraHeaders,
    apiVersion: entry.apiVersion,
  });
  return { provider, apiKey };
}

async function activeTab(windowId: number | undefined): Promise<chrome.tabs.Tab | undefined> {
  const query: chrome.tabs.QueryInfo =
    windowId !== undefined ? { active: true, windowId } : { active: true, lastFocusedWindow: true };
  const tabs = await chrome.tabs.query(query).catch(() => [] as chrome.tabs.Tab[]);
  return tabs[0];
}

/** Runs of a conversation, newest first. */
async function runsOf(conversationId: string): Promise<RunRecord[]> {
  return (await getRuns()).filter((r) => r.conversationId === conversationId).sort((x, y) => y.startedAt - x.startedAt);
}

async function latestInterrupted(): Promise<RunRecord | undefined> {
  return (await getRuns()).filter((r) => r.status === 'interrupted').sort((x, y) => y.updatedAt - x.updatedAt)[0];
}

/**
 * At start-up, a run still marked `running` died with the previous worker (spec 16.4): mark it
 * `interrupted` so the panel offers Continue, and take down what it left in the tabs.
 */
async function recoverInterrupted(): Promise<void> {
  try {
    for (const r of await getRuns()) {
      if (r.status !== 'running') continue;
      r.status = 'interrupted';
      r.updatedAt = Date.now();
      await putRun(r);
      const overlay = new OverlayControl('');
      await Promise.all(
        r.tabs.tabIds.map(async (tabId) => {
          await overlay.remove(tabId);
          await chrome.debugger.detach({ tabId }).catch(() => undefined);
        }),
      );
    }
  } catch (e) {
    console.warn(`${AGENT_NAME}: could not check for interrupted runs:`, errorMessage(e));
  }
}

function recordView(r: RunRecord): RunView {
  return {
    id: r.id,
    conversationId: r.conversationId,
    status: r.status,
    modelRef: r.modelRef,
    mode: r.mode,
    ...(r.error ? { error: r.error } : {}),
  };
}

function promptPlatform(os: string): PromptContext['platform'] {
  switch (os) {
    case 'mac':
      return 'macOS';
    case 'win':
      return 'Windows';
    case 'linux':
    case 'openbsd':
      return 'Linux';
    case 'cros':
      return 'ChromeOS';
    default:
      return 'unknown';
  }
}

const ERROR_HINTS: Partial<Record<ProviderErrorKind, string>> = {
  auth: 'The provider did not accept the API key. Check it in Options.',
  permission: 'This API key is not allowed to use that model.',
  not_found: 'The provider did not find that model or endpoint. Check the model name and base URL in Options.',
  rate_limit: 'The provider’s rate limit was reached. Wait a little and try again.',
  overloaded: 'The provider is overloaded right now. Try again shortly.',
  context_length: 'The conversation is too long for this model. Start a new chat.',
  network: 'Could not reach the provider. Check your connection and the base URL.',
};

export function describeError(info: ProviderErrorInfo): string {
  const hint = ERROR_HINTS[info.kind];
  const detail = oneLine(info.message, 300);
  if (!hint) return detail || 'The run failed.';
  return detail && detail !== hint ? `${hint} (${detail})` : hint;
}

function notify(id: string, title: string, message: string, requireInteraction: boolean): void {
  void chrome.notifications
    .create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/128.png'),
      title,
      message: oneLine(message, 200),
      requireInteraction,
      priority: requireInteraction ? 2 : 0,
    })
    .catch(() => undefined);
}

function findLast<T>(items: T[], pred: (t: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (pred(items[i]!)) return items[i];
  return undefined;
}
