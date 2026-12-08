// Script steps for the mock model. A step is a fixed turn, or a function of the request that
// just arrived (so a click can use the ref the previous read_page reported).

export interface ToolCallDraft {
  name: string;
  input?: unknown;
  /** Set by the server when it serializes the turn. */
  id?: string;
}

export interface AssistantTurn {
  text?: string;
  toolCalls?: ToolCallDraft[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  /** Header names are lower case. Secret headers are `[redacted]`, never the key. */
  headers: Record<string, string>;
  body: unknown;
}

export type ScriptStep = AssistantTurn | ((req: RecordedRequest) => AssistantTurn | Promise<AssistantTurn>);

export function pageStrings(body: unknown): string[] {
  const out: string[] = [];
  walk(body, (s) => {
    if (!isImageString(s)) out.push(s);
  });
  return out;
}

/** The ref read_page assigned to an element whose accessible name is exactly `name`. */
export function refNamed(body: unknown, name: string): string {
  const re = new RegExp(`"${escapeRegExp(name)}"\\s*\\[(ref_\\d+)\\]`);
  for (const s of pageStrings(body)) {
    const m = re.exec(s);
    if (m?.[1]) return m[1];
  }
  const tree = pageStrings(body)
    .filter((s) => s.includes('[ref_'))
    .join('\n')
    .slice(0, 1500);
  console.error(`mock-llm: no ref for ${JSON.stringify(name)}\n${tree}`);
  throw new Error(`Mock model: no ref for ${JSON.stringify(name)}.`);
}

/** tab_id of the agent's tab whose URL contains `urlPart` (state-change line or tab context). */
export function tabIdForUrl(body: unknown, urlPart: string): string {
  for (const s of pageStrings(body)) {
    let from = 0;
    while (from < s.length) {
      const at = s.indexOf(urlPart, from);
      if (at < 0) break;
      const window = s.slice(Math.max(0, at - 240), at + urlPart.length);
      const ids = [...window.matchAll(/tab_id:?\s*(\d+)/g)];
      const id = ids[ids.length - 1]?.[1];
      if (id) return id;
      from = at + urlPart.length;
    }
  }
  const lines = pageStrings(body)
    .filter((s) => s.includes('tab_id'))
    .join('\n')
    .slice(0, 1500);
  console.error(`mock-llm: no tab_id near ${urlPart}\n${lines}`);
  throw new Error(`Mock model: no tab_id near ${JSON.stringify(urlPart)}.`);
}

export function requireText(body: unknown, sentence: string): void {
  const hay = pageStrings(body).join('\n');
  if (hay.includes(sentence)) return;
  console.error(`mock-llm: missing ${JSON.stringify(sentence)}\n${hay.slice(-1500)}`);
  throw new Error(`Mock model: the request did not include ${JSON.stringify(sentence)}.`);
}

/** The moved-scroll sentence, and not the "did not move" sentence that contains it as a prefix. */
export function requireScrolled(body: unknown, direction: string): void {
  const hay = pageStrings(body).join('\n');
  const moved = `Scrolled ${direction}.`;
  const stuck = `Scrolled ${direction}. The page did not move.`;
  if (!hay.includes(stuck) && hay.includes(moved)) return;
  console.error(`mock-llm: scroll result was not ${JSON.stringify(moved)}\n${hay.slice(-1500)}`);
  throw new Error(`Mock model: the scroll result was not ${JSON.stringify(moved)}.`);
}

export type CoordinateSpace = 'pixels' | 'normalized_1000';

/** A CSS fraction of the viewport, in the coordinate space the provider asked the model to use. */
export function pointInScreenshot(
  body: unknown,
  fx: number,
  fy: number,
  space: CoordinateSpace = 'pixels',
): { x: number; y: number } {
  if (space === 'normalized_1000') return { x: Math.round(fx * 1000), y: Math.round(fy * 1000) };
  const { width, height } = latestImageSize(body);
  return { x: Math.round(fx * width), y: Math.round(fy * height) };
}

export function latestImageSize(body: unknown): { width: number; height: number } {
  let found: { width: number; height: number } | undefined;
  walk(body, (s) => {
    const buf = imageBuffer(s);
    if (!buf) return;
    const size = jpegSize(buf) ?? pngSize(buf);
    if (size) found = size;
  });
  if (found) return found;
  throw new Error('Mock model: the request had no screenshot to take coordinates from.');
}

/** Last 800 characters of page text, for an exhausted-script error. Skips images. */
export function requestTail(body: unknown): string {
  return pageStrings(body).join('\n').slice(-800);
}

function walk(value: unknown, visit: (s: string) => void): void {
  if (typeof value === 'string') {
    visit(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) walk(item, visit);
  }
}

function isImageString(s: string): boolean {
  return s.length > 1000 && (s.startsWith('/9j/') || s.startsWith('iVBOR') || s.startsWith('data:image'));
}

function imageBuffer(s: string): Buffer | null {
  let data = s.trim();
  const marker = data.indexOf('base64,');
  if (marker !== -1) data = data.slice(marker + 'base64,'.length);
  if (data.length < 32) return null;
  if (!data.startsWith('/9j/') && !data.startsWith('iVBOR')) return null;
  return Buffer.from(data, 'base64');
}

function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf.readUInt8(0) !== 0xff || buf.readUInt8(1) !== 0xd8) return null;
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf.readUInt8(i) !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf.readUInt8(i + 1);
    // Standalone markers (no length): stuffed byte, restart, start/end of image.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2 && i + 8 < buf.length) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
