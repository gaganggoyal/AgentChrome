// Header: model picker, permission mode, new chat, history, options (spec 17.1).

import type { PermissionMode } from '../../core/types';
import { updateSettings, type ModelRef } from '../../storage/settings';
import { GearIcon, HistoryIcon, PlusIcon } from '../shared/icons';
import { sameRef, type ModelChoice } from '../shared/models';
import { IconButton } from '../shared/ui';
import { actions } from './store';

const MODES: Array<{ id: PermissionMode; label: string; title: string }> = [
  { id: 'ask', label: 'Ask', title: 'Ask before acting on each site' },
  { id: 'plan', label: 'Plan', title: 'Approve a plan first, then the agent works through it' },
  { id: 'auto', label: 'Auto', title: 'Act without asking (sensitive sites and risky actions still ask)' },
];

export function Header({ choices, model, mode }: { choices: ModelChoice[]; model: ModelRef | null; mode: PermissionMode }) {
  return (
    <header className="flex items-center gap-1.5 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
      <ModelPicker choices={choices} model={model} />
      <div className="flex shrink-0 rounded-md border border-zinc-300 p-0.5 dark:border-zinc-600" role="radiogroup" aria-label="Permission mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            title={m.title}
            onClick={() => void updateSettings((s) => void (s.mode = m.id))}
            className={`rounded px-1.5 py-0.5 text-xs ${
              mode === m.id
                ? m.id === 'auto'
                  ? 'bg-amber-500 text-white'
                  : 'bg-violet-600 text-white'
                : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="ml-auto flex shrink-0">
        <IconButton title="New chat" onClick={actions.newChat}>
          <PlusIcon />
        </IconButton>
        <IconButton title="History" onClick={actions.openHistory}>
          <HistoryIcon />
        </IconButton>
        <IconButton title="Options" onClick={() => void chrome.runtime.openOptionsPage()}>
          <GearIcon />
        </IconButton>
      </div>
    </header>
  );
}

function ModelPicker({ choices, model }: { choices: ModelChoice[]; model: ModelRef | null }) {
  if (choices.length === 0) {
    return <span className="truncate text-xs text-zinc-500">No model set up</span>;
  }
  const index = Math.max(
    0,
    choices.findIndex((c) => sameRef(c.ref, model)),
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
  const current = choices[index];
  return (
    <select
      aria-label="Model"
      title={current ? `${current.provider} · ${current.label}` : undefined}
      value={index}
      onChange={(e) => {
        const ref = choices[Number(e.target.value)]?.ref;
        if (ref) void updateSettings((s) => void (s.defaultModel = ref));
      }}
      className="min-w-0 flex-1 truncate rounded-md border border-zinc-300 bg-transparent px-1.5 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-900"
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
