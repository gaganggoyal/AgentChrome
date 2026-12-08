// Local model. Speaks the SSE shapes the Anthropic and OpenAI Chat adapters parse.
// A 400 (not a 5xx) is deliberate: the adapters retry 500s and would burn later script steps.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  requestTail,
  type AssistantTurn,
  type RecordedRequest,
  type ScriptStep,
  type ToolCallDraft,
} from './script';

export interface MockModel {
  baseURL: string;
  /** Same array for the life of the server. `setScript` clears it. */
  requests: RecordedRequest[];
  setScript(steps: ScriptStep[]): void;
  close(): Promise<void>;
}

const SECRET_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key']);
const MODEL = { id: 'mock-model', display_name: 'Mock model' };

export async function startMockModel(): Promise<MockModel> {
  let steps: ScriptStep[] = [];
  let cursor = 0;
  let toolIds = 0;
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`mock-llm: ${message}`);
      if (!res.headersSent) fail(res, 400, `Mock model: ${message}`);
      else res.destroy();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors());
      res.end();
      return;
    }
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const recorded = await record(req, pathname);
    requests.push(recorded);
    const kind = route(req.method ?? 'GET', pathname);
    if (kind === 'models') {
      json(res, 200, { data: [MODEL] });
      return;
    }
    if (!kind) {
      const message = `Mock model: no handler for ${req.method ?? 'GET'} ${pathname}.`;
      console.error(message);
      fail(res, 400, message);
      return;
    }
    if (cursor >= steps.length) {
      const message = `Mock model: no step ${cursor + 1} is left.`;
      console.error(`${message}\n${requestTail(recorded.body)}`);
      fail(res, 400, message);
      return;
    }
    const step = steps[cursor]!;
    cursor += 1;
    let turn: AssistantTurn;
    try {
      turn = typeof step === 'function' ? await step(recorded) : step;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`mock-llm step ${cursor} failed: ${message}`);
      fail(res, 400, message);
      return;
    }
    const calls = (turn.toolCalls ?? []).map((call) => ({ ...call, id: callId(kind, ++toolIds) }));
    const body = kind === 'anthropic' ? anthropicSse({ ...turn, toolCalls: calls }) : openaiSse({ ...turn, toolCalls: calls });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', ...cors() });
    res.end(body);
  }

  await listen(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('The mock model did not bind a TCP port.');
  return {
    baseURL: `http://127.0.0.1:${addr.port}`,
    requests,
    setScript(next) {
      steps = next;
      cursor = 0;
      toolIds = 0;
      requests.length = 0;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

function route(method: string, pathname: string): 'models' | 'anthropic' | 'openai' | null {
  if (method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) return 'models';
  if (method === 'POST' && pathname === '/v1/messages') return 'anthropic';
  if (method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) return 'openai';
  return null;
}

function callId(kind: 'anthropic' | 'openai', n: number): string {
  return kind === 'anthropic' ? `toolu_${n}` : `call_${n}`;
}

async function record(req: IncomingMessage, pathname: string): Promise<RecordedRequest> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const text = Array.isArray(value) ? value.join(', ') : (value ?? '');
    headers[name] = SECRET_HEADERS.has(name) ? '[redacted]' : text;
  }
  const raw = await readBody(req);
  let body: unknown = null;
  if (raw.length > 0) {
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      body = { unparsed: raw.slice(0, 500) };
    }
  }
  return { method: req.method ?? 'GET', path: pathname, headers, body };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('Timed out reading the request body.'));
    }, 20_000);
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) {
        clearTimeout(timer);
        reject(new Error('The request body is larger than 32MB.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function anthropicSse(turn: AssistantTurn): string {
  const events: unknown[] = [
    sse('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_e2e',
        type: 'message',
        role: 'assistant',
        content: [],
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }),
  ];
  let index = 0;
  if (turn.text) {
    events.push(
      sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }),
      sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: turn.text } }),
      sse('content_block_stop', { type: 'content_block_stop', index }),
    );
    index += 1;
  }
  for (const call of turn.toolCalls ?? []) events.push(...toolUse(index++, call));
  const stop = (turn.toolCalls?.length ?? 0) > 0 ? 'tool_use' : 'end_turn';
  events.push(
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 20 } }),
    sse('message_stop', { type: 'message_stop' }),
  );
  return events.join('');
}

function toolUse(index: number, call: ToolCallDraft): string[] {
  return [
    sse('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
    }),
    sse('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input ?? {}) },
    }),
    sse('content_block_stop', { type: 'content_block_stop', index }),
  ];
}

function openaiSse(turn: AssistantTurn): string {
  const chunks: unknown[] = [{ choices: [{ index: 0, delta: { role: 'assistant', ...(turn.text ? { content: turn.text } : {}) } }] }];
  (turn.toolCalls ?? []).forEach((call, index) => {
    chunks.push({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index,
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
              },
            ],
          },
        },
      ],
    });
  });
  const finish = (turn.toolCalls?.length ?? 0) > 0 ? 'tool_calls' : 'stop';
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
  chunks.push({
    choices: [],
    usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
  });
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function cors(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-private-network': 'true',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors() });
  res.end(JSON.stringify(body));
}

function fail(res: ServerResponse, status: number, message: string): void {
  json(res, status, { type: 'error', error: { type: 'invalid_request_error', message }, message });
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
