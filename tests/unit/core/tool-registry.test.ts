import { describe, expect, it } from 'vitest';
import { buildToolDefs, isToolEnabled, parseToolInput, TOOL_NAMES, type ToolContext } from '../../../src/core/tool-registry';
import type { JsonSchema } from '../../../src/core/types';

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    coordinateSpace: 'pixels',
    vision: true,
    mode: 'ask',
    enabledOptional: new Set(),
    ...over,
  };
}

const full = ctx({ enabledOptional: new Set(['javascript_exec', 'read_console', 'read_network']) });

const BANNED = new Set(['oneOf', 'anyOf', 'allOf', '$ref', 'format', 'pattern']);

function assertFlat(schema: JsonSchema, tool: string): void {
  expect(schema.type, tool).toBe('object');
  expect(schema.additionalProperties, tool).toBe(false);
  // Keys under `properties` are parameter names. Spec 7.1 names one of them `pattern`.
  const walk = (value: unknown, where: string): void => {
    if (Array.isArray(value) || value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key === 'properties') continue;
      expect(BANNED.has(key), `${tool} ${where} contains ${key}`).toBe(false);
    }
    if ('type' in record) expect(Array.isArray(record.type), `${tool} ${where} uses a type array`).toBe(false);
    for (const [key, child] of Object.entries(record)) {
      if (key === 'properties' && child !== null && typeof child === 'object') {
        for (const [name, prop] of Object.entries(child as Record<string, unknown>)) walk(prop, `property ${name}`);
        continue;
      }
      walk(child, where);
    }
  };
  walk(schema, 'schema');
}

describe('parseToolInput', () => {
  it('accepts a flat ref, flat x and y, a nested target, a coordinate pair, and numeric strings', () => {
    expect(parseToolInput('left_click', { ref: 'ref_12' })).toEqual({ ok: true, input: { ref: 'ref_12' } });
    expect(parseToolInput('left_click', { x: 3, y: 4 })).toEqual({ ok: true, input: { x: 3, y: 4 } });
    expect(parseToolInput('left_click', { target: { type: 'ref', ref: 'ref_3' } })).toEqual({ ok: true, input: { ref: 'ref_3' } });
    expect(parseToolInput('left_click', { target: { type: 'coordinate', x: 4, y: 9 } })).toEqual({
      ok: true,
      input: { x: 4, y: 9 },
    });
    expect(parseToolInput('left_click', { coordinate: [8, 2] })).toEqual({ ok: true, input: { x: 8, y: 2 } });
    expect(parseToolInput('hover', { x: '15', y: '16' })).toEqual({ ok: true, input: { x: 15, y: 16 } });
    expect(parseToolInput('scroll', { direction: 'down', amount: '4' })).toEqual({
      ok: true,
      input: { direction: 'down', amount: 4 },
    });
  });

  it('applies the scroll amount default', () => {
    expect(parseToolInput('scroll', { direction: 'up' })).toEqual({ ok: true, input: { direction: 'up', amount: 3 } });
  });

  it('rejects bad input with the tool name and the field', () => {
    const direction = parseToolInput('scroll', { direction: 'sideways' });
    expect(direction.ok).toBe(false);
    if (!direction.ok) {
      expect(direction.error).toMatch(/^Error: invalid input for scroll: direction: /);
    }
    const url = parseToolInput('navigate', {});
    expect(url.ok).toBe(false);
    if (!url.ok) {
      expect(url.error).toMatch(/^Error: invalid input for navigate: /);
      expect(url.error).toContain('url');
    }
    const amount = parseToolInput('scroll', { direction: 'up', amount: 50 });
    expect(amount.ok).toBe(false);
    if (!amount.ok) expect(amount.error).toContain('amount');
  });
});

describe('buildToolDefs', () => {
  it('offers a flat schema for every enabled tool', () => {
    for (const space of ['pixels', 'normalized_1000'] as const) {
      const defs = buildToolDefs(ctx({ ...full, coordinateSpace: space }));
      expect(defs.map((d) => d.name)).toEqual([...TOOL_NAMES]);
      for (const def of defs) assertFlat(def.parameters, def.name);
    }
  });
});

describe('isToolEnabled', () => {
  it('gates optional tools and screenshots', () => {
    const base = ctx();
    expect(isToolEnabled('javascript_exec', base)).toBe(false);
    expect(isToolEnabled('read_console', base)).toBe(false);
    expect(isToolEnabled('read_network', base)).toBe(false);
    expect(isToolEnabled('left_click', base)).toBe(true);
    expect(isToolEnabled('javascript_exec', full)).toBe(true);
    expect(isToolEnabled('read_console', full)).toBe(true);
    expect(isToolEnabled('read_network', full)).toBe(true);
    const blind = ctx({ vision: false });
    expect(isToolEnabled('screenshot', blind)).toBe(false);
    expect(isToolEnabled('zoom', blind)).toBe(false);
    expect(isToolEnabled('read_page', blind)).toBe(true);
    const offered = buildToolDefs(base).map((d) => d.name);
    expect(offered).not.toContain('javascript_exec');
    expect(offered).not.toContain('read_console');
    expect(offered).not.toContain('read_network');
    const unseen = buildToolDefs(blind).map((d) => d.name);
    expect(unseen).not.toContain('screenshot');
    expect(unseen).not.toContain('zoom');
  });
});
