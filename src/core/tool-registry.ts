// Canonical tools (spec 7). Names and semantics mirror Anthropic's browser_toolset_20260801 so a
// native-toolset mode can be added later; parameters are flat so every provider accepts them.

import { z } from 'zod';
import type { CoordinateSpace, JsonSchema, JsonSchemaProperty, PermissionMode, ToolDef } from './types';

export const TOOL_NAMES = [
  'navigate',
  'screenshot',
  'zoom',
  'left_click',
  'right_click',
  'middle_click',
  'double_click',
  'triple_click',
  'hover',
  'left_click_drag',
  'left_mouse_down',
  'left_mouse_up',
  'mouse_move',
  'scroll',
  'scroll_to',
  'type',
  'key',
  'hold_key',
  'wait',
  'read_page',
  'find',
  'get_page_text',
  'form_input',
  'new_tab',
  'list_tabs',
  'switch_tab',
  'close_tab',
  'update_plan',
  'ask_user',
  'javascript_exec',
  'read_console',
  'read_network',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** observe: reads the page; act: changes it; navigate; tabs; meta: talks to the user. */
export type ToolKind = 'observe' | 'act' | 'navigate' | 'tabs' | 'meta';

export const OPTIONAL_TOOLS = ['javascript_exec', 'read_console', 'read_network'] as const;
export type OptionalTool = (typeof OPTIONAL_TOOLS)[number];

export const TOOL_KIND: Record<ToolName, ToolKind> = {
  navigate: 'navigate',
  screenshot: 'observe',
  zoom: 'observe',
  left_click: 'act',
  right_click: 'act',
  middle_click: 'act',
  double_click: 'act',
  triple_click: 'act',
  hover: 'act',
  left_click_drag: 'act',
  left_mouse_down: 'act',
  left_mouse_up: 'act',
  mouse_move: 'act',
  scroll: 'act',
  scroll_to: 'act',
  type: 'act',
  key: 'act',
  hold_key: 'act',
  wait: 'observe',
  read_page: 'observe',
  find: 'observe',
  get_page_text: 'observe',
  form_input: 'act',
  new_tab: 'tabs',
  list_tabs: 'tabs',
  switch_tab: 'tabs',
  close_tab: 'tabs',
  update_plan: 'meta',
  ask_user: 'meta',
  javascript_exec: 'act',
  read_console: 'observe',
  read_network: 'observe',
};

/** Acknowledgement texts (Anthropic SDK browser-toolset-members.ts, verified 2026-12-07). */
export const ACK: Partial<Record<ToolName, string>> = {
  left_click: 'Clicked.',
  right_click: 'Right-clicked.',
  middle_click: 'Middle-clicked.',
  double_click: 'Double-clicked.',
  triple_click: 'Triple-clicked.',
  hover: 'Hovered.',
  left_click_drag: 'Dragged.',
  left_mouse_down: 'Mouse button pressed.',
  left_mouse_up: 'Mouse button released.',
  mouse_move: 'Moved the mouse.',
};

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

// ---------------------------------------------------------------------------------------------
// Input parsing: lenient on shape (accepts the toolset's nested targets, coordinate arrays,
// numeric strings), strict on meaning.

const num = () =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v),
    z.number().finite(),
  );
const int = (min: number, max: number) => num().pipe(z.number().int().min(min).max(max));
const tabId = z
  .preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().trim().min(1))
  .optional();
const ref = z.string().trim().min(1);

