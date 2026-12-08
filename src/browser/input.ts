// Trusted input through CDP Input.* (spec 10.3).

import type { MouseButton, ScrollDirection } from '../core/interfaces';
import { macEditingCommand, modifierMask, parseChord, parseKeySequence, type KeyChord } from '../core/keys';
import type { Modifier, Point } from '../core/types';
import { sleep } from '../shared/errors';
import type { CdpSessions } from './cdp';

const BUTTON_MASK: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

export type Platform = 'mac' | 'other';

export class InputController {
  constructor(
    private readonly cdp: CdpSessions,
    private readonly platform: Platform,
  ) {}

  private mouse(tabId: number, params: Record<string, unknown>): Promise<unknown> {
    return this.cdp.send(tabId, 'Input.dispatchMouseEvent', { pointerType: 'mouse', ...params });
  }

  async move(tabId: number, p: Point): Promise<void> {
    await this.mouse(tabId, { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
  }

  async click(tabId: number, p: Point, o: { button: MouseButton; count: 1 | 2 | 3; modifiers: Modifier[] }): Promise<void> {
    const modifiers = modifierMask(o.modifiers);
    await this.mouse(tabId, { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0, modifiers });
    await sleep(50);
    for (let n = 1; n <= o.count; n++) {
      await this.mouse(tabId, {
        type: 'mousePressed', x: p.x, y: p.y, button: o.button, buttons: BUTTON_MASK[o.button], clickCount: n, modifiers,
      });
      await this.mouse(tabId, { type: 'mouseReleased', x: p.x, y: p.y, button: o.button, buttons: 0, clickCount: n, modifiers });
    }
  }

  async down(tabId: number, p: Point): Promise<void> {
    await this.mouse(tabId, { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
    await this.mouse(tabId, { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  }

  async up(tabId: number, p: Point): Promise<void> {
    await this.mouse(tabId, { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 });
    await this.mouse(tabId, { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  async drag(tabId: number, from: Point, to: Point): Promise<void> {
    await this.down(tabId, from);
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await this.mouse(tabId, { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
      await sleep(16);
    }
    await this.mouse(tabId, { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  async wheel(tabId: number, p: Point, dir: ScrollDirection, notches: number): Promise<void> {
    const px = notches * 100;
    const deltaX = dir === 'left' ? -px : dir === 'right' ? px : 0;
    const deltaY = dir === 'up' ? -px : dir === 'down' ? px : 0;
    await this.mouse(tabId, { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
    await this.mouse(tabId, { type: 'mouseWheel', x: p.x, y: p.y, button: 'none', buttons: 0, deltaX, deltaY });
  }

  /** Text goes in with insertText; "\n" presses Enter and "\t" presses Tab. */
  async typeText(tabId: number, text: string): Promise<void> {
    const parts = text.replace(/\r\n?/g, '\n').split(/([\n\t])/);
    for (const part of parts) {
      if (part === '') continue;
      if (part === '\n') await this.pressChord(tabId, parseChord('Enter'));
      else if (part === '\t') await this.pressChord(tabId, parseChord('Tab'));
      else await this.cdp.send(tabId, 'Input.insertText', { text: part });
    }
  }

  async pressKeys(tabId: number, sequence: string, repeat: number): Promise<void> {
    const chords = parseKeySequence(sequence);
    for (let r = 0; r < repeat; r++) for (const chord of chords) await this.pressChord(tabId, chord);
  }

  async holdKeys(tabId: number, chordText: string, durationMs: number, signal: AbortSignal): Promise<void> {
    const chords = parseKeySequence(chordText);
    const held: KeyChord[] = [];
    try {
      for (const c of chords) {
        await this.keyDownChord(tabId, c);
        held.push(c);
      }
      await sleep(durationMs, signal);
    } finally {
      for (const c of held.reverse()) await this.keyUpChord(tabId, c).catch(() => undefined);
    }
  }

  private keyEvent(tabId: number, params: Record<string, unknown>): Promise<unknown> {
    return this.cdp.send(tabId, 'Input.dispatchKeyEvent', params);
  }

  private async pressChord(tabId: number, chord: KeyChord): Promise<void> {
    await this.keyDownChord(tabId, chord);
    await this.keyUpChord(tabId, chord);
  }

  private async keyDownChord(tabId: number, chord: KeyChord): Promise<void> {
    const pressed: Modifier[] = [];
    for (const m of chord.modifiers) {
      pressed.push(m);
      await this.keyEvent(tabId, this.modifierEvent('rawKeyDown', m, pressed));
    }
    const mask = modifierMask(chord.modifiers);
    const k = chord.key;
    const commands = this.platform === 'mac' ? macEditingCommand(chord) : undefined;
    const typesText = !!k.text && !chord.modifiers.some((m) => m === 'ctrl' || m === 'alt' || m === 'meta');
    let text = k.text;
    if (text && chord.modifiers.includes('shift') && /^[a-z]$/.test(text)) text = text.toUpperCase();
    await this.keyEvent(tabId, {
      type: typesText ? 'keyDown' : 'rawKeyDown',
      key: typesText && text ? (k.key.length === 1 ? text : k.key) : k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      nativeVirtualKeyCode: k.keyCode,
      modifiers: mask,
      ...(k.location ? { location: k.location } : {}),
      ...(typesText && text ? { text, unmodifiedText: k.text } : {}),
      ...(commands ? { commands: [commands] } : {}),
    });
  }

  private async keyUpChord(tabId: number, chord: KeyChord): Promise<void> {
    const k = chord.key;
    await this.keyEvent(tabId, {
      type: 'keyUp',
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      nativeVirtualKeyCode: k.keyCode,
      modifiers: modifierMask(chord.modifiers),
      ...(k.location ? { location: k.location } : {}),
    });
    const remaining = [...chord.modifiers];
    while (remaining.length) {
      const m = remaining.pop()!;
      await this.keyEvent(tabId, this.modifierEvent('keyUp', m, remaining));
    }
  }

  private modifierEvent(type: 'rawKeyDown' | 'keyUp', m: Modifier, active: Modifier[]): Record<string, unknown> {
    const def = MODIFIERS[m];
    return { type, key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers: modifierMask(active), location: 1 };
  }
}

const MODIFIERS: Record<Modifier, { key: string; code: string; keyCode: number }> = {
  alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  ctrl: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91 },
  shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
};
