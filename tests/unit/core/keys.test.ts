import { describe, expect, it } from 'vitest';
import { chordInsertsText, chordIsEnter, macEditingCommand, modifierMask, parseChord, parseKeySequence } from '../../../src/core/keys';

describe('parseChord and parseKeySequence', () => {
  it('parses modifiers, a trailing plus, and a sequence', () => {
    const chord = parseChord('ctrl+shift+p');
    expect(chord.modifiers).toEqual(['ctrl', 'shift']);
    expect(chord.key).toMatchObject({ key: 'p', code: 'KeyP', text: 'p' });

    const plus = parseChord('ctrl++');
    expect(plus.modifiers).toEqual(['ctrl']);
    expect(plus.key.key).toBe('+');
    expect(plus.key.text).toBe('+');

    expect(parseChord('shift')).toMatchObject({ modifiers: [], key: { key: 'Shift' } });

    const seq = parseKeySequence('Backspace Backspace ctrl+a');
    expect(seq.map((c) => c.key.key)).toEqual(['Backspace', 'Backspace', 'a']);
    expect(seq.map((c) => c.modifiers)).toEqual([[], [], ['ctrl']]);
  });

  it('rejects an empty sequence, too many keys, and an unknown key name', () => {
    expect(() => parseKeySequence('   ')).toThrow('Error: no key given.');
    expect(() => parseKeySequence(Array.from({ length: 51 }, () => 'a').join(' '))).toThrow(/too many keys/);
    expect(() => parseChord('NotAKey')).toThrow(/^Error: unknown key name "NotAKey"\.$/);
  });
});

describe('modifierMask', () => {
  it('uses alt 1, ctrl 2, meta 4, and shift 8', () => {
    expect(modifierMask([])).toBe(0);
    expect(modifierMask(['alt'])).toBe(1);
    expect(modifierMask(['ctrl'])).toBe(2);
    expect(modifierMask(['meta'])).toBe(4);
    expect(modifierMask(['shift'])).toBe(8);
    expect(modifierMask(['alt', 'ctrl', 'meta', 'shift'])).toBe(15);
  });
});

describe('macEditingCommand', () => {
  it('maps cmd+a to selectAll and cmd+shift+z to redo', () => {
    expect(macEditingCommand(parseChord('cmd+a'))).toBe('selectAll');
    expect(macEditingCommand(parseChord('cmd+shift+z'))).toBe('redo');
    expect(macEditingCommand(parseChord('ctrl+c'))).toBe('copy');
    expect(macEditingCommand(parseChord('command+x'))).toBe('cut');
    expect(macEditingCommand(parseChord('meta+v'))).toBe('paste');
    expect(macEditingCommand(parseChord('cmd+z'))).toBe('undo');
    expect(macEditingCommand(parseChord('cmd+shift+a'))).toBeUndefined();
    expect(macEditingCommand(parseChord('alt+cmd+a'))).toBeUndefined();
  });
});

describe('chordInsertsText and chordIsEnter', () => {
  it('inserts text for a printable key without ctrl, alt, or meta', () => {
    expect(chordInsertsText(parseChord('a'))).toBe(true);
    expect(chordInsertsText(parseChord('shift+a'))).toBe(true);
    expect(chordInsertsText(parseChord('Space'))).toBe(true);
    expect(chordInsertsText(parseChord('ctrl+a'))).toBe(false);
    expect(chordInsertsText(parseChord('alt+a'))).toBe(false);
    expect(chordInsertsText(parseChord('cmd+a'))).toBe(false);
    expect(chordInsertsText(parseChord('Enter'))).toBe(false);
    expect(chordInsertsText(parseChord('Tab'))).toBe(false);
  });

  it('treats Enter as Enter unless alt or meta is held', () => {
    expect(chordIsEnter(parseChord('Enter'))).toBe(true);
    expect(chordIsEnter(parseChord('shift+Enter'))).toBe(true);
    expect(chordIsEnter(parseChord('ctrl+Enter'))).toBe(true);
    expect(chordIsEnter(parseChord('alt+Enter'))).toBe(false);
    expect(chordIsEnter(parseChord('cmd+Enter'))).toBe(false);
    expect(chordIsEnter(parseChord('a'))).toBe(false);
  });
});
