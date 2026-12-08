import { createRoot } from 'react-dom/client';
import { providersWithKeys } from '../../storage/secrets';
import { loadSettings, onSettingsChanged } from '../../storage/settings';
import { onKeysChanged } from '../shared/provider-actions';
import '../shared/styles.css';
import { App } from './App';
import { ensurePort, usePanel } from './store';

async function refreshSettings(): Promise<void> {
  const [settings, keyed] = await Promise.all([loadSettings(), providersWithKeys()]);
  usePanel.setState({ settings, keyed });
}

void refreshSettings();
onSettingsChanged(() => void refreshSettings());
onKeysChanged(() => void refreshSettings());

void chrome.windows.getCurrent().then((w) => {
  if (w.id !== undefined) usePanel.setState({ windowId: w.id });
});

ensurePort();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') ensurePort();
});

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
