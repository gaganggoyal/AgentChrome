import { describe, expect, it } from 'vitest';
import { committedNumber } from '../../../src/ui/shared/ui';

describe('committedNumber', () => {
  it('keeps an unchanged value even when it is not a multiple of the step', () => {
    // Leaving the field must not turn a 200,000-token default into a 199,680 override.
    expect(committedNumber('200000', 200_000, 4096, 10_000_000, 1024)).toBe(200_000);
    expect(committedNumber('16000', 16_000, 256, 200_000, 256)).toBe(16_000);
  });

  it('keeps the value for an empty or non-numeric draft', () => {
    expect(committedNumber('', 50, 5, 500, 1)).toBe(50);
    expect(committedNumber('   ', 50, 5, 500, 1)).toBe(50);
    expect(committedNumber('abc', 50, 5, 500, 1)).toBe(50);
  });

  it('rounds a new value to the step and clamps it to the range', () => {
    expect(committedNumber('20000', 16_000, 256, 200_000, 1024)).toBe(20_480);
    expect(committedNumber('120', 50, 5, 500, 1)).toBe(120);
    expect(committedNumber('2', 50, 5, 500, 1)).toBe(5);
    expect(committedNumber('9999', 50, 5, 500, 1)).toBe(500);
  });
});
