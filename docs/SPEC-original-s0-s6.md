# Build Spec: Model-Agnostic Browser Agent Chrome Extension

A complete build plan for a Chrome extension plus an in-browser AI agent that works the way Anthropic's "Claude in Chrome" extension works, but runs on any AI model (Claude, Gemini, Grok, OpenAI, OpenRouter, local models).

- Document date: 7 December 2026
- Intended reader: an AI coding model (Claude Opus 5.5) acting as the builder, plus the human owner
- Working project name: `BrowserAgent` (rename freely; the name appears only in the manifest, UI strings and tab-group title)

---

## 0. How to use this document

### 0.1 Instructions for the builder model

1. Read the whole document once before writing code. Sections 3 to 17 are the specification; section 18 is the build order; section 19 is the test plan.
2. Build strictly in the milestone order of section 18. Do not start a milestone until the previous one passes its acceptance criteria.
3. Every factual claim in this document carries one of four tags. Treat them differently:
   - `[Verified]` — checked against a primary source (official vendor documentation) in December 2026. The URL is given. Safe to rely on, but API shapes drift, so re-open the URL before coding the exact wire format.
   - `[Unofficial]` — comes from a third-party reverse-engineering write-up of Claude's extension, not from Anthropic. Use as design inspiration only.
   - `[Recall]` — widely known engineering knowledge that was NOT re-verified against a primary source for this document. You must verify it against the linked reference before relying on it. If it turns out wrong, follow the reference, not this document.
   - `[Design]` — a decision made by this spec. You may deviate if you find a concrete technical reason; record the reason in `docs/DECISIONS.md`.
4. Never invent an API field. When a provider's request or response shape is not fully given here, open the linked documentation page and code against it. Save a real request/response pair as a test fixture.
5. Keep the core agent code free of `chrome.*` calls and free of provider-specific code. Both are injected through interfaces (section 4.3). This is what makes the product model-agnostic and testable.
6. Write tests alongside code. A milestone is not done until its tests pass in CI (`pnpm test` and `pnpm e2e`).
7. Never put an API key, token or secret in the repository, in the built extension, or in logs.
8. When something in this spec is ambiguous, pick the safer behaviour (ask the user, do less, fail closed) and note it in `docs/DECISIONS.md`.

### 0.2 Definition of done for version 1.0

- A user can install the unpacked extension, paste an API key for at least one provider, type a task in the side panel, and watch the agent complete a multi-step task on real websites (navigate, read, click, type, fill forms, work across tabs).
- The same task runs with at least four provider adapters: Anthropic, OpenAI, xAI (Grok), Google (Gemini), plus a generic OpenAI-compatible adapter (OpenRouter, local servers).
- Permission prompts, site blocklist, confirmation for consequential actions and prompt-injection defenses work as specified in sections 12 and 13.
- Stop button halts the agent within 1 second and detaches the debugger from every tab.
- All milestone acceptance criteria in section 18 pass, and the test suites in section 19 are green.

---

## 1. Goal, scope and non-goals

### 1.1 Goal

Build a Manifest V3 Chrome extension that gives the user a chat side panel. The user describes a task in natural language. An agent loop then drives the user's own browser (their logged-in session) to carry out the task: it looks at pages through screenshots and a text accessibility tree, and acts through trusted mouse and keyboard input, navigation, tab management and form filling. The agent asks for permission before acting on new sites and before consequential actions.

### 1.2 In scope for v1.0

- Side panel chat UI with streaming responses and a live action log
- Agent loop with tool calling, working with any supported model
- Provider adapters: Anthropic, OpenAI, xAI, Google Gemini, generic OpenAI-compatible
- Browser tools: navigate, screenshot, zoom, click, hover, drag, scroll, type, key, wait, read page (accessibility tree), find element, get page text, form input, tab list/new/switch/close, plan, ask user
- Optional tools (off by default): run JavaScript, read console, read network, upload image
- Permission system with three modes, per-site grants, blocklist, consequential-action confirmation
- Prompt-injection defenses
- Local storage of settings, keys and conversations; no backend required
- Options page

### 1.3 Later (v1.x, section 18 milestone M10)

