// Server-sent events parser over a fetch body (spec 8.1). Handles `event:`, multi-line `data:`,
// comments, CRLF split across chunks, a last event without a trailing blank line, and `[DONE]`.

export interface SSEEvent {
  event?: string;
  data: string;
}

export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | undefined;
  let data: string[] = [];

  const dispatch = (): SSEEvent | undefined => {
    if (data.length === 0) {
      event = undefined;
      return undefined;
    }
    const out: SSEEvent = { event, data: data.join('\n') };
    event = undefined;
    data = [];
    return out;
  };

  const processLine = (line: string): SSEEvent | undefined => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
    return undefined;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i];
        if (ch !== '\n' && ch !== '\r') continue;
        // A CR at the very end may be the first half of CRLF: wait for more data.
        if (ch === '\r' && i === buffer.length - 1) break;
        const line = buffer.slice(start, i);
        if (ch === '\r' && buffer[i + 1] === '\n') i++;
        start = i + 1;
        const ev = processLine(line);
        if (ev) yield ev;
      }
      buffer = buffer.slice(start);
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split(/\r\n|\r|\n/)) {
        const ev = processLine(line);
        if (ev) yield ev;
      }
    }
    const last = dispatch();
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

/** Parse a JSON SSE payload; `undefined` for the `[DONE]` sentinel or empty data. */
export function parseEventJson(ev: SSEEvent): unknown {
  const d = ev.data.trim();
  if (!d || d === '[DONE]') return undefined;
  return JSON.parse(d);
}
