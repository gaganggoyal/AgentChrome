// The DOM side of read_page, find, get_page_text, form_input and ref resolution (spec 11).
// Runs in the page's isolated world, so page scripts cannot see the refs or patch the walker.
// Pure DOM and no chrome.*: unit-tested in happy-dom. Elements from same-origin iframes come from
// other realms, so types are checked by localName, never instanceof.

import type { ElementSummary, FormSummary, SensitiveKind } from '../core/types';
import { cutPoints, oneLine } from '../shared/text';

export const PAGE_TOOLS_VERSION = 1;

export type ReadFilter = 'visible' | 'interactive' | 'all';

export interface ReadOptions {
  filter: ReadFilter;
  depth: number;
  ref?: string;
  maxChars: number;
}

export interface ResolvedElement {
  point: { x: number; y: number };
  role: string;
  name: string;
  sensitive: SensitiveKind | null;
  element: ElementSummary;
  coveredBy?: string;
}

export interface PageToolsApi {
  readonly version: number;
  readPage(o: ReadOptions): string;
  find(query: string, max: number): string;
  pageText(maxChars: number): string;
  resolveRef(ref: string): ResolvedElement;
  elementAt(x: number, y: number): ElementSummary | null;
  focusedElement(): ElementSummary | null;
  formInput(ref: string, value: string | number | boolean): string;
  scrollTo(ref: string): void;
}

export interface PageToolsOptions {
  /** Open or closed shadow root (the extension passes chrome.dom.openOrClosedShadowRoot). */
  shadowRootOf?: (el: Element) => ShadowRoot | null;
  /** Elements visited per read before stopping. */
  maxNodes?: number;
}

/** An error whose message is the exact text the model reads. */
export class PageToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageToolError';
  }
}

export const staleRef = (ref: string): string =>
  `Error: ${ref} is stale or not found on the current page. Re-read the page to get fresh references.`;

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const FRAGMENT_NODE = 11;

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base', 'object', 'embed', 'param',
  'source', 'track', 'datalist',
]);
/** Elements whose content is described by their own line (or not at all). */
const NO_DESCEND = new Set(['select', 'textarea', 'input', 'svg', 'canvas', 'video', 'audio', 'img', 'math']);

const WIDGET_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'slider', 'spinbutton', 'switch',
  'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'clickable',
]);
const STRUCTURE_ROLES = new Set([
  'navigation', 'main', 'form', 'dialog', 'alertdialog', 'table', 'grid', 'treegrid', 'row', 'banner', 'contentinfo',
  'complementary', 'region', 'search', 'tablist', 'menu', 'menubar', 'toolbar', 'tree', 'tabpanel', 'group', 'article',
]);
const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader']);
const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'heading', 'cell', 'gridcell', 'columnheader', 'rowheader', 'option', 'tab', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'treeitem', 'checkbox', 'radio', 'switch', 'clickable', 'tooltip',
]);
const TEXT_INPUT_TYPES = new Set([
  'text', 'email', 'search', 'tel', 'url', 'number', 'password', 'date', 'time', 'datetime-local', 'month', 'week', '',
]);

const MAIN_SELECTORS = [
  'article', 'main', '[class*="articleBody"]', '[class*="article-body"]', '[class*="post-content"]',
  '[class*="entry-content"]', '[class*="content-body"]', '[role="main"]', '.content', '#content',
];

// ------------------------------------------------------------------------------------------------
// Small text helpers

function clean(s: string): string {
  return oneLine(s.replace(/\s+/g, ' '), Infinity);
}

function clip(s: string, n: number): string {
  const c = clean(s);
  const cut = cutPoints(c, n);
  return cut.length < c.length ? `${cut}…` : c;
}

function q(s: string, n = 100): string {
  return JSON.stringify(clip(s, n));
}

function attr(el: Element, name: string): string {
  return el.getAttribute(name) ?? '';
}

// ------------------------------------------------------------------------------------------------
// Element classification (no layout)

function inputType(el: Element): string {
  return el.localName === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : '';
}

export function implicitRole(el: Element): string {
  const explicit = (attr(el, 'role').trim().toLowerCase().split(/\s+/)[0] ?? '').trim();
  if (explicit && explicit !== 'presentation' && explicit !== 'none' && explicit !== 'generic') return explicit;
  const tag = el.localName;
  switch (tag) {
    case 'a':
    case 'area':
      return el.hasAttribute('href') ? 'link' : 'generic';
    case 'button':
    case 'summary':
      return 'button';
    case 'input': {
      const t = inputType(el);
      if (t === 'button' || t === 'submit' || t === 'reset' || t === 'image' || t === 'file' || t === 'color') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'number') return 'spinbutton';
      if (t === 'hidden') return 'none';
      if (el.hasAttribute('list')) return 'combobox';
      return t === 'search' ? 'searchbox' : 'textbox';
    }
    case 'select': {
      const s = el as HTMLSelectElement;
      return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
    }
    case 'textarea':
      return 'textbox';
    case 'option':
      return 'option';
    case 'img':
      return el.getAttribute('alt') === '' ? 'generic' : 'img';
    case 'svg':
      return el.hasAttribute('aria-label') || Array.from(el.children).some((c) => c.localName === 'title') ? 'img' : 'generic';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return 'heading';
    case 'nav':
      return 'navigation';
    case 'main':
      return 'main';
    case 'aside':
      return 'complementary';
    case 'form':
      return 'form';
    case 'dialog':
      return 'dialog';
    case 'table':
      return 'table';
    case 'tr':
      return 'row';
    case 'td':
      return 'cell';
    case 'th':
      return attr(el, 'scope') === 'row' ? 'rowheader' : 'columnheader';
    case 'ul':
    case 'ol':
    case 'menu':
      return 'list';
    case 'li':
      return 'listitem';
    case 'fieldset':
    case 'details':
      return 'group';
    case 'article':
      return 'article';
    case 'section':
      return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : 'generic';
    case 'header':
      return el.closest('article,aside,main,nav,section') ? 'generic' : 'banner';
    case 'footer':
      return el.closest('article,aside,main,nav,section') ? 'generic' : 'contentinfo';
    case 'iframe':
    case 'frame':
      return 'iframe';
    case 'video':
    case 'audio':
      return tag;
  }
  const ce = el.getAttribute('contenteditable');
  if (ce !== null && ce !== 'false') return 'textbox';
  return 'generic';
}

function isTextField(el: Element): boolean {
  if (el.localName === 'textarea') return true;
  if (el.localName === 'input') return TEXT_INPUT_TYPES.has(inputType(el));
  const ce = el.getAttribute('contenteditable');
  return ce !== null && ce !== 'false';
}

