# Provider notes

What was verified for each provider, when, and against what. Re-check before changing an adapter.

## Anthropic (verified 2026-12-07)

- Source: `@anthropic-ai/sdk` 1.17.0 (commit e63850c, 2026-12-03), `browser-toolset.md` in that repo, https://platform.claude.com/docs/en/api/migration-2026-10-21, https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool.
- `anthropic-version: 2026-10-21`. Sampling parameters (`temperature`, `top_p`, `top_k`) return 400 in this version.
- Auth: `x-api-key` or `Authorization: Bearer` are both accepted. Browser contexts send `anthropic-dangerous-direct-browser-access: true`.
- `thinking: {type: "adaptive", display?: "summarized"|"omitted"}`, `output_config: {effort: "low"|"medium"|"high"|"xhigh"|"max"}`.
- Top-level `cache_control: {type: "ephemeral", ttl?: "5m"|"1h"}` marks the last cacheable block automatically.
- Stop reasons: `end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `pause_turn`, `refusal`, `model_context_window_exceeded`.
- Retry hints: `x-should-retry`, `retry-after-ms`, `retry-after`; 529 = overloaded.
- Models in the SDK's `Model` type include `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`.
- Browser toolset `browser_toolset_20260801`: 31 members, member input types and acknowledgement texts recorded in spec 6A/7.

## OpenAI (verified 2026-12-07)

- Source: `openai-node` 7.71.0 (commit 0834439, 2026-12-06), `src/resources/responses/responses.ts`, `src/resources/shared.ts`.
- `function_call_output.output`: `string | Array<input_text | input_image | input_file>` — images in tool results are supported.
- `input_image.detail`: `low | high | auto | original`.
- Reasoning items: `{type: "reasoning", id, summary[], encrypted_content}`; use the item from `response.output_item.done` (the `.added` one may be incomplete).
- `ReasoningEffort`: `none | minimal | low | medium | high | xhigh | max`.
- Models in `ChatModel`: `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`, … Tier roles (Astra most capable, Sol everyday, Terra visual reasoning/computer use, Luna efficient) are from news summaries of OpenAI's guide, not verified at the source.

## xAI (verified 2026-12-07)

- Source: https://docs.grok.com (docs.x.ai redirects there): models, Responses API reference, function calling, reasoning, image understanding pages.
- `POST https://api.x.ai/v1/responses` supported; Chat Completions deprecated.
- `function_call_output.output` is documented as a string only. Images go in a following user message.
- Function calls arrive whole (`response.output_item.done`), no argument deltas. No `[DONE]` sentinel.
- `include: ["reasoning.encrypted_content"]` + `store: false`: resend every output item in order; altered ciphertext → 400.
- `grok-4.7`: text+image, 500k context, efforts low/medium/high/xhigh (default high). Images ≤ 25 MiB, JPEG/PNG/WebP, at least 512 px total.

## Google Gemini (verified 2026-12-07)

- Source: `@google/genai` 3.7.0 (commit 4bfaaac, 2026-12-03): `src/gaos/models/interactions/*`, `src/gaos/funcs/interactions-create.ts`, README, `sdk-samples/interactions_function_calling_client_state.ts`; https://aistudio.google.com/docs/computer-use; https://aistudio.google.com/docs/image-understanding.
- `POST https://generativelanguage.googleapis.com/{api_version}/interactions` (SDK default `v1beta`), header `x-goog-api-key`, `Accept: text/event-stream` when streaming.
- Input: `Step[]` (`user_input`, `model_output`, `thought {signature, summary}`, `function_call {id, name, arguments}`, `function_result {call_id, name, result, is_error}`).
- `function_result.result` may hold `text` and `image {data, mime_type}` contents.
- SSE `event_type`: `interaction.created`, `interaction.status_update`, `step.start`, `step.delta` (`text`, `arguments_delta`, `thought_signature`, `thought_summary`, …), `step.stop`, `interaction.completed`, `error`.
- `generation_config.thinking_level`: `minimal | low | medium | high | xhigh`.
- Pointing coordinates are normalized 0–1000.
- Models in the SDK `Model` type include `gemini-4-argon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-3.8-flash`, `gemini-3.1-pro-preview`.

## OpenRouter / OpenAI-compatible (verified 2026-12-07)

- Source: https://openrouter.ai/docs (quickstart, tool-calling, image understanding, reasoning tokens, models API).
- `role: "tool"` messages: text content in all documented examples; images go in a following user message.
- `reasoning_details` must be sent back unchanged on the assistant message, in order.
- Optional headers: `HTTP-Referer`, `X-OpenRouter-Title`.
- `GET /api/v1/models?supported_parameters=tools&input_modalities=image` filters tool-capable vision models.
