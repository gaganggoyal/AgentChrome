// Options → Site permissions (spec 12.2, 12.4, 17.2): "always allow" grants, the block list and
// the force-prompt list.

import { useEffect, useState } from 'react';
import { BUILTIN_BLOCKED, BUILTIN_FORCE_PROMPT } from '../../safety/domain-lists';
import type { StoredGrant } from '../../safety/permission-manager';
import { errorMessage } from '../../shared/errors';
import { clearGrants, loadGrants, onGrantsChanged, removeGrant } from '../../storage/grants';
import { updateSettings, type Settings } from '../../storage/settings';
import { Button, Notice, inputClass } from '../shared/ui';
import { Section, Subsection } from './Section';
import {
  addHost,
  exceptions,
  parseHostInput,
  removeExtra,
  setSwitchedOff,
  type HostList,
  type ListEdit,
} from './site-lists';

export function Sites({ settings }: { settings: Settings }) {
  return (
    <Section
      id="sites"
      title="Site permissions"
      description="Where the agent may act without asking, where it may never act, and where every action needs your confirmation."
    >
      <Subsection
        title="Always allowed"
        description="Sites you chose Always allow for. In Ask and Plan modes the agent acts on them without asking. Revoke a site to be asked again."
      >
        <GrantList />
      </Subsection>
      <Subsection title="Blocked" description="The agent never acts on these sites or their subdomains, in any mode.">
        <HostListEditor kind="blocked" builtin={BUILTIN_BLOCKED} settings={settings} />
      </Subsection>
      <Subsection
        title="Always ask"
        description="Every action on these sites and their subdomains needs your confirmation, in every mode, and Always allow is not offered. Addresses that look like a bank’s (such as examplebank.com) are always included."
      >
        <HostListEditor kind="forcePrompt" builtin={BUILTIN_FORCE_PROMPT} settings={settings} />
      </Subsection>
    </Section>
  );
}

