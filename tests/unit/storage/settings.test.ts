import { describe, expect, it } from 'vitest';
import { defaultSettings, parseSettings } from '../../../src/storage/settings';

describe('settings defaults', () => {
  it('parses a fresh settings object with maxSteps 60', () => {
    expect(parseSettings({}).advanced.maxSteps).toBe(60);
    expect(parseSettings(undefined).advanced.maxSteps).toBe(60);
    expect(defaultSettings().advanced.maxSteps).toBe(60);
  });

  it('accepts xhigh reasoning effort and keeps a per-model extra-high override', () => {
    expect(defaultSettings().reasoningEffort).toBe('medium');
    expect(parseSettings({ reasoningEffort: 'xhigh' }).reasoningEffort).toBe('xhigh');
    expect(parseSettings({ reasoningEffort: 'nope' }).reasoningEffort).toBe('medium');
    const s = parseSettings({
      providers: {
        x: {
          presetId: 'xai',
          capsOverride: { 'grok-4.3': { xhighEffort: true }, 'grok-4.7': { xhighEffort: false } },
        },
      },
    });
    expect(s.providers.x?.capsOverride['grok-4.3']?.xhighEffort).toBe(true);
    expect(s.providers.x?.capsOverride['grok-4.7']?.xhighEffort).toBe(false);
  });
});
