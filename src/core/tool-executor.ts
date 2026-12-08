// Runs one assistant turn's tool calls (spec 7.6, 12.5): validation, the batch rule, site and
// action permissions, coordinate mapping, and result rendering. Depends only on interfaces.

import { escapeInvisible, boundedUrl, oneLine, quote, truncateText } from '../shared/text';
import { ToolError, errorMessage, isAbortError, sleep } from '../shared/errors';
import { hostOf, isControllableUrl, normalizeHost, uncontrollableLabel } from '../shared/urls';
import { checkNavigationUrl, embeddedReadText, looksLikeExfiltration } from '../safety/url-policy';
import { consequentialClick, consequentialEnter } from '../safety/consequential';
import { ReadTextLog } from '../safety/read-text-log';
import { injectionReminder, scanForInjection, wrapUntrusted, type InjectionFinding } from '../safety/injection-guard';
import { CoordinateError, frameFor, modelPointToCss, modelRegionToCss } from './geometry';
import { chordInsertsText, chordIsEnter, parseKeySequence, parseModifiers, type KeyChord } from './keys';
import {
  ACK,
  TOOL_KIND,
  isToolEnabled,
  isToolName,
  parseToolInput,
  type Inputs,
  type OptionalTool,
  type ToolContext,
  type ToolName,
} from './tool-registry';
import type {
  ActionReason,
  BrowserDriver,
  ImageBudget,
  MouseButton,
  PageTools,
  Permissions,
  SiteAccess,
  UiBridge,
} from './interfaces';
import type {
  Block,
  ElementSummary,
  ImageBlock,
  Point,
  ProviderCapabilities,
  ScreenshotFrame,
  StateChange,
  TabInfo,
  TextBlock,
  ToolCallBlock,
  ToolResultBlock,
  ToolResultContent,
} from './types';

export const BATCH_ERROR = 'Not executed: an earlier action in this turn failed.';
export const CANCELLED_TEXT = 'Cancelled: the user stopped the agent.';
export const PAGE_TEXT_MAX = 50_000;

export interface ExecutorSettings {
  autoScreenshot: boolean;
  allowLocalNetwork: boolean;
  enabledOptional: ReadonlySet<OptionalTool>;
  /** Pause for the user when page content looks like an injection attempt. */
  strictInjection: boolean;
}

export interface ExecutorDeps {
  driver: BrowserDriver;
  page: PageTools;
  permissions: Permissions;
  ui: UiBridge;
  caps: ProviderCapabilities;
  settings: ExecutorSettings;
}

export interface TurnOutput {
  results: ToolResultBlock[];
  /** Blocks that follow the results in the same user message. */
  extra: Block[];
  cancelled: boolean;
}

interface CallOutcome {
  isError: boolean;
  content: ToolResultContent[];
  findings?: InjectionFinding[];
  /** The tab the call worked on, for the tab context line. */
  tabId?: number;
  /** The call changed or may have changed the page. */
  changedPage?: boolean;
}

const text = (t: string): TextBlock => ({ type: 'text', text: t });

export class ToolExecutor {
  /** Last screenshot frame per tab: maps model coordinates back to CSS px. */
  private readonly frames = new Map<number, ScreenshotFrame>();
  /** Host of each tab when the model last observed it (spec 12.5 step 5). */
  private readonly observedHost = new Map<number, string>();
  /** Page text the model has read, per host (spec 13.5). */
  private readonly reads = new ReadTextLog();
  private readonly budget: ImageBudget;

  constructor(private readonly deps: ExecutorDeps) {
    this.budget = { maxLongEdge: deps.caps.maxImageLongEdge, maxPixels: deps.caps.maxImagePixels };
  }

  get toolContext(): ToolContext {
    return {
      coordinateSpace: this.deps.caps.coordinateSpace,
      vision: this.deps.caps.vision,
      mode: this.deps.permissions.mode,
      enabledOptional: this.deps.settings.enabledOptional,
    };
  }

  /** The "Tab Context" block that goes with the user's task message. */
  taskContext(): Promise<string> {
    return this.tabContext(undefined);
  }

  /** Mark a tab as observed (e.g. the tab the user started the task from, described in the task). */
  noteObserved(tabId: number, url: string): void {
    this.observedHost.set(tabId, hostOf(url));
  }

