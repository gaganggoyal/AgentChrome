// Conversation history: open or delete past conversations.

import { useState } from 'react';
import { TrashIcon, XIcon } from '../shared/icons';
import { Button, IconButton } from '../shared/ui';
import { actions, usePanel } from './store';

export function History() {
  const open = usePanel((s) => s.historyOpen);
  const history = usePanel((s) => s.history);
  const current = usePanel((s) => s.conversation?.id);
  const activeId = usePanel((s) => s.activeRun?.conversationId);
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-white dark:bg-zinc-900">
      <div className="flex items-center border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <span className="font-medium">History</span>
        <IconButton title="Close" className="ml-auto" onClick={actions.closeHistory}>
          <XIcon />
        </IconButton>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {history === null ? (
          <li className="p-3 text-zinc-500">Loading…</li>
        ) : history.length === 0 ? (
          <li className="p-3 text-zinc-500">No conversations yet.</li>
        ) : (
          history.map((c) => (
            <li
              key={c.id}
              className="group flex items-center gap-2 border-b border-zinc-100 px-3 py-2 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/60"
            >
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => actions.open(c.id)}>
                <div className={`truncate ${c.id === current ? 'font-semibold' : ''}`}>{c.title}</div>
                <div className="text-xs text-zinc-500">
                  {formatWhen(c.updatedAt)}
                  {c.id === activeId ? ' · running' : ''}
                </div>
              </button>
              {confirming === c.id ? (
                <span className="flex shrink-0 gap-1">
                  <Button
                    variant="danger"
                    onClick={() => {
                      setConfirming(null);
                      actions.remove(c.id);
                    }}
                  >
                    Delete
                  </Button>
                  <Button onClick={() => setConfirming(null)}>Keep</Button>
                </span>
              ) : (
                <IconButton
                  title="Delete conversation"
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100"
                  disabled={c.id === activeId}
                  onClick={() => setConfirming(c.id)}
                >
                  <TrashIcon />
                </IconButton>
              )}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

export function formatWhen(t: number, now = Date.now()): string {
  const d = new Date(t);
  const diff = now - t;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: diff > 300 * 86_400_000 ? 'numeric' : undefined });
}
