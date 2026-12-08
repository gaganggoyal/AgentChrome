# BrowserAgent (AgentChrome)

A Chrome extension that lets an AI model of your choice do tasks in your browser. You type a task in the side panel. The model reads the page, clicks, types, scrolls and switches tabs. It asks you before it does anything risky.

It works with Anthropic, OpenAI, xAI (Grok), Google Gemini, OpenRouter, local models through Ollama or LM Studio, and any OpenAI-compatible endpoint.

> **Status (December 2026):** the unit tests (348) and the browser tests (24) pass, but they run against a local mock model. The extension has not yet been run against a live provider API, so your first real task is also its first live test. Expect rough edges, and start with the safety advice below.

## Requirements

- Chrome 125 or later
- Node.js 20.19 or later and pnpm 10, to build the extension
- An API key for the model provider you want to use (not needed for local models)

## Install

The repository does not include a built copy, so build it first:

```sh
git clone https://github.com/gaganggoyal/AgentChrome.git
cd AgentChrome
pnpm install
pnpm build
```

Then load it into Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist` folder inside the project.
4. Pin the BrowserAgent icon to the toolbar.

After you change the code or pull an update, run `pnpm build` again and click the reload button on the extension's card in `chrome://extensions`.

## Connect a model

Click the BrowserAgent icon, or press Ctrl+Shift+. (Cmd+Shift+. on a Mac), to open the side panel. If a shortcut does nothing, another extension may already use it: check `chrome://extensions/shortcuts`. The first time, it shows **Set up a model**: pick a provider, paste its API key, and click **Save and start**. The Options page (the **Options** button in the side panel) lets you add more providers, test a connection, choose models, and change defaults.

| Provider | Where to get a key |
|---|---|
| Anthropic | https://platform.claude.com/settings/keys |
| OpenAI | https://platform.openai.com/api-keys |
| xAI (Grok) | https://console.x.ai |
| Google Gemini | https://aistudio.google.com/apikey |
| OpenRouter | https://openrouter.ai/settings/keys |
| Ollama (local) | No key. Expects Ollama on `http://localhost:11434` |
| LM Studio (local) | No key. Expects LM Studio on `http://localhost:1234` |
| Custom (OpenAI-compatible) | Your endpoint's base URL; the key is optional |

### Using Grok

1. Create an API key at https://console.x.ai. xAI bills API use per request. The extension needs this key; it cannot use a sign-in to the Grok app or the Grok CLI.
2. In the side panel's setup form, pick **xAI (Grok)** and paste the key.
3. Grok 4.7 is the default model. Grok 4.6 and Grok 4.3 are also listed. Grok 4.6 and 4.7 can use the **Extra high** reasoning effort (Options → Defaults); other models get **High** instead.

Grok goes through the OpenAI Responses adapter with xAI's differences. That adapter has unit tests, but the browser tests use the Anthropic and OpenAI Chat formats, so treat the first Grok runs as a trial.

## Use it

Type a task in the side panel and press Enter. The panel shows each step the agent takes. To stop it, click **Stop** or press Ctrl+Shift+, (Cmd+Shift+, on a Mac).

Choose a mode with the switch at the top of the panel:

| Mode | What happens |
|---|---|
| **Ask** (default) | The agent asks before it opens, reads or acts on each new site: Allow once, Allow for this task, Always allow, or Deny. |
| **Plan** | The agent first proposes a plan and the sites it needs. Approving the plan lets it use those sites for the task. |
| **Auto** | No site prompts. Risky actions still ask (see below). |

In every mode, the agent asks before:

- buying, paying, sending or publishing, deleting, signing or accepting terms, and booking. In Auto mode you can turn this off in Options → Advanced, and the page warns you when it is off.
- opening an address that would carry page data to another site
- running JavaScript (an optional tool, off by default) or downloading a file
- acting on sites in the "Always ask" list, such as banks

It refuses to type into password, payment-card and similar fields, and asks you to fill those in yourself.

## Before you rely on it

- **Try it in a separate Chrome profile**, one that is not signed in to your email, bank or other important accounts. The agent works in real tabs and sees what you see.
- **Start in Ask mode.** Switch to Auto only for tasks and sites you trust.
- **Chrome shows a bar saying `"BrowserAgent" started debugging this browser`** while the agent works. That is expected: the extension uses Chrome's debugger to click and type like a person. Clicking **Cancel** on that bar stops the run.
- **Each step costs money** with a paid provider. Page text and screenshots are sent to the model on every step.
- **Pages can contain instructions aimed at the AI.** The agent flags them and is told not to follow them. To pause and ask you instead, turn on **Pause on suspected prompt injection** in Options → Advanced.

## Privacy

- Page text and screenshots go only to the model provider you choose. With Ollama or LM Studio, they stay on your machine.
- API keys are stored in the extension's own database in your browser profile, where web pages cannot read them, and are sent only to that provider.
- Settings, site permissions and conversation history are stored locally in Chrome.

## Development

```sh
pnpm install
pnpm dev      # rebuild on every change (reload the extension in chrome://extensions)
pnpm build    # production build into dist/
pnpm check    # typecheck, lint and unit tests
pnpm e2e      # build, then the Playwright browser tests
```

The browser tests load `dist/` into Playwright's Chromium with a temporary profile, a local fixture site (`tests/fixtures/site/`) and a mock model server (`tests/mock-llm/`). Nothing goes to the internet. Install the browser once with `pnpm exec playwright install chromium`, or set `E2E_CHROMIUM_PATH` to another Chromium executable. Branded Chrome does not work, because it ignores `--load-extension`. `E2E_HEADED=1` shows the browser while the tests run.

| Folder | Contents |
|---|---|
| `src/core/` | Agent loop, tool definitions and executor, compaction |
| `src/providers/` | One adapter per provider API |
| `src/browser/` | Chrome debugger, input, tabs, screenshots |
| `src/content/` | Page reading and form tools that run in the page |
| `src/safety/` | URL policy, site lists, permissions, risky-action and injection checks |
| `src/host/` | Service worker and run orchestration |
| `src/ui/` | Side panel and Options page (React) |
| `src/storage/` | Settings, keys, conversations |

## Project documents

- `docs/SPEC-original-s0-s6.md` and `docs/SPEC-part2-s7-s20.md`: the specification
- `docs/DECISIONS.md`: every place the code deliberately differs from the spec, and why
- `docs/PROVIDER_NOTES.md`: notes on each provider's API
- `FINDINGS.md`: the December 2026 review against the spec and how each finding was resolved
