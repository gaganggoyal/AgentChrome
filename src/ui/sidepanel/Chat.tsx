// The conversation: user tasks, assistant answers (Markdown), and a compact action timeline per
// assistant turn with screenshot thumbnails (spec 17.1).

import { useEffect, useMemo, useRef } from 'react';
import type { ImageBlock, Message, ReasoningBlock, TextBlock } from '../../core/types';
import type { TimelineItem } from '../../storage/db';
import { CheckIcon, Spinner, XIcon } from '../shared/icons';
import { Markdown } from '../shared/Markdown';
import { actions, usePanel } from './store';

export function Chat() {
  const conversation = usePanel((s) => s.conversation);
  const streaming = usePanel((s) => s.streaming);
  const reasoning = usePanel((s) => s.reasoning);
  const activeRun = usePanel((s) => s.activeRun);
  const running = !!activeRun && !!conversation && activeRun.conversationId === conversation.id;

  const messages = useMemo(
    () => [...(conversation?.archived ?? []), ...(conversation?.messages ?? [])],
    [conversation],
  );
  const timeline = conversation?.timeline;
  const byTurn = useMemo(() => groupByTurn(timeline ?? []), [timeline]);
  const images = useMemo(() => imagesByCall(messages), [messages]);

  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
    >
      {messages.length === 0 && !running ? <Empty /> : null}
      <div className="space-y-3">
        {messages.map((m, i) => (
          <MessageView key={`${i}:${m.turnId}`} message={m} items={byTurn.get(m.turnId)} images={images} />
        ))}
        {running ? <Live text={streaming} reasoning={reasoning} waiting={activeRun.status === 'awaiting_user'} /> : null}
      </div>
    </div>
  );
}

function Empty() {
  return (
    <div className="mx-auto mt-12 max-w-xs text-center text-zinc-500">
      <div className="text-base font-medium text-zinc-700 dark:text-zinc-300">What should I do?</div>
      <p className="mt-2 text-xs leading-relaxed">
        I work in this window, starting from the tab you are on. Describe a task, for example: “Compare the three
        cheapest flights to Lisbon next Friday and summarize them.”
      </p>
    </div>
  );
}

function MessageView({
  message,
  items,
  images,
}: {
  message: Message;
  items: TimelineItem[] | undefined;
  images: Map<string, ImageBlock>;
}) {
  if (message.role === 'user') {
    if (message.kind === 'summary') return <SummaryNote message={message} />;
    if (message.kind !== 'task') return null;
    const text = message.blocks.find((b): b is TextBlock => b.type === 'text')?.text ?? '';
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-violet-600 px-3 py-2 break-words whitespace-pre-wrap text-white">
          {text}
        </div>
      </div>
    );
  }
  const text = message.blocks
    .filter((b): b is TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n')
    .trim();
  const thoughts = message.blocks
    .filter((b): b is ReasoningBlock => b.type === 'reasoning' && !!b.summary)
    .map((b) => b.summary)
    .join('\n\n')
    .trim();
  if (!text && !thoughts && !items?.length) return null;
  return (
    <div className="space-y-2">
      {thoughts ? <Thinking text={thoughts} /> : null}
      {text ? <Markdown text={text} /> : null}
      {items?.length ? <Timeline items={items} images={images} /> : null}
    </div>
  );
}

function Thinking({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <details className="text-xs text-zinc-500" open={live}>
      <summary className="cursor-pointer select-none">{live ? 'Thinking…' : 'Thoughts'}</summary>
      <div className="mt-1 max-h-48 overflow-y-auto border-l-2 border-zinc-200 pl-2 whitespace-pre-wrap dark:border-zinc-700">
        {text}
      </div>
    </details>
  );
}

function Live({ text, reasoning, waiting }: { text: string; reasoning: string; waiting: boolean }) {
  return (
    <div className="space-y-2">
      {reasoning ? <Thinking text={reasoning} live /> : null}
      {text ? <Markdown text={text} /> : null}
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        {waiting ? (
          'Waiting for your answer below.'
        ) : (
          <>
            <Spinner /> Working…
          </>
        )}
      </div>
    </div>
  );
}

function Timeline({ items, images }: { items: TimelineItem[]; images: Map<string, ImageBlock> }) {
  return (
    <ul className="space-y-1.5 rounded-lg border border-zinc-200 bg-zinc-50 p-2 dark:border-zinc-700 dark:bg-zinc-800/60">
      {items.map((item) => (
        <TimelineRow key={item.callId} item={item} image={images.get(item.callId)} />
      ))}
    </ul>
  );
}

function TimelineRow({ item, image }: { item: TimelineItem; image: ImageBlock | undefined }) {
  const src = image ? `data:${image.mediaType};base64,${image.data}` : null;
  return (
    <li className="flex items-start gap-2 text-xs">
      <span className="mt-0.5 shrink-0">
        {item.status === 'running' ? (
          <Spinner />
        ) : item.status === 'error' ? (
          <XIcon className="h-3.5 w-3.5 text-red-600" />
        ) : (
          <CheckIcon className="h-3.5 w-3.5 text-emerald-600" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate" title={item.description}>
          {item.description}
        </div>
        {item.status === 'error' && item.summary ? (
          <div className="mt-0.5 line-clamp-3 text-red-700 dark:text-red-400" title={item.summary}>
            {item.summary}
          </div>
        ) : null}
        {src ? (
          <button type="button" className="mt-1 block" onClick={() => actions.showImage(src)} title="Open screenshot">
            <img src={src} alt="Screenshot" className="max-h-28 rounded border border-zinc-200 dark:border-zinc-700" />
          </button>
        ) : null}
      </div>
    </li>
  );
}

function SummaryNote({ message }: { message: Message }) {
  const text = message.blocks
    .filter((b): b is TextBlock => b.type === 'text')
    .map((b) => b.text.replace(/<\/?conversation_summary>/g, '').trim())
    .join('\n');
  return (
    <details className="text-xs text-zinc-500">
      <summary className="cursor-pointer select-none">Earlier steps were summarized for the model</summary>
      <div className="mt-1 whitespace-pre-wrap">{text}</div>
    </details>
  );
}

function groupByTurn(items: TimelineItem[]): Map<string, TimelineItem[]> {
  const map = new Map<string, TimelineItem[]>();
  for (const item of items) {
    const list = map.get(item.turnId);
    if (list) list.push(item);
    else map.set(item.turnId, [item]);
  }
  return map;
}

/** The last image in each tool result (a screenshot, or the auto-screenshot after the actions). */
function imagesByCall(messages: Message[]): Map<string, ImageBlock> {
  const map = new Map<string, ImageBlock>();
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const b of m.blocks) {
      if (b.type !== 'tool_result') continue;
      const img = [...b.content].reverse().find((c): c is ImageBlock => c.type === 'image');
      if (img) map.set(b.callId, img);
    }
  }
  return map;
}
