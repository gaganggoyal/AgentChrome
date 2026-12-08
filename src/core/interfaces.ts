// Interfaces the host injects into core/ (spec 4.3). core/ never touches chrome.* or a vendor API.

import type {
  ElementSummary,
  ImageBlock,
  Message,
  ModelRequest,
  ModelStreamEvent,
  Modifier,
  PermissionMode,
  Point,
  ProviderCapabilities,
  ProviderKind,
  Rect,
  ResolvedRef,
  Screenshot,
  StateChange,
  TabInfo,
  Usage,
} from './types';

export interface ProviderClient {
  readonly kind: ProviderKind;
  readonly model: string;
  readonly caps: ProviderCapabilities;
  /** Streams one model response. Throws ProviderError on failure. */
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelStreamEvent>;
}

export interface ImageBudget {
  maxLongEdge: number;
  maxPixels: number;
}

export type MouseButton = 'left' | 'right' | 'middle';
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** Everything the agent does to the browser through Chrome APIs and CDP. Points are CSS viewport px. */
export interface BrowserDriver {
  /** Tabs in the agent's tab group, with exactly one marked active (when any exist). */
  listTabs(): Promise<TabInfo[]>;
  activeTabId(): number | undefined;
  setActiveTab(tabId: number): Promise<void>;
  newTab(): Promise<TabInfo>;
  closeTab(tabId: number): Promise<void>;
  getTab(tabId: number): Promise<TabInfo | undefined>;

  navigate(tabId: number, url: string): Promise<{ url: string; title: string; status?: number }>;
  history(tabId: number, direction: 'back' | 'forward' | 'reload'): Promise<{ url: string; title: string }>;
  /** The URL that `back`/`forward` would load, when known. */
  historyTarget(tabId: number, direction: 'back' | 'forward'): Promise<string | undefined>;

  viewport(tabId: number): Promise<{ cssWidth: number; cssHeight: number }>;
  screenshot(tabId: number, budget: ImageBudget): Promise<Screenshot>;
  zoom(tabId: number, region: Rect, budget: ImageBudget): Promise<ImageBlock>;

  click(
    tabId: number,
    p: Point,
    o: { button: MouseButton; count: 1 | 2 | 3; modifiers: Modifier[] },
  ): Promise<void>;
  mouseMove(tabId: number, p: Point): Promise<void>;
  mouseDown(tabId: number, p: Point): Promise<void>;
  mouseUp(tabId: number, p: Point): Promise<void>;
  drag(tabId: number, from: Point, to: Point): Promise<void>;
  scroll(tabId: number, p: Point, dir: ScrollDirection, amount: number): Promise<{ moved: boolean }>;
  typeText(tabId: number, text: string): Promise<void>;
  pressKeys(tabId: number, sequence: string, repeat: number): Promise<void>;
  holdKeys(tabId: number, chord: string, durationMs: number, signal: AbortSignal): Promise<void>;
  /** After an input action: wait briefly for a navigation it may have started and report it. */
  settleAfterAction(tabId: number, urlBefore: string): Promise<{ navigated: boolean; url: string }>;

  evaluate(tabId: number, expression: string): Promise<string>;
  readConsole(tabId: number, pattern?: string): Promise<string>;
  readNetwork(tabId: number, pattern?: string): Promise<string>;

  /** Downloads the driver paused for confirmation. */
  resumeDownload(downloadId: number): Promise<void>;
  cancelDownload(downloadId: number): Promise<void>;

  /** Drains queued tab, download and dialog events. */
  takeStateChanges(): StateChange[];
  /** Detach the debugger everywhere and remove overlays. */
  release(): Promise<void>;
}

/** Page tools implemented by the content script (spec 11). Refs are `ref_N`. */
export interface PageTools {
  readPage(
    tabId: number,
    o: { filter: 'visible' | 'interactive' | 'all'; depth: number; ref?: string; maxChars: number },
  ): Promise<string>;
  find(tabId: number, query: string, maxResults: number): Promise<string>;
  pageText(tabId: number, maxChars: number): Promise<string>;
  /** Scrolls the element into view when needed and returns its centre in CSS viewport px. */
  resolveRef(tabId: number, ref: string): Promise<ResolvedRef & { element: ElementSummary }>;
  elementAt(tabId: number, p: Point): Promise<ElementSummary | null>;
  focusedElement(tabId: number): Promise<ElementSummary | null>;
  formInput(tabId: number, ref: string, value: string | boolean | number): Promise<string>;
  scrollTo(tabId: number, ref: string): Promise<void>;
}

export type SiteAccess = 'read' | 'act' | 'navigate';
export type ActionReason = 'consequential' | 'javascript' | 'sensitive_site' | 'exfiltration' | 'download';

export type PermissionRequest =
  | { kind: 'site'; tool: string; host: string; url: string; access: SiteAccess }
  | {
      kind: 'action';
      tool: string;
      host: string;
      url: string;
      reason: ActionReason;
      /** One line saying what will happen, e.g. `Click "Place order"`. */
      summary: string;
      detail?: string;
    };

export type PermissionDecision = { allowed: true } | { allowed: false; message: string };

export interface Permissions {
  readonly mode: PermissionMode;
  /** May wait for the user. Resolves to a refusal (never throws) unless the signal aborts. */
  check(req: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision>;
  /** Whether `check` would allow this site access without asking (used for automatic reads). */
  wouldAllow(host: string, access: SiteAccess): boolean;
  isBlocked(host: string): boolean;
  /** Grants hosts for the rest of this run (plan approval). */
  grantForRun(hosts: string[]): void;
}

export type ToolStatus = 'running' | 'done' | 'error';

/** Events core/ emits for the UI. The host translates them into the UI protocol. */
export type AgentEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'message'; message: Message }
  | { type: 'tool_started'; callId: string; name: string; input: unknown; description: string }
  | {
      type: 'tool_finished';
      callId: string;
      name: string;
      isError: boolean;
      summary: string;
      image?: ImageBlock;
    }
  | { type: 'warning'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'step'; step: number; maxSteps: number };

export interface UiBridge {
  emit(e: AgentEvent): void;
  askUser(q: { question: string; options?: string[] }, signal: AbortSignal): Promise<string>;
  approvePlan(
    p: { domains: string[]; approach: string[] },
    signal: AbortSignal,
  ): Promise<{ approved: boolean; feedback?: string }>;
}
