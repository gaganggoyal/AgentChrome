import { describe, expect, it } from 'vitest';
import { OpenAIResponsesClient, buildResponsesBody, toResponsesInput } from '../../../src/providers/openai-responses';
import { createXaiClient } from '../../../src/providers/xai';
import { CAPS, IMG, collect, done, jsonResponse, mockFetch, msg, request, signal, sseResponse } from '../helpers';

const KEY = 'sk-test-0123456789abcdefghij';

const reasoningItem = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Plan' }], encrypted_content: 'enc==' };
const callItem = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'click', arguments: '{"x":5,"y":6}', status: 'completed' };

const STREAM = [
  { event: 'response.created', data: { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } } },
  { event: 'response.output_item.added', data: { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [] } } },
  { event: 'response.reasoning_summary_text.delta', data: { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Plan' } },
  { event: 'response.output_item.done', data: { type: 'response.output_item.done', output_index: 0, item: reasoningItem } },
  {
    event: 'response.output_item.added',
    data: { type: 'response.output_item.added', output_index: 1, item: { ...callItem, arguments: '', status: 'in_progress' } },
  },
  { event: 'response.function_call_arguments.delta', data: { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"x":5' } },
  { event: 'response.output_item.done', data: { type: 'response.output_item.done', output_index: 1, item: callItem } },
  {
    event: 'response.completed',
    data: {
      type: 'response.completed',
      response: {
        id: 'resp_1',
        status: 'completed',
        output: [reasoningItem, callItem],
        usage: { input_tokens: 50, input_tokens_details: { cached_tokens: 20 }, output_tokens: 7 },
      },
    },
  },
];

const shotResult = msg('user', {
  type: 'tool_result',
  callId: 'call_1',
  name: 'screenshot',
  isError: false,
  content: [{ type: 'text', text: 'Screenshot taken.' }, IMG],
});

describe('Responses request mapping', () => {
  it('sends images inside function_call_output for OpenAI, with detail "original"', () => {
    const items = toResponsesInput([shotResult], 'openai', 'model-a', CAPS);
    expect(items).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_1',
        output: [
          { type: 'input_text', text: 'Screenshot taken.' },
          { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD', detail: 'original' },
        ],
      },
    ]);
  });

  it('moves images to a following user message when tool results cannot carry them (xAI)', () => {
    const items = toResponsesInput([shotResult], 'xai', 'model-a', { ...CAPS, imagesInToolResults: false });
    expect(items[0]).toEqual({ type: 'function_call_output', call_id: 'call_1', output: 'Screenshot taken.\n[image attached below]' });
    expect(items[1]).toEqual({
      role: 'user',
      content: [
        { type: 'input_text', text: 'Image from tool call call_1:' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD', detail: 'high' },
      ],
    });
  });

  it('replays reasoning items only for the same provider and model, in order', () => {
    const history = msg(
      'assistant',
      { type: 'reasoning', provider: 'openai', model: 'model-a', raw: reasoningItem },
      { type: 'text', text: 'Doing it.' },
      { type: 'tool_call', id: 'call_1', name: 'click', input: { x: 5, y: 6 } },
    );
    expect(toResponsesInput([history], 'openai', 'model-a', CAPS)).toEqual([
      reasoningItem,
      { role: 'assistant', content: 'Doing it.' },
      { type: 'function_call', call_id: 'call_1', name: 'click', arguments: '{"x":5,"y":6}' },
    ]);
    expect(toResponsesInput([history], 'openai', 'model-b', CAPS)[0]).toEqual({ role: 'assistant', content: 'Doing it.' });
    expect(toResponsesInput([history], 'xai', 'model-a', CAPS)[0]).toEqual({ role: 'assistant', content: 'Doing it.' });
  });

  it('builds a stateless body with encrypted reasoning', () => {
    const body = buildResponsesBody(request([msg('user', { type: 'text', text: 'hi' })]), 'openai', CAPS, true);
    expect(body).toMatchObject({
      instructions: 'You are a test.',
      store: false,
      stream: true,
      max_output_tokens: 1000,
      parallel_tool_calls: false,
      reasoning: { effort: 'low', summary: 'auto' },
      include: ['reasoning.encrypted_content'],
    });
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({ type: 'function', name: 'click', strict: false });
  });
});

describe('OpenAIResponsesClient streaming', () => {
  it('keeps the authoritative reasoning item and parses function calls', async () => {
    const calls = mockFetch(sseResponse(STREAM));
    const c = new OpenAIResponsesClient({ kind: 'openai', model: 'model-a', apiKey: KEY, baseUrl: 'https://api.openai.com/v1', caps: CAPS });
    const events = await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(events.find((e) => e.type === 'reasoning_delta')).toEqual({ type: 'reasoning_delta', text: 'Plan' });
    const d = done(events);
    expect(d.stopReason).toBe('tool_calls');
    expect(d.usage).toEqual({ inputTokens: 50, outputTokens: 7, cachedInputTokens: 20 });
    expect(d.message.blocks).toEqual([
      { type: 'reasoning', provider: 'openai', model: 'model-a', raw: reasoningItem, summary: 'Plan' },
      { type: 'tool_call', id: 'call_1', name: 'click', input: { x: 5, y: 6 } },
    ]);
  });

  it('maps an incomplete response to max_tokens', async () => {
    mockFetch(
      sseResponse([
        {
          data: {
            type: 'response.incomplete',
            response: {
              status: 'incomplete',
              incomplete_details: { reason: 'max_output_tokens' },
              output: [{ type: 'message', content: [{ type: 'output_text', text: 'Partial' }] }],
              usage: { input_tokens: 1, output_tokens: 2 },
            },
          },
        },
      ]),
    );
    const c = new OpenAIResponsesClient({ kind: 'openai', model: 'model-a', apiKey: KEY, baseUrl: 'https://api.openai.com/v1', caps: CAPS });
    const d = done(await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal())));
    expect(d.stopReason).toBe('max_tokens');
    expect(d.message.blocks).toEqual([{ type: 'text', text: 'Partial' }]);
  });

  it('falls back to detail "high" when a model rejects "original"', async () => {
    const calls = mockFetch(
      jsonResponse(400, { error: { message: "Invalid value: 'original'. Supported values for detail are 'low', 'high' and 'auto'.", type: 'invalid_request_error' } }),
      sseResponse(STREAM),
    );
    const c = new OpenAIResponsesClient({ kind: 'openai', model: 'model-a', apiKey: KEY, baseUrl: 'https://api.openai.com/v1', caps: CAPS });
    await collect(c.stream(request([shotResult]), signal()));
    const output = (calls[1]!.body!.input as Array<{ output: Array<{ detail?: string }> }>)[0]!.output;
    expect(output[1]!.detail).toBe('high');
  });

  it('xAI uses its base URL and text-only tool output', async () => {
    const calls = mockFetch(sseResponse(STREAM));
    const c = createXaiClient({ kind: 'xai', model: 'grok-x', apiKey: KEY, baseUrl: 'https://api.x.ai/v1', caps: CAPS });
    expect(c.kind).toBe('xai');
    expect(c.caps.imagesInToolResults).toBe(false);
    await collect(c.stream(request([shotResult]), signal()));
    expect(calls[0]!.url).toBe('https://api.x.ai/v1/responses');
    const input = calls[0]!.body!.input as Array<Record<string, unknown>>;
    expect(typeof input[0]!.output).toBe('string');
    expect(input[1]!.role).toBe('user');
  });
});
