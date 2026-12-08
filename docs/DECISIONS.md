# Decisions

Every deviation from the spec, and every choice the spec left open. Newest last.

| # | Date | Decision | Reason |
|---|---|---|---|
| 1 | 2026-12-07 | Sections 7 to 20 of the spec were missing from the delivered document; they were written in `docs/SPEC-part2-s7-s20.md` from verified sources. | The original stops after section 6 but depends on later sections. |
| 2 | 2026-12-07 | TypeScript 5.9 (not 7.0), Vite 7, Vitest 4, Node ≥ 20.19. | typescript-eslint 8 supports TS `<6.1`; Vitest 5 needs Node 22.12+, and the default Node on the dev machine is 20.20. |
| 3 | 2026-12-07 | Build = Vite (React pages) + esbuild (service worker as ESM, content scripts as IIFE) via `scripts/build.mjs`, with a static `manifest.json`. No crxjs plugin. | Content scripts injected with `chrome.scripting.executeScript({files})` must be classic scripts; one esbuild call per entry is simpler and more predictable than a plugin. Spec 4.1 allows this fallback. |
| 4 | 2026-12-07 | Tool parameters are flat (`ref` or `x`+`y`) instead of the toolset's nested `target` union; the executor also accepts the nested form. | Unions are the most common cause of schema rejection on Gemini and local OpenAI-compatible servers (spec 7.1). |
| 5 | 2026-12-07 | `coordinateSpace` capability: `normalized_1000` for Gemini, `pixels` elsewhere. | Google documents its models' pointing output as 0–1000 normalized. |
| 6 | 2026-12-07 | Auto-screenshot after action turns, default on. | Saves a model round trip per step on every provider; old images are pruned. |
| 7 | 2026-12-07 | `ToolExecutor` lives in `core/` and depends only on interfaces (spec 3.2 placed it in the worker). | Keeps it unit-testable with fakes; the worker only wires Chrome implementations in. |
| 8 | 2026-12-07 | API keys in extension-origin IndexedDB, not `chrome.storage.local`. | Content scripts can read `storage.local` by default; extension IndexedDB is unreachable from page renderers. |
| 9 | 2026-12-07 | `find` uses local ranking, not a nested model call. | No extra latency or cost, works the same on every provider; a model-backed `find` is M10. |
| 10 | 2026-12-07 | `confirm`/`prompt` dialogs are dismissed, `alert`/`beforeunload` accepted, all reported to the model. | A dismissed `confirm` is the safe default for destructive actions; accepting `beforeunload` lets agent-initiated navigation proceed. |
| 11 | 2026-12-07 | Keep-alive: an extension API call every 20 s while a run is active, plus the debugger session. | Documented timer-reset mechanism (Chrome 110+); never runs without an active run. |
| 12 | 2026-12-07 | One active run at a time (all windows). | Simplifies tab-group ownership and debugger sessions for v1. |
| 13 | 2026-12-08 | Screenshot size limits (`maxImageLongEdge`, `maxImagePixels`) are set per model under Providers → Advanced → Model capabilities, not as a global "image budget" in Options → Advanced (spec 17.2); Advanced links there. | The settings schema stores them as model capabilities, and the right size depends on each model's vision limits. |
| 14 | 2026-12-08 | Options → Data deletes through the service worker with a one-off `data.delete` message, accepted only from `options.html`. It is refused while a task runs, a task cannot start while it is deleting, and open side panels get an empty chat and list. | The worker re-saves the running conversation and holds what panels show, so deleting from the page would race it. Opening a `sidepanel` port from Options instead would count as an open panel and suppress notifications. |
| 15 | 2026-12-08 | The JSON export never includes API keys, replaces custom header values with `[redacted]`, and leaves screenshots out unless asked. Downloads started from the extension's own pages are never attributed to the agent. | Export files get attached to bug reports and shared; header values are often tokens. Without the exemption, the download guard could hold the user's own export during a run. |
