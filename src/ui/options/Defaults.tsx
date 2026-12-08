// Options → Defaults (spec 17.2): the model, permission mode and reasoning effort tasks use. The
// side panel's model picker and mode switch change the same settings.

import { useMemo } from 'react';
import type { PermissionMode } from '../../core/types';
import { updateSettings, type Settings } from '../../storage/settings';
import { modelChoices, pickModel, sameRef, type ModelChoice } from '../shared/models';
import { Field, Notice, inputClass } from '../shared/ui';
import { Section } from './Section';

const EFFORTS: Array<{ id: Settings['reasoningEffort']; label: string }> = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
];

export function Defaults({ settings, keyed }: { settings: Settings; keyed: ReadonlySet<string> }) {
  const choices = useMemo(() => modelChoices(settings, keyed), [settings, keyed]);
  const current = pickModel(settings, choices);
  const saved = settings.defaultModel;
  const savedUnavailable = !!saved && !choices.some((c) => sameRef(c.ref, saved));
  // The side panel falls back the same way (pickModel), so this is the model tasks really use.
  const fallback = current ? choices.find((c) => sameRef(c.ref, current)) : undefined;

  return (
    <Section
      id="defaults"
      title="Defaults"
      description="What tasks use. The model picker and mode switch in the side panel change these same settings."
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field
          label="Model"
          hint={
            savedUnavailable && saved
              ? `${saved.model} is not available: its provider is off, has no API key, or no longer lists it.${fallback ? ` Tasks use ${fallback.label} instead.` : ''}`
              : undefined
          }
        >
          <ModelSelect choices={choices} current={current} />
        </Field>
        <Field label="Reasoning effort" hint="For models that support it. Higher is slower and costs more.">
          <select
            className={inputClass}
            value={settings.reasoningEffort}
            onChange={(e) => {
              const v = e.target.value as Settings['reasoningEffort'];
              void updateSettings((s) => void (s.reasoningEffort = v));
            }}
          >
            {EFFORTS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <ModePicker mode={settings.mode} confirmInAuto={settings.advanced.confirmConsequentialInAuto} />
    </Section>
  );
}

function ModelSelect({ choices, current }: { choices: ModelChoice[]; current: ReturnType<typeof pickModel> }) {
  if (choices.length === 0) {
    return <span className="block py-1.5 text-sm text-zinc-500">Add a provider with an API key above first.</span>;
  }
  const index = Math.max(
    0,
    choices.findIndex((c) => sameRef(c.ref, current)),
  );
  // One group per provider entry, in settings order.
  const groups: Array<{ id: string; label: string; items: Array<{ c: ModelChoice; i: number }> }> = [];
  choices.forEach((c, i) => {
    let g = groups.find((x) => x.id === c.ref.providerId);
    if (!g) {
      g = { id: c.ref.providerId, label: c.provider, items: [] };
      groups.push(g);
    }
    g.items.push({ c, i });
  });
  return (
    <select
      className={inputClass}
      value={index}
      onChange={(e) => {
        const ref = choices[Number(e.target.value)]?.ref;
        if (ref) void updateSettings((s) => void (s.defaultModel = ref));
      }}
    >
      {groups.map((g) => (
        <optgroup key={g.id} label={g.label}>
          {g.items.map(({ c, i }) => (
            <option key={i} value={i}>
              {c.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function ModePicker({ mode, confirmInAuto }: { mode: PermissionMode; confirmInAuto: boolean }) {
  const modes: Array<{ id: PermissionMode; label: string; description: string }> = [
    {
      id: 'ask',
      label: 'Ask before acting',
      description: 'The agent asks before it acts on each site you have not always allowed.',
    },
    {
      id: 'plan',
      label: 'Follow a plan',
      description: 'You approve a plan and the sites it needs first. Other sites still ask.',
    },
    {
      id: 'auto',
      label: 'Act without asking',
      description: confirmInAuto
        ? 'No site prompts. Sensitive sites and risky actions still ask; blocked sites stay blocked.'
        : 'No site prompts, and risky actions do not ask (see Advanced). Sensitive sites still ask.',
    },
  ];
  return (
    <fieldset className="mt-6">
      <legend className="mb-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">Permission mode</legend>
      <div className="grid gap-2 md:grid-cols-3">
        {modes.map((m) => {
          const on = mode === m.id;
          return (
            <label
              key={m.id}
              className={`flex cursor-pointer gap-2.5 rounded-lg border p-3 ${
                on
                  ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/40'
                  : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700 dark:hover:border-zinc-600'
              }`}
            >
              <input
                type="radio"
                name="permission-mode"
                className="mt-0.5 h-4 w-4 shrink-0 accent-violet-600"
                checked={on}
                onChange={() => void updateSettings((s) => void (s.mode = m.id))}
              />
              <span>
                <span className="block text-sm font-medium">{m.label}</span>
                <span className="mt-0.5 block text-xs text-zinc-500">{m.description}</span>
              </span>
            </label>
          );
        })}
      </div>
      {mode === 'auto' ? (
        <div className="mt-3">
          <Notice tone="warn">
            In Auto mode the agent acts on websites without asking first. Use it only for tasks and sites you trust.
          </Notice>
        </div>
      ) : null}
    </fieldset>
  );
}
