// Classic Inkscape Menubar, Command Bar, and Keyboard Shortcuts (Pure JS)
import { state, SAMPLES, downloadBlob } from './state.js';

export function buildActions() {
  const loadSample = (key) => {
    if (!state.session) return;
    if (key === 'blank') state.session.createBlankDocument(800, 600);
    else state.session.loadSvg(SAMPLES[key] || SAMPLES.showcase);
    state.selectedIds = [];
    state.nodeEditId = null;
    state.nodeSubpaths = [];
    state.penPoints = [];
    document.getElementById('sample-select').value = key;
    state.fitPage();
    state.refreshUI();
    state.setStatus(`Loaded ${key} document.`);
  };

  const runBool = (op) => {
    if (!state.session || state.selectedIds.length !== 2) {
      state.setStatus('Select exactly 2 shapes (Shift+Click) to run a Path Boolean operation.');
      return;
    }
    const newId = state.session.booleanOp(state.selectedIds[0], state.selectedIds[1], op);
    if (newId) {
      state.selectedIds = [newId];
      state.refreshUI();
      state.render();
      state.setStatus(`Path ${op} -> #${newId}`);
    }
  };

  const setZoomBy = (factor) => {
    const vp = document.getElementById('viewport');
    const cx = vp.clientWidth / 2;
    const cy = vp.clientHeight / 2;
    const nz = Math.min(16, Math.max(0.1, state.zoom * factor));
    state.panX = cx - ((cx - state.panX) / state.zoom) * nz;
    state.panY = cy - ((cy - state.panY) / state.zoom) * nz;
    state.zoom = nz;
    state.render();
  };

  const setRenderMode = (mode) => {
    if (!state.session) return;
    state.session.setRenderMode(mode);
    document.getElementById('render-mode').value = String(mode);
    state.render();
  };

  const exportPng = (dpi) => {
    if (!state.session) return;
    const view = state.session.exportPng(dpi);
    const bytes = new Uint8Array(view.length);
    bytes.set(view);
    downloadBlob(new Blob([bytes], { type: 'image/png' }), `inkscape-${dpi}dpi.png`);
    state.setStatus(`Exported PNG at ${dpi} DPI.`);
  };

  const actions = {
    'new-doc': () => loadSample('blank'),
    'sample-showcase': () => loadSample('showcase'),
    'sample-booleans': () => loadSample('booleans'),
    'sample-icon': () => loadSample('icon'),
    'open-svg': () => document.getElementById('file-svg-input').click(),
    'upload-font': () => document.getElementById('file-font-input').click(),
    'export-svg': () => {
      if (!state.session) return;
      downloadBlob(new Blob([state.session.exportSvg()], { type: 'image/svg+xml' }), 'inkscape-drawing.svg');
      state.setStatus('Exported SVG.');
    },
    'export-png-96': () => exportPng(96),
    'export-png-300': () => exportPng(300),
    'export-pdf': () => {
      if (!state.session) return;
      const view = state.session.exportPdf();
      const bytes = new Uint8Array(view.length);
      bytes.set(view);
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'inkscape-drawing.pdf');
      state.setStatus(`Exported Vector PDF (${(bytes.length / 1024).toFixed(1)} KB).`);
    },

    'undo': () => {
      if (state.session && state.session.undo()) {
        state.refreshUI();
        state.render();
        state.setStatus('Undo');
      }
    },
    'redo': () => {
      if (state.session && state.session.redo()) {
        state.refreshUI();
        state.render();
        state.setStatus('Redo');
      }
    },
    'duplicate': () => {
      if (!state.session || !state.selectedIds.length) return;
      const created = [];
      for (const id of state.selectedIds) {
        const nid = state.session.duplicateObject(id);
        if (nid) created.push(nid);
      }
      if (created.length) state.selectedIds = created;
      state.refreshUI();
      state.render();
    },
    'delete': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.deleteObject(id);
      state.selectedIds = [];
      state.nodeEditId = null;
      state.nodeSubpaths = [];
      state.refreshUI();
      state.render();
    },
    'select-all': () => {
      state.selectedIds = state.objects.filter((o) => !o.isLayer && o.visible && !o.locked).map((o) => o.id);
      state.refreshUI();
      state.render();
    },
    'deselect': () => {
      state.selectedIds = [];
      state.penPoints = [];
      state.refreshUI();
      state.render();
    },

    'zoom-in': () => setZoomBy(1.25),
    'zoom-out': () => setZoomBy(1 / 1.25),
    'zoom-100': () => {
      const vp = document.getElementById('viewport');
      state.zoom = 1.0;
      state.panX = Math.round((vp.clientWidth - (state.session?.getWidth() || 800)) / 2);
      state.panY = Math.round((vp.clientHeight - (state.session?.getHeight() || 600)) / 2);
      state.render();
    },
    'zoom-fit': () => state.fitPage(),

    'render-0': () => setRenderMode(0),
    'render-1': () => setRenderMode(1),
    'render-2': () => setRenderMode(2),
    'render-3': () => setRenderMode(3),
    'render-4': () => setRenderMode(4),

    'toggle-grayscale': () => {
      state.grayscale = !state.grayscale;
      document.getElementById('cmd-grayscale').classList.toggle('active', state.grayscale);
      if (state.session) state.session.setColorMode(state.grayscale ? 1 : 0);
      state.render();
    },
    'toggle-checker': () => {
      state.checkerboard = !state.checkerboard;
      document.getElementById('cmd-checker').classList.toggle('active', state.checkerboard);
      state.render();
    },
    'toggle-grid': () => {
      state.showGrid = !state.showGrid;
      document.getElementById('cmd-grid').classList.toggle('active', state.showGrid);
      state.render();
    },
    'toggle-snap': () => {
      state.snapGrid = !state.snapGrid;
      document.getElementById('cmd-snap').classList.toggle('active', state.snapGrid);
      if (state.snapGrid && !state.showGrid) {
        state.showGrid = true;
        document.getElementById('cmd-grid').classList.add('active');
      }
      state.render();
      state.setStatus(state.snapGrid ? `Grid snapping enabled (${state.gridStep}px)` : 'Grid snapping disabled');
    },
    'toggle-rulers': () => {
      state.showRulers = !state.showRulers;
      document.getElementById('cmd-rulers').classList.toggle('active', state.showRulers);
      document.getElementById('canvas-grid').classList.toggle('no-rulers', !state.showRulers);
      state.render();
    },

    'add-layer': () => {
      if (!state.session) return;
      const n = state.objects.filter((o) => o.isLayer).length + 1;
      const id = state.session.addLayer(`Layer ${n}`);
      if (id) {
        state.openDialog('layers');
        state.refreshUI();
        state.setStatus(`Added Layer ${n}`);
      }
    },

    'group': () => {
      if (!state.session || state.selectedIds.length < 2) {
        state.setStatus('Select 2 or more objects to group.');
        return;
      }
      const gid = state.session.groupObjects(state.selectedIds.join(','));
      if (gid) {
        state.selectedIds = [gid];
        state.refreshUI();
        state.render();
        state.setStatus(`Grouped into #${gid}`);
      }
    },
    'ungroup': () => {
      if (!state.session || state.selectedIds.length !== 1) return;
      const moved = JSON.parse(state.session.ungroupObject(state.selectedIds[0]));
      if (moved.length) {
        state.selectedIds = moved;
        state.refreshUI();
        state.render();
        state.setStatus(`Ungrouped ${moved.length} objects`);
      }
    },

    'raise': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.raiseObject(id);
      state.refreshUI(); state.render();
    },
    'lower': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.lowerObject(id);
      state.refreshUI(); state.render();
    },
    'raise-top': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.raiseToTop(id);
      state.refreshUI(); state.render();
    },
    'lower-bottom': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.lowerToBottom(id);
      state.refreshUI(); state.render();
    },

    'rotate-cw': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.rotateObject(id, 90);
      state.refreshUI(); state.render();
    },
    'rotate-ccw': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.rotateObject(id, -90);
      state.refreshUI(); state.render();
    },
    'flip-h': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.flipObject(id, true);
      state.refreshUI(); state.render();
    },
    'flip-v': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.flipObject(id, false);
      state.refreshUI(); state.render();
    },

    'obj-to-path': () => {
      if (!state.session || !state.selectedIds.length) return;
      const converted = [];
      for (const id of state.selectedIds) {
        const nid = state.session.objectToPath(id);
        converted.push(nid || id);
      }
      state.selectedIds = converted;
      if (state.tool === 'node') state.nodeEditId = converted[0];
      state.refreshUI(); state.render();
      state.setStatus('Converted object to editable SVG path.');
    },
    'bool-union': () => runBool('union'),
    'bool-diff': () => runBool('difference'),
    'bool-inters': () => runBool('intersection'),
    'bool-excl': () => runBool('exclusion'),
    'bool-div': () => runBool('division'),
    'path-combine': () => {
      if (!state.session || state.selectedIds.length < 2) return;
      const nid = state.session.combinePaths(state.selectedIds.join(','));
      if (nid) { state.selectedIds = [nid]; state.refreshUI(); state.render(); }
    },
    'path-break': () => {
      if (!state.session || state.selectedIds.length !== 1) return;
      const res = JSON.parse(state.session.breakApartPath(state.selectedIds[0]));
      if (res.length) { state.selectedIds = res; state.refreshUI(); state.render(); }
    },
    'path-simplify': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.simplifyPath(id, 0.005);
      state.refreshUI(); state.render();
      state.setStatus('Simplified path via Livarot.');
    },
    'path-reverse': () => {
      if (!state.session || !state.selectedIds.length) return;
      for (const id of state.selectedIds) state.session.reversePath(id);
      state.refreshUI(); state.render();
    },

    'open-fill': () => state.openDialog('fill'),
    'open-layers': () => state.openDialog('layers'),
    'open-align': () => state.openDialog('align'),
    'open-doc': () => state.openDialog('doc'),
    'open-xml': () => state.openDialog('xml'),
  };

  return actions;
}

