import { describe, expect, it } from 'vitest';
import { defaultSettings, parseSettings } from '../../../src/storage/settings';

describe('settings defaults', () => {
  it('parses a fresh settings object with maxSteps 60', () => {
    expect(parseSettings({}).advanced.maxSteps).toBe(60);
    expect(parseSettings(undefined).advanced.maxSteps).toBe(60);
    expect(defaultSettings().advanced.maxSteps).toBe(60);
  });
});
