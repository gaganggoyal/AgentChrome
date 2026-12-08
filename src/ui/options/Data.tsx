// Options → Data (spec 15, 17.2): retention, export as JSON, delete. Deleting goes through the
// service worker, which refuses while a task runs and moves open side panels to a new chat.

import { useCallback, useEffect, useState } from 'react';
import type { OptionsRequest, OptionsResponse } from '../../host/messages';
import { errorMessage } from '../../shared/errors';
import { allConversations, countConversations } from '../../storage/conversations';
import { loadGrants } from '../../storage/grants';
import { loadSettings, updateSettings, type Settings } from '../../storage/settings';
import { Button, Field, Notice, NumberInput, Toggle } from '../shared/ui';
import { buildExport, exportFileName } from './export-data';
import { Section, Subsection } from './Section';

type Status = { tone: 'ok' | 'error'; text: string } | null;
type Scope = 'conversations' | 'all';

export function Data({ settings }: { settings: Settings }) {
  const [count, setCount] = useState<number | null>(null);
  const refreshCount = useCallback((): void => {
    void countConversations().then(setCount, () => setCount(null));
  }, []);
  useEffect(() => {
    refreshCount();
    // Tasks add conversations while this page is open in another tab.
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refreshCount();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshCount]);

  return (
    <Section
      id="data"
      title="Data"
      description="Conversations, screenshots included, are stored only in this browser profile. API keys never leave it except to their provider."
    >
      <Subsection title="History">
        <div className="grid gap-4 md:grid-cols-3">
          <Field
            label="Conversations to keep"
            hint={`The newest are kept; older ones are deleted when a task ends.${
              count === null ? '' : ` ${count} saved now.`
            }`}
          >
            <NumberInput
              value={settings.data.retention}
              min={1}
              max={1000}
              onCommit={(v) => void updateSettings((s) => void (s.data.retention = v))}
            />
          </Field>
        </div>
      </Subsection>
      <Subsection
        title="Export"
        description="A JSON file with your settings, always-allowed sites and conversations. API keys are never included, and custom header values are replaced with [redacted]."
      >
        <ExportData />
      </Subsection>
      <Subsection title="Delete">
        <div className="space-y-4">
          <DeleteData
            scope="conversations"
            label="Delete all conversations"
            detail="Every conversation and its screenshots. Providers, keys and settings stay."
            done="All conversations were deleted."
            onDone={refreshCount}
          />
          <DeleteData
            scope="all"
            label="Delete all data"
            detail="Conversations, API keys, providers, settings and site permissions: everything, as if BrowserAgent were just installed."
            done="All data was deleted."
            onDone={refreshCount}
          />
        </div>
      </Subsection>
    </Section>
  );
}

function ExportData() {
  const [includeImages, setIncludeImages] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setStatus(null);
    try {
      const now = Date.now();
      const [settings, grants, conversations] = await Promise.all([loadSettings(), loadGrants(), allConversations()]);
      const file = buildExport({
        settings,
        grants,
        conversations,
        includeImages,
        extensionVersion: chrome.runtime.getManifest().version,
        now,
      });
      download(exportFileName(now), JSON.stringify(file, null, 2));
      const n = conversations.length;
      setStatus({ tone: 'ok', text: `Exported ${n} conversation${n === 1 ? '' : 's'}.` });
    } catch (e) {
      setStatus({ tone: 'error', text: `The export failed: ${errorMessage(e)}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Toggle
        checked={includeImages}
        onChange={setIncludeImages}
        label="Include screenshots"
        hint="Makes the file much larger."
      />
      <div className="mt-2 flex items-center gap-3">
        <Button disabled={busy} onClick={() => void run()}>
          {busy ? 'Exporting…' : 'Export as JSON'}
        </Button>
        {status ? <StatusText status={status} /> : null}
      </div>
    </div>
  );
}

function download(filename: string, json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking right away can cancel the download before it starts.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function DeleteData({
  scope,
  label,
  detail,
  done,
  onDone,
}: {
  scope: Scope;
  label: string;
  detail: string;
  done: string;
  onDone(): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setStatus(null);
    const error = await requestDelete(scope);
    setBusy(false);
    setConfirming(false);
    setStatus(error ? { tone: 'error', text: error } : { tone: 'ok', text: done });
    onDone();
  };

  return (
    <div>
      <div className="text-sm">{label}</div>
      <p className="mt-0.5 text-xs text-zinc-500">{detail}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            <span className="text-xs font-medium text-red-700 dark:text-red-400">This cannot be undone.</span>
            <Button variant="danger" disabled={busy} onClick={() => void run()}>
              {busy ? 'Deleting…' : label}
            </Button>
            <Button disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            variant="danger"
            onClick={() => {
              setStatus(null);
              setConfirming(true);
            }}
          >
            {label}…
          </Button>
        )}
      </div>
      {status ? (
        <div className="mt-2">
          <Notice tone={status.tone}>{status.text}</Notice>
        </div>
      ) : null}
    </div>
  );
}

/** Asks the service worker to delete; returns an error message, or null when done. */
async function requestDelete(scope: Scope): Promise<string | null> {
  try {
    const request: OptionsRequest = { type: 'data.delete', scope };
    const r = (await chrome.runtime.sendMessage(request)) as OptionsResponse | undefined;
    if (r?.ok) return null;
    return r?.error ?? 'The extension did not answer. Reload this page and try again.';
  } catch (e) {
    return errorMessage(e);
  }
}

function StatusText({ status }: { status: NonNullable<Status> }) {
  return (
    <span className={`text-xs ${status.tone === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
      {status.text}
    </span>
  );
}
