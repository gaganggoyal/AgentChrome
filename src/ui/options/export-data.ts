// Options → Data → Export (spec 17.2): one JSON file with settings, always-allow site grants and
// conversations. API keys are never included. Custom header values are redacted, as they may
// hold credentials. Screenshots are left out unless asked for: they make the file very large.

import type { Block, Message, ToolResultContent } from '../../core/types';
import type { StoredGrant } from '../../safety/permission-manager';
import type { ConversationRecord } from '../../storage/db';
import type { Settings } from '../../storage/settings';

export const EXPORT_FORMAT = 'browser-agent-export';
export const REDACTED = '[redacted]';
export const IMAGE_LEFT_OUT = '[Screenshot not included in the export]';

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  formatVersion: 1;
  exportedAt: string;
  extensionVersion: string;
  settings: Settings;
  grants: StoredGrant[];
  conversations: ConversationRecord[];
}

export function buildExport(input: {
  settings: Settings;
  grants: readonly StoredGrant[];
  conversations: readonly ConversationRecord[];
  includeImages: boolean;
  extensionVersion: string;
  now: number;
}): ExportFile {
  const settings = structuredClone(input.settings);
  for (const p of Object.values(settings.providers)) {
    p.extraHeaders = Object.fromEntries(Object.keys(p.extraHeaders).map((name) => [name, REDACTED]));
  }
  return {
    format: EXPORT_FORMAT,
    formatVersion: 1,
    exportedAt: new Date(input.now).toISOString(),
    extensionVersion: input.extensionVersion,
    settings,
    grants: [...input.grants],
    conversations: input.includeImages ? [...input.conversations] : input.conversations.map(withoutImages),
  };
}

export function exportFileName(now: number): string {
  const d = new Date(now);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `browser-agent-export-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

function withoutImages(c: ConversationRecord): ConversationRecord {
  return {
    ...c,
    messages: c.messages.map(stripMessage),
    ...(c.archived ? { archived: c.archived.map(stripMessage) } : {}),
  };
}

function stripMessage(m: Message): Message {
  return { ...m, blocks: m.blocks.map(stripBlock) };
}

function stripBlock(b: Block): Block {
  if (b.type === 'image') return { type: 'image_pruned', note: IMAGE_LEFT_OUT };
  if (b.type === 'tool_result') {
    return {
      ...b,
      content: b.content.map(
        (c): ToolResultContent => (c.type === 'image' ? { type: 'image_pruned', note: IMAGE_LEFT_OUT } : c),
      ),
    };
  }
  return b;
}
