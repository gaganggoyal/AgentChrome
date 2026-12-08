// Composer: Enter sends, Shift+Enter adds a line; Stop while the agent works (spec 17.1).

import { useState } from 'react';
import type { PermissionMode } from '../../core/types';
import type { ModelRef } from '../../storage/settings';
import { SendIcon, StopIcon } from '../shared/icons';
import { actions, send, usePanel } from './store';

export function Composer({ model, mode }: { model: ModelRef | null; mode: PermissionMode }) {
  const [text, setText] = useState('');
  const conversation = usePanel((s) => s.conversation);
  const activeRun = usePanel((s) => s.activeRun);
  const windowId = usePanel((s) => s.windowId);
  const busy = !!activeRun;
  const here = busy && activeRun.conversationId === conversation?.id;
  const canSend = !busy && !!model && text.trim().length > 0;

  const submit = (): void => {
    if (!canSend || !model) return;
    send({
      type: 'run.start',
      text: text.trim(),
      modelRef: model,
      mode,
      ...(conversation ? { conversationId: conversation.id } : {}),
      ...(windowId !== undefined ? { windowId } : {}),
    });
    setText('');
  };

  const placeholder = !model
    ? 'Set up a model in Options to start'
    : busy
      ? here
        ? 'The agent is working…'
        : 'A task is running in another conversation'
      : conversation
        ? 'Reply or give a new task'
        : 'Describe a task';

  return (
    <div className="border-t border-zinc-200 p-2 dark:border-zinc-800">
      <div className="flex items-end gap-2 rounded-xl border border-zinc-300 bg-white px-2.5 py-1.5 focus-within:border-violet-500 dark:border-zinc-600 dark:bg-zinc-800">
        <textarea
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label="Message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="max-h-40 min-h-6 flex-1 resize-none bg-transparent py-0.5 text-sm outline-none [field-sizing:content]"
        />
        {here ? (
          <button
            type="button"
            onClick={actions.stop}
            title="Stop the agent"
            className="mb-0.5 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-2 text-xs font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900"
          >
            <StopIcon className="h-3.5 w-3.5" /> Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            title="Send"
            aria-label="Send"
            className="mb-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:bg-zinc-300 dark:disabled:bg-zinc-700"
          >
            <SendIcon />
          </button>
        )}
      </div>
    </div>
  );
}