- Scheduled tasks, saved shortcuts/prompts, workflow recording
- "Set-of-marks" screenshots (numbered boxes) for models with weak pixel grounding
- Anthropic native browser toolset mode
- Optional hosted proxy backend with accounts and billing
- Cross-origin iframe accessibility trees
- Firefox/Edge ports

### 1.4 Non-goals

- Bypassing CAPTCHAs, bot detection, paywalls or site terms
- Headless/cloud browser automation (this product drives the user's local Chrome only)
- Reading or typing passwords, card numbers or one-time codes on the user's behalf
- Hiding the "started debugging this browser" infobar (not possible for a normal install; section 16.4)

---

## 2. Reference: how Claude in Chrome works

This section explains the product being imitated, so the builder understands why the architecture in section 3 looks the way it does.

### 2.1 Officially documented behaviour `[Verified]`

Source: Anthropic help center and docs.

- The extension is a side panel in Chrome that can navigate, click, type, fill forms and read pages in the user's logged-in browser. Tabs it opens are placed in a session tab group, and it shares the browser's login state. Source: https://code.claude.com/docs/en/chrome
- Permissions it requests and why: `sidePanel`, `storage`, `scripting`, `debugger` (used for clicking, typing and screenshots), `tabGroups`, `tabs`, `alarms` (scheduled tasks), `notifications`, `system.display`, `webNavigation` (intercepting high-risk sites), `declarativeNetRequestWithHostAccess`, `offscreen` (notification sounds), `nativeMessaging`, `downloads`, `unlimitedStorage`. Source: https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome
- Two approval modes: "Automatically approve" (default; each action is screened and the agent pauses when approval is needed) and "Manually approve". Classifiers screen incoming page content for injected instructions and check each action. It asks before working on financial sites, asks for confirmation on high-risk actions (for example downloading a file or entering sensitive information), blocks some site categories outright, and is designed not to see passwords, card numbers or one-time codes. Screenshots of the tabs it works in enter the conversation. Anthropic reports an attack success rate under 0.08% in internal testing but says it is not zero, and advises using a separate browser profile. Source: https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely
- Site permissions are managed per site, and a "New permissions required" prompt appears when the agent reaches a site it has no grant for. Source: https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide
- Anthropic's defenses against prompt injection are a combination of model training, classifiers that scan untrusted content, and human red teaming; even a 1% attack success rate is described as meaningful risk. Source: https://www.anthropic.com/research/prompt-injection-defenses

### 2.2 The public tool contract `[Verified]`

Anthropic publishes the browser tool contract its models are trained on. It is the best available blueprint for a tool set.

Source: https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool

- Tool declaration: `{"type": "browser_toolset_20260801"}`. It expands to 31 members: 27 on by default and 4 optional (`javascript_exec`, `file_upload`, `read_console`, `read_network`).
- Default members: `navigate` (url, or `"back"`, `"forward"`, `"reload"`), `screenshot`, `zoom` (region `[x0, y0, x1, y1]`), `left_click`, `right_click`, `middle_click`, `double_click`, `triple_click`, `hover`, `left_click_drag`, `left_mouse_down`, `left_mouse_up`, `mouse_move`, `scroll` (direction, amount 1 to 10, default 3), `scroll_to` (ref), `type`, `key` (with `repeat` 1 to 100), `hold_key` (duration 0 to 30), `wait` (duration 0 to 30), `read_page` (filter, depth default 15, ref), `find` (query, up to 20 matches), `get_page_text`, `form_input` (ref, value), `new_tab`, `list_tabs`, `switch_tab`, `close_tab`.
- A target is either a coordinate in viewport pixels `{"type":"coordinate","x":..,"y":..}` or an element reference `{"type":"ref","ref":"ref_2"}`.
- Batch rule: when the model returns several tool calls in one turn, run them in order, stop at the first failure, and answer every later call with an error whose text is exactly `Not executed: an earlier action in this turn failed.`
- A `browser_state` block reports the tab inventory (exactly one tab is active) and state changes such as `tab_opened`, `download_started`, `download_completed`, `download_failed`.
- `read_page` output is capped at 50,000 characters. Refs stay valid until navigation. Stale ref error text: `Error: ref_3 is stale or not found on the current page. Re-read the page to get fresh references.`
- The API does not downscale images. The client must resize screenshots and scale coordinates back.
- Security guidance from the same page: refuse non-http(s) URL schemes using a real URL parser; treat page content, titles and URLs as untrusted; build page reads from rendered content rather than raw DOM; keep `javascript_exec` and `file_upload` off unless needed; require human confirmation for purchases, account changes, sending messages and accepting terms.
- Anthropic also ships an SDK toolset class with `urlPolicy`, `filePolicy` and `confirm` callbacks, and an example CDP driver: https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk and https://github.com/anthropics/claude-quickstarts/tree/main/browser-toolset. Read that driver before writing section 10; it is the closest official reference implementation.

### 2.3 Internals reported by third-party reverse engineering `[Unofficial]`

Source: https://gist.github.com/sshh12/e352c053627ccbe1636781f73d6d715b (analysis of extension v1.0.56; not from Anthropic, may be outdated).

- MV3 extension with a React side panel. The model API is called directly from the extension.
- Loop: build system prompt (platform, tab context) → choose tools by page type (on `chrome://`, `chrome-extension://`, `about:blank` and the Chrome Web Store only `navigate` is offered) → stream the model response → for each tool call, check the permission manager → execute → return the result → inject changed tab context as a reminder → repeat until the model stops calling tools → detach the debugger. Cancel answers pending tool calls with errors.
- Input and screenshots use `chrome.debugger` with CDP 1.3: a click is `Input.dispatchMouseEvent` `mouseMoved` (about 100 ms pause) → `mousePressed` → `mouseReleased` with `clickCount`; typing uses `Input.insertText`; key chords use the modifier bitmask alt=1, ctrl=2, meta=4, shift=8; screenshots use `Page.captureScreenshot`, are downscaled for Retina displays and resized to a target budget (28 px per token, max long edge 1568 px), and the scale factor is stored to map model coordinates back to page coordinates; scrolling is a `mouseWheel` event with delta = amount × 100 px. The on-page overlay is hidden before screenshots and clicks.
- The accessibility tree is generated by an injected content script, not CDP. It walks the DOM, derives roles from tags and ARIA, names from `aria-label`, `placeholder`, `title`, `alt`, `<label>` and text, assigns `ref_N` ids stored in a map of `WeakRef`s, and prints lines such as `button "Submit" [ref_7]` with `href`, `type` and select options.
- `find` is a nested model call over the full accessibility tree that returns up to 20 matches.
- `get_page_text` picks the main content element by selector priority: `article`, `main`, `[class*="articleBody"]`, `[class*="article-body"]`, `[class*="post-content"]`, `[class*="entry-content"]`, `[class*="content-body"]`, `[role="main"]`, `.content`, `#content`, then falls back to `body`.
- `form_input` sets a value by element type and dispatches bubbling `input` and `change` events.
- Permission modes: ask, follow-a-plan (the model proposes domains and an approach; the user approves once), skip-all. Grants last once (for one tool call) or always (for a domain). Before a mutating action the extension verifies the tab is still on the same domain.
- Context management replaces old screenshots with placeholders.

---

## 3. Architecture

### 3.1 Components

```
┌──────────────────────────────── Chrome ────────────────────────────────┐
│                                                                        │
│  ┌──────────────────┐   runtime port "ui"   ┌───────────────────────┐  │
│  │  Side panel (UI) │◄─────────────────────►│  Service worker        │  │
│  │  React app       │   events / commands   │  (orchestrator host)   │  │
│  │  - chat          │                       │                        │  │
│  │  - action log    │                       │  ┌──────────────────┐  │  │
│  │  - permission    │                       │  │ core/ AgentLoop  │  │  │
│  │    cards         │                       │  └───────┬──────────┘  │  │
│  └──────────────────┘                       │          │             │  │
│                                             │  ┌───────▼──────────┐  │  │
│  ┌──────────────────┐                       │  │ PermissionManager│  │  │
│  │  Options page    │── chrome.storage ────►│  └───────┬──────────┘  │  │
│  └──────────────────┘                       │          │             │  │
│                                             │  ┌───────▼──────────┐  │  │
│                                             │  │ ToolExecutor     │  │  │
│                                             │  └──┬─────────┬─────┘  │  │
│                                             │     │         │        │  │
│                                             │  ┌──▼───┐ ┌───▼─────┐  │  │
│                                             │  │ CDP  │ │ Page    │  │  │
│                                             │  │driver│ │ tools   │  │  │
│                                             │  └──┬───┘ │ bridge  │  │  │
│                                             │     │     └───┬─────┘  │  │
│                                             │  ┌──▼─────────▼─────┐  │  │
│                                             │  │ Provider adapters│──┼──┼──► HTTPS: api.anthropic.com,
│                                             │  └──────────────────┘  │  │    api.openai.com, api.x.ai,
│                                             └────┬───────────┬───────┘  │    generativelanguage.googleapis.com,
│                              chrome.debugger     │           │ chrome.scripting      openrouter.ai, localhost…
│                              (CDP 1.3)           │           │ (isolated world)      │
│  ┌───────────────────────────────────────────────▼───────────▼───────┐ │
│  │  Web page tab (inside the agent's tab group)                       │ │
│  │  - receives trusted input events + screenshots via CDP             │ │
│  │  - content script: accessibility tree, refs, page text, form_input │ │
│  │  - overlay: "agent is controlling this tab" + Stop                 │ │
│  └────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Responsibilities

| Component | Runs in | Responsibility |
|---|---|---|
| Side panel UI | Extension page (`sidepanel.html`) | Chat, model picker, mode switch, streamed output, tool-call timeline with thumbnails, permission/plan/ask-user cards, Stop button. Holds no agent logic. |
| Options page | Extension page (`options.html`) | Provider keys and base URLs, model list, default mode, site grants, blocklist, advanced settings, data export/delete. |
| Orchestrator host | Service worker | Owns runs. Wires `core/` to Chrome. Persists run state. Handles `chrome.action`, alarms, notifications, tab/group/download/navigation events. |
| `core/` AgentLoop | Pure TypeScript, host-agnostic | The loop of section 9: build request → call provider → execute tools → append results → repeat. Compaction. Cancellation. |
| Provider adapters | Pure TypeScript (`fetch`) | Translate canonical messages and tools to each vendor's wire format and back (section 8). |
| PermissionManager | Service worker | Modes, grants, blocklist, URL policy, consequential-action checks (section 12). |
| ToolExecutor | Service worker | Validates tool arguments, applies the batch rule, routes to CDP driver or page tools, builds tool results and `browser_state`. |
| CDP driver | Service worker via `chrome.debugger` | Attach/detach, trusted mouse/keyboard input, screenshots, dialogs, console/network capture (section 10). |
| Page tools | Content script, isolated world, injected on demand | Accessibility tree with refs, element lookup, page text, form input, overlay (section 11). |

### 3.3 Where the agent loop runs `[Design]`

The loop runs in the service worker, not in the side panel.

Reasons:
- Extension pages that are hidden (window minimized or fully covered) have their timers throttled by Chrome, which would slow or stall an agent the user has left running. `[Recall]` Verify: https://developer.chrome.com/blog/timer-throttling-in-chrome-88
- The service worker receives all the events the run needs (tabs, navigation, downloads, debugger detach) without the panel being open.
- An attached debugger session keeps the service worker alive (Chrome 118+). `[Verified]` https://developer.chrome.com/blog/longer-esw-lifetimes

Costs, and how they are handled (details in section 16):
- A service worker can still be terminated. Run state is persisted after every step so a run can be marked interrupted and resumed.
- All model calls use streaming so response headers arrive quickly.

Escape hatch: because `core/` is host-agnostic, the same loop can be hosted in the side panel page by changing one wiring file (`src/host/`). The `[Unofficial]` report says Claude's extension calls the model from the extension UI context. If service-worker hosting proves unreliable during M3, switch hosts and record the decision.

### 3.4 Request lifecycle (one user task)

1. User types a task in the side panel and presses Send. UI sends `run.start` over the `ui` port.
2. Orchestrator creates a `Run`, adds the user's current tab to the agent tab group, builds the system prompt and the first user message (task text + tab context).
3. AgentLoop calls the selected provider adapter with canonical messages + canonical tools. Text deltas stream to the UI.
4. If the response contains tool calls, ToolExecutor processes them in order. For each: validate arguments → PermissionManager check (may pause for a UI prompt) → execute → build result. On the first failure, the remaining calls in that turn get the "Not executed" error.
5. Results (text, optional screenshot, `browser_state`) are appended as tool results. Go to step 3.
6. When the model answers with no tool calls, the run ends. Debugger detaches from all tabs. UI shows the final answer.
7. At any time: Stop button, debugger "Cancel" in the infobar, closing the agent's last tab, or exceeding the step limit ends the run cleanly.

---

## 4. Tech stack and repository layout

### 4.1 Stack `[Design]`

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript 5.x, `strict: true` | No `any` in `core/` and `providers/` |
| Extension platform | Chrome Manifest V3 | Minimum Chrome 125 (flat debugger sessions) |
| Build | Vite + `@crxjs/vite-plugin` (or `vite-plugin-web-extension`) | If the plugin misbehaves with service-worker modules, fall back to plain Vite multi-entry + a static `manifest.json`; do not spend more than an hour fighting the plugin |
| UI | React 18+, Tailwind CSS, Zustand for state | No UI component library required |
| Validation | Zod | Tool argument validation and settings schema |
| Storage | `chrome.storage.local`, `chrome.storage.session`, IndexedDB via `idb` | Section 15 |
| Unit tests | Vitest + happy-dom | |
| End-to-end tests | Playwright driving Chromium with the extension loaded | Section 19 |
| Package manager | pnpm | |
| Lint/format | ESLint + Prettier | |
| Vendor SDKs | None. Use `fetch` and hand-written adapters | Keeps the bundle small, avoids Node-only code in a service worker, and keeps wire formats explicit. No remotely hosted code may be loaded (section 20) |

### 4.2 Repository layout

```
browser-agent/
├─ manifest.json                  (or manifest.config.ts if using crxjs)
├─ package.json  tsconfig.json  vite.config.ts
├─ docs/
│  ├─ DECISIONS.md                (every deviation from this spec)
│  └─ PROVIDER_NOTES.md           (what was verified per provider, with dates)
├─ src/
│  ├─ core/                       (NO chrome.*, NO provider specifics)
│  │  ├─ types.ts                 (canonical messages, blocks, tool types)
│  │  ├─ agent-loop.ts
│  │  ├─ tool-registry.ts         (canonical tool definitions + zod schemas)
│  │  ├─ compaction.ts
│  │  ├─ system-prompt.ts
│  │  ├─ token-estimate.ts
│  │  └─ interfaces.ts            (BrowserDriver, PageTools, ProviderClient, RunStore, UiBridge, Permissions)
│  ├─ providers/
│  │  ├─ index.ts                 (factory: providerId → adapter)
│  │  ├─ registry.ts              (built-in providers, models, capabilities)
│  │  ├─ sse.ts                   (shared SSE parser)
│  │  ├─ http.ts                  (retry, backoff, abort)
│  │  ├─ anthropic.ts
│  │  ├─ openai-responses.ts      (also used by xAI with different caps)
│  │  ├─ xai.ts                   (thin wrapper over openai-responses)
│  │  ├─ gemini-interactions.ts
│  │  └─ openai-chat-compat.ts    (OpenRouter, Ollama, LM Studio, Groq, …)
│  ├─ browser/                    (chrome.* lives here)
│  │  ├─ cdp/
│  │  │  ├─ session-manager.ts    (attach, detach, events, timeouts)
│  │  │  ├─ input.ts              (mouse, keyboard, wheel)
│  │  │  ├─ keymap.ts
│  │  │  ├─ screenshot.ts         (capture, resize, coordinate mapping)
│  │  │  ├─ dialogs.ts
│  │  │  └─ console-network.ts
│  │  ├─ tabs.ts                  (tab group, inventory, state changes)
│  │  ├─ navigation.ts
│  │  ├─ downloads.ts
│  │  ├─ page-tools-bridge.ts     (inject + call content script functions)
│  │  └─ chrome-browser-driver.ts (implements core BrowserDriver)
│  ├─ content/
│  │  ├─ page-tools.ts            (a11y tree, refs, find helpers, text, form_input)
│  │  └─ overlay.ts               (indicator + Stop pill)
│  ├─ safety/
│  │  ├─ permission-manager.ts
│  │  ├─ url-policy.ts
│  │  ├─ domain-lists.ts          (built-in block and force-prompt lists)
│  │  ├─ consequential.ts         (risky action heuristics)
│  │  ├─ sensitive-fields.ts
│  │  └─ injection-guard.ts
│  ├─ host/
│  │  ├─ service-worker.ts        (entry; wiring; event listeners at top level)
│  │  ├─ orchestrator.ts          (runs, ports, persistence, resume)
│  │  └─ messages.ts              (typed UI ↔ host protocol)
│  ├─ storage/
│  │  ├─ settings.ts  secrets.ts  grants.ts  conversations.ts (IndexedDB)
│  ├─ ui/
│  │  ├─ sidepanel/ (main.tsx, App.tsx, components/…)
│  │  └─ options/   (main.tsx, pages/…)
│  └─ shared/ (logger.ts, errors.ts, base64.ts, hostname.ts)
├─ tests/
│  ├─ unit/…
│  ├─ fixtures/site/              (local test pages, section 19.3)
│  ├─ fixtures/providers/         (recorded request/response pairs)
│  ├─ mock-llm/                   (scripted model server for e2e)
│  └─ e2e/…
└─ public/ (icons, sidepanel.html, options.html)
```

### 4.3 Core interfaces (dependency injection)

```ts
// src/core/interfaces.ts

export interface ProviderClient {
  readonly caps: ProviderCapabilities;                    // section 8.3
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelStreamEvent>;
}

export interface BrowserDriver {
  // observation
  screenshot(tabId: number, opts?: { region?: Rect }): Promise<Screenshot>;
  // input (coordinates are CSS viewport pixels; mapping from image pixels happens before this layer)
  click(tabId: number, p: Point, o: { button: 'left'|'right'|'middle'; count: 1|2|3; modifiers: Modifier[] }): Promise<void>;
  hover(tabId: number, p: Point): Promise<void>;
  drag(tabId: number, from: Point, to: Point): Promise<void>;
  scroll(tabId: number, p: Point, dir: 'up'|'down'|'left'|'right', amount: number): Promise<{ moved: boolean }>;
  typeText(tabId: number, text: string): Promise<void>;
  pressKeys(tabId: number, chord: string, repeat: number): Promise<void>;
  // navigation and tabs
  navigate(tabId: number, target: string): Promise<{ url: string; title: string; loaded: boolean }>;
  listTabs(): Promise<TabInfo[]>;
  newTab(url?: string): Promise<TabInfo>;
  switchTab(tabId: number): Promise<void>;
  closeTab(tabId: number): Promise<void>;
  // state
  takeStateChanges(): StateChange[];                       // drains queued tab_opened / download_* events
  activeTabId(): number;
  release(): Promise<void>;                                // detach debugger everywhere
}

export interface PageTools {
  readPage(tabId: number, o: { filter: 'interactive'|'all'; depth: number; ref?: string; maxChars: number }): Promise<string>;
  pageText(tabId: number, maxChars: number): Promise<string>;
  resolveRef(tabId: number, ref: string): Promise<{ point: Point; role: string; name: string; sensitive: boolean }>;
  elementAt(tabId: number, p: Point): Promise<ElementSummary | null>;   // for consequential-action checks
  formInput(tabId: number, ref: string, value: string | boolean | number): Promise<string>;
  scrollTo(tabId: number, ref: string): Promise<void>;
}

export interface Permissions {
  check(req: PermissionRequest): Promise<PermissionDecision>;           // may await a UI prompt
}

export interface UiBridge {
  emit(e: HostToUiEvent): void;
  askUser(q: { question: string; options?: string[] }): Promise<string>;
  approvePlan(p: { domains: string[]; approach: string[] }): Promise<{ approved: boolean; feedback?: string }>;
}

export interface RunStore {
  save(run: PersistedRun): Promise<void>;
  load(runId: string): Promise<PersistedRun | undefined>;
}
```

---

## 5. Manifest

### 5.1 `manifest.json`

```json
{
  "manifest_version": 3,
  "name": "BrowserAgent",
  "description": "An AI agent that works in your browser, using the AI model you choose.",
  "version": "0.1.0",
  "minimum_chrome_version": "125",
  "icons": { "16": "icons/16.png", "48": "icons/48.png", "128": "icons/128.png" },
  "action": { "default_title": "Open BrowserAgent" },
  "side_panel": { "default_path": "sidepanel.html" },
  "options_ui": { "page": "options.html", "open_in_tab": true },
  "background": { "service_worker": "service-worker.js", "type": "module" },
  "permissions": [
    "sidePanel",
    "storage",
    "unlimitedStorage",
    "scripting",
    "debugger",
    "tabs",
    "tabGroups",
    "webNavigation",
    "downloads",
    "notifications",
    "alarms"
  ],
  "host_permissions": ["<all_urls>"],
  "commands": {
    "_execute_action": {
      "suggested_key": { "default": "Ctrl+Shift+Period", "mac": "Command+Shift+Period" },
      "description": "Open BrowserAgent"
    },
    "stop-agent": {
      "suggested_key": { "default": "Ctrl+Shift+Comma", "mac": "Command+Shift+Comma" },
      "description": "Stop the running agent"
    }
  }
}
```

### 5.2 Permission justification

Keep this table; it becomes the Chrome Web Store permission justification text (section 20).

| Permission | Why it is needed | Source / status |
|---|---|---|
| `sidePanel` | The chat UI lives in the side panel. Requires the `"side_panel"` manifest key with `default_path`. Chrome 114+. | `[Verified]` https://developer.chrome.com/docs/extensions/reference/api/sidePanel |
| `storage` | Settings, site grants, run state. | `[Verified]` https://developer.chrome.com/docs/extensions/reference/api/storage |
| `unlimitedStorage` | Conversations with screenshots exceed the 10 MB `storage.local` limit. | `[Verified]` same page: local limit is 10 MB unless `unlimitedStorage` is requested |
| `scripting` | Inject the page-tools content script on demand into the tab the agent is working in. | `[Recall]` verify https://developer.chrome.com/docs/extensions/reference/api/scripting |
| `debugger` | Send trusted mouse/keyboard events and capture screenshots through the Chrome DevTools Protocol. This is the same mechanism Claude's extension uses. | `[Verified]` https://developer.chrome.com/docs/extensions/reference/api/debugger |
| `tabs` | Read tab URL/title, create, update, close tabs. | `[Recall]` verify https://developer.chrome.com/docs/extensions/reference/api/tabs |
| `tabGroups` | Put agent-controlled tabs in a labelled, coloured group. | `[Recall]` verify https://developer.chrome.com/docs/extensions/reference/api/tabGroups |
| `webNavigation` | Detect navigation start/commit/complete for waits, the domain-change check and blocked-site interception. | `[Recall]` verify https://developer.chrome.com/docs/extensions/reference/api/webNavigation |
| `downloads` | Detect downloads started by agent actions, pause them for user confirmation, report them to the model. | `[Recall]` verify https://developer.chrome.com/docs/extensions/reference/api/downloads |
| `notifications` | Tell the user when a run needs approval or has finished while the panel is not visible. | `[Recall]` |
| `alarms` | Keep-alive fallback and (later) scheduled tasks. | `[Recall]` |
| `host_permissions: <all_urls>` | (a) inject the content script on any site the user sends the agent to; (b) call model APIs from the service worker without CORS failures, including user-supplied base URLs. | `[Verified]` service workers and extension pages can call remote servers when the host permission is granted; content scripts cannot: https://developer.chrome.com/docs/extensions/develop/concepts/network-requests |

Notes:
- The `debugger` permission produces the install warnings "Access the page debugger backend" and "Read and change all your data on the websites you visit". `[Verified]` https://developer.chrome.com/docs/extensions/mv2/permission-warnings. Because that warning is already shown, `<all_urls>` is not expected to add a further warning; `[Recall]` confirm by loading the packed extension and reading the install dialog.
- Alternative for a stricter store review `[Design]`: move `<all_urls>` to `optional_host_permissions`, keep only the built-in provider API hosts in `host_permissions`, and call `chrome.permissions.request({origins:[…]})` from a user gesture in the side panel the first time the agent needs a site. Implement the permission layer (section 12) so that this switch only changes one function (`ensureHostAccess(origin)`).
- Not requested in v1 (Claude's extension has them, this one does not need them yet): `system.display`, `declarativeNetRequestWithHostAccess`, `offscreen`, `nativeMessaging`. Add `offscreen` only if a feature needs DOM APIs the service worker lacks.
- From Chrome 148 the same APIs are also exposed under the `browser.*` namespace. `[Verified]` (debugger and sidePanel reference pages). Use `chrome.*` everywhere for compatibility with the minimum version.

### 5.3 Minimum Chrome version

- 125 is required for flat debugger sessions (`sessionId` in `chrome.debugger` commands and events). `[Verified]` https://developer.chrome.com/docs/extensions/reference/api/debugger
- `chrome.sidePanel.open()` needs Chrome 116+ and a user gesture; `sidePanel.onOpened` needs 141+, `sidePanel.onClosed` needs 142+. `[Verified]` https://developer.chrome.com/docs/extensions/reference/api/sidePanel. Feature-detect the two events; the reliable cross-version way to detect the panel closing is the `ui` port's `onDisconnect`. `[Recall]`

---

## 6. Canonical data model

Everything inside `core/` uses these provider-neutral types. Adapters convert at the edge.

```ts
// src/core/types.ts

export type Role = 'user' | 'assistant';

export type TextBlock      = { type: 'text'; text: string };
export type ImageBlock     = { type: 'image'; mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
                               data: string /* base64, no data: prefix */; width: number; height: number;
                               pruned?: false };
export type PrunedImage    = { type: 'image_pruned'; note: string };   // placeholder after compaction
export type ToolCallBlock  = { type: 'tool_call'; id: string; name: string; input: unknown;
                               providerMeta?: unknown };               // e.g. Gemini call id/signature
export type ToolResultBlock= { type: 'tool_result'; callId: string; name: string; isError: boolean;
                               content: Array<TextBlock | ImageBlock | PrunedImage> };
/** Opaque reasoning the provider requires us to send back unchanged
 *  (Anthropic thinking blocks, OpenAI reasoning items, Gemini thought steps with signatures). */
export type ReasoningBlock = { type: 'reasoning'; provider: string; raw: unknown; summary?: string };

export type Block = TextBlock | ImageBlock | PrunedImage | ToolCallBlock | ToolResultBlock | ReasoningBlock;

export interface Message { role: Role; blocks: Block[]; turnId: string; createdAt: number }

export interface ToolDef {
  name: string;
  description: string;
  parameters: JsonSchema;        // flat object schema, see section 7.1 rules
}

export interface ModelRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolDef[];
  maxOutputTokens: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  parallelToolCalls: boolean;
}

export type ModelStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }                 // display only
  | { type: 'tool_call_started'; id: string; name: string }   // for UI
  | { type: 'message_done'; message: Message;                 // fully assembled assistant message
      stopReason: 'end' | 'tool_calls' | 'max_tokens' | 'refusal' | 'other';
      usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number } }
  | { type: 'error'; error: ProviderError };

export interface Screenshot {
  image: ImageBlock;           // what is sent to the model
  cssWidth: number;            // viewport size in CSS px at capture time
  cssHeight: number;
  scale: number;               // image px per CSS px (image.width / cssWidth)
  url: string;                 // tab URL at capture time
  capturedAt: number;
}
```

Rules:
- An assistant `Message` is stored exactly once, complete, including every `ReasoningBlock` in original order. Never edit, reorder or drop reasoning blocks inside a turn that is still in context; several providers reject the request if you do (section 8).
- Tool results for all tool calls of one assistant turn go into one following `user` message, in the same order as the calls.
- Extra context the host wants to add (tab changes, reminders) is appended as a `TextBlock` in that same `user` message, after the tool results, wrapped in `<system_reminder>…</system_reminder>`.
