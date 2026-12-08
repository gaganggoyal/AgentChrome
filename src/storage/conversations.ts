// Conversations and run state in IndexedDB (spec 15), with a retention limit.

import { db, type ConversationRecord, type RunRecord } from './db';

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

export async function getConversation(id: string): Promise<ConversationRecord | undefined> {
  return (await db()).get('conversations', id);
}

export async function putConversation(rec: ConversationRecord): Promise<void> {
  await (await db()).put('conversations', rec);
}

export async function deleteConversation(id: string): Promise<void> {
  const d = await db();
  await d.delete('conversations', id);
  const runs = await d.getAll('runs');
  for (const r of runs) if (r.conversationId === id) await d.delete('runs', r.id);
}

export async function listConversations(limit = 200): Promise<ConversationSummary[]> {
  const d = await db();
  const out: ConversationSummary[] = [];
  let cursor = await d.transaction('conversations').store.index('updatedAt').openCursor(null, 'prev');
  while (cursor && out.length < limit) {
    const c = cursor.value;
    out.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, messageCount: c.messages.length });
    cursor = await cursor.continue();
  }
  return out;
}

export async function countConversations(): Promise<number> {
  return (await db()).count('conversations');
}

/** Every stored conversation, newest first (for export). */
export async function allConversations(): Promise<ConversationRecord[]> {
  const all = await (await db()).getAll('conversations');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Keep the newest `retention` conversations. */
export async function pruneConversations(retention: number, keepId?: string): Promise<number> {
  const all = await listConversations(100_000);
  const extra = all.slice(Math.max(1, retention)).filter((c) => c.id !== keepId);
  for (const c of extra) await deleteConversation(c.id);
  return extra.length;
}

export async function deleteAllConversations(): Promise<void> {
  const d = await db();
  await d.clear('conversations');
  await d.clear('runs');
}

export async function putRun(run: RunRecord): Promise<void> {
  await (await db()).put('runs', run);
}

export async function getRuns(): Promise<RunRecord[]> {
  return (await db()).getAll('runs');
}

export async function deleteRun(id: string): Promise<void> {
  await (await db()).delete('runs', id);
}

/** A title from the first task: one line, at most 80 characters. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'New conversation';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
