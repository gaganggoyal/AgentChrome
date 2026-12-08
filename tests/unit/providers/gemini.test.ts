import { describe, expect, it } from 'vitest';
import { GeminiInteractionsClient, buildGeminiBody, toGeminiSteps } from '../../../src/providers/gemini-interactions';
import { CAPS, IMG, collect, done, mockFetch, msg, request, signal, sseResponse } from '../helpers';

const KEY = 'AIzaTEST0123456789abcdefghijklmnop';
const GCAPS = { ...CAPS, coordinateSpace: 'normalized_1000' as const };

const STREAM = [
  { data: { event_type: 'interaction.created', interaction: { id: 'int_1', status: 'in_progress' } } },
  { data: { event_type: 'step.start', index: 0, step: { type: 'thought' } } },
  { data: { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'Thinking' } } } },
  { data: { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sigA' } } },
  { data: { event_type: 'step.stop', index: 0 } },
  { data: { event_type: 'step.start', index: 1, step: { type: 'model_output', content: [] } } },
  { data: { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'Hel' } } },
  { data: { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'lo' } } },
  { data: { event_type: 'step.stop', index: 1 } },
  { data: { event_type: 'step.start', index: 2, step: { type: 'function_call', id: 'fc_9', name: 'click', arguments: {} } } },
  { data: { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '{"x":500,' } } },
  { data: { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '"y":250}' } } },
  { data: { event_type: 'step.stop', index: 2 } },
  {
    data: {
      event_type: 'interaction.completed',
      interaction: { id: 'int_1', status: 'requires_action', usage: { total_input_tokens: 30, total_output_tokens: 12, total_cached_tokens: 5 } },
    },
  },
];

describe('Gemini request mapping', () => {
  it('maps results, user input and model steps', () => {
    const steps = toGeminiSteps(
      [
        msg('user', { type: 'text', text: 'task' }),
        msg(
          'assistant',
          { type: 'reasoning', provider: 'gemini', model: 'model-a', raw: { type: 'thought', signature: 'sig' } },
          { type: 'reasoning', provider: 'anthropic', model: 'model-a', raw: { type: 'thinking' } },
          { type: 'text', text: 'ok' },
          { type: 'tool_call', id: 'fc_1', name: 'screenshot', input: {} },
          { type: 'tool_call', id: 'fc_2', name: 'click', input: { x: 1, y: 2 } },
        ),
        msg(
          'user',
          { type: 'tool_result', callId: 'fc_1', name: 'screenshot', isError: false, content: [{ type: 'text', text: 'shot' }, IMG] },
          { type: 'tool_result', callId: 'fc_2', name: 'click', isError: true, content: [{ type: 'text', text: 'Error: no' }, IMG] },
          { type: 'text', text: 'note' },
        ),
      ],
      'model-a',
      GCAPS,
    );
    expect(steps).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'task' }] },
      { type: 'thought', signature: 'sig' },
      { type: 'model_output', content: [{ type: 'text', text: 'ok' }] },
      { type: 'function_call', id: 'fc_1', name: 'screenshot', arguments: {} },
      { type: 'function_call', id: 'fc_2', name: 'click', arguments: { x: 1, y: 2 } },
      {
        type: 'function_result',
        call_id: 'fc_1',
        name: 'screenshot',
        result: [
          { type: 'text', text: 'shot' },
          { type: 'image', data: 'QUJD', mime_type: 'image/jpeg' },
        ],
      },
      { type: 'function_result', call_id: 'fc_2', name: 'click', result: [{ type: 'text', text: 'Error: no' }], is_error: true },
      { type: 'user_input', content: [{ type: 'text', text: 'note' }] },
    ]);
  });

  it('builds a stateless streaming body', () => {
    const body = buildGeminiBody(request([msg('user', { type: 'text', text: 'hi' })]), GCAPS, true);
    expect(body).toMatchObject({
      model: 'model-a',
      system_instruction: 'You are a test.',
      stream: true,
      store: false,
      generation_config: { max_output_tokens: 1000, thinking_level: 'low', thinking_summaries: 'auto', tool_choice: 'auto' },
    });
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({ type: 'function', name: 'click' });
  });
});

describe('GeminiInteractionsClient streaming', () => {
  it('assembles thought, text and function call steps', async () => {
    const calls = mockFetch(sseResponse(STREAM, 5));
    const c = new GeminiInteractionsClient({
      kind: 'gemini',
      model: 'model-a',
      apiKey: KEY,
      baseUrl: 'https://generativelanguage.googleapis.com',
      caps: GCAPS,
    });
    const events = await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(calls[0]!.headers['x-goog-api-key']).toBe(KEY);
    const d = done(events);
    expect(d.stopReason).toBe('tool_calls');
    expect(d.usage).toEqual({ inputTokens: 30, outputTokens: 12, cachedInputTokens: 5 });
    expect(d.message.blocks).toEqual([
      {
        type: 'reasoning',
        provider: 'gemini',
        model: 'model-a',
        raw: { type: 'thought', summary: [{ type: 'text', text: 'Thinking' }], signature: 'sigA' },
        summary: 'Thinking',
      },
      { type: 'text', text: 'Hello' },
      { type: 'tool_call', id: 'fc_9', name: 'click', input: { x: 500, y: 250 } },
    ]);
  });

  it('reports a stream that never completes', async () => {
    mockFetch(sseResponse(STREAM.slice(0, 4)));
    const c = new GeminiInteractionsClient({ kind: 'gemini', model: 'm', apiKey: KEY, baseUrl: 'https://g.example', caps: GCAPS });
    await expect(collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).rejects.toMatchObject({ kind: 'network' });
  });

  it('maps an in-stream error', async () => {
    mockFetch(sseResponse([{ data: { event_type: 'error', error: { code: 'RESOURCE_EXHAUSTED', message: 'Quota' } } }]));
    const c = new GeminiInteractionsClient({ kind: 'gemini', model: 'm', apiKey: KEY, baseUrl: 'https://g.example', caps: GCAPS });
    await expect(collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).rejects.toMatchObject({ kind: 'rate_limit' });
  });
});
