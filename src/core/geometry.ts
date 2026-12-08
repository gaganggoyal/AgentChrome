// Screenshot sizing and coordinate mapping (spec 7.2, 10.2). Pure functions, shared by the
// executor (model coordinates → CSS px) and the driver (CSS viewport → image size).

import type { ImageBudget } from './interfaces';
import type { CoordinateSpace, Point, Rect, ScreenshotFrame } from './types';

/** Image px per CSS px so the viewport image fits the budget (never upscales). */
export function computeImageScale(cssWidth: number, cssHeight: number, budget: ImageBudget): number {
  if (cssWidth <= 0 || cssHeight <= 0) return 1;
  const longEdge = Math.max(cssWidth, cssHeight);
  const scale = Math.min(
    1,
    budget.maxLongEdge / longEdge,
    Math.sqrt(budget.maxPixels / (cssWidth * cssHeight)),
  );
  return scale;
}

export function frameFor(cssWidth: number, cssHeight: number, budget: ImageBudget): ScreenshotFrame {
  const scale = computeImageScale(cssWidth, cssHeight, budget);
  return {
    cssWidth,
    cssHeight,
    scale,
    imageWidth: Math.max(1, Math.round(cssWidth * scale)),
    imageHeight: Math.max(1, Math.round(cssHeight * scale)),
  };
}

export class CoordinateError extends Error {}

/**
 * A point the model gave (in its coordinate space) as CSS viewport px. Points slightly outside
 * the image (rounding) are clamped; points clearly outside are refused.
 */
export function modelPointToCss(p: Point, frame: ScreenshotFrame, space: CoordinateSpace): Point {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new CoordinateError('x and y must be numbers.');
  let x: number;
  let y: number;
  if (space === 'normalized_1000') {
    if (p.x < -5 || p.y < -5 || p.x > 1005 || p.y > 1005) {
      throw new CoordinateError(`Coordinates (${p.x}, ${p.y}) are outside the 0-1000 range.`);
    }
    x = (p.x / 1000) * frame.cssWidth;
    y = (p.y / 1000) * frame.cssHeight;
  } else {
    const tol = 0.02;
    if (
      p.x < -frame.imageWidth * tol ||
      p.y < -frame.imageHeight * tol ||
      p.x > frame.imageWidth * (1 + tol) ||
      p.y > frame.imageHeight * (1 + tol)
    ) {
      throw new CoordinateError(
        `Coordinates (${p.x}, ${p.y}) are outside the screenshot (${frame.imageWidth}x${frame.imageHeight}).`,
      );
    }
    x = p.x / frame.scale;
    y = p.y / frame.scale;
  }
  return {
    x: clamp(x, 0, Math.max(0, frame.cssWidth - 1)),
    y: clamp(y, 0, Math.max(0, frame.cssHeight - 1)),
  };
}

/** A [x0, y0, x1, y1] region in model space as a CSS rect (at least 4x4 px). */
export function modelRegionToCss(
  region: [number, number, number, number],
  frame: ScreenshotFrame,
  space: CoordinateSpace,
): Rect {
  const a = modelPointToCss({ x: Math.min(region[0], region[2]), y: Math.min(region[1], region[3]) }, frame, space);
  const b = modelPointToCss({ x: Math.max(region[0], region[2]), y: Math.max(region[1], region[3]) }, frame, space);
  const width = Math.max(4, b.x - a.x);
  const height = Math.max(4, b.y - a.y);
  return { x: a.x, y: a.y, width, height };
}

/** A CSS point as the model would write it (used to report element positions). */
export function cssPointToModel(p: Point, frame: ScreenshotFrame, space: CoordinateSpace): Point {
  if (space === 'normalized_1000') {
    return { x: Math.round((p.x / frame.cssWidth) * 1000), y: Math.round((p.y / frame.cssHeight) * 1000) };
  }
  return { x: Math.round(p.x * frame.scale), y: Math.round(p.y * frame.scale) };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
