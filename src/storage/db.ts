// IndexedDB (spec 15): API keys, conversations and run state. Extension origin only: content
// scripts run in the page's origin and cannot open this database.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Message, PermissionMode } from '../core/types';
import type { AgentTabsState } from '../browser/agent-tabs';
import type { ModelRef } from './settings';

export const DB_NAME = 'browser-agent';
const DB_VERSION = 1;

export interface SecretRecord {
  id: string;
  value: string;
  updatedAt: number;
}

/**
 * What the side panel shows for a tool call. Screenshots are not copied here: the panel finds them
 * in the tool result with the same callId (until compaction prunes them).
 */
export interface TimelineItem {
  callId: string;
  /** turnId of the assistant message that made the call. */
  turnId: string;
  name: string;
  description: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  at: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelRef?: ModelRef;
  messages: Message[];
  /**
   * Messages compaction removed from `messages` (the model now sees a summary instead), kept so
   * the panel can still show the whole conversation. Never sent to a model.
   */
  archived?: Message[];
  timeline: TimelineItem[];
}

export type RunStatus = 'running' | 'interrupted' | 'done' | 'stopped' | 'error' | 'max_steps';

export interface RunRecord {
  id: string;
  conversationId: string;
  status: RunStatus;
  modelRef: ModelRef;
  mode: PermissionMode;
  startedAt: number;
  updatedAt: number;
  tabs: AgentTabsState;
  error?: string;
}

interface AgentDB extends DBSchema {
  secrets: { key: string; value: SecretRecord };
  conversations: { key: string; value: ConversationRecord; indexes: { updatedAt: number } };
  runs: { key: string; value: RunRecord };
}

let dbPromise: Promise<IDBPDatabase<AgentDB>> | undefined;

export function db(): Promise<IDBPDatabase<AgentDB>> {
  dbPromise ??= openDB<AgentDB>(DB_NAME, DB_VERSION, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) {
        database.createObjectStore('secrets', { keyPath: 'id' });
        const conv = database.createObjectStore('conversations', { keyPath: 'id' });
        conv.createIndex('updatedAt', 'updatedAt');
        database.createObjectStore('runs', { keyPath: 'id' });
      }
    },
    blocking() {
      // A newer version (another extension page after an update) wants the database.
      void dbPromise?.then((d) => d.close());
      dbPromise = undefined;
    },
  }).catch((e: unknown) => {
    dbPromise = undefined;
    throw e;
  });
  return dbPromise;
}

/** For tests: forget the cached connection. */
export function resetDbForTests(): void {
  dbPromise = undefined;
}
