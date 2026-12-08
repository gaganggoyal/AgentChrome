// Canonical, provider-neutral data model (spec section 6). Adapters convert at the edge.

export type Role = 'user' | 'assistant';

export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/webp';

/** Provider-specific payload kept on a block so the adapter that produced it can replay it exactly. */
export interface ProviderMeta {
  provider: ProviderKind;
  model: string;
  raw: unknown;
}

export type TextBlock = { type: 'text'; text: string };
export type ImageBlock = {
  type: 'image';
  mediaType: ImageMediaType;
  /** base64, no `data:` prefix */
  data: string;
  width: number;
  height: number;
};
/** Placeholder left where an old image was removed by compaction. */
export type PrunedImage = { type: 'image_pruned'; note: string };
export type ToolCallBlock = {
  type: 'tool_call';
  id: string;
  name: string;
  input: unknown;
  /** Set when the model's arguments could not be parsed (e.g. cut off by the output limit). */
  parseError?: string;
  providerMeta?: ProviderMeta;
};
export type ToolResultContent = TextBlock | ImageBlock | PrunedImage;
export type ToolResultBlock = {
  type: 'tool_result';
  callId: string;
  name: string;
  isError: boolean;
  content: ToolResultContent[];
};
/**
 * Opaque reasoning the provider requires to be sent back unchanged (Anthropic thinking blocks,
 * OpenAI/xAI reasoning items, Gemini thought steps, OpenRouter reasoning_details).
 */
export type ReasoningBlock = {
  type: 'reasoning';
  provider: ProviderKind;
  model: string;
  raw: unknown;
  summary?: string;
};

export type Block = TextBlock | ImageBlock | PrunedImage | ToolCallBlock | ToolResultBlock | ReasoningBlock;

export type MessageKind = 'task' | 'tool_results' | 'reminder' | 'summary' | 'answer';

export interface Message {
  role: Role;
  blocks: Block[];
  turnId: string;
  createdAt: number;
  kind?: MessageKind;
}

export type JsonSchema = {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
};
export type JsonSchemaProperty =
  | { type: 'string'; description?: string; enum?: string[] }
  | { type: 'number' | 'integer'; description?: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description?: string }
  | {
      type: 'array';
      description?: string;
      items: { type: 'string' | 'number' | 'integer' };
      minItems?: number;
      maxItems?: number;
    };

export interface ToolDef {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export interface ModelRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolDef[];
  maxOutputTokens: number;
  reasoningEffort?: ReasoningEffort;
  parallelToolCalls: boolean;
}

export type StopReason = 'end' | 'tool_calls' | 'max_tokens' | 'refusal' | 'other';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export type ProviderErrorKind =
  | 'auth'
  | 'permission'
  | 'not_found'
  | 'rate_limit'
  | 'overloaded'
  | 'context_length'
  | 'invalid_request'
  | 'server'
  | 'network'
  | 'aborted'
  | 'unknown';

export interface ProviderErrorInfo {
  kind: ProviderErrorKind;
  status?: number;
  message: string;
  retryAfterMs?: number;
}

export type ModelStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_call_started'; id: string; name: string }
  | { type: 'message_done'; message: Message; stopReason: StopReason; usage: Usage };

export type ProviderKind = 'anthropic' | 'openai' | 'xai' | 'gemini' | 'openai-compat';

export type CoordinateSpace = 'pixels' | 'normalized_1000';

export interface ProviderCapabilities {
  /** The model accepts images at all. */
  vision: boolean;
  /** Images may be part of a tool result; otherwise they move to a following user message. */
  imagesInToolResults: boolean;
  parallelToolCalls: boolean;
  reasoning: 'none' | 'effort';
  /** Accepts reasoning effort `xhigh` (spec 8.2). Absent means no. */
  xhighEffort?: boolean;
  coordinateSpace: CoordinateSpace;
  maxImageLongEdge: number;
  maxImagePixels: number;
  contextWindow: number;
  maxOutputTokens: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The frame of the last screenshot of a tab: how model coordinates map back to CSS pixels. */
export interface ScreenshotFrame {
  cssWidth: number;
  cssHeight: number;
  /** image px per CSS px */
  scale: number;
  imageWidth: number;
  imageHeight: number;
}

export interface Screenshot {
  image: ImageBlock;
  frame: ScreenshotFrame;
  url: string;
  capturedAt: number;
}

export interface TabInfo {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
}

export type StateChange =
  | { type: 'tab_opened'; tabId: number; url: string }
  | { type: 'tab_closed'; tabId: number }
  | { type: 'download_started'; downloadId: number; url: string; filename?: string }
  | { type: 'download_completed'; downloadId: number; url: string; sizeBytes?: number }
  | { type: 'download_failed'; downloadId: number; url: string; error?: string }
  | { type: 'download_blocked'; downloadId: number; url: string }
  | { type: 'dialog'; kind: string; message: string; accepted: boolean };

export type Modifier = 'alt' | 'ctrl' | 'meta' | 'shift';

export interface ElementSummary {
  tag: string;
  role: string;
  name: string;
  /** Visible text or value of the clickable ancestor (button/link) if any. */
  actionText: string;
  href?: string;
  inputType?: string;
  sensitive: SensitiveKind | null;
  form?: FormSummary;
}

export interface FormSummary {
  fieldCount: number;
  hasPassword: boolean;
  hasPayment: boolean;
  action?: string;
}

export type SensitiveKind = 'password' | 'payment card' | 'bank account' | 'one-time code' | 'government id' | 'pin';

export interface ResolvedRef {
  point: Point;
  role: string;
  name: string;
  sensitive: SensitiveKind | null;
  /** Set when another element covers the target: a click at `point` lands on that element. */
  coveredBy?: string;
}

export type PermissionMode = 'ask' | 'plan' | 'auto';
