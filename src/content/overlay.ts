// Content-script entry (classic IIFE, isolated world, top frame): the "agent is working" overlay
// (spec 11.6). A glowing frame that ignores the mouse, and a Stop pill. Closed shadow root, so the
// page can neither style nor script it. Hidden around screenshots; removed when the run ends.

interface PillRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OverlayApi {
  version: number;
  /** Shows the overlay and returns the pill's rect (CSS px) so input can avoid it. */
  show(label?: string): PillRect | null;
  hide(): void;
  remove(): void;
}

const KEY = '__browserAgentOverlay';
const VERSION = 1;
const holder = globalThis as unknown as Record<string, OverlayApi | undefined>;

const OVERLAY_CSS = `
:host { all: initial; }
.frame {
  position: fixed; inset: 0; pointer-events: none;
  box-shadow: inset 0 0 0 3px rgba(99, 102, 241, 0.95), inset 0 0 28px rgba(99, 102, 241, 0.55);
  animation: pulse 2.4s ease-in-out infinite;
}
.pill {
  position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 10px; pointer-events: auto;
  padding: 6px 6px 6px 14px; border-radius: 999px;
  background: #111827; color: #f9fafb; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; white-space: nowrap;
}
.dot { width: 8px; height: 8px; border-radius: 50%; background: #818cf8; animation: blink 1.2s ease-in-out infinite; }
button {
  all: unset; cursor: pointer; padding: 5px 12px; border-radius: 999px;
  background: #ef4444; color: #fff; font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
button:hover { background: #dc2626; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
@keyframes pulse { 50% { box-shadow: inset 0 0 0 3px rgba(99, 102, 241, 0.6), inset 0 0 16px rgba(99, 102, 241, 0.3); } }
@keyframes blink { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .frame, .dot { animation: none; } }
`;

function create(): OverlayApi {
  let host: HTMLElement | null = null;
  let labelEl: HTMLElement | null = null;
  let pill: HTMLElement | null = null;

  const setHostStyle = (display: string): void => {
    if (!host) return;
    const s = host.style;
    s.setProperty('all', 'initial', 'important');
    s.setProperty('position', 'fixed', 'important');
    s.setProperty('inset', '0', 'important');
    s.setProperty('z-index', '2147483647', 'important');
    s.setProperty('pointer-events', 'none', 'important');
    s.setProperty('display', display, 'important');
  };

  const build = (): void => {
    host = document.createElement('div');
    host.setAttribute('data-browser-agent', 'overlay');
    setHostStyle('block');
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    const frame = document.createElement('div');
    frame.className = 'frame';
    pill = document.createElement('div');
    pill.className = 'pill';
    pill.setAttribute('role', 'status');
    const dot = document.createElement('span');
    dot.className = 'dot';
    labelEl = document.createElement('span');
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = 'Stop';
    stop.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        void chrome.runtime.sendMessage({ type: 'overlay.stop' });
      } catch {
        // The extension was reloaded or removed: this overlay is orphaned.
        api.remove();
      }
    });
    pill.append(dot, labelEl, stop);
    root.append(style, frame, pill);
  };

  const api: OverlayApi = {
    version: VERSION,
    show(label = 'BrowserAgent is working') {
      if (!host) build();
      if (labelEl) labelEl.textContent = label;
      if (host && !host.isConnected) (document.documentElement ?? document.body)?.appendChild(host);
      setHostStyle('block');
      const r = pill?.getBoundingClientRect();
      return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
    },
    hide() {
      setHostStyle('none');
    },
    remove() {
      host?.remove();
      host = null;
      pill = null;
      labelEl = null;
    },
  };
  return api;
}

if (holder[KEY]?.version !== VERSION) {
  holder[KEY]?.remove();
  holder[KEY] = create();
}

export {};
