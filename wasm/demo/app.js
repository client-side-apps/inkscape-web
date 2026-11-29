// Inkscape web — Pure Vanilla JS Bootstrap (Zero Frameworks / Dedicated WASM Web Worker)
import { InkscapeEngineClient } from './js/engine-client.js';
import { loadAutosave } from './js/persistence.js';
import { state, SAMPLES } from './js/state.js';
import { buildActions, initMenus } from './js/menus.js';
import { initDialogs } from './js/dialogs.js';
import { initCanvas } from './js/canvas.js';

const loadingEl = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');

async function boot() {
  try {
    const actions = buildActions();
    initDialogs(actions);
    initCanvas(actions);
    initMenus(actions);

    loadingText.textContent = 'Starting Inkscape C++ WebAssembly Web Worker…';
    state.engine = new InkscapeEngineClient();
    const info = await state.engine.init();

    const ver = (info.version || 'Inkscape WASM').replace(' (WebAssembly)', '');
    document.getElementById('version-badge').textContent = `${ver} · Worker`;
    if (Array.isArray(info.fonts) && info.fonts.length) {
      state.fonts = info.fonts;
    }

    // Check IndexedDB autosave (skip if URL has ?fresh=1)
    const params = new URLSearchParams(window.location.search);
    const saved = params.has('fresh') ? null : await loadAutosave();
    if (saved && saved.svg) {
      loadingText.textContent = 'Restoring autosaved SVG from IndexedDB…';
      const ok = await state.engine.call('loadSvg', saved.svg);
      if (!ok) await state.engine.call('loadSvg', SAMPLES.showcase);
      state.lastAutosaveTs = saved.ts || Date.now();
      state.history = [{ label: 'Restored autosave', time: new Date().toTimeString().slice(0, 8) }];
      state.historyIndex = 0;
    } else {
      loadingText.textContent = 'Loading Vector Showcase SVG…';
      await state.engine.call('loadSvg', SAMPLES.showcase);
      state.history = [{ label: 'Loaded Showcase', time: new Date().toTimeString().slice(0, 8) }];
      state.historyIndex = 0;
    }

    loadingEl.classList.add('hidden');
    await state.refreshUI();
    state.fitPage();
    await state.setTool('select');
    if (saved && saved.svg) {
      state.setStatus('Restored autosaved document from IndexedDB (Edit → Clear Autosave to reset).');
    }
  } catch (err) {
    console.error('Inkscape WASM boot error:', err);
    loadingText.textContent = `Failed to load Inkscape WASM: ${err?.message || err}`;
  }
}

boot();