export function initMenus(actions) {
  // Menubar open/close behavior
  let openMenu = null;
  const closeMenus = () => {
    document.querySelectorAll('.menu-item.open').forEach((m) => m.classList.remove('open'));
    openMenu = null;
  };

  document.querySelectorAll('.menu-item').forEach((item) => {
    const trig = item.querySelector('.menu-trigger');
    trig.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = item.classList.contains('open');
      closeMenus();
      if (!wasOpen) {
        item.classList.add('open');
        openMenu = item;
      }
    });
    item.addEventListener('mouseenter', () => {
      if (openMenu && openMenu !== item) {
        closeMenus();
        item.classList.add('open');
        openMenu = item;
      }
    });
  });

  document.addEventListener('click', closeMenus);

  // Wire all [data-act] buttons (menubar + commandbar + dialogs)
  document.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenus();
      const fn = actions[btn.dataset.act];
      if (fn) fn();
    });
  });

  // Sample switcher & render mode dropdown
  document.getElementById('sample-select').addEventListener('change', (e) => {
    const v = e.target.value;
    if (v === 'blank') actions['new-doc']();
    else actions[`sample-${v}`]?.();
  });
  document.getElementById('render-mode').addEventListener('change', (e) => {
    actions[`render-${e.target.value}`]?.();
  });

  // File inputs
  document.getElementById('file-svg-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.session) return;
    const text = await file.text();
    if (state.session.loadSvg(text)) {
      state.selectedIds = [];
      state.nodeEditId = null;
      state.fitPage();
      state.refreshUI();
      state.setStatus(`Opened ${file.name}`);
    }
    e.target.value = '';
  });

  document.getElementById('file-font-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.session) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    if (state.session.addFont(file.name, bin)) {
      state.render();
      state.setStatus(`Loaded font ${file.name} into Fontconfig VFS.`);
    }
    e.target.value = '';
  });

  // Left Toolbox clicks
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => state.setTool(btn.dataset.tool));
  });

  // Global Inkscape Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); actions.undo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); actions.redo(); return; }
      if (k === 'd') { e.preventDefault(); actions.duplicate(); return; }
      if (k === 'g' && !e.shiftKey) { e.preventDefault(); actions.group(); return; }
      if (k === 'g' && e.shiftKey) { e.preventDefault(); actions.ungroup(); return; }
      if (k === 'a' && !e.shiftKey) { e.preventDefault(); actions['select-all'](); return; }
      if (k === 'a' && e.shiftKey) { e.preventDefault(); actions['open-align'](); return; }
      if (k === 'f' && e.shiftKey) { e.preventDefault(); actions['open-fill'](); return; }
      if (k === 'l' && e.shiftKey) { e.preventDefault(); actions['open-layers'](); return; }
      if (k === 'l' && !e.shiftKey) { e.preventDefault(); actions['path-simplify'](); return; }
      if (k === 'c' && e.shiftKey) { e.preventDefault(); actions['obj-to-path'](); return; }
      if (k === 'k' && !e.shiftKey) { e.preventDefault(); actions['path-combine'](); return; }
      if (k === 'k' && e.shiftKey) { e.preventDefault(); actions['path-break'](); return; }
      if (k === 's') { e.preventDefault(); actions['export-svg'](); return; }
      if (k === 'o') { e.preventDefault(); actions['open-svg'](); return; }
      if (k === 'r') { e.preventDefault(); actions['toggle-rulers'](); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); actions['bool-union'](); return; }
      if (e.key === '-') { e.preventDefault(); actions['bool-diff'](); return; }
      if (e.key === '*') { e.preventDefault(); actions['bool-inters'](); return; }
      if (e.key === '^') { e.preventDefault(); actions['bool-excl'](); return; }
      return;
    }

    // Spacebar temporary Pan
    if (e.code === 'Space' && state.tool !== 'pan') {
      e.preventDefault();
      state.prevTool = state.tool;
      state.setTool('pan');
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 's' || e.key === 'F1') { e.preventDefault(); state.setTool('select'); }
    else if (k === 'n' || e.key === 'F2') { e.preventDefault(); state.setTool('node'); }
    else if (k === 'r' || e.key === 'F4') { e.preventDefault(); state.setTool('rect'); }
    else if (k === 'e' || e.key === 'F5') { e.preventDefault(); state.setTool('ellipse'); }
    else if (e.key === '*') { e.preventDefault(); state.setTool('star'); }
    else if (k === 'b' || e.key === 'F6') { e.preventDefault(); state.setTool('pen'); }
    else if (k === 'p') { e.preventDefault(); state.setTool('pencil'); }
    else if (k === 't' || e.key === 'F8') { e.preventDefault(); state.setTool('text'); }
    else if (k === 'd') { e.preventDefault(); state.setTool('dropper'); }
    else if (k === 'z') { e.preventDefault(); state.setTool('zoom'); }
    else if (k === 'm') { e.preventDefault(); state.setTool('pan'); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); actions.delete(); }
    else if (e.key === 'Escape') { actions.deselect(); }
    else if (e.key === 'PageUp') { e.preventDefault(); actions.raise(); }
    else if (e.key === 'PageDown') { e.preventDefault(); actions.lower(); }
    else if (e.key === 'Home') { e.preventDefault(); actions['raise-top'](); }
    else if (e.key === 'End') { e.preventDefault(); actions['lower-bottom'](); }
    else if (e.key === ']') { actions['rotate-cw'](); }
    else if (e.key === '[') { actions['rotate-ccw'](); }
    else if (k === 'h') { actions['flip-h'](); }
    else if (k === 'v') { actions['flip-v'](); }
    else if (e.key === '#') { actions['toggle-grid'](); }
    else if (e.key === '%') { actions['toggle-snap'](); }
    else if (e.key === '1') { actions['zoom-100'](); }
    else if (e.key === '5') { actions['zoom-fit'](); }
    else if (e.key === '+' || e.key === '=') { actions['zoom-in'](); }
    else if (e.key === '-') { actions['zoom-out'](); }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && state.tool === 'pan' && state.prevTool !== 'pan') {
      state.setTool(state.prevTool);
    }
  });
}
