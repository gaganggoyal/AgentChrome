import { describe, expect, it } from 'vitest';
import { CoordinateError, computeImageScale, cssPointToModel, frameFor, modelPointToCss, modelRegionToCss } from '../../../src/core/geometry';

describe('computeImageScale and frameFor', () => {
  it('does not upscale a viewport that already fits', () => {
    const budget = { maxLongEdge: 1568, maxPixels: 1_150_000 };
    expect(computeImageScale(800, 600, budget)).toBe(1);
    expect(frameFor(800, 600, budget)).toEqual({
      cssWidth: 800,
      cssHeight: 600,
      scale: 1,
      imageWidth: 800,
      imageHeight: 600,
    });
  });

  it('shrinks to the long-edge budget', () => {
    const budget = { maxLongEdge: 500, maxPixels: 10_000_000 };
    // Long edge binds: 500/2000 = 0.25, which is tighter than the pixel budget.
    expect(computeImageScale(2000, 1000, budget)).toBe(0.25);
    const frame = frameFor(2000, 1000, budget);
    expect(frame).toMatchObject({ scale: 0.25, imageWidth: 500, imageHeight: 250 });
    expect(Math.max(frame.imageWidth, frame.imageHeight)).toBeLessThanOrEqual(budget.maxLongEdge);
    expect(frame.imageWidth * frame.imageHeight).toBeLessThanOrEqual(budget.maxPixels);
  });

  it('shrinks to the pixel budget', () => {
    const budget = { maxLongEdge: 10_000, maxPixels: 1_000_000 };
    const scale = computeImageScale(2000, 2000, budget);
    expect(scale).toBe(0.5);
    const frame = frameFor(2000, 2000, budget);
    expect(frame.imageWidth).toBe(1000);
    expect(frame.imageHeight).toBe(1000);
    expect(frame.imageWidth * frame.imageHeight).toBeLessThanOrEqual(budget.maxPixels);
    expect(Math.max(frame.imageWidth, frame.imageHeight)).toBeLessThanOrEqual(budget.maxLongEdge);
  });

  it('leaves a non-positive viewport at scale 1', () => {
    const budget = { maxLongEdge: 100, maxPixels: 100 };
    expect(computeImageScale(0, 100, budget)).toBe(1);
    expect(computeImageScale(-5, 100, budget)).toBe(1);
  });
});

describe('model coordinates', () => {
  // 400x300 CSS, long edge capped at 200 → scale 0.5, image 200x150.
  const frame = frameFor(400, 300, { maxLongEdge: 200, maxPixels: 1_000_000 });

  it('uses the scaled screenshot for pixel points', () => {
    expect(frame).toMatchObject({ scale: 0.5, imageWidth: 200, imageHeight: 150, cssWidth: 400, cssHeight: 300 });
    expect(modelPointToCss({ x: 0, y: 0 }, frame, 'pixels')).toEqual({ x: 0, y: 0 });
    expect(modelPointToCss({ x: 100, y: 75 }, frame, 'pixels')).toEqual({ x: 200, y: 150 });
    expect(() => modelPointToCss({ x: 10_000, y: 1 }, frame, 'pixels')).toThrow(CoordinateError);
    expect(() => modelPointToCss({ x: 10_000, y: 1 }, frame, 'pixels')).toThrow(/outside the screenshot \(200x150\)/);
  });

  it('maps the normalized 0-1000 grid onto the CSS viewport', () => {
    expect(modelPointToCss({ x: 0, y: 0 }, frame, 'normalized_1000')).toEqual({ x: 0, y: 0 });
    expect(modelPointToCss({ x: 500, y: 500 }, frame, 'normalized_1000')).toEqual({ x: 200, y: 150 });
    expect(() => modelPointToCss({ x: -50, y: 0 }, frame, 'normalized_1000')).toThrow(/0-1000/);
    expect(() => modelPointToCss({ x: 1500, y: 10 }, frame, 'normalized_1000')).toThrow(/0-1000/);
    expect(() => modelPointToCss({ x: Number.NaN, y: 0 }, frame, 'pixels')).toThrow(/x and y must be numbers/);
  });

  it('maps a pixel point at the far corner to the last CSS pixel', () => {
    // The last CSS pixel inside a viewport is cssWidth - 1, cssHeight - 1 (spec: clamp to the viewport).
    expect(modelPointToCss({ x: frame.imageWidth, y: frame.imageHeight }, frame, 'pixels')).toEqual({
      x: frame.cssWidth - 1,
      y: frame.cssHeight - 1,
    });
  });

  it('maps normalized (1000, 1000) to the last CSS pixel', () => {
    expect(modelPointToCss({ x: 1000, y: 1000 }, frame, 'normalized_1000')).toEqual({
      x: frame.cssWidth - 1,
      y: frame.cssHeight - 1,
    });
  });

  it('maps a region in either space', () => {
    expect(modelRegionToCss([10, 20, 110, 70], frame, 'pixels')).toEqual({ x: 20, y: 40, width: 200, height: 100 });
    expect(modelRegionToCss([110, 70, 10, 20], frame, 'pixels')).toEqual({ x: 20, y: 40, width: 200, height: 100 });
    expect(modelRegionToCss([0, 0, 1, 1], frame, 'pixels')).toEqual({ x: 0, y: 0, width: 4, height: 4 });
    expect(modelRegionToCss([0, 0, 500, 500], frame, 'normalized_1000')).toEqual({ x: 0, y: 0, width: 200, height: 150 });
  });

  it('round-trips a CSS point through both spaces', () => {
    const pixels = { x: 100, y: 50 };
    expect(cssPointToModel(pixels, frame, 'pixels')).toEqual({ x: 50, y: 25 });
    expect(modelPointToCss(cssPointToModel(pixels, frame, 'pixels'), frame, 'pixels')).toEqual(pixels);

    const normalized = { x: 200, y: 150 };
    expect(cssPointToModel(normalized, frame, 'normalized_1000')).toEqual({ x: 500, y: 500 });
    expect(modelPointToCss(cssPointToModel(normalized, frame, 'normalized_1000'), frame, 'normalized_1000')).toEqual(normalized);
  });
});
