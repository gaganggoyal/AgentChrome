// Normalization of page- and model-supplied strings before they reach the model, a prompt or a log.
// Rules follow Anthropic's toolset SDK (src/lib/internal/toolsets/sanitize.ts, verified 2026-12-07).

/** C0/C1 controls, line separators and bidi controls: anything that breaks or reorders one line. */
const LINE_UNSAFE = '\\x00-\\x1f\\x7f-\\x9f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069';
const CONTROL_RE = new RegExp(`[${LINE_UNSAFE}]+`, 'g');
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/gu;

/** The API limit for one text field (a title, a URL). */
export const FIELD_MAX = 4096;

/** Replace unpaired surrogates (which cannot be encoded as UTF-8) with U+FFFD. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE_RE, '�');
}

/** The first `limit` code points of `text` (never splits a surrogate pair). */
export function cutPoints(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = 0;
  let points = 0;
  for (const ch of text) {
    if (points === limit) break;
    points += 1;
    end += ch.length;
  }
  return text.slice(0, end);
}

/** One line of page- or model-supplied text: controls folded to a space, trimmed, cut to `limit`. */
export function oneLine(text: string, limit: number = FIELD_MAX): string {
  return cutPoints(wellFormed(text).replace(CONTROL_RE, ' ').trim(), limit);
}

/** A URL as the model reads it: one line, held to the field limit; a longer one starts with `…`. */
export function boundedUrl(url: string): string {
  const line = oneLine(url, Infinity);
  return cutPoints(line, FIELD_MAX) === line ? line : '…' + cutPoints(line, FIELD_MAX - 1);
}

/** Cut a multi-line text to `limit` code points, saying so at the end. */
export function truncateText(text: string, limit: number, note?: string): string {
  const clean = wellFormed(text);
  const cut = cutPoints(clean, limit);
  if (cut.length === clean.length) return clean;
  return `${cut}\n${note ?? `[Truncated at ${limit} characters.]`}`;
}

const INVISIBLE_RE =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e007f}]/gu;

/**
 * What a person approving an action reads must be what runs: escape every invisible or
 * direction-changing character as \u{…} so it shows up (Anthropic SDK guidance on `confirm`).
 */
export function escapeInvisible(text: string): string {
  return wellFormed(text).replace(INVISIBLE_RE, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);
}

/** Quote a value for a one-line description: oneLine + JSON quoting, cut to `limit`. */
export function quote(text: string, limit = 80): string {
  const line = oneLine(text, limit + 1);
  return JSON.stringify(line.length > limit ? `${cutPoints(line, limit)}…` : line);
}
