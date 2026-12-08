// Options → Advanced (spec 17.2): limits, context, optional tools and safety switches. The image
// budget is set per model, under each provider's Advanced → Model capabilities.

import { OPTIONAL_TOOL_NAMES, updateSettings, type Settings } from '../../storage/settings';
import { Field, Notice, NumberInput, Toggle } from '../shared/ui';
import { Section, Subsection } from './Section';

type AdvancedSettings = Settings['advanced'];
type OptionalToolName = (typeof OPTIONAL_TOOL_NAMES)[number];

function set<K extends keyof AdvancedSettings>(key: K, value: AdvancedSettings[K]): void {
  void updateSettings((s) => void (s.advanced[key] = value));
}

const OPTIONAL_TOOLS: Record<OptionalToolName, { label: string; hint: string }> = {
  javascript_exec: { label: 'Run JavaScript in pages', hint: 'You approve every script before it runs.' },
  read_console: { label: 'Read the browser console', hint: 'Messages and errors logged by the pages the agent works in.' },
  read_network: {
    label: 'Read network requests',
    hint: 'Method, address and status of requests made by the pages the agent works in.',
  },
};

export function Advanced({ settings }: { settings: Settings }) {
  const a = settings.advanced;
  const toggleTool = (name: OptionalToolName, on: boolean): void =>
    void updateSettings((s) => {
      const rest = s.advanced.enabledOptional.filter((t) => t !== name);
      s.advanced.enabledOptional = on ? [...rest, name] : rest;
    });

  return (
    <Section id="advanced" title="Advanced" description="Limits and safety switches. The defaults suit most tasks.">
      <Subsection title="Tasks">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Steps before checking in" hint="5 to 500. Then the agent asks whether to keep going.">
            <NumberInput value={a.maxSteps} min={5} max={500} onCommit={(v) => set('maxSteps', v)} />
          </Field>
        </div>
        <div className="mt-3">
          <Toggle
            checked={a.autoScreenshot}
            onChange={(v) => set('autoScreenshot', v)}
            label="Screenshot after actions"
            hint="After the agent clicks, types or navigates, the model gets a screenshot of the result without asking for one."
          />
          <Toggle
            checked={a.showOverlay}
            onChange={(v) => set('showOverlay', v)}
            label="Show the working indicator in pages"
            hint="Marks the pages the agent is working in, with a Stop button."
          />
        </div>
      </Subsection>

      <Subsection title="Context and output">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Screenshots kept" hint="1 to 10. Older ones are replaced by a note to save tokens.">
            <NumberInput value={a.keepImages} min={1} max={10} onCommit={(v) => set('keepImages', v)} />
          </Field>
          <Field
            label="Context budget (tokens)"
            hint="Long conversations are summarized before they reach this size, or the model’s context window if smaller."
          >
            <NumberInput value={a.contextBudget} min={16_000} max={2_000_000} onCommit={(v) => set('contextBudget', v)} />
          </Field>
          <Field label="Max output tokens per reply" hint="1,024 to 128,000, and never more than the model allows.">
            <NumberInput value={a.maxOutputTokens} min={1024} max={128_000} onCommit={(v) => set('maxOutputTokens', v)} />
          </Field>
        </div>
        <p className="mt-3 text-xs text-zinc-500">
          Screenshot size limits are set per model: open a provider’s Advanced settings under Providers.
        </p>
      </Subsection>

      <Subsection title="Optional tools" description="Off by default. Turn one on only when your tasks need it.">
        {OPTIONAL_TOOL_NAMES.map((name) => (
          <Toggle
            key={name}
            checked={a.enabledOptional.includes(name)}
            onChange={(v) => toggleTool(name, v)}
            label={OPTIONAL_TOOLS[name].label}
            hint={OPTIONAL_TOOLS[name].hint}
          />
        ))}
      </Subsection>

      <Subsection title="Safety">
        <Toggle
          checked={a.allowLocalNetwork}
          onChange={(v) => set('allowLocalNetwork', v)}
          label="Allow local network addresses"
          hint="Lets the agent open localhost, private IP addresses and .local names, such as your router. Leave off unless a task needs a local service."
        />
        <Toggle
          checked={a.strictInjection}
          onChange={(v) => set('strictInjection', v)}
          label="Pause on suspected prompt injection"
          hint="When a page contains text that looks like instructions to an AI agent, ask you before going on. When off, the agent is warned and carries on."
        />
        <Toggle
          checked={a.confirmConsequentialInAuto}
          onChange={(v) => set('confirmConsequentialInAuto', v)}
          label="Confirm risky actions in Auto mode"
          hint="Purchases, payments, sending or publishing, deleting and similar actions ask first, even in Auto mode."
        />
        {!a.confirmConsequentialInAuto ? (
          <div className="mt-2">
            <Notice tone="warn">
              In Auto mode the agent will buy, send, post and delete without asking you. Running JavaScript, downloads,
              sending page data to other sites and actions on Always ask sites still need your confirmation.
            </Notice>
          </div>
        ) : null}
      </Subsection>
    </Section>
  );
}