function headingLevel(el: Element): number {
  const aria = Number(attr(el, 'aria-level'));
  if (Number.isInteger(aria) && aria > 0) return aria;
  const m = /^h([1-6])$/.exec(el.localName);
  return m ? Number(m[1]) : 2;
}

function isDisabled(el: Element): boolean {
  if (attr(el, 'aria-disabled') === 'true') return true;
  try {
    return el.matches(':disabled');
  } catch {
    return false;
  }
}

/** Normalized words from names, ids, labels: "cardNumber", "cc_num" → "card number", "cc num". */
function hintWords(s: string): string {
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.[\]:/]+/g, ' ')
    .toLowerCase();
}

const SENSITIVE_RULES: Array<[SensitiveKind, RegExp]> = [
  ['password', /\b(password|passwort|passwd|pwd|passcode|contrasena|contraseña|mot de passe)\b/],
  [
    'payment card',
    /\b(card ?(number|no|num|code)|cc ?(num|number|no|csc|cvv|exp)|credit ?card|debit ?card|cardnumber|cvv2?|cvc2?|csc|security ?code|expir(y|ation)( ?date)?|exp ?(date|month|year)|mm ?yy)\b/,
  ],
  ['bank account', /\b(iban|routing ?number|account ?number|sort ?code|bsb|swift ?code|bic)\b/],
  [
    'one-time code',
    /\b(otp|one ?time ?(code|password|passcode|pin)|2fa|mfa|two ?factor|verification ?code|verify ?code|auth(entication)? ?code|totp|sms ?code)\b/,
  ],
  [
    'government id',
    /\b(ssn|social ?security|national ?(id|insurance)|passport ?(number|no)|tax ?(id|number)|itin|aadhaa?r|pan ?(number|card)|driver ?s? ?licen[cs]e ?(number|no))\b/,
  ],
];

// ------------------------------------------------------------------------------------------------

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface WalkCtx {
  filter: ReadFilter;
  maxDepth: number;
  maxChars: number;
  lines: string[];
  chars: number;
  text: string[];
  visited: number;
  stopped: string;
  focused: Element | null;
}

interface Flags {
  textOn: boolean;
  textVisible: boolean;
  insideWidget: boolean;
  parentCursor: string;
  parentBox: boolean;
}

class PageTools implements PageToolsApi {
  readonly version = PAGE_TOOLS_VERSION;
  private readonly byEl = new WeakMap<Element, string>();
  private readonly byRef = new Map<string, WeakRef<Element>>();
  private nextRef = 1;
  private readonly maxNodes: number;
  private readonly shadowRootOf: (el: Element) => ShadowRoot | null;

  constructor(
    private readonly win: Window,
    opts: PageToolsOptions = {},
  ) {
    this.maxNodes = opts.maxNodes ?? 30_000;
    this.shadowRootOf = opts.shadowRootOf ?? ((el) => el.shadowRoot);
  }

  // ----------------------------------------------------------------------------------------------
  // Refs

  private refFor(el: Element): string {
    let ref = this.byEl.get(el);
    if (!ref) {
      ref = `ref_${this.nextRef++}`;
      this.byEl.set(el, ref);
      this.byRef.set(ref, new WeakRef(el));
    }
    return ref;
  }

  private lookup(ref: string): Element {
    const el = this.byRef.get(ref.trim())?.deref();
    if (!el || !el.isConnected) throw new PageToolError(staleRef(ref));
    return el;
  }

  // ----------------------------------------------------------------------------------------------
  // Layout helpers

  private style(el: Element): CSSStyleDeclaration | null {
    try {
      return (el.ownerDocument.defaultView ?? this.win).getComputedStyle(el);
    } catch {
      return null;
    }
  }

  /** Offset of a (same-origin) frame's viewport inside the top viewport. */
  private frameOffset(doc: Document): { x: number; y: number } {
    let x = 0;
    let y = 0;
    let view = doc.defaultView;
    for (let i = 0; view && view !== this.win && i < 10; i++) {
      let fe: Element | null;
      try {
        fe = view.frameElement;
      } catch {
        fe = null;
      }
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      const cs = this.style(fe);
      x += r.left + (cs ? parseFloat(cs.borderLeftWidth) || 0 : 0) + (cs ? parseFloat(cs.paddingLeft) || 0 : 0);
      y += r.top + (cs ? parseFloat(cs.borderTopWidth) || 0 : 0) + (cs ? parseFloat(cs.paddingTop) || 0 : 0);
      view = fe.ownerDocument.defaultView;
    }
    return { x, y };
  }

  private box(el: Element): Box {
    const r = el.getBoundingClientRect();
    const o = el.ownerDocument === this.win.document ? { x: 0, y: 0 } : this.frameOffset(el.ownerDocument);
    return {
      left: r.left + o.x,
      top: r.top + o.y,
      right: r.right + o.x,
      bottom: r.bottom + o.y,
      width: r.width,
      height: r.height,
    };
  }

  private viewport(): { w: number; h: number } {
    return { w: this.win.innerWidth || 0, h: this.win.innerHeight || 0 };
  }

  private inViewport(b: Box): boolean {
    const { w, h } = this.viewport();
    return b.right > 0 && b.bottom > 0 && b.left < w && b.top < h;
  }

  /** Positioned before the start of the document: no scrolling can bring it into view. */
  private unreachable(b: Box): boolean {
    return b.right + (this.win.scrollX || 0) <= 0 || b.bottom + (this.win.scrollY || 0) <= 0;
  }