const Schemas = {
  navigate: z.object({ url: z.string().min(1), tab_id: tabId }),
  screenshot: z.object({ tab_id: tabId }),
  zoom: z.object({ region: z.array(num()).length(4), tab_id: tabId }),
  click: z.object({
    ref: ref.optional(),
    x: num().optional(),
    y: num().optional(),
    modifiers: z.string().optional(),
    tab_id: tabId,
  }),
  hover: z.object({ ref: ref.optional(), x: num().optional(), y: num().optional(), tab_id: tabId }),
  drag: z.object({ start_x: num(), start_y: num(), x: num(), y: num(), tab_id: tabId }),
  point: z.object({ x: num(), y: num(), tab_id: tabId }),
  scroll: z.object({
    direction: z.enum(['up', 'down', 'left', 'right']),
    amount: int(1, 10).default(3),
    x: num().optional(),
    y: num().optional(),
    tab_id: tabId,
  }),
  scroll_to: z.object({ ref, tab_id: tabId }),
  type: z.object({ text: z.string(), tab_id: tabId }),
  key: z.object({ text: z.string().trim().min(1), repeat: int(1, 100).default(1), tab_id: tabId }),
  hold_key: z.object({ text: z.string().trim().min(1), duration: num().pipe(z.number().min(0).max(30)), tab_id: tabId }),
  wait: z.object({ duration: num().pipe(z.number().min(0).max(30)), tab_id: tabId }),
  read_page: z.object({
    filter: z.enum(['interactive', 'all', 'visible']).optional(),
    depth: int(1, 40).default(15),
    ref: ref.optional(),
    tab_id: tabId,
  }),
  find: z.object({ query: z.string().trim().min(1), tab_id: tabId }),
  get_page_text: z.object({ tab_id: tabId }),
  form_input: z.object({ ref, value: z.union([z.string(), z.number(), z.boolean()]), tab_id: tabId }),
  new_tab: z.object({ url: z.string().min(1).optional() }),
  list_tabs: z.object({}),
  tab_ref: z.object({ tab_id: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().trim().min(1)) }),
  update_plan: z.object({
    domains: z.array(z.string().trim().min(1)).min(1).max(50),
    approach: z.array(z.string().trim().min(1)).min(1).max(30),
  }),
  ask_user: z.object({ question: z.string().trim().min(1), options: z.array(z.string()).max(10).optional() }),
  javascript_exec: z.object({ text: z.string().min(1), tab_id: tabId }),
  read_log: z.object({ pattern: z.string().optional(), tab_id: tabId }),
};

export type ClickInput = z.infer<typeof Schemas.click>;
export type ParsedInput = { [K in keyof typeof Schemas]: z.infer<(typeof Schemas)[K]> }[keyof typeof Schemas];

const SCHEMA_FOR: Record<ToolName, z.ZodType> = {
  navigate: Schemas.navigate,
  screenshot: Schemas.screenshot,
  zoom: Schemas.zoom,
  left_click: Schemas.click,
  right_click: Schemas.click,
  middle_click: Schemas.click,
  double_click: Schemas.click,
  triple_click: Schemas.click,
  hover: Schemas.hover,
  left_click_drag: Schemas.drag,
  left_mouse_down: Schemas.point,
  left_mouse_up: Schemas.point,
  mouse_move: Schemas.point,
  scroll: Schemas.scroll,
  scroll_to: Schemas.scroll_to,
  type: Schemas.type,
  key: Schemas.key,
  hold_key: Schemas.hold_key,
  wait: Schemas.wait,
  read_page: Schemas.read_page,
  find: Schemas.find,
  get_page_text: Schemas.get_page_text,
  form_input: Schemas.form_input,
  new_tab: Schemas.new_tab,
  list_tabs: Schemas.list_tabs,
  switch_tab: Schemas.tab_ref,
  close_tab: Schemas.tab_ref,
  update_plan: Schemas.update_plan,
  ask_user: Schemas.ask_user,
  javascript_exec: Schemas.javascript_exec,
  read_console: Schemas.read_log,
  read_network: Schemas.read_log,
};

