// Key names, chords and sequences for the `key`, `hold_key` and click `modifiers` inputs (spec 10.3).
// Pure: the CDP driver turns KeyDefs into Input.dispatchKeyEvent calls.

import { ToolError } from '../shared/errors';
import type { Modifier } from './types';

export interface KeyDef {
  /** DOM `key` value */
  key: string;
  /** DOM `code` value */
  code: string;
  keyCode: number;
  /** Text the key inserts, if any */
  text?: string;
  /** DOM location: 1 = left modifier */
  location?: number;
}

export interface KeyChord {
  modifiers: Modifier[];
  key: KeyDef;
}

const MODIFIER_ALIASES: Record<string, Modifier> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  ctl: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  super: 'meta',
  win: 'meta',
  windows: 'meta',
  os: 'meta',
};

export const MODIFIER_KEYS: Record<Modifier, KeyDef> = {
  alt: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1 },
  ctrl: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1 },
  meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1 },
  shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 },
};

/** CDP `modifiers` bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8. */
export function modifierMask(mods: readonly Modifier[]): number {
  let m = 0;
  for (const mod of mods) m |= mod === 'alt' ? 1 : mod === 'ctrl' ? 2 : mod === 'meta' ? 4 : 8;
  return m;
}

const NAMED: Record<string, KeyDef> = {};
function add(names: string[], def: KeyDef) {
  for (const n of names) NAMED[n.toLowerCase()] = def;
}
add(['Enter', 'Return', 'KP_Enter'], { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
add(['Tab'], { key: 'Tab', code: 'Tab', keyCode: 9, text: '\t' });
add(['Escape', 'Esc'], { key: 'Escape', code: 'Escape', keyCode: 27 });
add(['Backspace', 'BackSpace'], { key: 'Backspace', code: 'Backspace', keyCode: 8 });
add(['Delete', 'Del'], { key: 'Delete', code: 'Delete', keyCode: 46 });
add(['Space', 'Spacebar'], { key: ' ', code: 'Space', keyCode: 32, text: ' ' });
add(['ArrowUp', 'Up'], { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 });
add(['ArrowDown', 'Down'], { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 });
add(['ArrowLeft', 'Left'], { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 });
add(['ArrowRight', 'Right'], { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 });
add(['Home'], { key: 'Home', code: 'Home', keyCode: 36 });
add(['End'], { key: 'End', code: 'End', keyCode: 35 });
add(['PageUp', 'Page_Up', 'Prior'], { key: 'PageUp', code: 'PageUp', keyCode: 33 });
add(['PageDown', 'Page_Down', 'Next'], { key: 'PageDown', code: 'PageDown', keyCode: 34 });
add(['Insert', 'Ins'], { key: 'Insert', code: 'Insert', keyCode: 45 });
add(['CapsLock', 'Caps_Lock'], { key: 'CapsLock', code: 'CapsLock', keyCode: 20 });
add(['ContextMenu', 'Menu'], { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 });
add(['Plus'], { key: '+', code: 'Equal', keyCode: 187, text: '+' });
add(['Minus'], { key: '-', code: 'Minus', keyCode: 189, text: '-' });
for (let i = 1; i <= 12; i++) add([`F${i}`], { key: `F${i}`, code: `F${i}`, keyCode: 111 + i });
add(['Shift'], MODIFIER_KEYS.shift);
add(['Control', 'Ctrl'], MODIFIER_KEYS.ctrl);
add(['Alt', 'Option'], MODIFIER_KEYS.alt);
add(['Meta', 'Cmd', 'Command', 'Super', 'Win'], MODIFIER_KEYS.meta);

const PUNCT: Record<string, [string, number]> = {
  ';': ['Semicolon', 186],
  '=': ['Equal', 187],
  ',': ['Comma', 188],
  '-': ['Minus', 189],
  '.': ['Period', 190],
  '/': ['Slash', 191],
  '`': ['Backquote', 192],
  '[': ['BracketLeft', 219],
  '\\': ['Backslash', 220],
  ']': ['BracketRight', 221],
  "'": ['Quote', 222],
};

/** The KeyDef for one key name or character; throws ToolError for an unknown name. */
export function keyDef(name: string): KeyDef {
  const named = NAMED[name.toLowerCase()];
  if (named) return named;
  if ([...name].length === 1) {
    const ch = name;
    if (/^[a-z]$/i.test(ch)) {
      const upper = ch.toUpperCase();
      return { key: ch, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: ch };
    }
    if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
    const p = PUNCT[ch];
    if (p) return { key: ch, code: p[0], keyCode: p[1], text: ch };
    return { key: ch, code: '', keyCode: 0, text: ch };
  }
  throw new ToolError(`Error: unknown key name ${JSON.stringify(name.slice(0, 40))}.`);
}

export function parseModifiers(text: string | undefined): Modifier[] {
  if (!text || !text.trim()) return [];
  const mods: Modifier[] = [];
  for (const part of text.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    const m = MODIFIER_ALIASES[part];
    if (!m) throw new ToolError(`Error: unknown modifier ${JSON.stringify(part.slice(0, 20))}. Use ctrl, alt, shift or cmd.`);
    if (!mods.includes(m)) mods.push(m);
  }
  return mods;
}

/** "ctrl+shift+p" → chord. A lone modifier ("shift") is a chord with that modifier key itself. */
export function parseChord(text: string): KeyChord {
  const raw = text.trim();
  // A trailing "+" key: "ctrl++" → modifiers ctrl, key "+"
  const parts = raw === '+' ? ['+'] : raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+');
  const names = parts.map((p) => p.trim()).filter((p) => p.length > 0);
  if (names.length === 0) throw new ToolError('Error: empty key name.');
  const last = names[names.length - 1]!;
  const mods = names.slice(0, -1).map((m) => {
    const mod = MODIFIER_ALIASES[m.toLowerCase()];
    if (!mod) throw new ToolError(`Error: unknown modifier ${JSON.stringify(m.slice(0, 20))} in ${JSON.stringify(raw.slice(0, 40))}.`);
    return mod;
  });
  const lastMod = MODIFIER_ALIASES[last.toLowerCase()];
  if (lastMod && mods.length === 0) return { modifiers: [], key: MODIFIER_KEYS[lastMod] };
  return { modifiers: [...new Set(mods)], key: keyDef(last) };
}

/** "Backspace Backspace ctrl+a" → three chords. */
export function parseKeySequence(text: string): KeyChord[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) throw new ToolError('Error: no key given.');
  if (tokens.length > 50) throw new ToolError('Error: too many keys in one sequence (max 50).');
  return tokens.map(parseChord);
}

/** True when the chord would insert text into a field (a printable key without ctrl/alt/meta). */
export function chordInsertsText(c: KeyChord): boolean {
  const printable = !!c.key.text && c.key.key !== 'Enter' && c.key.key !== 'Tab';
  return printable && !c.modifiers.some((m) => m === 'ctrl' || m === 'alt' || m === 'meta');
}

export function chordIsEnter(c: KeyChord): boolean {
  return c.key.key === 'Enter' && !c.modifiers.some((m) => m === 'alt' || m === 'meta');
}

/**
 * macOS editing commands for CDP `commands` (the renderer does not see menu shortcuts there).
 * Models often write ctrl for these on a Mac, so both map.
 */
export function macEditingCommand(c: KeyChord): string | undefined {
  const mods = new Set(c.modifiers);
  const primary = (mods.has('meta') || mods.has('ctrl')) && !mods.has('alt');
  if (!primary) return undefined;
  const k = c.key.key.toLowerCase();
  if (mods.has('shift')) return k === 'z' ? 'redo' : undefined;
  return { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo' }[k];
}
