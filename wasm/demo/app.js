// Inkweb — Pure Vanilla JS Bootstrap (Zero Frameworks · Dedicated SIMD WASM Worker · Offline PWA)
import { InkscapeEngineClient } from './js/engine-client.js';
import { loadAutosave } from './js/persistence.js';
import { CollabManager } from './js/collab.js';
import { state, SAMPLES } from './js/state.js';
import { buildActions, initMenus } from './js/menus.js';
import { initDialogs } from './js/dialogs.js';
import { initCanvas } from './js/canvas.js';

const loadingEl = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');

// Register Offline PWA Service Worker
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

async function boot() {
  try {
    state.collab = new CollabManager({
      onRemoteSvg: async (svg, peerName, label) => {
        if (!state.engine || !state.engine.ready) return;
        await state.engine.call('loadSvg', svg);
        await state.refreshUI();
        state.render();
        state.setStatus(`Synced "${label}" from ${peerName}`);
      },
      onPeersChanged: (peers) => {
        state.remotePeers = peers;
        if (typeof state.renderCollabPeers === 'function') state.renderCollabPeers();
        state.redrawOverlays();
      },
      onStatus: (msg) => state.setStatus(msg),
    });

    const actions = buildActions();
    initDialogs(actions);
    initCanvas(actions);
    initMenus(actions);

    loadingText.textContent = 'Starting Inkweb SIMD WebAssembly Worker…';
    state.engine = new InkscapeEngineClient();
    const info = await state.engine.init();

    const ver = (info.version || '1.5.0-dev').replace(' (WebAssembly)', '');
    document.getElementById('version-badge').textContent = `SIMD WASM · ${ver}`;
    if (Array.isArray(info.fonts) && info.fonts.length) {
      state.fonts = info.fonts;
    }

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

    // On narrow phones, collapse rulers initially for maximum canvas room (still 1-tap toggleable)
    if (window.innerWidth <= 640) {
      state.showRulers = false;
      document.getElementById('cmd-rulers')?.classList.remove('active');
      document.getElementById('canvas-grid')?.classList.add('no-rulers');
    }

    await state.refreshUI();
    state.fitPage();
    await state.setTool('select');

    window.addEventListener('orientationchange', () => {
      setTimeout(() => { state.fitPage(); }, 220);
    });

    const roomParam = params.get('room');
    if (roomParam) {
      const inp = document.getElementById('collab-room-id');
      if (inp) inp.value = roomParam;
      state.collab.joinRoom(roomParam);
    }
  } catch (err) {
    console.error('Inkweb WASM boot error:', err);
    loadingText.textContent = `Failed to load Inkweb WASM: ${err?.message || err}`;
  }
}

boot();
