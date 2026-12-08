// Options → Providers (spec 17.2): enable, key, base URL, test connection / fetch models,
// per-model capability overrides, extra headers.

import { useEffect, useState } from 'react';
import type { ProviderCapabilities } from '../../core/types';
import {
  PRESETS,
  PRESET_IDS,
  checkEndpoint,
  listModels,
  resolveCaps,
  type ListedModel,
  type PresetId,
} from '../../providers';
import { errorMessage } from '../../shared/errors';
import { getApiKey, maskKey, providersWithKeys } from '../../storage/secrets';
import { updateSettings, type ProviderEntry, type Settings } from '../../storage/settings';
import { modelIds, modelLabel, newEntry, providerLabel } from '../shared/models';
import { addProvider, onKeysChanged, removeProvider, saveKey } from '../shared/provider-actions';
import { Button, Field, Notice, NumberInput, Toggle, inputClass } from '../shared/ui';
import { Section } from './Section';

export function Providers({ settings }: { settings: Settings }) {
  const [keyed, setKeyed] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<PresetId>('anthropic');
  useEffect(() => {
    const load = (): void => void providersWithKeys().then(setKeyed);
    load();
    return onKeysChanged(load);
  }, []);
  const entries = Object.entries(settings.providers);
  return (
    <Section
      id="providers"
      title="Providers"
      description="Add the AI providers you want to use. Keys are stored only in this browser profile and sent only to their provider."
    >
      {entries.length === 0 ? <p className="text-sm text-zinc-500">No providers yet. Add one below.</p> : null}
      <div className="space-y-4">
        {entries.map(([id, entry]) => (
          <ProviderCard key={id} id={id} entry={entry} hasKey={keyed.has(id)} />
        ))}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <select className={`${inputClass} max-w-64`} value={adding} onChange={(e) => setAdding(e.target.value as PresetId)}>
          {PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {PRESETS[id].label}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          onClick={() => void addProvider(adding, newEntry(adding, PRESETS[adding].defaultModel), '')}
        >
          Add provider
        </Button>
      </div>
    </Section>
  );
}

function update(id: string, fn: (e: ProviderEntry) => void): void {
  void updateSettings((s) => {
    const e = s.providers[id];
    if (e) fn(e);
  });
}

function ProviderCard({ id, entry, hasKey }: { id: string; entry: ProviderEntry; hasKey: boolean }) {
  const preset = PRESETS[entry.presetId];
  const [listed, setListed] = useState<ListedModel[]>([]);
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const test = async (): Promise<void> => {
    setBusy(true);
    setStatus(null);
    try {
      const key = await getApiKey(id);
      if (preset.needsKey && !key) throw new Error('Save an API key first.');
      const models = await listModels(entry.presetId, key, entry.baseUrl, AbortSignal.timeout(20_000));
      setListed(models);
      setStatus({
        tone: 'ok',
        text: preset.modelsPath
          ? `Connected. ${models.length} model${models.length === 1 ? '' : 's'} available.`
          : 'This provider has no model list endpoint; the built-in list is shown.',
      });
    } catch (e) {
      setStatus({ tone: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-700">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{providerLabel(entry)}</div>
          <div className="text-xs text-zinc-500">
            {preset.label} · id <span className="font-mono">{id}</span>
          </div>
        </div>
        <Toggle checked={entry.enabled} onChange={(v) => update(id, (e) => void (e.enabled = v))} label="Enabled" />
        {confirmRemove ? (
          <span className="flex gap-1">
            <Button variant="danger" onClick={() => void removeProvider(id)}>
              Remove provider and key
            </Button>
            <Button onClick={() => setConfirmRemove(false)}>Cancel</Button>
          </span>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmRemove(true)}>
            Remove
          </Button>
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {entry.presetId === 'custom' ? (
          <Field label="Name">
            <input
              className={inputClass}
              defaultValue={entry.label ?? ''}
              placeholder="My endpoint"
              maxLength={60}
              onBlur={(e) => {
                const v = e.target.value.trim();
                update(id, (x) => {
                  if (v) x.label = v;
                  else delete x.label;
                });
              }}
            />
          </Field>
        ) : null}
        <KeyField id={id} hasKey={hasKey} required={preset.needsKey} keyUrl={preset.keyUrl} />
        <BaseUrlField id={id} entry={entry} />
      </div>
      {preset.setupHint ? (
        <div className="mt-3">
          <Notice>{preset.setupHint}</Notice>
        </div>
      ) : null}

      <ModelsEditor id={id} entry={entry} listed={listed} />

      <div className="mt-3 flex items-center gap-3">
        <Button disabled={busy} onClick={() => void test()}>
          {busy ? 'Testing…' : preset.modelsPath ? 'Test connection and fetch models' : 'Test'}
        </Button>
        {status ? <span className={`text-xs ${status.tone === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>{status.text}</span> : null}
      </div>

      <details className="mt-4">
        <summary className="cursor-pointer text-sm text-zinc-600 select-none dark:text-zinc-400">Advanced</summary>
        <div className="mt-3 space-y-4">
          <CapsEditor id={id} entry={entry} />
          <HeadersEditor id={id} entry={entry} />
          {preset.kind === 'gemini' ? (
            <Field label="API version" hint="Path segment of the Gemini API. Leave empty for v1beta.">
              <input
                className={`${inputClass} max-w-40`}
                defaultValue={entry.apiVersion ?? ''}
                placeholder="v1beta"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  update(id, (x) => {
                    if (/^v[0-9a-z]+$/i.test(v)) x.apiVersion = v;
                    else delete x.apiVersion;
                  });
                }}
              />
            </Field>
          ) : null}
        </div>
      </details>
    </div>
  );
}

function KeyField({ id, hasKey, required, keyUrl }: { id: string; hasKey: boolean; required: boolean; keyUrl?: string }) {
  const [masked, setMasked] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let live = true;
    void getApiKey(id).then((k) => {
      if (live) setMasked(maskKey(k));
    });
    return () => {
      live = false;
    };
  }, [id, hasKey]);
  const save = async (): Promise<void> => {
    await saveKey(id, draft);
    setDraft('');
    setEditing(false);
  };
  return (
    <Field
      label={required ? 'API key' : 'API key (optional)'}
      hint={
        keyUrl ? (
          <a className="text-violet-700 underline dark:text-violet-300" href={keyUrl} target="_blank" rel="noopener noreferrer">
            Get a key
          </a>
        ) : undefined
      }
    >
      {hasKey && !editing ? (
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm">{masked}</span>
          <Button onClick={() => setEditing(true)}>Replace</Button>
          <Button variant="ghost" onClick={() => void saveKey(id, '')}>
            Delete
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <input
            className={inputClass}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draft.trim()) void save();
            }}
          />
          <Button variant="primary" disabled={!draft.trim()} onClick={() => void save()}>
            Save
          </Button>
          {editing ? <Button onClick={() => setEditing(false)}>Cancel</Button> : null}
        </div>
      )}
    </Field>
  );
}

function BaseUrlField({ id, entry }: { id: string; entry: ProviderEntry }) {
  const preset = PRESETS[entry.presetId];
  const [error, setError] = useState<string | null>(null);
  return (
    <Field
      label={entry.presetId === 'custom' ? 'Base URL' : 'Base URL (optional)'}
      hint={error ?? (entry.presetId === 'custom' ? 'An OpenAI-compatible endpoint ending in /v1, for example.' : 'Leave empty for the provider’s address.')}
    >
      <input
        className={`${inputClass} ${error ? 'border-red-500' : ''}`}
        defaultValue={entry.baseUrl ?? ''}
        placeholder={preset.baseUrl || 'https://example.com/v1'}
        spellCheck={false}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (!v) {
            setError(entry.presetId === 'custom' ? 'A base URL is required.' : null);
            update(id, (x) => void delete x.baseUrl);
            return;
          }
          const c = checkEndpoint(v);
          if (!c.ok) {
            setError(c.message);
            return;
          }
          setError(null);
          update(id, (x) => void (x.baseUrl = c.url));
        }}
      />
    </Field>
  );
}

/** What the settings schema accepts. A longer id, or one model too many, would make it drop the whole list. */
const MAX_MODEL_ID = 200;
const MAX_MODELS = 500;

function ModelsEditor({ id, entry, listed }: { id: string; entry: ProviderEntry; listed: ListedModel[] }) {
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const ids = modelIds(entry);
  const add = (): void => {
    const m = draft.trim();
    if (!m) return;
    if (m.length > MAX_MODEL_ID) return setMessage(`A model id can be at most ${MAX_MODEL_ID} characters.`);
    if (!ids.includes(m) && entry.models.length >= MAX_MODELS) {
      return setMessage(`You can add up to ${MAX_MODELS} models. Remove one first.`);
    }
    update(id, (x) => {
      if (!x.models.includes(m) && !modelIds(x).includes(m) && x.models.length < MAX_MODELS) x.models.push(m);
      if (!x.model) x.model = m;
    });
    setDraft('');
    setMessage(null);
  };
  const listId = `models-${id}`;
  return (
    <div className="mt-4 grid gap-4 md:grid-cols-2">
      <Field label="Default model">
        {ids.length ? (
          <select
            className={inputClass}
            value={entry.model}
            onChange={(e) => {
              // Read the choice now: update() applies it after an await, when React has reset this controlled select.
              const m = e.target.value;
              update(id, (x) => void (x.model = m));
            }}
          >
            {!entry.model ? <option value="">Choose…</option> : null}
            {ids.map((m) => (
              <option key={m} value={m}>
                {modelLabel(entry, m)}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-zinc-500">Add a model id first.</span>
        )}
      </Field>
      <Field
        label="Add a model"
        hint={
          message ? (
            <span className="text-red-700 dark:text-red-400">{message}</span>
          ) : listed.length ? (
            `${listed.length} models fetched: start typing to pick one.`
          ) : (
            'Any model id the provider accepts.'
          )
        }
      >
        <div className="flex gap-2">
          <input
            className={inputClass}
            list={listId}
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add();
            }}
          />
          <datalist id={listId}>
            {listed.slice(0, 1000).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </datalist>
          <Button onClick={add} disabled={!draft.trim()}>
            Add
          </Button>
        </div>
      </Field>
      {entry.models.length ? (
        <div className="md:col-span-2">
          <div className="mb-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">Models you added</div>
          <div className="flex flex-wrap gap-1.5">
            {entry.models.map((m) => (
              <span key={m} className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-0.5 font-mono text-xs dark:bg-zinc-800">
                {m}
                <button
                  type="button"
                  aria-label={`Remove ${m}`}
                  className="text-zinc-500 hover:text-red-600"
                  onClick={() =>
                    update(id, (x) => {
                      x.models = x.models.filter((v) => v !== m);
                      if (x.model === m) x.model = modelIds(x)[0] ?? '';
                      delete x.capsOverride[m];
                    })
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

type Tri = 'default' | 'on' | 'off';
const triOf = (v: boolean | undefined): Tri => (v === undefined ? 'default' : v ? 'on' : 'off');

function CapsEditor({ id, entry }: { id: string; entry: ProviderEntry }) {
  const ids = modelIds(entry);
  const [model, setModel] = useState(entry.model || ids[0] || '');
  if (!model) return null;
  const override = entry.capsOverride[model] ?? {};
  const resolved = resolveCaps(entry.presetId, model, override);
  const set = (patch: Partial<ProviderCapabilities>): void =>
    update(id, (x) => {
      const next: Record<string, unknown> = { ...(x.capsOverride[model] ?? {}), ...patch };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      if (Object.keys(next).length) x.capsOverride[model] = next;
      else delete x.capsOverride[model];
    });
  const triSelect = (key: 'vision' | 'imagesInToolResults' | 'parallelToolCalls' | 'xhighEffort', label: string) => (
    <Field label={label} hint={`Now: ${resolved[key] ? 'yes' : 'no'}`}>
      <select
        className={inputClass}
        value={triOf(override[key])}
        onChange={(e) => {
          const v = e.target.value as Tri;
          set({ [key]: v === 'default' ? undefined : v === 'on' });
        }}
      >
        <option value="default">Default</option>
        <option value="on">Yes</option>
        <option value="off">No</option>
      </select>
    </Field>
  );
  return (
    <div className="rounded-md border border-zinc-200 p-3 dark:border-zinc-700">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Model capabilities</span>
        <select className={`${inputClass} max-w-72`} value={model} onChange={(e) => setModel(e.target.value)}>
          {ids.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        {entry.capsOverride[model] ? (
          <Button variant="ghost" onClick={() => update(id, (x) => void delete x.capsOverride[model])}>
            Reset to defaults
          </Button>
        ) : null}
      </div>
      <p className="mb-3 text-xs text-zinc-500">
        Only change these if the model behaves differently from its defaults, for example a local model without image
        support.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        {triSelect('vision', 'Sees images')}
        {triSelect('imagesInToolResults', 'Images inside tool results')}
        {triSelect('parallelToolCalls', 'Several tool calls per turn')}
        <Field label="Coordinates" hint={`Now: ${resolved.coordinateSpace}`}>
          <select
            className={inputClass}
            value={override.coordinateSpace ?? 'default'}
            onChange={(e) =>
              set({ coordinateSpace: e.target.value === 'default' ? undefined : (e.target.value as ProviderCapabilities['coordinateSpace']) })
            }
          >
            <option value="default">Default</option>
            <option value="pixels">Screenshot pixels</option>
            <option value="normalized_1000">Normalized 0–1000</option>
          </select>
        </Field>
        <Field label="Reasoning effort parameter" hint={`Now: ${resolved.reasoning === 'effort' ? 'sent' : 'not sent'}`}>
          <select
            className={inputClass}
            value={override.reasoning ?? 'default'}
            onChange={(e) =>
              set({ reasoning: e.target.value === 'default' ? undefined : (e.target.value as ProviderCapabilities['reasoning']) })
            }
          >
            <option value="default">Default</option>
            <option value="effort">Send</option>
            <option value="none">Don’t send</option>
          </select>
        </Field>
        {triSelect('xhighEffort', 'Extra high effort')}
        <Field label="Context window (tokens)" hint={`Now: ${resolved.contextWindow.toLocaleString()}`}>
          <NumberInput
            value={override.contextWindow ?? resolved.contextWindow}
            min={4096}
            max={10_000_000}
            step={1024}
            onCommit={(v) => set({ contextWindow: v })}
          />
        </Field>
        <Field label="Max output tokens" hint={`Now: ${resolved.maxOutputTokens.toLocaleString()}`}>
          <NumberInput
            value={override.maxOutputTokens ?? resolved.maxOutputTokens}
            min={256}
            max={200_000}
            step={256}
            onCommit={(v) => set({ maxOutputTokens: v })}
          />
        </Field>
        <Field label="Screenshot long edge (px)" hint={`Now: ${resolved.maxImageLongEdge.toLocaleString()}`}>
          <NumberInput
            value={override.maxImageLongEdge ?? resolved.maxImageLongEdge}
            min={256}
            max={4096}
            onCommit={(v) => set({ maxImageLongEdge: v })}
          />
        </Field>
        <Field label="Screenshot pixels (max)" hint={`Now: ${resolved.maxImagePixels.toLocaleString()}`}>
          <NumberInput
            value={override.maxImagePixels ?? resolved.maxImagePixels}
            min={65_536}
            max={16_000_000}
            onCommit={(v) => set({ maxImagePixels: v })}
          />
        </Field>
      </div>
    </div>
  );
}

function HeadersEditor({ id, entry }: { id: string; entry: ProviderEntry }) {
  const text = Object.entries(entry.extraHeaders)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  return (
    <Field
      label="Extra request headers"
      hint="One per line, as Name: value. Authentication headers are set from the key and cannot be overridden here."
    >
      <textarea
        className={`${inputClass} font-mono text-xs`}
        rows={3}
        defaultValue={text}
        spellCheck={false}
        onBlur={(e) => {
          const headers: Record<string, string> = {};
          for (const line of e.target.value.split('\n')) {
            const i = line.indexOf(':');
            if (i <= 0) continue;
            const name = line.slice(0, i).trim();
            const value = line.slice(i + 1).trim();
            if (/^[A-Za-z0-9-]{1,64}$/.test(name) && value.length <= 512) headers[name] = value;
          }
          update(id, (x) => void (x.extraHeaders = headers));
        }}
      />
    </Field>
  );
}
