import { describe, expect, it } from 'vitest';
import { OpenAIChatCompatClient, buildChatBody, toChatMessages } from '../../../src/providers/openai-chat-compat';
import { CAPS, IMG, collect, done, mockFetch, msg, request, signal, sseResponse } from '../helpers';

const CCAPS = { ...CAPS, imagesInToolResults: false, reasoning: 'none' as const };

const STREAM = [
  { data: { id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'Sure' } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: { reasoning: 'Hmm', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Hmm' }] } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', index: 0, text: ' ok', signature: 's1' }] } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'click', arguments: '' } }] } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"x":1,' } }] } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"y":2}' } }] } }] } },
  { data: { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] } },
  { data: { id: 'c1', choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } } },
  { data: '[DONE]' },
];

describe('Chat Completions request mapping', () => {
  it('sends tool results as text and images in one following user message', () => {
    const out = toChatMessages(
      'sys',
      [
        msg('user', { type: 'text', text: 'task' }),
        msg('assistant', { type: 'tool_call', id: 'call_1', name: 'screenshot', input: {} }),
        msg('user', { type: 'tool_result', callId: 'call_1', name: 'screenshot', isError: false, content: [{ type: 'text', text: 'shot' }, IMG] }),
      ],
      'model-a',
      CCAPS,
    );
    expect(out).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'task' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'screenshot', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'shot\n[image attached below]' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Image from tool call call_1:' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
        ],
      },
    ]);
  });

  it('passes reasoning_details back only to the same model', () => {
    const details = [{ type: 'reasoning.text', text: 'x', signature: 's' }];
    const history = [msg('assistant', { type: 'reasoning', provider: 'openai-compat', model: 'model-a', raw: details }, { type: 'text', text: 'hi' })];
    expect(toChatMessages('s', history, 'model-a', CCAPS)[1]).toEqual({ role: 'assistant', content: 'hi', reasoning_details: details });
    expect(toChatMessages('s', history, 'model-b', CCAPS)[1]).toEqual({ role: 'assistant', content: 'hi' });
  });

  it('only sends reasoning and parallel_tool_calls when they apply', () => {
    const plain = buildChatBody(request([msg('user', { type: 'text', text: 'hi' })], { parallelToolCalls: true }), CCAPS, true);
    expect(plain).not.toHaveProperty('reasoning');
    expect(plain).not.toHaveProperty('parallel_tool_calls');
    expect(plain.stream_options).toEqual({ include_usage: true });
    const withEffort = buildChatBody(request([msg('user', { type: 'text', text: 'hi' })]), { ...CCAPS, reasoning: 'effort' }, true);
    expect(withEffort.reasoning).toEqual({ effort: 'low' });
    expect(withEffort.parallel_tool_calls).toBe(false);
  });
});

describe('OpenAIChatCompatClient streaming', () => {
  it('accumulates text, reasoning details and indexed tool-call deltas', async () => {
    const calls = mockFetch(sseResponse(STREAM, 9));
    const c = new OpenAIChatCompatClient({ kind: 'openai-compat', model: 'model-a', apiKey: '', baseUrl: 'http://localhost:11434/v1/', caps: CCAPS });
    const events = await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()));
    expect(calls[0]!.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(calls[0]!.headers).not.toHaveProperty('authorization');
    expect(events.filter((e) => e.type === 'reasoning_delta')).toEqual([{ type: 'reasoning_delta', text: 'Hmm' }]);
    const d = done(events);
    expect(d.stopReason).toBe('tool_calls');
    expect(d.usage).toEqual({ inputTokens: 11, outputTokens: 3, cachedInputTokens: 4 });
    expect(d.message.blocks).toEqual([
      { type: 'reasoning', provider: 'openai-compat', model: 'model-a', raw: [{ type: 'reasoning.text', index: 0, text: 'Hmm ok', signature: 's1' }] },
      { type: 'text', text: 'Sure' },
      { type: 'tool_call', id: 'call_a', name: 'click', input: { x: 1, y: 2 } },
    ]);
  });

  it('maps finish_reason length to max_tokens', async () => {
    mockFetch(
      sseResponse([
        { data: { choices: [{ index: 0, delta: { content: 'abc' } }] } },
        { data: { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] } },
        { data: '[DONE]' },
      ]),
    );
    const c = new OpenAIChatCompatClient({ kind: 'openai-compat', model: 'm', apiKey: 'k', baseUrl: 'https://openrouter.ai/api/v1', caps: CCAPS });
    expect(done(await collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).stopReason).toBe('max_tokens');
  });

  it('surfaces an error object sent inside the stream', async () => {
    mockFetch(sseResponse([{ data: { error: { code: 429, message: 'Rate limit exceeded' } } }]));
    const c = new OpenAIChatCompatClient({ kind: 'openai-compat', model: 'm', apiKey: 'k', baseUrl: 'https://openrouter.ai/api/v1', caps: CCAPS });
    await expect(collect(c.stream(request([msg('user', { type: 'text', text: 'go' })]), signal()))).rejects.toMatchObject({ kind: 'rate_limit' });
  });
});
