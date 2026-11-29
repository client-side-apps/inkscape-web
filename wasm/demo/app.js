// Inkscape WebAssembly — Pure Vanilla JS Bootstrap (Zero Frameworks / Zero Build Step)
import createInkscapeModule from './inkscape-core.js';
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

    loadingText.textContent = 'Initializing Inkscape C++ WebAssembly engine…';
    const Module = await createInkscapeModule();
    state.session = new Module.InkscapeSession();

    const ver = state.session.version();
    document.getElementById('version-badge').textContent = ver.replace(' (WebAssembly)', '');

    loadingText.textContent = 'Loading Vector Showcase SVG…';
    state.session.loadSvg(SAMPLES.showcase);
    loadingEl.classList.add('hidden');

    state.setTool('select');
    state.fitPage();
    state.refreshUI();
  } catch (err) {
    console.error('Inkscape WASM boot error:', err);
    loadingText.textContent = `Failed to load Inkscape WASM: ${err?.message || err}`;
  }
}

boot();
