// Run status between the conversation and the composer: progress, waiting, errors, warnings,
// and Continue for a run the browser interrupted.

import type { ReactNode } from 'react';
import { Spinner } from '../shared/icons';
import { Button, Notice } from '../shared/ui';
import { actions, send, usePanel } from './store';

export function RunBar() {
  const conversation = usePanel((s) => s.conversation);
  const run = usePanel((s) => s.run);
  const activeRun = usePanel((s) => s.activeRun);
  const warnings = usePanel((s) => s.warnings);
  const error = usePanel((s) => s.error);
  const connection = usePanel((s) => s.connection);
  const windowId = usePanel((s) => s.windowId);

  const elsewhere = activeRun && activeRun.conversationId !== conversation?.id;
  const here = activeRun && activeRun.conversationId === conversation?.id ? activeRun : null;
  const ended = !here && run && run.conversationId === conversation?.id ? run : null;

  const items: ReactNode[] = [];
  if (activeRun && connection !== 'connected') {
    items.push(
      <Notice key="conn">
        <span className="inline-flex items-center gap-2">
          <Spinner /> Reconnecting to the extension…
        </span>
      </Notice>,
    );
  }
  if (elsewhere) {
    items.push(
      <Notice key="elsewhere">
        <div className="flex items-center gap-2">
          <span className="flex-1">A task is running in another conversation.</span>
          <Button onClick={() => actions.open(activeRun.conversationId)}>View</Button>
          <Button onClick={actions.stop}>Stop</Button>
        </div>
      </Notice>,
    );
  }
  if (here && here.step !== undefined && here.maxSteps !== undefined && here.status === 'running') {
    items.push(
      <div key="step" className="px-1 text-[11px] text-zinc-500">
        Step {here.step} of {here.maxSteps} · {modeLabel(here.mode)}
      </div>,
    );
  }
  for (const w of warnings) {
    items.push(
      <Notice key={`w:${w}`} tone="warn">
        {w}
      </Notice>,
    );
  }
  if (ended?.status === 'interrupted') {
    items.push(
      <Notice key="int" tone="warn">
        <div className="flex items-center gap-2">
          <span className="flex-1">This task was interrupted when the extension restarted.</span>
          <Button
            variant="primary"
            onClick={() =>
              conversation &&
              send({ type: 'run.continue', conversationId: conversation.id, ...(windowId !== undefined ? { windowId } : {}) })
            }
          >
            Continue
          </Button>
        </div>
      </Notice>,
    );
  } else if (ended?.status === 'error') {
    items.push(
      <Notice key="err" tone="error">
        {ended.error ?? 'The task failed.'}
      </Notice>,
    );
  } else if (ended?.status === 'max_steps') {
    items.push(
      <Notice key="max">Stopped at the step limit. Send a message to keep going.</Notice>,
    );
  } else if (ended?.status === 'stopped') {
    items.push(
      <div key="stopped" className="px-1 text-xs text-zinc-500">
        {ended.error ?? 'Stopped.'}
      </div>,
    );
  }
  if (error) {
    items.push(
      <Notice key="host-error" tone="error">
        <div className="flex items-start gap-2">
          <span className="flex-1">{error}</span>
          <button type="button" className="underline" onClick={actions.dismissError}>
            Dismiss
          </button>
        </div>
      </Notice>,
    );
  }
  if (items.length === 0) return null;
  return <div className="space-y-1.5 px-3 pb-2">{items}</div>;
}

function modeLabel(mode: string): string {
  return mode === 'auto' ? 'acting without asking' : mode === 'plan' ? 'following the plan' : 'asking before acting';
}
