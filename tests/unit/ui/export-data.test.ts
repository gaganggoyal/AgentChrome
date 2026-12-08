import { describe, expect, it } from 'vitest';
import type { ImageBlock, Message } from '../../../src/core/types';
import type { ConversationRecord } from '../../../src/storage/db';
import { defaultSettings } from '../../../src/storage/settings';
import {
  EXPORT_FORMAT,
  IMAGE_LEFT_OUT,
  REDACTED,
  buildExport,
  exportFileName,
} from '../../../src/ui/options/export-data';

const image: ImageBlock = { type: 'image', mediaType: 'image/png', data: 'AAAA', width: 10, height: 10 };

function conversation(): ConversationRecord {
  const messages: Message[] = [
    { role: 'user', turnId: 't1', createdAt: 1, blocks: [{ type: 'text', text: 'Find a flight' }, image] },
    {
      role: 'user',
      turnId: 't2',
      createdAt: 2,
      kind: 'tool_results',
      blocks: [
        {
          type: 'tool_result',
          callId: 'c1',
          name: 'screenshot',
          isError: false,
          content: [{ type: 'text', text: 'Screenshot taken.' }, image],
        },
      ],
    },
  ];
  return {
    id: 'conv-1',
    title: 'Find a flight',
    createdAt: 1,
    updatedAt: 2,
    messages,
    archived: [{ role: 'user', turnId: 't0', createdAt: 0, blocks: [image] }],
    timeline: [],
  };
}

function settingsWithHeaders() {
  const s = defaultSettings();
  s.providers.custom = {
    presetId: 'custom',
    enabled: true,
    model: 'm',
    models: [],
    capsOverride: {},
    extraHeaders: { 'X-Proxy-Token': 'secret-value', 'X-Team': 'blue' },
    baseUrl: 'https://llm.example.com/v1',
  };
  return s;
}

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

describe('buildExport', () => {
  it('redacts header values, keeps their names, and leaves the input untouched', () => {
    const settings = settingsWithHeaders();
    const file = buildExport({ settings, grants: [], conversations: [], includeImages: false, extensionVersion: '0.1.0', now: NOW });
    expect(file.settings.providers.custom?.extraHeaders).toEqual({ 'X-Proxy-Token': REDACTED, 'X-Team': REDACTED });
    expect(JSON.stringify(file)).not.toContain('secret-value');
    expect(settings.providers.custom?.extraHeaders['X-Proxy-Token']).toBe('secret-value');
  });

  it('leaves screenshots out everywhere unless asked to include them', () => {
    const conv = conversation();
    const file = buildExport({
      settings: defaultSettings(),
      grants: [],
      conversations: [conv],
      includeImages: false,
      extensionVersion: '0.1.0',
      now: NOW,
    });
    const json = JSON.stringify(file);
    expect(json).not.toContain('"type":"image"');
    expect(json.split(IMAGE_LEFT_OUT)).toHaveLength(4); // message, tool result, archived
    const out = file.conversations[0]!;
    expect(out.messages[0]!.blocks[0]).toEqual({ type: 'text', text: 'Find a flight' });
    // The stored conversation is not modified.
    expect(conv.messages[0]!.blocks[1]).toBe(image);

    const withImages = buildExport({
      settings: defaultSettings(),
      grants: [],
      conversations: [conv],
      includeImages: true,
      extensionVersion: '0.1.0',
      now: NOW,
    });
    expect(JSON.stringify(withImages)).not.toContain(IMAGE_LEFT_OUT);
  });

  it('labels the file and carries the grants', () => {
    const grants = [{ host: 'example.com', subdomains: true, createdAt: 5 }];
    const file = buildExport({ settings: defaultSettings(), grants, conversations: [], includeImages: false, extensionVersion: '0.1.0', now: NOW });
    expect(file).toMatchObject({
      format: EXPORT_FORMAT,
      formatVersion: 1,
      exportedAt: '2026-12-07T12:00:00.000Z',
      extensionVersion: '0.1.0',
      grants,
      conversations: [],
    });
  });
});

describe('exportFileName', () => {
  it('names the file by local date', () => {
    expect(exportFileName(new Date(2026, 0, 5, 9, 30).getTime())).toBe('browser-agent-export-2026-01-05.json');
  });
});
