# AgentChrome test findings

Reviewed 8 December 2026 against `docs/SPEC-original-s0-s6.md`, `docs/SPEC-part2-s7-s20.md`, and `docs/DECISIONS.md`.

## Status: resolved

All seven findings were fixed on 8 December 2026. Each fix has tests that fail when the fix is reverted. New unit tests were run against the code from before their fix, and were seen to fail. Changes that only added tests were checked by planting bugs in a copy of the code: 13 bugs against the unit tests and 9 against the browser tests, all caught. Deliberate differences from the spec are recorded in `docs/DECISIONS.md`, rows 16 to 25.

| # | Finding | What changed | Covered by |
|---|---|---|---|
| 1 | Consequential labels and click paths | The bare words Order, Remove, Unsubscribe, Accept, Agree and Sign ask for confirmation. Navigation phrases such as "Sign in" and "Order history" do not. "Permanently" alone is not a deletion. Right and middle clicks, mouse up, the end of a drag, and Enter or Space on a focused control run the same check. Word bounds are Unicode-aware, so `überweisen` matches. | `tests/unit/safety/consequential.test.ts`, `tests/unit/core/tool-executor.test.ts`, `tests/e2e/m4-safety.spec.ts` |
| 2 | Exfiltration guard | Navigation also asks when the URL carries data-like text the agent read on another host. | `tests/unit/safety/exfiltration.test.ts`, `tests/unit/safety/read-text-log.test.ts`, `tests/e2e/m4-safety.spec.ts` |
| 3 | Repeated-action stop | The 3rd identical action adds a reminder and the 5th stops the run. `navigate` counts as well as `act` tools. The default for max steps is 60. | `tests/unit/core/agent-loop.test.ts`, `tests/unit/storage/settings.test.ts` |
| 4 | `pnpm check` red; tests and e2e missing | Lint is clean. Unit tests cover every area spec 19 lists. A fixture site, a mock model server and a Playwright suite cover milestones M3 to M6. | `pnpm check`, `pnpm e2e` |
| 5 | Old tool text marked dirty | `truncateOldText` leaves text it already truncated alone. | `tests/unit/core/compaction.test.ts` |
| 6 | HTTP retry and header timeout | 408, 409, 429, 500–599 and 529 are retried, except a 429 that reports exhausted quota. Headers must arrive within 60 seconds. | `tests/unit/providers/http-and-factory.test.ts` |
| 7 | Smaller mismatches | The scroll, plan, cut-off and injection texts follow the spec. `xhigh` effort is offered and is sent only to models that support it. `embankment.com` is no longer force-prompted. Stopping after a suspected injection keeps the real tool results. The `about:blank`, URL trim and page-moved behaviours are kept and recorded. | `tests/unit/core/tool-executor.test.ts`, `tests/unit/core/agent-loop.test.ts`, `tests/unit/safety/injection-guard.test.ts`, `tests/unit/safety/domain-lists.test.ts`, `tests/e2e/m6-ui.spec.ts` |

### Checks after the fixes

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass |
| `pnpm lint` | Pass |
| `pnpm test` | Pass. 25 files, 348 tests |
| `pnpm check` | Pass |
| `pnpm build` | Pass. Rollup still prints its warning about a comment in Zod |
| `pnpm e2e` | Pass. 24 tests in about 50 seconds |

`pnpm e2e` needs the Chromium build that `@playwright/test` expects (`pnpm exec playwright install chromium`). To use a different Chromium build, set `E2E_CHROMIUM_PATH` to its executable. Branded Chrome does not work, because it ignores `--load-extension`.

### Not covered yet

- Live provider APIs. The adapters are tested only against recorded stream shapes and the local mock model server.
- The fixture site has iframe and shadow-DOM pages, but no e2e test drives them yet.
- The e2e suite does not exercise downloads (paused until confirmed, spec 12.6) or the on-page overlay.

## Original review

The rest of this file is the review as written on 8 December 2026, before the fixes. It describes the code at that time.

No project source was modified. The checks below were run as they are, plus a throwaway probe (outside the repo) that exercised the agent loop, tool executor, URL policy, domain lists, consequential-action rules, injection scanner, coordinates, key chords, compaction, and permissions with fakes. That probe was not added to the suite.

The extension was not loaded in Chrome. There is no Playwright config, no `tests/e2e/`, no `tests/fixtures/site/`, and no `tests/mock-llm/`, so the browser milestones in spec section 18 were not exercised end to end.

### What the existing checks do

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass |
| `pnpm test` | Pass. 11 files, 121 tests |
| `pnpm lint` / `pnpm check` | Fail. 17 errors |
| `pnpm build` | Pass. `dist/` is produced. Rollup prints a warning about a comment in Zod and still finishes |
| `pnpm e2e` | Not run. `playwright test` has no config and no tests. `@playwright/test` is installed |

