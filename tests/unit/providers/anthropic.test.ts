import { describe, expect, it } from 'vitest';
import { AnthropicClient, buildAnthropicBody, toAnthropicMessages } from '../../../src/providers/anthropic';
import { ProviderError } from '../../../src/shared/errors';
import { CAPS, IMG, collect, done, jsonResponse, mockFetch, msg, request, signal, sseResponse } from '../helpers';

const KEY = 'sk-ant-test-0123456789abcdef';

function client(model = 'model-a') {
  return new AnthropicClient({ kind: 'anthropic', model, apiKey: KEY, baseUrl: 'https://api.anthropic.com', caps: CAPS });
}

const STREAM = [
  {
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [],
        usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 90, output_tokens: 1 },
      },
    },
  },
  { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } } },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan: click.' } } },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } } },
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
  { event: 'ping', data: { type: 'ping' } },
  { event: 'content_block_start', data: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Clicking ' } } },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'it.' } } },
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
  {
    event: 'content_block_start',
    data: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'click', input: {} } },
  },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"x": 1' } } },
  { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '0, "y": 20}' } } },
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 2 } },
  { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } } },
  { event: 'message_stop', data: { type: 'message_stop' } },
];

describe('Anthropic request mapping', () => {
  it('builds the body without sampling parameters, with caching, tools and adaptive thinking', () => {
    const body = buildAnthropicBody(request([msg('user', { type: 'text', text: 'hi' })]), CAPS, true);
    expect(body).toMatchObject({
      model: 'model-a',
      max_tokens: 1000,
      system: 'You are a test.',
      stream: true,
      cache_control: { type: 'ephemeral' },
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
    expect((body.tools as Array<Record<string, unknown>>)[0]).toHaveProperty('input_schema');
  });

  it('omits thinking when reasoning is off', () => {
    const body = buildAnthropicBody(request([msg('user', { type: 'text', text: 'hi' })]), CAPS, false);
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('output_config');
  });

  it('puts tool results first, drops images from error results and merges same-role messages', () => {
    const out = toAnthropicMessages(
      [
        msg('user', { type: 'text', text: 'task' }),
        msg('assistant', { type: 'tool_call', id: 'a', name: 'screenshot', input: {} }, { type: 'tool_call', id: 'b', name: 'click', input: { x: 1, y: 2 } }),
        msg(
          'user',
          { type: 'text', text: 'reminder' },
          { type: 'tool_result', callId: 'a', name: 'screenshot', isError: false, content: [{ type: 'text', text: 'ok' }, IMG] },
          { type: 'tool_result', callId: 'b', name: 'click', isError: true, content: [{ type: 'text', text: 'Error: x' }, IMG] },
        ),
        msg('user', { type: 'text', text: 'more' }),
      ],
      'model-a',
    );
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const last = out[2]!.content;
    expect(last.map((c) => c.type)).toEqual(['tool_result', 'tool_result', 'text', 'text']);
    expect(last[0]).toMatchObject({ tool_use_id: 'a', content: [{ type: 'text' }, { type: 'image' }] });
    expect(last[1]).toMatchObject({ tool_use_id: 'b', is_error: true, content: [{ type: 'text', text: 'Error: x' }] });
  });

  it('replays thinking only to the model that produced it', () => {
    const thinking = { type: 'reasoning' as const, provider: 'anthropic' as const, model: 'model-a', raw: { type: 'thinking', thinking: 't', signature: 's' } };
    const a = toAnthropicMessages([msg('assistant', thinking, { type: 'text', text: 'x' })], 'model-a');
    const b = toAnthropicMessages([msg('assistant', thinking, { type: 'text', text: 'x' })], 'model-b');
    expect(a[0]!.content.map((c) => c.type)).toEqual(['thinking', 'text']);
    expect(b[0]!.content.map((c) => c.type)).toEqual(['text']);
  });
});

describe('AnthropicClient streaming', () => {
  it('assembles thinking, text and tool calls and reports usage', async () => {
    const calls = mockFetch(sseResponse(STREAM));
    const events = await collect(client().stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]!.headers).toMatchObject({
      'x-api-key': KEY,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
    expect(events.filter((e) => e.type === 'text_delta').map((e) => (e as { text: string }).text).join('')).toBe('Clicking it.');
    expect(events.some((e) => e.type === 'tool_call_started')).toBe(true);
    const d = done(events);
    expect(d.stopReason).toBe('tool_calls');
    expect(d.usage).toEqual({ inputTokens: 100, outputTokens: 42, cachedInputTokens: 90 });
    expect(d.message.blocks).toEqual([
      { type: 'reasoning', provider: 'anthropic', model: 'model-a', raw: { type: 'thinking', thinking: 'Plan: click.', signature: 'sig-1' }, summary: 'Plan: click.' },
      { type: 'text', text: 'Clicking it.' },
      { type: 'tool_call', id: 'toolu_1', name: 'click', input: { x: 10, y: 20 } },
    ]);
  });

  it('marks tool calls whose JSON was cut off', async () => {
    mockFetch(
      sseResponse([
        STREAM[0]!,
        { data: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'click', input: {} } } },
        { data: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"x": 1' } } },
        { data: { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } } },
        { data: { type: 'message_stop' } },
      ]),
    );
    const d = done(await collect(client().stream(request([msg('user', { type: 'text', text: 'go' })]), signal())));
    expect(d.stopReason).toBe('max_tokens');
    const call = d.message.blocks[0];
    expect(call).toMatchObject({ type: 'tool_call', input: {} });
    expect(call && 'parseError' in call && call.parseError).toBeTruthy();
  });

  it('turns an in-stream error into a ProviderError', async () => {
    mockFetch(sseResponse([STREAM[0]!, { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }]));
    await expect(collect(client().stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).rejects.toMatchObject({
      kind: 'overloaded',
    });
  });

  it('reports a stream that ends before message_stop', async () => {
    mockFetch(sseResponse(STREAM.slice(0, 5)));
    await expect(collect(client().stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).rejects.toMatchObject({
      kind: 'network',
    });
  });

  it('retries once without thinking when the model rejects it, and remembers', async () => {
    const calls = mockFetch(
      jsonResponse(400, { type: 'error', error: { type: 'invalid_request_error', message: 'thinking is not supported on this model' } }),
      sseResponse(STREAM),
      sseResponse(STREAM),
    );
    const c = client();
    await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    expect(calls).toHaveLength(3);
    expect(calls[0]!.body).toHaveProperty('thinking');
    expect(calls[1]!.body).not.toHaveProperty('thinking');
    expect(calls[2]!.body).not.toHaveProperty('thinking');
  });

  it('never puts the API key in an error message', async () => {
    mockFetch(jsonResponse(401, { type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } }));
    const err = await collect(client().stream(request([msg('user', { type: 'text', text: 'go' })]), signal())).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe('auth');
    expect((err as ProviderError).message).not.toContain(KEY);
  });
});
