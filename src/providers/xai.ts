// xAI (Grok) = the Responses adapter with xAI's differences (spec 8.2, verified on docs.grok.com
// 2026-12-07): function_call_output is text-only, so images move to a following user message.

import { OpenAIResponsesClient } from './openai-responses';
import type { AdapterConfig } from './common';

export const XAI_BASE_URL = 'https://api.x.ai/v1';

export function createXaiClient(cfg: AdapterConfig): OpenAIResponsesClient {
  return new OpenAIResponsesClient({ ...cfg, kind: 'xai', caps: { ...cfg.caps, imagesInToolResults: false } });
}