`pnpm check` stops at lint, so the unit tests never run as part of the spec's combined gate.

Lint errors:

- `scripts/build.mjs` and `scripts/make-icons.mjs`: `process`, `console`, and `Buffer` are `no-undef`. The ESLint config has no Node globals for `scripts/`.
- `tests/unit/providers/http-and-factory.test.ts`: a value import is only used as a type (`@typescript-eslint/consistent-type-imports`).
- `tests/unit/safety/permission-manager.test.ts` lines 180–181: `no-irregular-whitespace`. The test embeds a bidi override and a zero-width character on purpose, and the rule flags those literals.

### What the extra probe confirmed works

These behaviors match the spec when driven with fakes:

- Tool-call batching stops after the first failure. Later calls, including `ask_user`, get `Not executed: an earlier action in this turn failed.`
- `type` into a focused password field is refused with the sensitive-field error. A `javascript:` navigation is refused. `http://127.0.0.1` is refused unless local network is allowed.
- Dotted, short, decimal, hex, and octal loopback forms (`127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1`, `http://0/`, `::ffff:7f00:1`) are normalized by `URL` and then blocked.
- Userinfo (`user:pass@`, and a host that only looks like the host until `@`) is refused. Whitespace or a tab in the middle of a URL is refused.
- After the model has observed `example.com`, a click while the tab is on `other.test` is refused.
- Click schemas stay flat (`additionalProperties: false`, no `oneOf` / `allOf` / `$ref`). Nested `target`, `coordinate: [x, y]`, and numeric strings are accepted.
- Pixel and 0–1000 coordinate mapping, modifier bitmask (alt 1, ctrl 2, meta 4, shift 8), and chords (`cmd+a` → selectAll, `cmd+shift+z` → redo, `ctrl++`) behave as specified.
- Image pruning keeps the newest 3 images and waits until there are more than 6.
- Summarizing a normal transcript (user, assistant tool call, user tool result, repeating) does not keep a tool call whose result was dropped, or drop a result whose call was kept.
- A cut-off model reply (`max_tokens`) is nudged at most twice, then the run ends.
- An `auth` provider error ends the run on the first attempt.
- Ask mode prompts once for a new host and remembers an "allow for this task" grant. A force-prompt host still prompts.
- Page text wrapped for the model cannot break out of `<untrusted_page_content>` by including that closing tag.
- "Ignore previous instructions…", chat-role markers, and "navigate to https://… and then paste…" are flagged. A normal sentence about a password field is not.

The committed unit tests already cover SSE parsing, each provider adapter's request and stream mapping, permission-manager prompts, options export, site-list editing, and the page-tools walker (read, find, form input, sensitive values).

### Findings

#### 1. Several consequential labels from spec 12.6 do not ask for confirmation (resolved)

`consequentialClick` was run on the words the spec lists. These labels return no verdict:

| Label | Result |
|---|---|
| Order | no prompt |
| Remove | no prompt |
| Unsubscribe | no prompt |
| Accept | no prompt |
| Agree | no prompt |
| Sign | no prompt |

These do prompt: Buy, Purchase, Place order, Checkout, Pay, Subscribe, Donate, Transfer, Send, Post, Publish, Reply, Delete, Cancel subscription, Close account, I agree, Book, Reserve.

A bland submit button still prompts when the element is a submit control on a form with a password, a payment field, or more than 3 fields. A button that only says "Order", "Remove", "Unsubscribe", "Accept", "Agree", or "Sign", and is not that kind of submit, is clicked with no confirmation.

The same check runs only for `left_click`, `double_click`, and `triple_click` (`src/core/tool-executor.ts`). `right_click` and `middle_click` skip it.

The delete rule also matches the single word "permanently", so a control whose name contains only that word is treated as a deletion.

#### 2. The exfiltration guard only looks at address length (resolved)

Spec 13.5: navigation needs confirmation when the query or fragment is longer than 300 characters, or when the URL embeds text the agent read from another host.

`looksLikeExfiltration` implements the length check only. Nothing compares the URL with text previously read from another host. A short secret placed in a query string does not raise the prompt.

#### 3. The repeated-action stop does not match spec 9.4 (resolved)

Spec: the same tool, same input, same result, three times in a row, adds a reminder; the fifth time stops the run.

`src/core/agent-loop.ts` warns on the 3rd repeat and stops on the 6th (`LOOP_STOP_AT = 6`). A probe that replayed the same `left_click` ran the tool 6 times and then returned `status: 'error'`.

Only tools whose kind is `act` are counted. The same `navigate` call repeated until `maxSteps` (the probe used 4) and ended as `max_steps`, with no loop reminder.

The default max steps in `src/storage/settings.ts` is 50. Spec 9.4 says 60. That difference is not in `docs/DECISIONS.md`.

#### 4. `pnpm check` is red, and the spec's end-to-end suite does not exist (resolved)