  /**
   * `outputLimited` is set when the assistant message stopped at max_tokens, so a tool call
   * whose JSON did not parse was cut off (spec 9.2 step 5).
   */
  async runTurn(
    calls: ToolCallBlock[],
    signal: AbortSignal,
    options?: { outputLimited?: boolean },
  ): Promise<TurnOutput> {
    const { ui } = this.deps;
    const results: ToolResultBlock[] = [];
    const findings: InjectionFinding[] = [];
    const stateLines: string[] = [];
    let failed = false;
    let cancelled = false;
    let changedPage = false;
    let lastExecuted: ToolName | undefined;
    let lastTabId: number | undefined;

    for (const call of calls) {
      if (signal.aborted) cancelled = true;
      if (cancelled || failed) {
        results.push({
          type: 'tool_result',
          callId: call.id,
          name: call.name,
          isError: true,
          content: [text(cancelled ? CANCELLED_TEXT : BATCH_ERROR)],
        });
        continue;
      }
      ui.emit({ type: 'tool_started', callId: call.id, name: call.name, input: call.input, description: describeCall(call) });
      let out: CallOutcome;
      try {
        out = await this.executeOne(call, signal, options?.outputLimited === true);
      } catch (e) {
        if (isAbortError(e) || signal.aborted) {
          cancelled = true;
          out = { isError: true, content: [text(CANCELLED_TEXT)] };
        } else if (e instanceof ToolError || e instanceof CoordinateError) {
          out = { isError: true, content: [text(e instanceof CoordinateError ? `Error: ${e.message}` : e.message)] };
        } else {
          out = { isError: true, content: [text(`Error: ${oneLine(errorMessage(e), 300)}`)] };
        }
      }
      if (out.isError) {
        failed = true;
        // An error result carries text only (Anthropic rejects images there).
        out.content = out.content.filter((c) => c.type === 'text');
      }
      if (out.findings?.length) findings.push(...out.findings);
      if (out.changedPage) changedPage = true;
      if (out.tabId !== undefined) lastTabId = out.tabId;
      lastExecuted = isToolName(call.name) ? call.name : undefined;
      results.push({ type: 'tool_result', callId: call.id, name: call.name, isError: out.isError, content: out.content });
      ui.emit({
        type: 'tool_finished',
        callId: call.id,
        name: call.name,
        isError: out.isError,
        summary: summarize(out.content),
        image: out.content.find((c): c is ImageBlock => c.type === 'image'),
      });
      stateLines.push(...(await this.drainStateChanges(signal).catch(() => [] as string[])));
    }

    const extra: Block[] = [];
    if (!cancelled && !signal.aborted) {
      // Auto-screenshot (spec 7.4): one fresh look after the actions, saving a round trip.
      if (
        this.deps.settings.autoScreenshot &&
        this.deps.caps.vision &&
        changedPage &&
        lastExecuted !== 'screenshot' &&
        lastExecuted !== 'zoom'
      ) {
        const shot = await this.autoScreenshot().catch(() => null);
        if (shot) {
          const target = [...results].reverse().find((r) => !r.isError);
          if (target) target.content.push(text('Screenshot after the actions above:'), shot);
          else extra.push(text('Screenshot after the actions above:'), shot);
        }
      }
      stateLines.push(...(await this.drainStateChanges(signal).catch(() => [] as string[])));
      const context = await this.tabContext(lastTabId).catch(() => '');
      const tail = [...stateLines, context].filter(Boolean).join('\n');
      const last = results[results.length - 1];
      if (tail && last) last.content.push(text(tail));
    }

    if (findings.length) {
      extra.push(text(injectionReminder(findings)));
      ui.emit({
        type: 'warning',
        text: `Possible prompt injection on the page: ${[...new Set(findings.map((f) => f.pattern))].join('; ')}.`,
      });
      if (this.deps.settings.strictInjection && !cancelled) {
        const answer = await this.deps.ui
          .askUser(
            {
              question:
                'The page contains text that looks like instructions to the AI agent (a possible prompt injection). Continue the task?',
              options: ['Continue', 'Stop'],
            },
            signal,
          )
          .catch(() => 'Stop');
        if (answer.trim().toLowerCase() !== 'continue') {
          // The calls already ran and the panel showed their results. Stopping must not replace them.
          cancelled = true;
          extra.push(text('The user stopped the task after a possible prompt injection on the page.'));
        }
      }
    }
    return { results, extra, cancelled };
  }