export interface Inputs {
  navigate: z.infer<typeof Schemas.navigate>;
  screenshot: z.infer<typeof Schemas.screenshot>;
  zoom: z.infer<typeof Schemas.zoom>;
  click: z.infer<typeof Schemas.click>;
  hover: z.infer<typeof Schemas.hover>;
  drag: z.infer<typeof Schemas.drag>;
  point: z.infer<typeof Schemas.point>;
  scroll: z.infer<typeof Schemas.scroll>;
  scroll_to: z.infer<typeof Schemas.scroll_to>;
  type: z.infer<typeof Schemas.type>;
  key: z.infer<typeof Schemas.key>;
  hold_key: z.infer<typeof Schemas.hold_key>;
  wait: z.infer<typeof Schemas.wait>;
  read_page: z.infer<typeof Schemas.read_page>;
  find: z.infer<typeof Schemas.find>;
  get_page_text: z.infer<typeof Schemas.get_page_text>;
  form_input: z.infer<typeof Schemas.form_input>;
  new_tab: z.infer<typeof Schemas.new_tab>;
  tab_ref: z.infer<typeof Schemas.tab_ref>;
  update_plan: z.infer<typeof Schemas.update_plan>;
  ask_user: z.infer<typeof Schemas.ask_user>;
  javascript_exec: z.infer<typeof Schemas.javascript_exec>;
  read_log: z.infer<typeof Schemas.read_log>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Rewrites alternative shapes models commonly send into the flat canonical shape. */
export function normalizeToolInput(name: ToolName, input: unknown): unknown {
  let obj: Record<string, unknown>;
  if (typeof input === 'string') {
    try {
      const parsed: unknown = JSON.parse(input);
      obj = isRecord(parsed) ? { ...parsed } : {};
    } catch {
      obj = {};
    }
  } else if (isRecord(input)) {
    obj = { ...input };
  } else {
    obj = {};
  }
  // Never let prototype keys through (Anthropic SDK guidance).
  for (const k of ['__proto__', 'constructor', 'prototype']) delete obj[k];

  const takePoint = (v: unknown): { x: unknown; y: unknown } | undefined => {
    if (Array.isArray(v) && v.length === 2) return { x: v[0], y: v[1] };
    if (isRecord(v) && 'x' in v && 'y' in v) return { x: v.x, y: v.y };
    return undefined;
  };

  if (name === 'left_click_drag') {
    const from = takePoint(obj.from) ?? takePoint(obj.start_coordinate) ?? takePoint(obj.start);
    if (from && obj.start_x === undefined) Object.assign(obj, { start_x: from.x, start_y: from.y });
    const to = takePoint(obj.target) ?? takePoint(obj.coordinate) ?? takePoint(obj.to) ?? takePoint(obj.end);
    if (to && obj.x === undefined) Object.assign(obj, { x: to.x, y: to.y });
    for (const k of ['from', 'start_coordinate', 'start', 'target', 'coordinate', 'to', 'end']) delete obj[k];
    return obj;
  }

  // target: {type:'ref', ref} | {type:'coordinate', x, y} | 'ref_3'
  const target = obj.target;
  if (typeof target === 'string' && obj.ref === undefined) obj.ref = target;
  if (isRecord(target)) {
    if (typeof target.ref === 'string' && obj.ref === undefined) obj.ref = target.ref;
    const p = takePoint(target);
    if (p && obj.x === undefined) Object.assign(obj, { x: p.x, y: p.y });
  }
  delete obj.target;
  const coord = takePoint(obj.coordinate);
  if (coord && obj.x === undefined) Object.assign(obj, { x: coord.x, y: coord.y });
  delete obj.coordinate;
  if (obj.ref === undefined && typeof obj.element === 'string') obj.ref = obj.element;
  delete obj.element;
  if (typeof obj.ref === 'string') {
    const m = /^\[?(ref_\d+)\]?$/.exec(obj.ref.trim());
    if (m) obj.ref = m[1];
  }

  if (name === 'scroll') {
    if (obj.direction === undefined && obj.scroll_direction !== undefined) obj.direction = obj.scroll_direction;
    if (obj.amount === undefined && obj.scroll_amount !== undefined) obj.amount = obj.scroll_amount;
    delete obj.scroll_direction;
    delete obj.scroll_amount;
  }
  if (name === 'zoom' && typeof obj.region === 'string') {
    try {
      obj.region = JSON.parse(obj.region);
    } catch {
      /* left as is: validation reports it */
    }
  }
  if ((name === 'update_plan' || name === 'ask_user') && typeof obj.domains === 'string') {
    obj.domains = obj.domains.split(/[\s,]+/).filter(Boolean);
  }
  return obj;
}

export type ParseResult = { ok: true; input: Record<string, unknown> } | { ok: false; error: string };

export function parseToolInput(name: ToolName, input: unknown): ParseResult {
  const normalized = normalizeToolInput(name, input);
  const result = SCHEMA_FOR[name].safeParse(normalized);
  if (result.success) return { ok: true, input: result.data as Record<string, unknown> };
  const issues = result.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? i.path.join('.') : 'input'}: ${i.message}`)
    .join('; ');
  return { ok: false, error: `Error: invalid input for ${name}: ${issues}` };
}

// ---------------------------------------------------------------------------------------------
// Model-facing definitions

export interface ToolContext {
  coordinateSpace: CoordinateSpace;
  vision: boolean;
  mode: PermissionMode;
  enabledOptional: ReadonlySet<OptionalTool>;
}

const TAB_ID: JsonSchemaProperty = {
  type: 'string',
  description: 'Tab to act on, from the tab list. Default: the active tab.',
};

function coordSentence(space: CoordinateSpace): string {
  return space === 'normalized_1000'
    ? 'x and y are normalized to 0-1000 across the most recent screenshot of the tab (0,0 is the top-left corner, 1000,1000 the bottom-right).'
    : 'x and y are pixel coordinates in the most recent screenshot of the tab, with the origin at the top-left.';
}

function xy(space: CoordinateSpace, what = 'Point'): Record<string, JsonSchemaProperty> {
  const unit = space === 'normalized_1000' ? '0-1000 normalized' : 'screenshot pixels';
  return {
    x: { type: 'number', description: `${what} x (${unit}).` },
    y: { type: 'number', description: `${what} y (${unit}).` },
  };
}

function obj(properties: Record<string, JsonSchemaProperty>, required: string[] = []): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

const REF_PROP: JsonSchemaProperty = {
  type: 'string',
  description: 'Element reference from read_page or find, e.g. "ref_12".',
};

function clickDef(name: ToolName, verb: string, ctx: ToolContext): ToolDef {
  return {
    name,
    description:
      `${verb} an element, given either its ref from read_page/find (preferred) or a point (x and y). ` +
      `${coordSentence(ctx.coordinateSpace)} Optional modifiers hold keys during the click, joined with "+", e.g. "ctrl", "shift", "cmd+shift".`,
    parameters: obj({
      ref: REF_PROP,
      ...xy(ctx.coordinateSpace),
      modifiers: { type: 'string', description: 'Keys to hold, e.g. "shift" or "ctrl+shift". Default: none.' },
      tab_id: TAB_ID,
    }),
  };
}

function definition(name: ToolName, ctx: ToolContext): ToolDef {
  const space = ctx.coordinateSpace;
  switch (name) {
    case 'navigate':
      return {
        name,
        description:
          'Load a URL in the tab, or go "back", "forward" or "reload" in its history. A URL without a scheme gets https://. Only http and https URLs are allowed. Returns the final URL and page title.',
        parameters: obj({ url: { type: 'string', description: 'The URL, or "back", "forward" or "reload".' }, tab_id: TAB_ID }, ['url']),
      };
    case 'screenshot':
      return {
        name,
        description:
          'Capture the visible part of the tab (the viewport) as an image. Use it to check the page visually and to find coordinates; use read_page or find to get element refs.',
        parameters: obj({ tab_id: TAB_ID }),
      };
    case 'zoom':
      return {
        name,
        description: `Return an enlarged image of a region of the current viewport, to read small text or inspect icons. region is [x0, y0, x1, y1] in the same coordinate space as screenshots (${space === 'normalized_1000' ? '0-1000 normalized' : 'screenshot pixels'}). Coordinates you send later stay in full-screenshot space.`,
        parameters: obj(
          {
            region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1]' },
            tab_id: TAB_ID,
          },
          ['region'],
        ),
      };
    case 'left_click':
      return clickDef(name, 'Left-click', ctx);
    case 'right_click':
      return clickDef(name, 'Right-click', ctx);
    case 'middle_click':
      return clickDef(name, 'Middle-click', ctx);
    case 'double_click':
      return clickDef(name, 'Double-click', ctx);
    case 'triple_click':
      return clickDef(name, 'Triple-click (selects a paragraph or a whole field)', ctx);
    case 'hover':
      return {
        name,
        description: `Move the mouse over an element (ref, preferred) or a point (x and y) without clicking, e.g. to open a menu. ${coordSentence(space)}`,
        parameters: obj({ ref: REF_PROP, ...xy(space), tab_id: TAB_ID }),
      };
    case 'left_click_drag':
      return {
        name,
        description: `Press the left mouse button at (start_x, start_y), drag to (x, y) and release. ${coordSentence(space)}`,
        parameters: obj(
          {
            start_x: { type: 'number', description: 'Start x.' },
            start_y: { type: 'number', description: 'Start y.' },
            ...xy(space, 'End'),
            tab_id: TAB_ID,
          },
          ['start_x', 'start_y', 'x', 'y'],
        ),
      };
    case 'left_mouse_down':
    case 'left_mouse_up':
    case 'mouse_move': {
      const what =
        name === 'left_mouse_down'
          ? 'Press and hold the left mouse button at a point (pair with left_mouse_up for custom drags).'
          : name === 'left_mouse_up'
            ? 'Release the left mouse button at a point.'
            : 'Move the mouse pointer to a point without clicking.';
      return { name, description: `${what} ${coordSentence(space)}`, parameters: obj({ ...xy(space), tab_id: TAB_ID }, ['x', 'y']) };
    }
    case 'scroll':
      return {
        name,
        description: `Scroll with the mouse wheel at a point (default: the centre of the viewport). Scroll inside a specific panel or list by giving a point over it. ${coordSentence(space)}`,
        parameters: obj(
          {
            direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction.' },
            amount: { type: 'integer', minimum: 1, maximum: 10, description: 'Wheel notches, 1-10 (about 100 px each). Default 3.' },
            ...xy(space, 'Scroll point'),
            tab_id: TAB_ID,
          },
          ['direction'],
        ),
      };
    case 'scroll_to':
      return {
        name,
        description: 'Scroll an element (by ref) into view.',
        parameters: obj({ ref: REF_PROP, tab_id: TAB_ID }, ['ref']),
      };
    case 'type':
      return {
        name,
        description:
          'Type text into the focused element (click the field first). "\\n" presses Enter and "\\t" presses Tab. Never type passwords, payment card numbers or one-time codes: ask the user to enter those.',
        parameters: obj({ text: { type: 'string', description: 'The text to type.' }, tab_id: TAB_ID }, ['text']),
      };
    case 'key':
      return {
        name,
        description:
          'Press a key or key combination. Join modifiers with "+" (e.g. "ctrl+a", "cmd+shift+p") and separate a sequence with spaces (e.g. "Backspace Backspace"). Names: Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space, F1-F12, or a single character.',
        parameters: obj(
          {
            text: { type: 'string', description: 'Key, chord, or space-separated sequence.' },
            repeat: { type: 'integer', minimum: 1, maximum: 100, description: 'How many times to press it. Default 1.' },
            tab_id: TAB_ID,
          },
          ['text'],
        ),
      };
    case 'hold_key':
      return {
        name,
        description: 'Hold a key or chord down for a number of seconds (max 30), then release it.',
        parameters: obj(
          {
            text: { type: 'string', description: 'Key or chord, as for key.' },
            duration: { type: 'number', minimum: 0, maximum: 30, description: 'Seconds to hold.' },
            tab_id: TAB_ID,
          },
          ['text', 'duration'],
        ),
      };
    case 'wait':
      return {
        name,
        description: 'Wait for a number of seconds (max 30), e.g. for a page to finish loading.',
        parameters: obj({ duration: { type: 'number', minimum: 0, maximum: 30, description: 'Seconds to wait.' }, tab_id: TAB_ID }, ['duration']),
      };
    case 'read_page':
      return {
        name,
        description:
          'Return the accessibility tree of the page: one line per element with its role, name, state and a ref such as [ref_7] that other tools accept. By default only elements in the viewport are listed; filter "all" includes the whole page, "interactive" only controls and links. Output is capped at 50,000 characters: narrow it with ref (a subtree) or a smaller depth. Refs stay valid until the page navigates.',
        parameters: obj({
          filter: { type: 'string', enum: ['interactive', 'all'], description: 'Default: visible elements of every kind.' },
          depth: { type: 'integer', minimum: 1, maximum: 40, description: 'Maximum tree depth. Default 15.' },
          ref: { type: 'string', description: 'Read only the subtree of this element.' },
          tab_id: TAB_ID,
        }),
      };
    case 'find':
      return {
        name,
        description:
          'Find elements matching a short description (e.g. "search box", "add to cart button", "email field"). Returns up to 20 matches with refs, best first, in the read_page format.',
        parameters: obj({ query: { type: 'string', description: 'What to look for.' }, tab_id: TAB_ID }, ['query']),
      };
    case 'get_page_text':
      return {
        name,
        description:
          'Return the readable text of the page, preferring the main article or content area. Best for articles, documentation and search results. Capped at 50,000 characters.',
        parameters: obj({ tab_id: TAB_ID }),
      };
    case 'form_input':
      return {
        name,
        description:
          'Set the value of a form field by ref: text inputs and textareas take the text; checkboxes and radio buttons take "true" or "false"; selects take an option value or its visible text. Fields for passwords, payment cards and one-time codes are refused.',
        parameters: obj({ ref: REF_PROP, value: { type: 'string', description: 'The value to set.' }, tab_id: TAB_ID }, ['ref', 'value']),
      };
    case 'new_tab':
      return {
        name,
        description: 'Open a new tab in the agent\'s tab group, optionally loading a URL, and make it the active tab.',
        parameters: obj({ url: { type: 'string', description: 'URL to load. Default: an empty tab.' } }),
      };
    case 'list_tabs':
      return { name, description: 'List the agent\'s tabs with their tab_id, title and URL.', parameters: obj({}) };
    case 'switch_tab':
      return {
        name,
        description: 'Make a tab the active tab: the one tools act on when tab_id is omitted.',
        parameters: obj({ tab_id: { type: 'string', description: 'The tab to switch to.' } }, ['tab_id']),
      };
    case 'close_tab':
      return { name, description: 'Close one of the agent\'s tabs.', parameters: obj({ tab_id: { type: 'string', description: 'The tab to close.' } }, ['tab_id']) };
    case 'update_plan':
      return {
        name,
        description:
          'Propose your plan to the user before acting: the websites (domains) you will need and the steps you will take. The user approves it once; you may then act on those domains. Call it again if the plan has to change.',
        parameters: obj(
          {
            domains: { type: 'array', items: { type: 'string' }, description: 'Domains you will visit, e.g. ["example.com"].' },
            approach: { type: 'array', items: { type: 'string' }, description: 'The steps, in order, one short sentence each.' },
          },
          ['domains', 'approach'],
        ),
      };
    case 'ask_user':
      return {
        name,
        description:
          'Ask the user a question and wait for the answer: when the task is ambiguous, when you need information only the user has, or before an irreversible action (a purchase, sending a message, deleting data, accepting terms). Offer short options when there are clear choices.',
        parameters: obj(
          {
            question: { type: 'string', description: 'The question.' },
            options: { type: 'array', items: { type: 'string' }, description: 'Optional answer choices.' },
          },
          ['question'],
        ),
      };
    case 'javascript_exec':
      return {
        name,
        description:
          'Run JavaScript in the page and return the value of the last expression (write an expression, not `return`). The user must approve each call.',
        parameters: obj({ text: { type: 'string', description: 'JavaScript to run.' }, tab_id: TAB_ID }, ['text']),
      };
    case 'read_console':
      return {
        name,
        description: 'Return console messages and errors logged since the last read (only since the agent started working in the tab).',
        parameters: obj({ pattern: { type: 'string', description: 'Optional regular expression to filter lines.' }, tab_id: TAB_ID }),
      };
    case 'read_network':
      return {
        name,
        description: 'Return network requests (method, URL, status, type) recorded since the last read (only since the agent started working in the tab).',
        parameters: obj({ pattern: { type: 'string', description: 'Optional regular expression to filter lines.' }, tab_id: TAB_ID }),
      };
  }
}

/** Whether a tool is offered in this context (also used to refuse calls to tools not offered). */
export function isToolEnabled(name: ToolName, ctx: ToolContext): boolean {
  if ((OPTIONAL_TOOLS as readonly string[]).includes(name) && !ctx.enabledOptional.has(name as OptionalTool)) return false;
  if (!ctx.vision && (name === 'screenshot' || name === 'zoom')) return false;
  return true;
}

/**
 * The tool list sent to the model. It does not depend on the current page, so it stays stable
 * across turns (prompt caching); calls a page cannot serve are answered with an error instead.
 */
export function buildToolDefs(ctx: ToolContext): ToolDef[] {
  return TOOL_NAMES.filter((n) => isToolEnabled(n, ctx)).map((n) => definition(n, ctx));
}