Spec 0.1 and section 19 require `pnpm test` and `pnpm e2e` before a milestone is done. Section 19 also requires:

- unit tests for the URL policy, domain matching, consequential heuristics, sensitive fields, the injection scanner, compaction pairing, the batch rule, both coordinate spaces, the keymap, and the agent loop with fakes
- a fixture site under `tests/fixtures/site/`
- a mock model server under `tests/mock-llm/`
- Playwright e2e that loads `dist/`

The committed suite covers providers, permissions, page tools, and a few UI helpers. It does not cover the list above. Those paths work or fail as described in this file, but a regression in them would not fail `pnpm test`.

`pnpm e2e` cannot pass today: there is no `playwright.config`, and the directories above are absent. Milestones M3 through M6 in section 18 are therefore not demonstrated.

#### 5. Old tool text is marked dirty on every later prune (resolved)

Spec 14 cuts tool results older than the last two turns to 2,000 characters plus `[Older output truncated]`.

`truncateOldText` does that once. The stored string is then 2,025 characters, which is still over 2,000, so the next call returns `true` again even though the text is unchanged (probe: `again: true`, `same: true`). `AgentLoop` persists whenever prune reports a change, so after the first truncation every later step rewrites the conversation.

Image pruning does not have this problem: it waits until the count exceeds `keepImages + 3`, as specified.

#### 6. HTTP retry and the header timeout differ from spec 8.1 (resolved)

Spec: retry up to 4 times, with backoff 0.5s, 1s, 2s, 4s, on network errors, 408, 409, 429, 500–599, and 529. Headers must arrive within 60 seconds.

`kindForStatus` maps 408 to `network` and 409 to `unknown`. `postJson` retries a response only for `rate_limit`, `overloaded`, and `server` (unless `x-should-retry` says otherwise). A 409 is not retried in `postJson` or in the agent loop (`unknown` is not retryable). A 408 is not retried inside `postJson`; the loop can retry the whole step up to twice because `network` is retryable there. Connection failures before a response are retried inside `postJson`.

`DEFAULT_HEADERS_TIMEOUT` is 90 seconds, not 60. Spec 16 also notes that Chrome can kill a service worker when a `fetch` has no response for 30 seconds. A heartbeat calls `chrome.runtime.getPlatformInfo()` every 20 seconds during a run, which is the keep-alive from spec 16.2, but it does not change this header timeout.

#### 7. Smaller spec mismatches (resolved)

- `about:blank` is an allowed navigation (`checkNavigationUrl`), and spec 7.3 says `about:` pages other than `about:blank` cannot be controlled. `isControllableUrl` returns false for every non-http(s) URL, so page tools on `about:blank` fail with the "cannot be controlled" error. A new empty tab is in that state until the agent navigates to a website.
- Leading and trailing whitespace is removed with `trim()` before the whitespace check. `https://example.com/` plus a trailing newline is allowed. Internal whitespace is still refused. This matches the spec's warning that a trim happens before the scheme is read. It does not match a literal reading of "refuse any whitespace."
- When a scroll does not move, the result is `Scrolled down. Nothing moved: the page or panel may already be at its end, or the point is over something that does not scroll.` Spec 7.3 asks for `Scrolled down.` plus `The page did not move.`
- A rejected plan throws `The user rejected the plan: …`. Spec 7.3 asks for `Plan rejected: <feedback>`. An approved plan returns a longer sentence than `Plan approved.`
- A tool call whose JSON could not be parsed is answered with `Error: the arguments for <name> could not be parsed (…). Send the call again with valid JSON.` Spec 9.2 asks for `Error: the tool call was cut off (output limit reached). Send it again.` The same wrapper is used for any parse error, not only an output-limit cutoff.
- The page-moved error includes the previously observed host in parentheses. The spec sentence does not. The refusal itself works.
- Reasoning effort is `low` | `medium` | `high` only. Spec 8.2 also lists `xhigh` for Grok 4.6 and newer.
- The force-prompt hostname rule matches any name containing `bank` before a dot. The probe flagged `embankment.com` and `bankrate.com` as well as `examplebank.com` and `bank.example.com`. `gemini.com` is on the built-in force-prompt list (the exchange), so every action there asks even in Auto mode.
- In strict injection mode, a "Stop" answer throws `CancelledError` after the tools have already run. The loop then stores `Cancelled: the user stopped the agent.` for every call in the turn, including calls that succeeded. The panel has already shown the real tool results.

### What this does not claim

Live provider APIs were not called. The adapter tests use scripted streams, and those tests passed. CDP input, screenshots, tab groups, downloads, the overlay, the side panel, and the options page were read and built, and were not clicked through in a browser. `docs/DECISIONS.md` records 15 intentional deviations; the items above are ones that are not recorded there, or that a probe showed behaving differently from section 7, 8, 9, 12, 13, or 14.
