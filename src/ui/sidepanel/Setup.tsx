// First-run setup (spec 17.1): one provider and its key, right in the panel. Everything else is
// in Options.

import { useState } from 'react';
import { PRESETS, checkEndpoint, listModels, type ListedModel, type PresetId } from '../../providers';
import { errorMessage } from '../../shared/errors';
import { newEntry } from '../shared/models';
import { addProvider } from '../shared/provider-actions';
import { Button, Field, Notice, inputClass } from '../shared/ui';

const SETUP_PRESETS: PresetId[] = ['anthropic', 'openai', 'gemini', 'xai', 'openrouter', 'ollama', 'lmstudio'];

export function Setup() {
  const [presetId, setPresetId] = useState<PresetId>('anthropic');
  const preset = PRESETS[presetId];
  const [key, setKey] = useState('');
  const [model, setModel] = useState(preset.defaultModel);
  const [baseUrl, setBaseUrl] = useState(preset.baseUrl);
  const [listed, setListed] = useState<ListedModel[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = !preset.needsKey;

  const choose = (id: PresetId): void => {
    setPresetId(id);
    setModel(PRESETS[id].defaultModel);
    setBaseUrl(PRESETS[id].baseUrl);
    setListed([]);
    setError(null);
  };

  const loadModels = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const models = await listModels(presetId, key.trim(), local ? baseUrl : undefined, AbortSignal.timeout(20_000));
      setListed(models);
      if (!model && models[0]) setModel(models[0].id);
      if (models.length === 0) setError('The server returned no models.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    setError(null);
    if (preset.needsKey && !key.trim()) return setError('Enter your API key.');
    if (!model.trim()) return setError('Choose a model.');
    let url: string | undefined;
    if (local) {
      const c = checkEndpoint(baseUrl);
      if (!c.ok) return setError(c.message);
      url = c.url;
    }
    setBusy(true);
    try {
      await addProvider(presetId, newEntry(presetId, model.trim(), url), key.trim());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const hasList = preset.models.length > 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <h1 className="text-base font-semibold">Set up a model</h1>
      <p className="mt-1 text-xs text-zinc-500">
        BrowserAgent works with the AI provider you choose. Your key stays in this browser and is sent only to that
        provider.
      </p>
      <div className="mt-4 space-y-3">
        <Field label="Provider">
          <select className={inputClass} value={presetId} onChange={(e) => choose(e.target.value as PresetId)}>
            {SETUP_PRESETS.map((id) => (
              <option key={id} value={id}>
                {PRESETS[id].label}
              </option>
            ))}
          </select>
        </Field>
        {preset.needsKey ? (
          <Field
            label="API key"
            hint={
              preset.keyUrl ? (
                <a className="text-violet-700 underline dark:text-violet-300" href={preset.keyUrl} target="_blank" rel="noopener noreferrer">
                  Get a key
                </a>
              ) : undefined
            }
          >
            <input
              className={inputClass}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
        ) : (
          <Field label="Server address" hint={preset.setupHint}>
            <input className={inputClass} spellCheck={false} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
        )}
        <Field label="Model">
          {hasList ? (
            <select className={inputClass} value={model} onChange={(e) => setModel(e.target.value)}>
              {preset.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          ) : (
            <div className="flex gap-2">
              <input
                className={inputClass}
                list="setup-models"
                spellCheck={false}
                placeholder={presetId === 'openrouter' ? 'e.g. a model id from openrouter.ai/models' : 'Model id'}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
              <datalist id="setup-models">
                {listed.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
              <Button disabled={busy || (preset.needsKey && !key.trim())} onClick={() => void loadModels()}>
                Load list
              </Button>
            </div>
          )}
        </Field>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="flex items-center gap-2 pt-1">
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            Save and start
          </Button>
          <Button variant="ghost" onClick={() => void chrome.runtime.openOptionsPage()}>
            More options
          </Button>
        </div>
      </div>
    </div>
  );
}