  /** Visually hidden but present for screen readers (the "sr-only" pattern). */
  private visuallyHidden(el: Element, cs: CSSStyleDeclaration): boolean {
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
    if (/rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(cs.clip || '')) return true;
    if (/inset\(\s*(50|100)%/.test(cs.clipPath || '')) return true;
    const r = el.getBoundingClientRect();
    return r.width <= 1 && r.height <= 1 && /hidden|clip/.test(cs.overflow || '');
  }

  /** The whole subtree is not rendered (or hidden from assistive tech). */
  private prunes(el: Element, cs: CSSStyleDeclaration | null, keepVisuallyHidden: boolean): boolean {
    if (SKIP_TAGS.has(el.localName)) return true;
    if (attr(el, 'aria-hidden') === 'true' || el.hasAttribute('inert')) return true;
    if (!cs) return false;
    if (cs.display === 'none' || cs.contentVisibility === 'hidden') return true;
    if (cs.opacity !== '' && Number(cs.opacity) === 0) return true;
    return !keepVisuallyHidden && this.visuallyHidden(el, cs);
  }

  private children(node: Node): Node[] {
    if (node.nodeType === ELEMENT_NODE) {
      const el = node as Element;
      const sr = this.shadowRootOf(el);
      if (sr) return Array.from(sr.childNodes);
      if (el.localName === 'slot') {
        const assigned = (el as HTMLSlotElement).assignedNodes?.({ flatten: true }) ?? [];
        if (assigned.length) return assigned;
      }
    }
    return Array.from(node.childNodes);
  }

  private frameDoc(el: Element): Document | null {
    try {
      return (el as HTMLIFrameElement).contentDocument ?? null;
    } catch {
      return null;
    }
  }

  private composedParent(n: Element): Element | null {
    if (n.parentElement) return n.parentElement;
    const p = n.parentNode;
    if (p && p.nodeType === FRAGMENT_NODE && (p as ShadowRoot).host) return (p as ShadowRoot).host;
    try {
      return n.ownerDocument.defaultView?.frameElement ?? null;
    } catch {
      return null;
    }
  }

  private composedContains(ancestor: Element, node: Element): boolean {
    for (let n: Element | null = node, i = 0; n && i < 200; n = this.composedParent(n), i++) if (n === ancestor) return true;
    return false;
  }

  /** Rendered and visible (display, visibility, opacity, size), across shadow and frame boundaries. */
  private isRendered(el: Element): boolean {
    for (let n: Element | null = el, i = 0; n && i < 200; n = this.composedParent(n), i++) {
      const cs = this.style(n);
      if (cs && (cs.display === 'none' || (cs.opacity !== '' && Number(cs.opacity) === 0))) return false;
    }
    const cs = this.style(el);
    if (cs && (cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
    if (cs?.display === 'contents') return true;
    const b = this.box(el);
    return (b.width > 0 || b.height > 0) && !this.unreachable(b);
  }

  private deepActive(): Element | null {
    let el: Element | null = this.win.document.activeElement;
    for (let i = 0; el && i < 20; i++) {
      const sr = this.shadowRootOf(el);
      if (sr?.activeElement) {
        el = sr.activeElement;
        continue;
      }
      if (el.localName === 'iframe' || el.localName === 'frame') {
        const d = this.frameDoc(el);
        if (d?.activeElement && d.activeElement !== d.body) {
          el = d.activeElement;
          continue;
        }
      }
      break;
    }
    if (!el || el.localName === 'body' || el.localName === 'html') return null;
    return el;
  }

  private deepElementFromPoint(x: number, y: number): Element | null {
    let ox = 0;
    let oy = 0;
    let el = this.win.document.elementFromPoint(x, y);
    for (let i = 0; el && i < 20; i++) {
      const sr = this.shadowRootOf(el);
      if (sr) {
        const inner = sr.elementFromPoint(x - ox, y - oy);
        if (inner && inner !== el) {
          el = inner;
          continue;
        }
      }
      if (el.localName === 'iframe' || el.localName === 'frame') {
        const d = this.frameDoc(el);
        if (d) {
          const r = el.getBoundingClientRect();
          const cs = this.style(el);
          ox += r.left + (cs ? parseFloat(cs.borderLeftWidth) || 0 : 0) + (cs ? parseFloat(cs.paddingLeft) || 0 : 0);
          oy += r.top + (cs ? parseFloat(cs.borderTopWidth) || 0 : 0) + (cs ? parseFloat(cs.paddingTop) || 0 : 0);
          const inner = d.elementFromPoint(x - ox, y - oy);
          if (inner) {
            el = inner;
            continue;
          }
        }
      }
      break;
    }
    return el;
  }

  // ----------------------------------------------------------------------------------------------
  // Names, values, sensitivity

  /** Text of a subtree as a screen reader would read it (includes visually hidden text). */
  private textOf(root: Node, budget = 500): string {
    const parts: string[] = [];
    let len = 0;
    const visit = (n: Node): void => {
      if (len > budget) return;
      if (n.nodeType === TEXT_NODE) {
        const d = (n as Text).data;
        parts.push(d);
        len += d.length;
        return;
      }
      if (n.nodeType !== ELEMENT_NODE) return;
      const el = n as Element;
      if (this.prunes(el, this.style(el), true)) return;
      const label = attr(el, 'aria-label').trim();
      if (label && n !== root) {
        parts.push(` ${label} `);
        len += label.length;
        return;
      }
      const tag = el.localName;
      if (tag === 'img' || (tag === 'input' && inputType(el) === 'image')) {
        const alt = attr(el, 'alt');
        if (alt) parts.push(` ${alt} `);
        return;
      }
      if (tag === 'select' || tag === 'textarea' || tag === 'input' || tag === 'svg') return;
      const cs = this.style(el);
      const block = cs ? !cs.display.startsWith('inline') && cs.display !== 'contents' && cs.display !== '' : false;
      if (block) parts.push(' ');
      for (const c of this.children(el)) visit(c);
      if (block) parts.push(' ');
    };
    visit(root);
    return clean(parts.join(''));
  }

  private labelText(el: Element): string {
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) return Array.from(labels, (l) => this.textOf(l)).join(' ');
    return '';
  }

  private nameOf(el: Element, role: string): string {
    const by = attr(el, 'aria-labelledby').trim();
    if (by) {
      const root = el.getRootNode() as Document | ShadowRoot;
      const text = by
        .split(/\s+/)
        .map((id) => root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))
        .filter((n): n is HTMLElement => !!n)
        .map((n) => clean(n.textContent ?? ''))
        .join(' ');
      if (clean(text)) return clean(text);
    }
    const label = attr(el, 'aria-label');
    if (label.trim()) return clean(label);
    const tag = el.localName;
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'meter' || tag === 'progress') {
      const t = this.labelText(el);
      if (t) return t;
    }
    if (tag === 'input') {
      const type = inputType(el);
      const value = (el as HTMLInputElement).value;
      if (type === 'submit') return clean(value || 'Submit');
      if (type === 'reset') return clean(value || 'Reset');
      if (type === 'button') return clean(value);
      if (type === 'image') return clean(attr(el, 'alt') || value || 'Submit');
      if (type === 'file') return 'Choose file';
    }
    const placeholder = attr(el, 'placeholder');
    if (placeholder.trim() && (tag === 'input' || tag === 'textarea')) return clean(placeholder);
    if (tag === 'img' || tag === 'area') {
      const alt = attr(el, 'alt');
      if (alt.trim()) return clean(alt);
    }
    if (tag === 'svg') {
      const t = Array.from(el.children).find((c) => c.localName === 'title');
      if (t?.textContent?.trim()) return clean(t.textContent);
    }
    if (tag === 'fieldset') {
      const legend = Array.from(el.children).find((c) => c.localName === 'legend');
      if (legend) return this.textOf(legend);
    }
    if (tag === 'table') {
      const cap = Array.from(el.children).find((c) => c.localName === 'caption');
      if (cap) return this.textOf(cap);
    }
    if (tag === 'iframe' || tag === 'frame') {
      return clean(attr(el, 'title') || attr(el, 'name') || hostOf(attr(el, 'src')));
    }
    // Name from content comes before title for these roles, as browsers compute it.
    if (NAME_FROM_CONTENT.has(role)) {
      const t = this.textOf(el);
      if (t) return t;
    }
    return clean(attr(el, 'title'));
  }

