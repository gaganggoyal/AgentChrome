// Options page (spec 17.2): providers, defaults, site permissions, advanced, data. Every change is
// saved as it is made; open side panels pick it up through chrome.storage change events.

import { useEffect, useState } from 'react';
import { providersWithKeys } from '../../storage/secrets';
import { loadSettings, onSettingsChanged, type Settings } from '../../storage/settings';
import { onKeysChanged } from '../shared/provider-actions';
import { Advanced } from './Advanced';
import { Data } from './Data';
import { Defaults } from './Defaults';
import { Providers } from './Providers';
import { Sites } from './Sites';

const SECTIONS = [
  { id: 'providers', title: 'Providers' },
  { id: 'defaults', title: 'Defaults' },
  { id: 'sites', title: 'Site permissions' },
  { id: 'advanced', title: 'Advanced' },
  { id: 'data', title: 'Data' },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

export function App() {
  const settings = useSettings();
  const keyed = useKeyed();
  const ready = settings !== null;
  const current = useCurrentSection(ready);
  useScrollToHash(ready);
  if (!settings) return null;

  return (
    <div className="min-h-full">
      <header className="border-b border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-6 py-4">
          <img src="icons/32.png" alt="" className="h-6 w-6" />
          <h1 className="text-base font-semibold">BrowserAgent options</h1>
          <span className="text-xs text-zinc-500">Version {chrome.runtime.getManifest().version}</span>
        </div>
      </header>
      <div className="mx-auto flex max-w-5xl gap-10 px-6">
        <nav aria-label="Options sections" className="sticky top-0 hidden w-44 shrink-0 self-start py-8 md:block">
          <ul className="space-y-0.5">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  aria-current={current === s.id ? 'location' : undefined}
                  className={`block rounded-md px-2 py-1 text-sm ${
                    current === s.id
                      ? 'bg-violet-50 font-medium text-violet-700 dark:bg-violet-950/50 dark:text-violet-300'
                      : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 flex-1 pb-24">
          <Providers settings={settings} />
          <Defaults settings={settings} keyed={keyed} />
          <Sites settings={settings} />
          <Advanced settings={settings} />
          <Data settings={settings} />
        </main>
      </div>
    </div>
  );
}

function useSettings(): Settings | null {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    let live = true;
    let changed = false;
    const off = onSettingsChanged((s) => {
      changed = true;
      setSettings(s);
    });
    // A change that arrives first is newer than what this read returns.
    void loadSettings().then((s) => {
      if (live && !changed) setSettings(s);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return settings;
}

/** Provider ids with a stored API key. */
function useKeyed(): ReadonlySet<string> {
  const [keyed, setKeyed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    const load = (): void =>
      void providersWithKeys().then((k) => {
        if (live) setKeyed(k);
      });
    load();
    const off = onKeysChanged(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  return keyed;
}

/** The section at the top of the window, for the navigation highlight. */
function useCurrentSection(ready: boolean): SectionId {
  const [current, setCurrent] = useState<SectionId>(SECTIONS[0].id);
  useEffect(() => {
    if (!ready) return;
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const doc = document.documentElement;
      // The last section may be too short to reach the top: at the bottom of the page, it is current.
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 2) {
        setCurrent(SECTIONS[SECTIONS.length - 1]!.id);
        return;
      }
      let id: SectionId = SECTIONS[0].id;
      for (const s of SECTIONS) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= 96) id = s.id;
      }
      setCurrent(id);
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ready]);
  return current;
}

/** The page renders after settings load, too late for the browser's own jump to #section. */
function useScrollToHash(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    const id = decodeURIComponent(location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, [ready]);
}