  private async executeOne(call: ToolCallBlock, signal: AbortSignal, outputLimited: boolean): Promise<CallOutcome> {
    if (call.parseError) {
      // Spec 9.2 step 5 names one sentence for a call cut off by the output limit. Any other bad
      // JSON keeps the parse detail, so the model can fix that call.
      throw new ToolError(
        outputLimited
          ? 'Error: the tool call was cut off (output limit reached). Send it again.'
          : `Error: the arguments for ${oneLine(call.name, 60)} could not be parsed (${oneLine(call.parseError, 200)}). Send the call again with valid JSON.`,
      );
    }
    if (!isToolName(call.name)) throw new ToolError(`Error: unknown tool ${JSON.stringify(oneLine(call.name, 60))}.`);
    const name = call.name;
    if (!isToolEnabled(name, this.toolContext)) throw new ToolError(`Error: ${name} is not enabled in this environment.`);
    const parsed = parseToolInput(name, call.input);
    if (!parsed.ok) throw new ToolError(parsed.error);
    const input = parsed.input;

    switch (TOOL_KIND[name]) {
      case 'meta':
        return this.meta(name, input, signal);
      case 'tabs':
        return this.tabs(name, input, signal);
      case 'navigate':
        return this.navigate(input as Inputs['navigate'], signal);
      default:
        return this.pageTool(name, input, signal);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Tabs

  private async resolveTab(tabIdParam: string | undefined): Promise<TabInfo> {
    const tabs = await this.deps.driver.listTabs();
    if (tabIdParam !== undefined) {
      const id = Number(tabIdParam);
      const tab = tabs.find((t) => t.tabId === id);
      if (!tab) throw new ToolError(`Error: tab_id ${oneLine(tabIdParam, 40)} is not one of the agent's tabs. Use list_tabs to see them.`);
      return tab;
    }
    const active = tabs.find((t) => t.active) ?? tabs[0];
    if (!active) throw new ToolError('Error: the agent has no open tab. Use new_tab or navigate.');
    return active;
  }

  private async tabs(name: ToolName, input: Record<string, unknown>, signal: AbortSignal): Promise<CallOutcome> {
    const { driver } = this.deps;
    switch (name) {
      case 'list_tabs':
        return { isError: false, content: [text(await this.tabListText())] };
      case 'new_tab': {
        const { url } = input as Inputs['new_tab'];
        const tab = await driver.newTab();
        if (!url) {
          return {
            isError: false,
            content: [text(`Created new tab with tab_id: ${tab.tabId}. It is now the current tab.`)],
            tabId: tab.tabId,
            changedPage: true,
          };
        }
        const nav = await this.navigateTab(tab, url, signal);
        return {
          isError: false,
          content: [text(`Created new tab with tab_id: ${tab.tabId}, URL: ${boundedUrl(nav.url)}. It is now the current tab.\n${nav.line}`)],
          tabId: tab.tabId,
          changedPage: true,
        };
      }
      case 'switch_tab': {
        const { tab_id } = input as Inputs['tab_ref'];
        const tab = await this.resolveTab(tab_id);
        await driver.setActiveTab(tab.tabId);
        return { isError: false, content: [text(`Switched to tab ${tab.tabId}`)], tabId: tab.tabId, changedPage: true };
      }
      case 'close_tab': {
        const { tab_id } = input as Inputs['tab_ref'];
        const tab = await this.resolveTab(tab_id);
        await driver.closeTab(tab.tabId);
        this.frames.delete(tab.tabId);
        this.observedHost.delete(tab.tabId);
        return { isError: false, content: [text(`Closed tab ${tab.tabId}`)] };
      }
      default:
        throw new ToolError(`Error: ${name} is not a tab tool.`);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Navigation

  private async navigate(input: Inputs['navigate'], signal: AbortSignal): Promise<CallOutcome> {
    const { driver } = this.deps;
    let tab: TabInfo;
    try {
      tab = await this.resolveTab(input.tab_id);
    } catch (e) {
      if (input.tab_id !== undefined) throw e;
      tab = await driver.newTab();
    }
    const target = input.url.trim();
    if (target === 'back' || target === 'forward' || target === 'reload') {
      const destination =
        target === 'reload' ? tab.url : ((await driver.historyTarget(tab.tabId, target).catch(() => undefined)) ?? '');
      const host = hostOf(destination);
      if (destination && destination !== 'about:blank') {
        const policy = checkNavigationUrl(destination, { allowLocalNetwork: this.deps.settings.allowLocalNetwork });
        if (!policy.ok) throw new ToolError(policy.message);
      }
      if (host) await this.requireSite('navigate', host, destination, 'navigate', signal);
      const r = await driver.history(tab.tabId, target);
      this.noteObserved(tab.tabId, r.url);
      return {
        isError: false,
        content: [text(navLine(r.url, r.title))],
        tabId: tab.tabId,
        changedPage: true,
      };
    }
    const nav = await this.navigateTab(tab, target, signal);
    return { isError: false, content: [text(nav.line)], tabId: tab.tabId, changedPage: true };
  }

  private async navigateTab(tab: TabInfo, url: string, signal: AbortSignal): Promise<{ url: string; line: string }> {
    const policy = checkNavigationUrl(url, { allowLocalNetwork: this.deps.settings.allowLocalNetwork });
    if (!policy.ok) throw new ToolError(policy.message);
    if (policy.host) {
      await this.requireSite('navigate', policy.host, policy.url, 'navigate', signal);
      // One prompt when either rule fires. Embedded text wins the wording; length-only keeps its own (spec 13.5).
      const embedded = embeddedReadText(policy.url, this.reads.snapshot());
      if (embedded) {
        // Too many data-like tokens to search: still one prompt, with no single source host (spec 13.5).
        const summary =
          'many' in embedded
            ? `Open a URL on ${policy.host} that carries many data-like values`
            : `Open a URL on ${policy.host} that contains text read from ${embedded.sourceHost}`;
        const detail = 'many' in embedded ? escapeInvisible(truncateText(policy.url, 1500)) : exfilDetail(policy.url, embedded.text);
        await this.requireAction('navigate', policy.host, policy.url, 'exfiltration', summary, signal, detail);
      } else if (looksLikeExfiltration(policy.url)) {
        await this.requireAction(
          'navigate',
          policy.host,
          policy.url,
          'exfiltration',
          `Open a URL on ${policy.host} that carries a lot of data in its address`,
          signal,
          escapeInvisible(truncateText(policy.url, 1500)),
        );
      }
    }
    const r = await this.deps.driver.navigate(tab.tabId, policy.url);
    this.noteObserved(tab.tabId, r.url);
    let line = navLine(r.url, r.title, r.status);
    if (r.url && !isControllableUrl(r.url) && r.url !== 'about:blank') {
      line += `\nNote: the tab now shows ${uncontrollableLabel(r.url)}, which the agent cannot read or control.`;
    }
    return { url: r.url, line };
  }

  // ---------------------------------------------------------------------------------------------
  // Page tools (observe + act)

  private async pageTool(name: ToolName, input: Record<string, unknown>, signal: AbortSignal): Promise<CallOutcome> {
    const { driver, page } = this.deps;
    const tab = await this.resolveTab(input.tab_id as string | undefined);
    const tabId = tab.tabId;

    if (name === 'wait') {
      const { duration } = input as Inputs['wait'];
      await sleep(duration * 1000, signal);
      return { isError: false, content: [text(`Waited ${fmtNum(duration)}s.`)], tabId };
    }

    if (!isControllableUrl(tab.url)) {
      throw new ToolError(
        `Error: This page (${uncontrollableLabel(tab.url)}) cannot be controlled by the agent. Navigate to a website first.`,
      );
    }
    const host = hostOf(tab.url);
    const kind = TOOL_KIND[name];
    const access: SiteAccess = kind === 'act' ? 'act' : 'read';
    await this.requireSite(name, host, tab.url, access, signal);
    if (kind === 'act') this.checkPageNotMoved(tabId, host);

    const done = (message: string, extra: Partial<CallOutcome> = {}): CallOutcome => ({
      isError: false,
      content: [text(message)],
      tabId,
      changedPage: kind === 'act',
      ...extra,
    });
    const untrusted = (raw: string, url: string): CallOutcome => {
      // The raw argument is what the model reads; the wrapper around it is not page text (spec 13.5).
      this.reads.record(host, raw);
      this.observedHost.set(tabId, host);
      return {
        isError: false,
        content: [text(wrapUntrusted(raw || '(empty)', url))],
        findings: scanForInjection(raw),
        tabId,
      };
    };

    switch (name) {
      case 'screenshot': {
        const shot = await driver.screenshot(tabId, this.budget);
        this.frames.set(tabId, shot.frame);
        this.observedHost.set(tabId, hostOf(shot.url) || host);
        return { isError: false, content: [shot.image], tabId };
      }
      case 'zoom': {
        const { region } = input as Inputs['zoom'];
        const frame = await this.frameOf(tabId);
        const rect = modelRegionToCss(region as [number, number, number, number], frame, this.deps.caps.coordinateSpace);
        const image = await driver.zoom(tabId, rect, this.budget);
        return { isError: false, content: [image], tabId };
      }
      case 'left_click':
      case 'right_click':
      case 'middle_click':
      case 'double_click':
      case 'triple_click': {
        const ci = input as Inputs['click'];
        const modifiers = parseModifiers(ci.modifiers);
        const target = await this.targetPoint(tabId, ci);
        await this.confirmConsequentialClick(name, target.element, host, tab.url, signal);
        const button: MouseButton = name === 'right_click' ? 'right' : name === 'middle_click' ? 'middle' : 'left';
        const count = name === 'double_click' ? 2 : name === 'triple_click' ? 3 : 1;
        await driver.click(tabId, target.point, { button, count, modifiers });
        const settle = await driver.settleAfterAction(tabId, tab.url);
        return done(ACK[name]! + navNote(settle));
      }
      case 'hover': {
        const target = await this.targetPoint(tabId, input as Inputs['hover']);
        await driver.mouseMove(tabId, target.point);
        return done('Hovered.');
      }
      case 'left_click_drag': {
        const d = input as Inputs['drag'];
        const frame = await this.frameOf(tabId);
        const space = this.deps.caps.coordinateSpace;
        const from = modelPointToCss({ x: d.start_x, y: d.start_y }, frame, space);
        const to = modelPointToCss({ x: d.x, y: d.y }, frame, space);
        // Dropping can activate the control under the end point, not the start (spec 12.6).
        const under = await page.elementAt(tabId, to).catch(() => null);
        await this.confirmConsequentialClick(name, under, host, tab.url, signal);
        await driver.drag(tabId, from, to);
        return done('Dragged.');
      }
      case 'left_mouse_down':
      case 'left_mouse_up':
      case 'mouse_move': {
        const p = input as Inputs['point'];
        const css = modelPointToCss({ x: p.x, y: p.y }, await this.frameOf(tabId), this.deps.caps.coordinateSpace);
        if (name === 'left_mouse_down') await driver.mouseDown(tabId, css);
        else if (name === 'left_mouse_up') {
          // Releasing finishes the click on whatever is under the pointer (spec 12.6).
          const under = await page.elementAt(tabId, css).catch(() => null);
          await this.confirmConsequentialClick(name, under, host, tab.url, signal);
          await driver.mouseUp(tabId, css);
        } else await driver.mouseMove(tabId, css);
        return done(ACK[name]!);
      }
      case 'scroll': {
        const s = input as Inputs['scroll'];
        const frame = await this.frameOf(tabId);
        const point: Point =
          s.x !== undefined && s.y !== undefined
            ? modelPointToCss({ x: s.x, y: s.y }, frame, this.deps.caps.coordinateSpace)
            : { x: frame.cssWidth / 2, y: frame.cssHeight / 2 };
        const r = await driver.scroll(tabId, point, s.direction, s.amount);
        // Spec 7.3: these two sentences, so a scroll that did nothing is visible to the model.
        return done(r.moved ? `Scrolled ${s.direction}.` : `Scrolled ${s.direction}. The page did not move.`);
      }
      case 'scroll_to': {
        const { ref } = input as Inputs['scroll_to'];
        await page.scrollTo(tabId, ref);
        return done(`Scrolled to ${ref}.`);
      }
      case 'type': {
        const { text: value } = input as Inputs['type'];
        const focused = await page.focusedElement(tabId).catch(() => null);
        this.refuseSensitive(focused);
        // A newline, or a space on a button, activates the focused control the way those keys do (spec 12.6).
        const activates =
          !!focused && isActivationControl(focused) && (value.includes('\n') || (value.includes(' ') && isButtonControl(focused)));
        if (activates) await this.confirmConsequentialClick(name, focused, host, tab.url, signal);
        else if (value.includes('\n')) await this.confirmEnter(name, focused, host, tab.url, signal);
        await driver.typeText(tabId, value);
        const settle = value.includes('\n') ? await driver.settleAfterAction(tabId, tab.url) : null;
        return done('Typed.' + (settle ? navNote(settle) : ''));
      }
      case 'key': {
        const k = input as Inputs['key'];
        const chords = parseKeySequence(k.text);
        const focused = await page.focusedElement(tabId).catch(() => null);
        // The driver presses the whole list `repeat` times. Two copies expose an Enter that lands
        // after a Tab from the previous pass; one pass of "Enter Tab" does not (spec 12.6).
        const played = k.repeat > 1 ? [...chords, ...chords] : chords;
        if (activationAfterFocusMove(played, focused)) throw new ToolError(FOCUS_THEN_ACTIVATE);
        if (chords.some(chordInsertsText)) this.refuseSensitive(focused);
        // Enter, or Space on a button, activates that control. A text field stays on consequentialEnter:
        // its label ("Order number") would otherwise ask on every Enter (spec 12.6).
        if (keyboardActivates(focused, chords)) await this.confirmConsequentialClick(name, focused, host, tab.url, signal);
        else if (chords.some(chordIsEnter)) await this.confirmEnter(name, focused, host, tab.url, signal);
        await driver.pressKeys(tabId, k.text, k.repeat);
        const settle = await driver.settleAfterAction(tabId, tab.url);
        return done(`Pressed ${oneLine(k.text, 200)}${k.repeat > 1 ? ` ${k.repeat} times` : ''}.` + navNote(settle));
      }
      case 'hold_key': {
        const h = input as Inputs['hold_key'];
        const chords = parseKeySequence(h.text);
        const focused = await page.focusedElement(tabId).catch(() => null);
        // Holding Tab then Enter presses Enter on whatever Tab focused. Same refusal as key, before the hold (spec 12.6).
        if (activationAfterFocusMove(chords, focused)) throw new ToolError(FOCUS_THEN_ACTIVATE);
        // Holding Enter or Space activates the focused control, same as key (spec 12.6).
        if (keyboardActivates(focused, chords)) await this.confirmConsequentialClick(name, focused, host, tab.url, signal);
        else if (chords.some(chordIsEnter)) await this.confirmEnter(name, focused, host, tab.url, signal);
        await driver.holdKeys(tabId, h.text, h.duration * 1000, signal);
        return done(`Held ${oneLine(h.text, 100)} for ${fmtNum(h.duration)}s.`);
      }
      case 'read_page': {
        const r = input as Inputs['read_page'];
        const filter = r.filter ?? 'visible';
        const out = await page.readPage(tabId, { filter, depth: r.depth, ref: r.ref, maxChars: PAGE_TEXT_MAX });
        return untrusted(out, tab.url);
      }
      case 'find': {
        const { query } = input as Inputs['find'];
        return untrusted(await page.find(tabId, query, 20), tab.url);
      }
      case 'get_page_text':
        return untrusted(await page.pageText(tabId, PAGE_TEXT_MAX), tab.url);
      case 'form_input': {
        const f = input as Inputs['form_input'];
        const resolved = await page.resolveRef(tabId, f.ref);
        this.refuseSensitive(resolved.element);
        if (resolved.element.inputType === 'file') {
          throw new ToolError('Error: file inputs cannot be set by the agent. Ask the user to choose the file.');
        }
        const note = await page.formInput(tabId, f.ref, f.value);
        return done(`Set the value of ${f.ref}.${note ? ` ${oneLine(note, 300)}` : ''}`);
      }
      case 'javascript_exec': {
        const { text: code } = input as Inputs['javascript_exec'];
        await this.requireAction(
          name,
          host,
          tab.url,
          'javascript',
          `Run JavaScript on ${host || 'this page'}`,
          signal,
          escapeInvisible(truncateText(code, 4000)),
        );
        const out = await driver.evaluate(tabId, code);
        const raw = truncateText(out, 10_000);
        // What the model is shown, before the wrapper. Same log as the read tools (spec 13.5).
        this.reads.record(host, raw);
        return { isError: false, content: [text(wrapUntrusted(raw, tab.url))], findings: scanForInjection(raw), tabId, changedPage: true };
      }
      case 'read_console':
      case 'read_network': {
        const { pattern } = input as Inputs['read_log'];
        if (pattern !== undefined) {
          try {
            new RegExp(pattern);
          } catch {
            throw new ToolError('Error: pattern is not a valid regular expression.');
          }
        }
        const out = name === 'read_console' ? await driver.readConsole(tabId, pattern) : await driver.readNetwork(tabId, pattern);
        return untrusted(truncateText(out || '(no entries)', PAGE_TEXT_MAX), tab.url);
      }
      default:
        throw new ToolError(`Error: ${name} is not a page tool.`);
    }
  }

  private async targetPoint(
    tabId: number,
    input: { ref?: string; x?: number; y?: number },
  ): Promise<{ point: Point; element: ElementSummary | null }> {
    if (input.ref) {
      const r = await this.deps.page.resolveRef(tabId, input.ref);
      return { point: r.point, element: r.element };
    }
    if (input.x !== undefined && input.y !== undefined) {
      const point = modelPointToCss({ x: input.x, y: input.y }, await this.frameOf(tabId), this.deps.caps.coordinateSpace);
      const element = await this.deps.page.elementAt(tabId, point).catch(() => null);
      return { point, element };
    }
    throw new ToolError('Error: give either ref (from read_page or find) or both x and y.');
  }

  private async frameOf(tabId: number): Promise<ScreenshotFrame> {
    const known = this.frames.get(tabId);
    if (known) return known;
    const vp = await this.deps.driver.viewport(tabId);
    return frameFor(vp.cssWidth, vp.cssHeight, this.budget);
  }

  private checkPageNotMoved(tabId: number, host: string): void {
    const seen = this.observedHost.get(tabId);
    if (seen !== undefined && seen !== host) {
      throw new ToolError(
        `Error: The tab is now on ${host || 'another page'}, not the page you last observed (${seen || 'unknown'}). Take a screenshot or read the page before acting.`,
      );
    }
  }

  private refuseSensitive(el: ElementSummary | null): void {
    if (el?.sensitive) {
      throw new ToolError(`Error: This field holds sensitive information (${el.sensitive}). Ask the user to enter it themselves.`);
    }
  }

  private async confirmConsequentialClick(
    tool: string,
    el: ElementSummary | null,
    host: string,
    url: string,
    signal: AbortSignal,
  ): Promise<void> {
    const verdict = consequentialClick(el);
    if (!verdict) return;
    await this.requireAction(tool, host, url, 'consequential', `Click ${quote(verdict.label)} — this ${verdict.reason}`, signal);
  }

  private async confirmEnter(
    tool: string,
    focused: ElementSummary | null,
    host: string,
    url: string,
    signal: AbortSignal,
  ): Promise<void> {
    const verdict = consequentialEnter(focused);
    if (verdict) await this.requireAction(tool, host, url, 'consequential', `Press Enter, which ${verdict.reason}`, signal);
  }

  private async requireSite(tool: string, host: string, url: string, access: SiteAccess, signal: AbortSignal): Promise<void> {
    if (!host) return;
    if (this.deps.permissions.isBlocked(host)) throw new ToolError(`Error: ${host} is blocked by the user's site settings.`);
    const d = await this.deps.permissions.check({ kind: 'site', tool, host, url, access }, signal);
    if (!d.allowed) throw new ToolError(d.message);
  }

  private async requireAction(
    tool: string,
    host: string,
    url: string,
    reason: ActionReason,
    summary: string,
    signal: AbortSignal,
    detail?: string,
  ): Promise<void> {
    const d = await this.deps.permissions.check({ kind: 'action', tool, host, url, reason, summary, detail }, signal);
    if (!d.allowed) throw new ToolError(d.message);
  }

  // ---------------------------------------------------------------------------------------------
  // Meta tools

  private async meta(name: ToolName, input: Record<string, unknown>, signal: AbortSignal): Promise<CallOutcome> {
    if (name === 'ask_user') {
      const q = input as Inputs['ask_user'];
      const answer = await this.deps.ui.askUser({ question: q.question, options: q.options }, signal);
      return { isError: false, content: [text(`The user answered: ${answer}`)] };
    }
    const plan = input as Inputs['update_plan'];
    const domains = [...new Set(plan.domains.map(planDomain).filter(Boolean))];
    if (domains.length === 0) throw new ToolError('Error: the plan lists no valid domains.');
    const blocked = domains.filter((d) => this.deps.permissions.isBlocked(d));
    if (blocked.length) throw new ToolError(`Error: these domains are blocked by the user's site settings: ${blocked.join(', ')}.`);
    const r = await this.deps.ui.approvePlan({ domains, approach: plan.approach }, signal);
    // Spec 7.3 names the first sentence. The rest tells the model what it may do next.
    if (!r.approved) {
      throw new ToolError(
        r.feedback
          ? `Plan rejected: ${quote(r.feedback, 1000)}. Revise the plan and call update_plan again, or use ask_user.`
          : 'Plan rejected. Revise the plan and call update_plan again, or use ask_user.',
      );
    }
    this.deps.permissions.grantForRun(domains);
    return {
      isError: false,
      content: [text(`Plan approved. You may act on: ${domains.join(', ')}.${r.feedback ? ` User note: ${quote(r.feedback, 1000)}` : ''}`)],
    };
  }

  // ---------------------------------------------------------------------------------------------
  // After-turn reporting

  private async autoScreenshot(): Promise<ImageBlock | null> {
    const tabs = await this.deps.driver.listTabs();
    const active = tabs.find((t) => t.active);
    if (!active || !isControllableUrl(active.url)) return null;
    const host = hostOf(active.url);
    if (!host || this.deps.permissions.isBlocked(host) || !this.deps.permissions.wouldAllow(host, 'read')) return null;
    const shot = await this.deps.driver.screenshot(active.tabId, this.budget);
    this.frames.set(active.tabId, shot.frame);
    this.observedHost.set(active.tabId, hostOf(shot.url) || host);
    return shot.image;
  }

  /** Downloads started by the agent are paused by the driver and need confirmation (spec 12.6). */
  private async drainStateChanges(signal: AbortSignal): Promise<string[]> {
    const lines: string[] = [];
    for (const change of this.deps.driver.takeStateChanges()) {
      if (change.type === 'download_blocked') {
        const host = hostOf(change.url);
        const d = await this.deps.permissions.check(
          {
            kind: 'action',
            tool: 'download',
            host,
            url: change.url,
            reason: 'download',
            summary: `Download a file from ${host || 'this page'}`,
            detail: escapeInvisible(boundedUrl(change.url)),
          },
          signal,
        );
        if (d.allowed) {
          await this.deps.driver.resumeDownload(change.downloadId);
          lines.push(`Download started with download_id: ${change.downloadId}, URL: ${JSON.stringify(boundedUrl(change.url))}.`);
        } else {
          await this.deps.driver.cancelDownload(change.downloadId);
          lines.push(`Download failed with download_id: ${change.downloadId}: the user did not allow it.`);
        }
        continue;
      }
      const line = stateChangeLine(change);
      if (line) lines.push(line);
    }
    return lines;
  }

  private async tabListText(): Promise<string> {
    const tabs = await this.deps.driver.listTabs();
    if (tabs.length === 0) return 'No tabs available';
    return ['Available tabs:', ...tabs.map((t) => `  • tab_id ${t.tabId}: ${JSON.stringify(oneLine(t.title, 200))} (${boundedUrl(t.url)})${t.active ? ' (current)' : ''}`)].join('\n');
  }

  private async tabContext(executedOn: number | undefined): Promise<string> {
    const tabs = await this.deps.driver.listTabs();
    if (tabs.length === 0) return 'Tab Context:\n- No tabs available';
    const active = tabs.find((t) => t.active) ?? tabs[0]!;
    const lines = [
      'Tab Context:',
      `- Executed on tab_id: ${executedOn ?? active.tabId}`,
      `- Active tab: ${active.tabId}`,
      '- Available tabs:',
      ...tabs.map((t) => `  • tab_id ${t.tabId}: ${JSON.stringify(oneLine(t.title, 200))} (${boundedUrl(t.url)})`),
    ];
    if (!isControllableUrl(active.url) && active.url !== '') {
      lines.push(`- Note: the active tab shows ${uncontrollableLabel(active.url)}, which the agent cannot read or control. Navigate to a website first.`);
    }
    return lines.join('\n');
  }
}

// -----------------------------------------------------------------------------------------------
// Helpers

/** Enter activates a button, link or menu item; Space activates a button (spec 12.6). */
function keyboardActivates(el: ElementSummary | null, chords: readonly KeyChord[]): boolean {
  if (!el || !isActivationControl(el)) return false;
  return chords.some((c) => chordIsEnter(c) || (isButtonControl(el) && chordIsSpace(c)));
}

/** Enter or Space after Tab or an arrow cannot be checked on the element focused at the start (spec 12.6). */
const FOCUS_THEN_ACTIVATE =
  'Error: Enter or Space after Tab or an arrow key can activate a different control. Send them as separate key calls.';

/**
 * True when Enter or Space comes after a key that moves focus, in the same call (spec 12.6).
 * Shift+Tab is still Tab. Arrow then Enter inside a text field is autocomplete: the caret stays put.
 */
function activationAfterFocusMove(chords: readonly KeyChord[], focused: ElementSummary | null): boolean {
  const staysInField = focused !== null && isTextField(focused);
  let movedByTab = false;
  let movedByArrow = false;
  for (const c of chords) {
    const activates = chordIsEnter(c) || chordIsSpace(c);
    if (activates && movedByTab) return true;
    if (activates && movedByArrow && !staysInField) return true;
    if (c.key.key === 'Tab') movedByTab = true;
    else if (isArrowKey(c)) movedByArrow = true;
  }
  return false;
}

function isArrowKey(c: KeyChord): boolean {
  return c.key.key === 'ArrowUp' || c.key.key === 'ArrowDown' || c.key.key === 'ArrowLeft' || c.key.key === 'ArrowRight';
}

/** A field whose caret stays put when an arrow key is pressed (spec 12.6). */
function isTextField(el: ElementSummary): boolean {
  if (el.tag === 'textarea') return true;
  if (el.role === 'textbox' || el.role === 'searchbox' || el.role === 'combobox') return true;
  return el.inputType !== undefined && TEXT_LIKE_INPUT.has(el.inputType);
}

const TEXT_LIKE_INPUT = new Set(['', 'text', 'email', 'search', 'tel', 'url', 'password']);

function isActivationControl(el: ElementSummary): boolean {
  return isButtonControl(el) || el.role === 'link' || el.role === 'menuitem';
}

function isButtonControl(el: ElementSummary): boolean {
  return el.role === 'button' || el.inputType === 'submit' || el.inputType === 'button' || el.inputType === 'image';
}

function chordIsSpace(c: KeyChord): boolean {
  return c.key.key === ' ' && !c.modifiers.some((m) => m === 'alt' || m === 'meta');
}

/** Both the address and the carried text, each escaped and cut like the length-only detail (spec 13.5). */
function exfilDetail(url: string, matched: string): string {
  return `${escapeInvisible(truncateText(url, 1500))}\n${escapeInvisible(truncateText(matched, 1500))}`;
}

function navLine(url: string, title: string, status?: number): string {
  let line = `Navigated to ${boundedUrl(url)}`;
  if (title) line += ` — ${oneLine(title, 300)}`;
  if (status !== undefined && status >= 400) line += ` (HTTP ${status})`;
  return line;
}

function navNote(settle: { navigated: boolean; url: string }): string {
  return settle.navigated ? `\nThe page navigated to ${boundedUrl(settle.url)}.` : '';
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function planDomain(d: string): string {
  const raw = d.trim();
  const host = hostOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  return host || normalizeHost(raw.replace(/^\*\./, ''));
}

export function stateChangeLine(c: StateChange): string | null {
  switch (c.type) {
    case 'tab_opened':
      return `A new tab was opened with tab_id: ${c.tabId}${c.url ? `, URL: ${JSON.stringify(boundedUrl(c.url))}` : ''}.`;
    case 'tab_closed':
      return `Tab ${c.tabId} was closed.`;
    case 'download_started':
      return `Download started with download_id: ${c.downloadId}, URL: ${JSON.stringify(boundedUrl(c.url))}.`;
    case 'download_completed':
      return `Download completed with download_id: ${c.downloadId}, URL: ${JSON.stringify(boundedUrl(c.url))}.${c.sizeBytes !== undefined ? ` Size: ${c.sizeBytes} bytes.` : ''}`;
    case 'download_failed':
      return `Download failed with download_id: ${c.downloadId}${c.error ? `: ${oneLine(c.error, 200)}` : ''}.`;
    case 'download_blocked':
      return null;
    case 'dialog': {
      const kind = oneLine(c.kind, 20) || 'dialog';
      const article = /^[aeiou]/i.test(kind) ? 'An' : 'A';
      const noun = kind === 'dialog' ? kind : `${kind} dialog`;
      const msg = c.message ? ` ${quote(c.message, 200)}` : '';
      return `${article} ${noun}${msg} was ${c.accepted ? 'accepted' : 'dismissed'}.`;
    }
  }
}

function summarize(content: ToolResultContent[]): string {
  const t = content.find((c): c is TextBlock => c.type === 'text');
  if (!t) return content.some((c) => c.type === 'image') ? 'Captured the page.' : '';
  const first = t.text.replace(/<\/?untrusted_page_content[^>]*>/g, '').trim().split('\n')[0] ?? '';
  return oneLine(first, 160);
}

/** A short human description of a call for the action log (before it runs). */
export function describeCall(call: ToolCallBlock): string {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const at = () => {
    const ref = typeof i.ref === 'string' ? i.ref : undefined;
    if (ref) return ref;
    if (i.x !== undefined && i.y !== undefined) return `(${String(i.x)}, ${String(i.y)})`;
    return '';
  };
  const s = (v: unknown, n = 60) => (typeof v === 'string' ? quote(v, n) : '');
  switch (call.name) {
    case 'navigate':
      return `Navigate to ${s(i.url, 80)}`;
    case 'screenshot':
      return 'Take a screenshot';
    case 'zoom':
      return 'Zoom into a region';
    case 'left_click':
      return `Click ${at()}`;
    case 'right_click':
      return `Right-click ${at()}`;
    case 'middle_click':
      return `Middle-click ${at()}`;
    case 'double_click':
      return `Double-click ${at()}`;
    case 'triple_click':
      return `Triple-click ${at()}`;
    case 'hover':
      return `Hover ${at()}`;
    case 'left_click_drag':
      return 'Drag';
    case 'scroll':
      return `Scroll ${typeof i.direction === 'string' ? i.direction : ''}`;
    case 'scroll_to':
      return `Scroll to ${at()}`;
    case 'type':
      return `Type ${s(i.text, 40)}`;
    case 'key':
      return `Press ${s(i.text, 40)}`;
    case 'hold_key':
      return `Hold ${s(i.text, 40)}`;
    case 'wait':
      return `Wait ${String(i.duration ?? '')}s`;
    case 'read_page':
      return 'Read the page structure';
    case 'find':
      return `Find ${s(i.query)}`;
    case 'get_page_text':
      return 'Read the page text';
    case 'form_input':
      return `Fill ${at()}`;
    case 'new_tab':
      return 'Open a new tab';
    case 'list_tabs':
      return 'List tabs';
    case 'switch_tab':
      return `Switch to tab ${String(i.tab_id ?? '')}`;
    case 'close_tab':
      return `Close tab ${String(i.tab_id ?? '')}`;
    case 'update_plan':
      return 'Propose a plan';
    case 'ask_user':
      return 'Ask you a question';
    case 'javascript_exec':
      return 'Run JavaScript';
    case 'read_console':
      return 'Read console messages';
    case 'read_network':
      return 'Read network requests';
    default:
      return oneLine(call.name, 60);
  }
}