  private valueOf(el: Element): string {
    const tag = el.localName;
    if (tag === 'input' || tag === 'textarea') return (el as HTMLInputElement).value ?? '';
    if (tag === 'select') {
      return Array.from((el as HTMLSelectElement).selectedOptions ?? [], (o) => o.text).join(', ');
    }
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce !== 'false') return el.textContent ?? '';
    return attr(el, 'aria-valuetext') || attr(el, 'aria-valuenow');
  }

  sensitiveKind(el: Element): SensitiveKind | null {
    const tag = el.localName;
    const editable = el.getAttribute('contenteditable');
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && (editable === null || editable === 'false')) return null;
    const type = inputType(el);
    if (type === 'password') return 'password';
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return null;
    const ac = attr(el, 'autocomplete').toLowerCase();
    if (/\bcc-/.test(ac)) return 'payment card';
    if (/\bone-time-code\b/.test(ac)) return 'one-time code';
    if (/\b(current-password|new-password)\b/.test(ac)) return 'password';
    const hint = hintWords(
      [attr(el, 'name'), el.id, attr(el, 'placeholder'), attr(el, 'aria-label'), this.labelText(el), attr(el, 'data-testid')].join(
        ' ',
      ),
    );
    for (const [kind, re] of SENSITIVE_RULES) if (re.test(hint)) return kind;
    if (/\bpin\b/.test(hint) && !/\bpin ?code\b|postal|\bzip\b/.test(hint)) return 'pin';
    return null;
  }

  private formOf(el: Element): HTMLFormElement | null {
    const own = (el as HTMLInputElement).form;
    if (own && typeof own === 'object' && (own as Element).localName === 'form') return own;
    return el.closest('form');
  }

  private formSummary(form: HTMLFormElement): FormSummary {
    const fields = new Set<Element>(Array.from(form.querySelectorAll('input, select, textarea')));
    if (form.id) {
      for (const f of Array.from(form.ownerDocument.querySelectorAll('input[form], select[form], textarea[form]'))) {
        if (attr(f, 'form') === form.id) fields.add(f);
      }
    }
    const counted = [...fields].filter((f) => !['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType(f)));
    const action = attr(form, 'action');
    let resolved: string | undefined;
    try {
      resolved = action ? new URL(action, form.ownerDocument.baseURI).href : undefined;
    } catch {
      resolved = undefined;
    }
    return {
      fieldCount: counted.length,
      hasPassword: counted.some((f) => this.sensitiveKind(f) === 'password'),
      hasPayment: counted.some((f) => this.sensitiveKind(f) === 'payment card'),
      ...(resolved ? { action: clip(resolved, 300) } : {}),
    };
  }

  private submitButtonOf(form: HTMLFormElement): Element | null {
    return form.querySelector('button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]');
  }

  /**
   * The control a click on `el` activates: the nearest button/link-like ancestor, or the element
   * that introduces a pointer cursor (a `<div onClick>` button, common in web apps).
   */
  private closestAction(el: Element): Element | null {
    let pointerStart: Element | null = null;
    for (let n: Element | null = el, i = 0; n && i < 12; n = this.composedParent(n), i++) {
      const role = implicitRole(n);
      if (role === 'button' || role === 'link' || role === 'menuitem' || role === 'tab' || role === 'option' || role === 'switch') {
        return n;
      }
      if (n.hasAttribute('onclick')) return n;
      if (n.localName === 'body' || n.localName === 'html') break;
      const cs = this.style(n);
      if (cs?.cursor === 'pointer') pointerStart = n;
      else if (pointerStart) break;
    }
    return pointerStart;
  }

  /** Accessible name, or for generic elements their visible text (what a person would read). */
  private summaryName(el: Element, role: string): string {
    const name = this.nameOf(el, role);
    if (name || (role !== 'generic' && role !== 'clickable')) return name;
    return this.textOf(el, 200);
  }

  private summarize(el: Element): ElementSummary {
    const role = implicitRole(el);
    const action = this.closestAction(el);
    const form = this.formOf(el);
    const link = action && implicitRole(action) === 'link' ? action : null;
    const typeSource = action ?? el;
    const type =
      typeSource.localName === 'button'
        ? ((typeSource as HTMLButtonElement).type || 'submit').toLowerCase()
        : inputType(typeSource) || undefined;
    const href = link ? hrefOf(link) : undefined;
    return {
      tag: el.localName,
      role,
      name: clip(this.summaryName(el, role), 100),
      actionText: action ? clip(this.summaryName(action, implicitRole(action)), 120) : '',
      ...(href ? { href } : {}),
      ...(type ? { inputType: type } : {}),
      sensitive: this.sensitiveKind(el),
      ...(form ? { form: this.formSummary(form) } : {}),
    };
  }

  // ----------------------------------------------------------------------------------------------
  // read_page

  private describe(el: Element, role: string, focused: Element | null): string {
    const name = this.nameOf(el, role);
    const parts: string[] = [role];
    if (name) parts.push(q(name, 100));
    parts.push(`[${this.refFor(el)}]`);
    const tag = el.localName;
    const type = inputType(el);
    if (role === 'heading') parts.push(`level=${headingLevel(el)}`);
    if (type && !['text', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'search', 'number', 'range'].includes(type)) {
      parts.push(`type=${type}`);
    }
    if (isTextField(el) || role === 'combobox' || role === 'spinbutton' || role === 'slider' || role === 'searchbox') {
      const sensitive = this.sensitiveKind(el);
      const value = this.valueOf(el);
      if (sensitive) {
        if (value) parts.push('value=<hidden>');
      } else if (value) {
        parts.push(`value=${q(value, 100)}`);
      }
      const ph = attr(el, 'placeholder');
      if (ph && clean(ph) !== name) parts.push(`placeholder=${q(ph, 60)}`);
    }
    if (tag === 'select') {
      const opts = Array.from((el as HTMLSelectElement).options ?? [], (o) => clip(o.text, 40));
      const shown = opts.slice(0, 10).map((o) => JSON.stringify(o));
      parts.push(`options=[${shown.join(',')}${opts.length > 10 ? `,…(${opts.length} total)` : ''}]`);
    }
    if (type === 'range') {
      const r = el as HTMLInputElement;
      parts.push(`value=${q(r.value, 20)} min=${q(r.min || '0', 20)} max=${q(r.max || '100', 20)}`);
    }
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      const i = el as HTMLInputElement;
      parts.push(`checked=${i.indeterminate ? 'mixed' : String(i.checked)}`);
    } else if (el.hasAttribute('aria-checked')) {
      parts.push(`checked=${attr(el, 'aria-checked')}`);
    }
    if (el.hasAttribute('aria-pressed')) parts.push(`pressed=${attr(el, 'aria-pressed')}`);
    if (role === 'link') {
      const href = attr(el, 'href');
      if (href) parts.push(`href=${q(href, 200)}`);
      if (attr(el, 'target') === '_blank') parts.push('target=_blank');
    }
    if (el.hasAttribute('aria-expanded')) parts.push(`expanded=${attr(el, 'aria-expanded')}`);
    else if (tag === 'summary' && el.parentElement?.localName === 'details') {
      parts.push(`expanded=${String((el.parentElement as HTMLDetailsElement).open)}`);
    }
    if (attr(el, 'aria-selected') === 'true') parts.push('selected');
    if (isDisabled(el)) parts.push('disabled');
    if ((el as HTMLInputElement).required || attr(el, 'aria-required') === 'true') parts.push('required');
    if ((el as HTMLInputElement).readOnly || attr(el, 'aria-readonly') === 'true') parts.push('readonly');
    if (focused && el === focused) parts.push('focused');
    return parts.join(' ');
  }

  private push(ctx: WalkCtx, line: string): boolean {
    if (ctx.stopped) return false;
    if (ctx.chars + line.length + 1 > ctx.maxChars) {
      ctx.stopped = `[Truncated at ${ctx.maxChars} characters. Use ref or a smaller depth to narrow.]`;
      return false;
    }
    ctx.lines.push(line);
    ctx.chars += line.length + 1;
    return true;
  }

  private flushText(level: number, ctx: WalkCtx): void {
    const t = clean(ctx.text.join(''));
    ctx.text = [];
    if (t && level < ctx.maxDepth) this.push(ctx, `${'  '.repeat(level)}text ${q(t, 200)}`);
  }

  private looksClickable(el: Element, cs: CSSStyleDeclaration, parentCursor: string): boolean {
    if (el.localName === 'body' || el.localName === 'html') return false;
    if (el.hasAttribute('onclick')) return true;
    const ti = el.getAttribute('tabindex');
    if (ti !== null && Number(ti) >= 0 && attr(el, 'aria-label')) return true;
    return cs.cursor === 'pointer' && parentCursor !== 'pointer';
  }

  private walkChildren(node: Node, level: number, ctx: WalkCtx, f: Flags): void {
    for (const child of this.children(node)) {
      if (ctx.stopped) return;
      this.walk(child, level, ctx, f);
    }
  }

  private walk(node: Node, level: number, ctx: WalkCtx, f: Flags): void {
    if (ctx.stopped || level >= ctx.maxDepth) return;
    if (node.nodeType === TEXT_NODE) {
      if (f.textOn && f.textVisible && ctx.filter !== 'interactive') ctx.text.push((node as Text).data);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const el = node as Element;
    if (++ctx.visited > this.maxNodes) {
      ctx.stopped = `[Stopped after ${this.maxNodes} elements. Use ref or a smaller depth to narrow.]`;
      return;
    }
    const cs = this.style(el);
    if (this.prunes(el, cs, false)) return;
    const display = cs?.display ?? '';
    const block = display !== '' && !display.startsWith('inline') && display !== 'contents';
    if (block) this.flushText(level, ctx);
    else if (/^inline-(block|flex|grid|table)$/.test(display)) ctx.text.push(' ');
    if (el.localName === 'br') {
      this.flushText(level, ctx);
      return;
    }

    const contents = display === 'contents';
    const b = contents ? null : this.box(el);
    const hasBox = b ? b.width > 0 || b.height > 0 : f.parentBox;
    const visibleStyle = cs ? cs.visibility !== 'hidden' && cs.visibility !== 'collapse' : true;
    const selfShown = hasBox && visibleStyle && !(b && this.unreachable(b));
    const shown = selfShown && (ctx.filter === 'all' || (b ? this.inViewport(b) : f.textVisible));
    const fontOk = cs ? (parseFloat(cs.fontSize) || 16) >= 1 : true;
    const cursor = cs?.cursor ?? '';

    if (el.localName === 'iframe' || el.localName === 'frame') {
      this.flushText(level, ctx);
      this.walkFrame(el, level, ctx, shown);
      return;
    }

    let role = implicitRole(el);
    if (role === 'generic' && !f.insideWidget && cs && this.looksClickable(el, cs, f.parentCursor)) role = 'clickable';
    const isLabelForControl = el.localName === 'label' && !!(el as HTMLLabelElement).control;
    const childFlags = (textOn: boolean, insideWidget: boolean): Flags => ({
      textOn,
      textVisible: shown && fontOk,
      insideWidget,
      parentCursor: cursor,
      parentBox: hasBox,
    });

    if (WIDGET_ROLES.has(role) && !(role === 'option' && el.parentElement?.localName === 'select')) {
      if (shown) {
        this.flushText(level, ctx);
        this.push(ctx, `${'  '.repeat(level)}${this.describe(el, role, ctx.focused)}`);
        if (!NO_DESCEND.has(el.localName)) this.walkChildren(el, level + 1, ctx, childFlags(false, true));
      } else if (!NO_DESCEND.has(el.localName)) {
        this.walkChildren(el, level, ctx, childFlags(false, true));
      }
      return;
    }

    const prints = ctx.filter !== 'interactive' && shown;
    if (role === 'heading' || CELL_ROLES.has(role)) {
      if (prints) {
        this.flushText(level, ctx);
        this.push(ctx, `${'  '.repeat(level)}${this.describe(el, role, ctx.focused)}`);
        this.walkChildren(el, level + 1, ctx, childFlags(false, f.insideWidget));
      } else {
        this.walkChildren(el, level, ctx, childFlags(f.textOn, f.insideWidget));
        if (block) this.flushText(level, ctx);
      }
      return;
    }
    if (role === 'img' || el.localName === 'img' || el.localName === 'svg') {
      if (prints && role === 'img' && this.nameOf(el, role)) {
        this.flushText(level, ctx);
        this.push(ctx, `${'  '.repeat(level)}${this.describe(el, role, ctx.focused)}`);
      }
      return;
    }
    if (STRUCTURE_ROLES.has(role) && (role !== 'group' || this.nameOf(el, role))) {
      this.flushText(level, ctx);
      const mark = ctx.lines.length;
      const chars = ctx.chars;
      const header = `${'  '.repeat(level)}${this.describe(el, role, null)}`;
      if (!this.push(ctx, header)) return;
      this.walkChildren(el, level + 1, ctx, childFlags(f.textOn, f.insideWidget));
      this.flushText(level + 1, ctx);
      if (ctx.lines.length === mark + 1) {
        ctx.lines.pop();
        ctx.chars = chars;
      }
      return;
    }
    if (NO_DESCEND.has(el.localName)) return;
    this.walkChildren(el, level, ctx, childFlags(f.textOn && !isLabelForControl, f.insideWidget));
    if (block) this.flushText(level, ctx);
  }

  private walkFrame(el: Element, level: number, ctx: WalkCtx, shown: boolean): void {
    const doc = this.frameDoc(el);
    const name = this.nameOf(el, 'iframe');
    if (!doc || !doc.body) {
      if (shown && ctx.filter !== 'interactive') {
        this.push(ctx, `${'  '.repeat(level)}iframe ${q(name || 'frame', 100)} (cross-origin, not readable)`);
      }
      return;
    }
    const mark = ctx.lines.length;
    const chars = ctx.chars;
    if (!this.push(ctx, `${'  '.repeat(level)}iframe ${q(name || 'frame', 100)} [${this.refFor(el)}]`)) return;
    const flags: Flags = { textOn: true, textVisible: shown, insideWidget: false, parentCursor: '', parentBox: true };
    this.walkChildren(doc.body, level + 1, ctx, flags);
    this.flushText(level + 1, ctx);
    if (ctx.lines.length === mark + 1) {
      ctx.lines.pop();
      ctx.chars = chars;
    }
  }

  readPage(o: ReadOptions): string {
    const doc = this.win.document;
    const ctx: WalkCtx = {
      filter: o.filter,
      maxDepth: Math.max(1, Math.min(40, Math.floor(o.depth))),
      maxChars: Math.max(1000, o.maxChars),
      lines: [],
      chars: 0,
      text: [],
      visited: 0,
      stopped: '',
      focused: this.deepActive(),
    };
    const root = o.ref ? this.lookup(o.ref) : doc.body;
    if (!root) return 'The page has no content yet.';
    const flags: Flags = { textOn: true, textVisible: true, insideWidget: false, parentCursor: '', parentBox: true };
    if (o.ref) this.walk(root, 0, ctx, flags);
    else this.walkChildren(root, 0, ctx, flags);
    this.flushText(0, ctx);
    const out = ctx.lines;
    if (ctx.stopped) out.push(ctx.stopped);
    if (out.length === 0) {
      if (o.ref) return `${o.ref} has no ${o.filter === 'all' ? '' : 'visible '}content.`;
      if (o.filter === 'all') return 'The page has no readable content.';
      return `No ${o.filter === 'interactive' ? 'interactive elements' : 'visible content'} in the viewport. Scroll, or call read_page with filter "all".`;
    }
    if (!o.ref && o.filter !== 'all') {
      const scrollH = Math.max(doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0);
      const { h } = this.viewport();
      const y = Math.round(this.win.scrollY || 0);
      if (scrollH > h + 1) {
        out.push(`[Viewport shows y=${y}–${y + h} of ${scrollH} px. Scroll for more, or use filter "all".]`);
      }
    }
    return out.join('\n');
  }

  // ----------------------------------------------------------------------------------------------
  // find

  find(query: string, max: number): string {
    const words = clean(query)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t && !STOP_WORDS.has(t));
    const roleHints = new Set(words.flatMap((w) => ROLE_WORDS[w] ?? []));
    const terms = words.filter((w) => !(w in ROLE_WORDS) || w === 'search');
    const phrase = terms.join(' ');
    const focused = this.deepActive();
    const scored: Array<{ el: Element; role: string; score: number; order: number }> = [];
    let order = 0;
    let visited = 0;

    const visit = (node: Node, insideWidget: boolean, parentCursor: string): void => {
      if (node.nodeType !== ELEMENT_NODE || visited > this.maxNodes) return;
      visited++;
      const el = node as Element;
      const cs = this.style(el);
      if (this.prunes(el, cs, false)) return;
      if (el.localName === 'iframe' || el.localName === 'frame') {
        const d = this.frameDoc(el);
        if (d?.body) for (const c of this.children(d.body)) visit(c, false, '');
        return;
      }
      let role = implicitRole(el);
      if (role === 'generic' && !insideWidget && cs && this.looksClickable(el, cs, parentCursor)) role = 'clickable';
      const candidate = WIDGET_ROLES.has(role) || role === 'heading' || role === 'img' || CELL_ROLES.has(role);
      if (candidate && !(role === 'option' && el.parentElement?.localName === 'select') && this.isRendered(el)) {
        const score = this.score(el, role, terms, phrase, roleHints);
        if (score > 0) scored.push({ el, role, score, order: order++ });
      }
      if (NO_DESCEND.has(el.localName)) return;
      for (const c of this.children(el)) visit(c, insideWidget || WIDGET_ROLES.has(role), cs?.cursor ?? '');
    };
    const body = this.win.document.body;
    if (body) for (const c of this.children(body)) visit(c, false, '');

    if (scored.length === 0) return `No elements matched ${JSON.stringify(clip(query, 100))}.`;
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return scored
      .slice(0, Math.max(1, Math.min(50, max)))
      .map((s) => this.describe(s.el, s.role, focused))
      .join('\n');
  }

  private score(el: Element, role: string, terms: string[], phrase: string, roleHints: Set<string>): number {
    const name = this.nameOf(el, role).toLowerCase();
    const hay = hintWords(
      [
        attr(el, 'placeholder'), attr(el, 'aria-label'), attr(el, 'title'), attr(el, 'name'), el.id, attr(el, 'alt'),
        attr(el, 'autocomplete'), inputType(el), role, this.labelText(el),
      ].join(' '),
    );
    let score = 0;
    let matched = 0;
    if (phrase) {
      if (name === phrase) score += 12;
      else if (name.includes(phrase)) score += 8;
      else if (hay.includes(phrase)) score += 5;
    }
    for (const t of terms) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(t)}`, 'u');
      if (re.test(name)) {
        score += 3;
        matched++;
      } else if (name.includes(t)) {
        score += 1.5;
        matched++;
      } else if (re.test(hay) || hay.includes(t)) {
        score += 1.5;
        matched++;
      }
    }
    const roleMatch = roleHints.size > 0 && roleHints.has(role);
    if (roleMatch) score += 4;
    if (terms.length > 0 && matched === 0) return 0;
    if (terms.length === 0 && !roleMatch) return 0;
    if (terms.length > 1 && matched < Math.ceil(terms.length / 2)) score -= 3;
    if (this.inViewport(this.box(el))) score += 1.5;
    return score;
  }

  // ----------------------------------------------------------------------------------------------
  // get_page_text

  private visibleText(root: Element, budget: number): string {
    const out: string[] = [];
    let line: string[] = [];
    let total = 0;
    const newline = (): void => {
      const t = clean(line.join(''));
      line = [];
      if (t) {
        out.push(t);
        total += t.length + 1;
      }
    };
    const visit = (node: Node, shown: boolean): void => {
      if (total > budget) return;
      if (node.nodeType === TEXT_NODE) {
        if (shown) line.push((node as Text).data);
        return;
      }
      if (node.nodeType !== ELEMENT_NODE) return;
      const el = node as Element;
      const cs = this.style(el);
      if (this.prunes(el, cs, false)) return;
      if (el.localName === 'iframe' || el.localName === 'frame') {
        newline();
        const d = this.frameDoc(el);
        if (d?.body) visit(d.body, true);
        else if (this.isRendered(el)) out.push('[iframe: cross-origin, not readable]');
        newline();
        return;
      }
      if (el.localName === 'br') {
        newline();
        return;
      }
      if (NO_DESCEND.has(el.localName) && el.localName !== 'textarea') return;
      const display = cs?.display ?? '';
      const block = display !== '' && !display.startsWith('inline') && display !== 'contents';
      if (block) newline();
      else if (/^inline-(block|flex|grid|table)$/.test(display)) line.push(' ');
      let selfShown = shown;
      if (cs) {
        selfShown = cs.visibility !== 'hidden' && cs.visibility !== 'collapse' && (parseFloat(cs.fontSize) || 16) >= 1;
        if (display !== 'contents') {
          const b = this.box(el);
          if (this.unreachable(b)) return;
          if (b.width === 0 && b.height === 0 && /hidden|clip/.test(cs.overflow || '')) return;
        }
      }
      for (const c of this.children(el)) visit(c, selfShown);
      if (block) newline();
    };
    visit(root, true);
    newline();
    return out.join('\n');
  }

  private mainElement(doc: Document): Element | null {
    for (const sel of MAIN_SELECTORS) {
      let el: Element | null;
      try {
        el = doc.querySelector(sel);
      } catch {
        el = null;
      }
      if (el && this.isRendered(el)) return el;
    }
    return doc.body;
  }

  pageText(maxChars: number): string {
    const doc = this.win.document;
    const limit = Math.max(1000, maxChars);
    const body = doc.body;
    let text = '';
    if (body) {
      const main = this.mainElement(doc);
      text = main ? this.visibleText(main, limit + 1000) : '';
      if (main !== body && text.length < 200) text = this.visibleText(body, limit + 1000);
    }
    const header = `Title: ${clip(doc.title || '(none)', 300)}\nURL: ${clip(this.win.location.href, 2000)}\n\n`;
    const full = header + (text || '(The page has no visible text.)');
    const cut = cutPoints(full, limit);
    return cut.length < full.length ? `${cut}\n[Truncated at ${limit} characters.]` : full;
  }

  // ----------------------------------------------------------------------------------------------
  // Refs → points, elements

  resolveRef(ref: string): ResolvedElement {
    const el = this.lookup(ref);
    if (!this.isRendered(el)) {
      throw new PageToolError(`Error: ${ref} is not visible on the page right now. Re-read the page or take a screenshot.`);
    }
    let b = this.box(el);
    const { w, h } = this.viewport();
    const centerX = (b.left + b.right) / 2;
    const centerY = (b.top + b.bottom) / 2;
    if (centerX < 0 || centerY < 0 || centerX > w || centerY > h) {
      el.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' });
      b = this.box(el);
    }
    const ix1 = Math.max(b.left, 0);
    const iy1 = Math.max(b.top, 0);
    const ix2 = Math.min(b.right, w);
    const iy2 = Math.min(b.bottom, h);
    if (ix2 <= ix1 && iy2 <= iy1) throw new PageToolError(`Error: ${ref} could not be scrolled into view.`);
    const candidates: Array<[number, number]> = [
      [0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75],
    ];
    let point = { x: (ix1 + ix2) / 2, y: (iy1 + iy2) / 2 };
    let hit: Element | null = null;
    let covered = false;
    for (const [fx, fy] of candidates) {
      const p = { x: ix1 + (ix2 - ix1) * fx, y: iy1 + (iy2 - iy1) * fy };
      const at = this.deepElementFromPoint(p.x, p.y);
      if (!at || this.hits(at, el)) {
        point = p;
        hit = at;
        covered = false;
        break;
      }
      if (!hit) {
        hit = at;
        covered = true;
      }
    }
    const role = implicitRole(el);
    const target = covered && hit ? hit : el;
    const summary = this.summarize(target);
    return {
      point: { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 },
      role,
      name: clip(this.nameOf(el, role), 100),
      sensitive: this.sensitiveKind(el),
      element: summary,
      ...(covered && hit ? { coveredBy: `${summary.role}${summary.name ? ` ${JSON.stringify(summary.name)}` : ''}` } : {}),
    };
  }

  /** The point lands on the target: itself, a descendant (also in its shadow tree) or its label. */
  private hits(at: Element, target: Element): boolean {
    if (at === target || this.composedContains(target, at)) return true;
    const label = at.closest('label') as HTMLLabelElement | null;
    if (label && label.control === target) return true;
    if (target.localName === 'label' && (target as HTMLLabelElement).control === at) return true;
    return false;
  }

  elementAt(x: number, y: number): ElementSummary | null {
    const el = this.deepElementFromPoint(x, y);
    return el ? this.summarize(el) : null;
  }

  focusedElement(): ElementSummary | null {
    const el = this.deepActive();
    if (!el) return null;
    const s = this.summarize(el);
    const form = this.formOf(el);
    if (form && !s.actionText) {
      const submit = this.submitButtonOf(form);
      if (submit) s.actionText = clip(this.nameOf(submit, implicitRole(submit)), 120);
    }
    return s;
  }

  scrollTo(ref: string): void {
    const el = this.lookup(ref);
    el.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }

  // ----------------------------------------------------------------------------------------------
  // form_input

  formInput(ref: string, value: string | number | boolean): string {
    const el = this.lookup(ref);
    if (isDisabled(el)) throw new PageToolError(`Error: ${ref} is disabled.`);
    const sensitive = this.sensitiveKind(el);
    if (sensitive) {
      throw new PageToolError(`Error: This field holds sensitive information (${sensitive}). Ask the user to enter it themselves.`);
    }
    const tag = el.localName;
    const type = inputType(el);
    if (type === 'file') throw new PageToolError('Error: file inputs cannot be set by the agent. Ask the user to choose the file.');
    // Events from the element's own realm, so listeners in that frame see ordinary events.
    const realm = (el.ownerDocument.defaultView ?? this.win) as unknown as typeof globalThis;
    const fire = (): void => {
      const InputEv = realm.InputEvent ?? realm.Event;
      el.dispatchEvent(new InputEv('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new realm.Event('change', { bubbles: true }));
    };

    if (tag === 'select') {
      const select = el as HTMLSelectElement;
      const want = String(value).trim().toLowerCase();
      const options = Array.from(select.options);
      const match =
        options.find((o) => o.value === String(value)) ??
        options.find((o) => o.value.toLowerCase() === want) ??
        options.find((o) => clean(o.text).toLowerCase() === want) ??
        options.find((o) => clean(o.text).toLowerCase().includes(want) && want.length >= 2);
      if (!match) {
        const list = options.slice(0, 20).map((o) => JSON.stringify(clip(o.text, 40))).join(', ');
        throw new PageToolError(`Error: no option matches ${JSON.stringify(clip(String(value), 60))}. Options: ${list}${options.length > 20 ? ', …' : ''}.`);
      }
      if (match.disabled) throw new PageToolError(`Error: the option ${JSON.stringify(clip(match.text, 60))} is disabled.`);
      select.focus?.({ preventScroll: true });
      match.selected = true;
      fire();
      return `Selected ${JSON.stringify(clip(match.text, 60))}.`;
    }

    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      const input = el as HTMLInputElement;
      const s = String(value).trim().toLowerCase();
      const want = value === true || /^(true|on|yes|1|checked|check)$/.test(s);
      const unwant = value === false || /^(false|off|no|0|unchecked|uncheck)$/.test(s);
      if (!want && !unwant) throw new PageToolError(`Error: give true or false for a ${type}.`);
      if (type === 'radio' && unwant) {
        throw new PageToolError('Error: a radio button cannot be cleared directly. Select another option in its group.');
      }
      if (input.checked !== want) input.click();
      if (input.checked !== want) throw new PageToolError(`Error: the page did not let ${ref} change.`);
      return want ? 'Checked.' : 'Unchecked.';
    }

    const editable = el.getAttribute('contenteditable');
    if (editable !== null && editable !== 'false') {
      const text = String(value);
      const html = el as HTMLElement;
      html.focus?.({ preventScroll: true });
      const doc = el.ownerDocument;
      const sel = doc.getSelection?.();
      let ok = false;
      if (sel) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        try {
          ok = doc.execCommand?.('insertText', false, text) ?? false;
        } catch {
          ok = false;
        }
      }
      if (!ok) {
        el.textContent = text;
        fire();
      }
      return `Text is now ${q(el.textContent ?? '', 80)}.`;
    }

    if (tag === 'input' || tag === 'textarea') {
      const input = el as HTMLInputElement;
      if (input.readOnly) throw new PageToolError(`Error: ${ref} is read-only.`);
      const text = String(value);
      input.focus?.({ preventScroll: true });
      setNativeValue(input, text);
      fire();
      if (text !== '' && input.value === '' && type !== '' && type !== 'text') {
        throw new PageToolError(`Error: ${JSON.stringify(clip(text, 60))} is not a valid value for this ${type} field${FORMAT_HINT[type] ?? ''}.`);
      }
      return input.value === text ? '' : `The field now holds ${q(input.value, 80)}.`;
    }
    throw new PageToolError(`Error: ${ref} is not a form field. Use click or type instead.`);
  }
}

const FORMAT_HINT: Record<string, string> = {
  date: ' (use YYYY-MM-DD)',
  time: ' (use HH:MM)',
  'datetime-local': ' (use YYYY-MM-DDTHH:MM)',
  month: ' (use YYYY-MM)',
  week: ' (use YYYY-Www)',
  color: ' (use #rrggbb)',
  number: ' (use a number)',
  email: ' (use a valid email address)',
  url: ' (use a full URL)',
};

const STOP_WORDS = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'on', 'in', 'at', 'with', 'and', 'or', 'that', 'this', 'my', 'your', 'element', 'elements', 'please']);

const ROLE_WORDS: Record<string, string[]> = {
  button: ['button', 'clickable'],
  btn: ['button', 'clickable'],
  link: ['link'],
  links: ['link'],
  field: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  input: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  textbox: ['textbox', 'searchbox'],
  textfield: ['textbox', 'searchbox'],
  box: ['textbox', 'searchbox', 'combobox', 'checkbox'],
  search: ['searchbox', 'textbox', 'combobox'],
  checkbox: ['checkbox', 'switch'],
  radio: ['radio'],
  dropdown: ['combobox', 'listbox', 'menu', 'button'],
  select: ['combobox', 'listbox'],
  combobox: ['combobox'],
  menu: ['menu', 'menuitem', 'button'],
  tab: ['tab'],
  toggle: ['switch', 'checkbox', 'button'],
  switch: ['switch', 'checkbox'],
  slider: ['slider'],
  image: ['img'],
  icon: ['img', 'button', 'clickable'],
  logo: ['img', 'link'],
  heading: ['heading'],
  title: ['heading'],
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hostOf(src: string): string {
  try {
    return new URL(src).hostname;
  } catch {
    return '';
  }
}

function hrefOf(link: Element): string | undefined {
  const raw = attr(link, 'href');
  if (!raw) return undefined;
  try {
    return clip(new URL(raw, link.ownerDocument.baseURI).href, 500);
  } catch {
    return clip(raw, 500);
  }
}

/** The setter frameworks do not intercept (React tracks values set through the instance). */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  let proto: object | null = Object.getPrototypeOf(el);
  while (proto) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc?.set) {
      desc.set.call(el, value);
      return;
    }
    proto = Object.getPrototypeOf(proto);
  }
  el.value = value;
}

export function createPageTools(win: Window, opts?: PageToolsOptions): PageToolsApi {
  return new PageTools(win, opts);
}