function GrantList() {
  const [grants, setGrants] = useState<StoredGrant[] | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let changed = false;
    const off = onGrantsChanged((g) => {
      changed = true;
      setGrants(g);
    });
    void loadGrants().then((g) => {
      if (live && !changed) setGrants(g);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  const run = (task: Promise<void>): void => {
    setError(null);
    task.catch((e: unknown) => setError(errorMessage(e)));
  };

  if (!grants) return null;
  if (grants.length === 0) {
    return <p className="text-sm text-zinc-500">None yet. Choose Always allow when the agent asks about a site to add it here.</p>;
  }
  const sorted = [...grants].sort((a, b) => a.host.localeCompare(b.host));
  return (
    <div>
      <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-700 dark:border-zinc-700">
        {sorted.map((g) => (
          <li key={g.host} className="flex items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-mono text-sm">{g.host}</span>
              {g.subdomains ? <span className="ml-2 text-xs text-zinc-500">and subdomains</span> : null}
            </span>
            {g.createdAt ? (
              <span className="shrink-0 text-xs text-zinc-500">since {new Date(g.createdAt).toLocaleDateString()}</span>
            ) : null}
            <Button variant="ghost" onClick={() => run(removeGrant(g.host))}>
              Revoke
            </Button>
          </li>
        ))}
      </ul>
      {sorted.length > 1 ? (
        <div className="mt-2 flex items-center gap-2">
          {confirmAll ? (
            <>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmAll(false);
                  run(clearGrants());
                }}
              >
                Revoke all {sorted.length}
              </Button>
              <Button onClick={() => setConfirmAll(false)}>Cancel</Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmAll(true)}>
              Revoke all
            </Button>
          )}
        </div>
      ) : null}
      {error ? (
        <div className="mt-2">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </div>
  );
}

const FIELDS = {
  blocked: { extra: 'blockedExtra', removed: 'blockedRemoved' },
  forcePrompt: { extra: 'forcePromptExtra', removed: 'forcePromptRemoved' },
} as const;

function HostListEditor({
  kind,
  builtin,
  settings,
}: {
  kind: keyof typeof FIELDS;
  builtin: readonly string[];
  settings: Settings;
}) {
  const f = FIELDS[kind];
  const list: HostList = { builtin, extra: settings.sites[f.extra], removed: settings.sites[f.removed] };
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  /** Applies an edit to the stored lists (not this render's copy) and returns its result. */
  const apply = async (edit: (l: HostList) => ListEdit): Promise<ListEdit | undefined> => {
    let result: ListEdit | undefined;
    try {
      await updateSettings((s) => {
        result = edit({ builtin, extra: s.sites[f.extra], removed: s.sites[f.removed] });
        if (result.ok) {
          s.sites[f.extra] = result.extra;
          s.sites[f.removed] = result.removed;
        }
      });
    } catch (e) {
      return { ok: false, message: errorMessage(e) };
    }
    return result;
  };

  const add = async (): Promise<void> => {
    const parsed = parseHostInput(draft);
    if (!parsed.ok) return setMessage(parsed.message);
    const r = await apply((l) => addHost(l, parsed.host));
    if (r && !r.ok) return setMessage(r.message);
    setDraft('');
    setMessage(null);
  };

  const change = async (edit: (l: HostList) => ListEdit): Promise<void> => {
    const r = await apply(edit);
    setMessage(r && !r.ok ? r.message : null);
  };

  const off = builtin.filter((h) => list.removed.includes(h)).length;
  const others = exceptions(list);
  return (
    <div>
      <div className="flex max-w-md gap-2">
        <input
          className={inputClass}
          aria-label="Site to add"
          placeholder="example.com"
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) void add();
          }}
        />
        <Button disabled={!draft.trim()} onClick={() => void add()}>
          Add
        </Button>
      </div>
      {message ? <p className="mt-1 text-xs text-red-700 dark:text-red-400">{message}</p> : null}

      <div className="mt-3">
        <div className="mb-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">Sites you added</div>
        {list.extra.length ? (
          <div className="flex flex-wrap gap-1.5">
            {list.extra.map((h) => (
              <span key={h} className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-0.5 font-mono text-xs dark:bg-zinc-800">
                {h}
                <button
                  type="button"
                  aria-label={`Remove ${h}`}
                  className="text-zinc-500 hover:text-red-600"
                  onClick={() => void change((l) => removeExtra(l, h))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500">None.</p>
        )}
      </div>

      {others.length ? (
        <div className="mt-3">
          <div className="mb-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">Exceptions</div>
          <p className="mb-1.5 text-xs text-zinc-500">The list never applies to these sites or their subdomains.</p>
          <div className="flex flex-wrap gap-1.5">
            {others.map((h) => (
              <span key={h} className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 font-mono text-xs dark:bg-amber-950/50">
                {h}
                <button
                  type="button"
                  aria-label={`Remove the exception for ${h}`}
                  className="text-zinc-500 hover:text-red-600"
                  onClick={() => void change((l) => setSwitchedOff(l, h, false))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <details className="mt-3">
        <summary className="cursor-pointer text-sm text-zinc-600 select-none dark:text-zinc-400">
          Built-in list: {builtin.length} sites{off ? `, ${off} switched off` : ''}
        </summary>
        <p className="mt-2 text-xs text-zinc-500">Clear a box to take that site off the list.</p>
        <div className="mt-2 grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
          {builtin.map((h) => (
            <label key={h} className="flex cursor-pointer items-center gap-2 py-0.5">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-violet-600"
                checked={!list.removed.includes(h)}
                onChange={(e) => {
                  // Read the box now: the edit runs after an await, when React has already reset this controlled box.
                  const off = !e.target.checked;
                  void change((l) => setSwitchedOff(l, h, off));
                }}
              />
              <span className="font-mono text-xs">{h}</span>
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}
