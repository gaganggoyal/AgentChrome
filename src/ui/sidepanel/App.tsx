import { useEffect, useMemo } from 'react';
import { modelChoices, pickModel } from '../shared/models';
import { Notice } from '../shared/ui';
import { Chat } from './Chat';
import { Composer } from './Composer';
import { Header } from './Header';
import { History } from './History';
import { PromptCard } from './PromptCard';
import { RunBar } from './RunBar';
import { Setup } from './Setup';
import { actions, usePanel } from './store';

export function App() {
  const settings = usePanel((s) => s.settings);
  const keyed = usePanel((s) => s.keyed);
  const conversation = usePanel((s) => s.conversation);
  const choices = useMemo(() => (settings ? modelChoices(settings, keyed) : []), [settings, keyed]);

  if (!settings) return null;
  const model = pickModel(settings, choices);
  const needsSetup = choices.length === 0 && !conversation;

  return (
    <div className="relative flex h-full flex-col">
      <Header choices={choices} model={model} mode={settings.mode} />
      {settings.mode === 'auto' ? (
        <div className="px-3 pt-2">
          <Notice tone="warn">
            Auto mode: the agent acts on websites without asking. Sensitive sites and risky actions still ask.
          </Notice>
        </div>
      ) : null}
      {needsSetup ? (
        <Setup />
      ) : (
        <>
          <Chat />
          <RunBar />
          <PromptCard />
          <Composer model={model} mode={settings.mode} />
        </>
      )}
      <History />
      <ImageViewer />
    </div>
  );
}

function ImageViewer() {
  const viewer = usePanel((s) => s.viewer);
  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') actions.showImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer]);
  if (!viewer) return null;
  return (
    <button
      type="button"
      className="absolute inset-0 z-30 flex cursor-zoom-out items-center justify-center bg-black/80 p-2"
      onClick={() => actions.showImage(null)}
      aria-label="Close screenshot"
    >
      <img src={viewer.src} alt="Screenshot" className="max-h-full max-w-full rounded shadow-lg" />
    </button>
  );
}
