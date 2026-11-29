// Classic Inkscape Menubar, Command Bar, Clipboard, Actions & Keyboard Shortcuts (Pure JS / Async Worker)
import { state, SAMPLES, downloadBlob } from './state.js';
import { clearAutosave } from './persistence.js';

export function buildActions() {
  const loadSample = async (key) => {
    if (!state.engine || !state.engine.ready) return;
    if (key === 'blank') await state.engine.call('createBlankDocument', 800, 600);
    else await state.engine.call('loadSvg', SAMPLES[key] || SAMPLES.showcase);
    state.selectedIds = [];
    state.nodeEditId = null;
    state.nodeSubpaths = [];
    state.penPoints = [];
    state.selectedPageId = null;
    document.getElementById('sample-select').value = key;
    state.history = [{ label: `Loaded ${key}`, time: new Date().toTimeString().slice(0, 8) }];
    state.historyIndex = 0;
    await state.refreshUI();
    state.fitPage();
    state.scheduleAutosave();
    state.setStatus(`Loaded ${key} document.`);
  };

  const runBool = async (op) => {
    if (!state.engine || state.selectedIds.length !== 2) {
      state.setStatus('Select exactly 2 shapes (Shift+Click) to run a Path Boolean operation.');
      return;
    }
    const newId = await state.engine.call('booleanOp', state.selectedIds[0], state.selectedIds[1], op);
    if (newId) {
      state.selectedIds = [newId];
      state.recordHistory(`Path ${op}`);
      await state.refreshUI();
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

  const setRenderMode = async (mode) => {
    if (!state.engine) return;
    await state.engine.call('setRenderMode', mode);
    document.getElementById('render-mode').value = String(mode);
    state.render();
  };

  const exportPng = async (dpi) => {
    if (!state.engine) return;
    state.setStatus(`Rendering PNG at ${dpi} DPI in Web Worker…`);
    const buf = await state.engine.exportBinary('exportPng', dpi);
    downloadBlob(new Blob([buf], { type: 'image/png' }), `inkscape-${dpi}dpi.png`);
    state.setStatus(`Exported PNG at ${dpi} DPI (${(buf.byteLength / 1024).toFixed(1)} KB).`);
  };

  const copySelection = async () => {
    if (!state.engine || !state.selectedIds.length) return false;
    const xmls = [];
    for (const id of state.selectedIds) {
      const xml = await state.engine.call('getObjectXml', id);
      if (xml) xmls.push(xml);
    }
    state.clipboardXml = xmls;
    state.clipboardStyle = await state.engine.call('getObjectStyle', state.selectedIds[0]);
    state.setStatus(`Copied ${xmls.length} object(s) to clipboard.`);
    return xmls.length > 0;
  };

  const pasteSelection = async (dx, dy, label) => {
    if (!state.engine || !state.clipboardXml.length) {
      state.setStatus('Clipboard is empty (Copy an object with Ctrl+C first).');
      return;
    }
    const created = [];
    for (const xml of state.clipboardXml) {
      const nid = await state.engine.call('pasteXml', xml, dx, dy);
      if (nid) created.push(nid);
    }
    if (created.length) {
      state.selectedIds = created;
      state.recordHistory(label);
      await state.refreshUI();
      state.render();
      state.setStatus(`${label}: ${created.length} object(s).`);
    }
  };

  const actions = {
    'new-doc': () => loadSample('blank'),
    'sample-showcase': () => loadSample('showcase'),
    'sample-booleans': () => loadSample('booleans'),
    'sample-icon': () => loadSample('icon'),
    'open-svg': () => document.getElementById('file-svg-input').click(),
    'import-image': () => document.getElementById('file-img-input').click(),
    'upload-font': () => document.getElementById('file-font-input').click(),

    'export-svg': async () => {
      if (!state.engine) return;
      const svg = await state.engine.call('exportSvg');
      downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'inkscape-drawing.svg');
      state.setStatus('Exported SVG.');
    },
    'export-png-96': () => exportPng(96),
    'export-png-300': () => exportPng(300),
    'export-pdf': async () => {
      if (!state.engine) return;
      state.setStatus('Generating Multi-Page Vector PDF via Cairo…');
      const buf = await state.engine.exportBinary('exportPdf');
      downloadBlob(new Blob([buf], { type: 'application/pdf' }), 'inkscape-drawing.pdf');
      state.setStatus(`Exported Vector PDF (${(buf.byteLength / 1024).toFixed(1)} KB, ${state.pages.length || 1} page(s)).`);
    },

    'undo': async () => {
      if (state.engine && await state.engine.call('undo')) {
        state.historyIndex = Math.max(0, state.historyIndex - 1);
        await state.refreshUI();
        state.render();
        state.scheduleAutosave();
        state.setStatus('Undo');
      }
    },
    'redo': async () => {
      if (state.engine && await state.engine.call('redo')) {
        state.historyIndex = Math.min(state.history.length - 1, state.historyIndex + 1);
        await state.refreshUI();
        state.render();
        state.scheduleAutosave();
        state.setStatus('Redo');
      }
    },

    'copy': () => copySelection(),
    'cut': async () => {
      if (await copySelection()) {
        await actions.delete();
        state.setStatus('Cut selection to clipboard.');
      }
    },
    'paste': () => pasteSelection(20, 20, 'Paste'),
    'paste-in-place': () => pasteSelection(0, 0, 'Paste in Place'),
    'paste-style': async () => {
      if (!state.engine || !state.clipboardStyle || !state.selectedIds.length) {
        state.setStatus('Copy an object first, then select a target object for Paste Style.');
        return;
      }
      for (const id of state.selectedIds) {
        await state.engine.call('applyStyleString', id, state.clipboardStyle);
      }
      state.recordHistory('Paste style');
      await state.refreshUI();
      state.render();
      state.setStatus('Pasted style onto selection.');
    },
    'clear-autosave': async () => {
      await clearAutosave();
      state.lastAutosaveTs = null;
      state.renderHistoryPanel();
      state.setStatus('Cleared IndexedDB autosave.');
    },

    'duplicate': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const created = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('duplicateObject', id);
        if (nid) created.push(nid);
      }
      if (created.length) state.selectedIds = created;
      state.recordHistory('Duplicate');
      await state.refreshUI();
      state.render();
    },
    'delete': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('deleteObject', id);
      state.selectedIds = [];
      state.nodeEditId = null;
      state.nodeSubpaths = [];
      state.recordHistory('Delete');
      await state.refreshUI();
      state.render();
    },
    'select-all': async () => {
      state.selectedIds = state.objects.filter((o) => !o.isLayer && o.visible && !o.locked).map((o) => o.id);
      await state.refreshUI();
      state.redrawOverlays();
    },
    'deselect': async () => {
      state.selectedIds = [];
      state.penPoints = [];
      await state.refreshUI();
      state.redrawOverlays();
    },

    'zoom-in': () => setZoomBy(1.25),
    'zoom-out': () => setZoomBy(1 / 1.25),
    'zoom-100': () => {
      const vp = document.getElementById('viewport');
      state.zoom = 1.0;
      state.panX = Math.round((vp.clientWidth - state.docWidth) / 2);
      state.panY = Math.round((vp.clientHeight - state.docHeight) / 2);
      state.render();
    },
    'zoom-fit': () => state.fitPage(),

    'render-0': () => setRenderMode(0),
    'render-1': () => setRenderMode(1),
    'render-2': () => setRenderMode(2),
    'render-3': () => setRenderMode(3),
    'render-4': () => setRenderMode(4),

    'toggle-grayscale': async () => {
      state.grayscale = !state.grayscale;
      document.getElementById('cmd-grayscale').classList.toggle('active', state.grayscale);
      if (state.engine) await state.engine.call('setColorMode', state.grayscale ? 1 : 0);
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
      state.redrawOverlays();
    },
    'toggle-snap': () => {
      state.snapConfig.enabled = !state.snapConfig.enabled;
      document.getElementById('cmd-snap').classList.toggle('active', state.snapConfig.enabled);
      const chk = document.getElementById('snap-master');
      if (chk) chk.checked = state.snapConfig.enabled;
      state.snapIndicator = null;
      state.redrawOverlays();
      state.setStatus(state.snapConfig.enabled ? 'Smart Snapping enabled (Nodes, BBox, Guides, Page).' : 'Smart Snapping disabled.');
    },
    'toggle-rulers': () => {
      state.showRulers = !state.showRulers;
      document.getElementById('cmd-rulers').classList.toggle('active', state.showRulers);
      document.getElementById('canvas-grid').classList.toggle('no-rulers', !state.showRulers);
      state.render();
    },
    'clear-guides': async () => {
      if (!state.engine) return;
      await state.engine.call('clearGuides');
      state.recordHistory('Clear guides');
      await state.refreshUI();
      state.redrawOverlays();
      state.setStatus('Cleared all canvas guides.');
    },

    'add-layer': async () => {
      if (!state.engine) return;
      const n = state.objects.filter((o) => o.isLayer).length + 1;
      const id = await state.engine.call('addLayer', `Layer ${n}`);
      if (id) {
        state.openDialog('layers');
        state.recordHistory(`Add Layer ${n}`);
        await state.refreshUI();
        state.setStatus(`Added Layer ${n}`);
      }
    },

    'group': async () => {
      if (!state.engine || state.selectedIds.length < 2) {
        state.setStatus('Select 2 or more objects to group.');
        return;
      }
      const gid = await state.engine.call('groupObjects', state.selectedIds.join(','));
      if (gid) {
        state.selectedIds = [gid];
        state.recordHistory('Group');
        await state.refreshUI();
        state.render();
      }
    },
    'ungroup': async () => {
      if (!state.engine || state.selectedIds.length !== 1) return;
      const moved = JSON.parse(await state.engine.call('ungroupObject', state.selectedIds[0]));
      if (moved.length) {
        state.selectedIds = moved;
        state.recordHistory('Ungroup');
        await state.refreshUI();
        state.render();
      }
    },

    // Clipping, Masking & Clones
    'clip-set': async () => {
      if (!state.engine || state.selectedIds.length !== 2) {
        state.setStatus('Select 2 objects (target first, clip shape second) to Set Clip.');
        return;
      }
      if (await state.engine.call('setClip', state.selectedIds[0], state.selectedIds[1])) {
        state.selectedIds = [state.selectedIds[0]];
        state.recordHistory('Set Clip');
        await state.refreshUI();
        state.render();
        state.setStatus('Applied SVG <clipPath>.');
      }
    },
    'clip-release': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('releaseClip', id);
      state.recordHistory('Release Clip');
      await state.refreshUI();
      state.render();
    },
    'mask-set': async () => {
      if (!state.engine || state.selectedIds.length !== 2) {
        state.setStatus('Select 2 objects (target first, mask shape second) to Set Mask.');
        return;
      }
      if (await state.engine.call('setMask', state.selectedIds[0], state.selectedIds[1])) {
        state.selectedIds = [state.selectedIds[0]];
        state.recordHistory('Set Mask');
        await state.refreshUI();
        state.render();
        state.setStatus('Applied SVG <mask>.');
      }
    },
    'mask-release': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('releaseMask', id);
      state.recordHistory('Release Mask');
      await state.refreshUI();
      state.render();
    },
    'clone-create': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const created = [];
      for (const id of state.selectedIds) {
        const cid = await state.engine.call('createClone', id);
        if (cid) created.push(cid);
      }
      if (created.length) {
        state.selectedIds = created;
        state.recordHistory('Create Clone');
        await state.refreshUI();
        state.render();
        state.setStatus(`Created linked <use> clone #${created[0]}.`);
      }
    },
    'clone-unlink': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('unlinkClone', id);
        out.push(nid || id);
      }
      state.selectedIds = out;
      state.recordHistory('Unlink Clone');
      await state.refreshUI();
      state.render();
    },

    'raise': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('raiseObject', id);
      state.recordHistory('Raise'); await state.refreshUI(); state.render();
    },
    'lower': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('lowerObject', id);
      state.recordHistory('Lower'); await state.refreshUI(); state.render();
    },
    'raise-top': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('raiseToTop', id);
      state.recordHistory('Raise to Top'); await state.refreshUI(); state.render();
    },
    'lower-bottom': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('lowerToBottom', id);
      state.recordHistory('Lower to Bottom'); await state.refreshUI(); state.render();
    },

    'rotate-cw': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('rotateObject', id, 90);
      state.recordHistory('Rotate 90° CW'); await state.refreshUI(); state.render();
    },
    'rotate-ccw': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('rotateObject', id, -90);
      state.recordHistory('Rotate 90° CCW'); await state.refreshUI(); state.render();
    },
    'flip-h': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('flipObject', id, true);
      state.recordHistory('Flip Horizontal'); await state.refreshUI(); state.render();
    },
    'flip-v': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('flipObject', id, false);
      state.recordHistory('Flip Vertical'); await state.refreshUI(); state.render();
    },

    'obj-to-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const converted = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('objectToPath', id);
        converted.push(nid || id);
      }
      state.selectedIds = converted;
      if (state.tool === 'node') state.nodeEditId = converted[0];
      state.recordHistory('Object to Path');
      await state.refreshUI(); state.render();
    },
    'stroke-to-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const converted = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('strokeToPath', id);
        converted.push(nid || id);
      }
      state.selectedIds = converted;
      state.recordHistory('Stroke to Path');
      await state.refreshUI(); state.render();
      state.setStatus('Converted stroke to filled path.');
    },
    'path-inset': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('pathOffset', id, -6.0);
        out.push(nid || id);
      }
      state.selectedIds = out;
      state.recordHistory('Path Inset');
      await state.refreshUI(); state.render();
    },
    'path-outset': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) {
        const nid = await state.engine.call('pathOffset', id, 6.0);
        out.push(nid || id);
      }
      state.selectedIds = out;
      state.recordHistory('Path Outset');
      await state.refreshUI(); state.render();
    },
    'bool-union': () => runBool('union'),
    'bool-diff': () => runBool('difference'),
    'bool-inters': () => runBool('intersection'),
    'bool-excl': () => runBool('exclusion'),
    'bool-div': () => runBool('division'),
    'path-combine': async () => {
      if (!state.engine || state.selectedIds.length < 2) return;
      const nid = await state.engine.call('combinePaths', state.selectedIds.join(','));
      if (nid) { state.selectedIds = [nid]; state.recordHistory('Combine Paths'); await state.refreshUI(); state.render(); }
    },
    'path-break': async () => {
      if (!state.engine || state.selectedIds.length !== 1) return;
      const res = JSON.parse(await state.engine.call('breakApartPath', state.selectedIds[0]));
      if (res.length) { state.selectedIds = res; state.recordHistory('Break Apart'); await state.refreshUI(); state.render(); }
    },
    'path-simplify': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('simplifyPath', id, 0.005);
      state.recordHistory('Simplify Path'); await state.refreshUI(); state.render();
    },
    'path-reverse': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('reversePath', id);
      state.recordHistory('Reverse Path'); await state.refreshUI(); state.render();
    },

    'text-on-path': async () => {
      if (!state.engine || state.selectedIds.length !== 2) {
        state.setStatus('Select 1 Text object and 1 Path/Shape (Shift+Click) to Put Text on Path.');
        return;
      }
      const o0 = state.objects.find((o) => o.id === state.selectedIds[0]);
      const o1 = state.objects.find((o) => o.id === state.selectedIds[1]);
      const textObj = o0?.isText ? o0 : (o1?.isText ? o1 : null);
      const pathObj = textObj === o0 ? o1 : o0;
      if (!textObj || !pathObj) {
        state.setStatus('One of the 2 selected objects must be a Text object.');
        return;
      }
      if (await state.engine.call('putTextOnPath', textObj.id, pathObj.id)) {
        state.recordHistory('Put Text on Path');
        await state.refreshUI();
        state.render();
        state.setStatus(`Bound #${textObj.id} onto path #${pathObj.id}.`);
      }
    },
    'text-remove-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('removeTextFromPath', id);
      state.recordHistory('Remove Text from Path');
      await state.refreshUI(); state.render();
    },

    'open-fill': () => state.openDialog('fill'),
    'open-layers': () => state.openDialog('layers'),
    'open-lpe': () => state.openDialog('lpe'),
    'open-trace': () => state.openDialog('trace'),
    'open-text': () => state.openDialog('text'),
    'open-align': () => state.openDialog('align'),
    'open-history': () => state.openDialog('history'),
    'open-doc': () => state.openDialog('doc'),
    'open-xml': () => state.openDialog('xml'),
  };

  return actions;
}

export function initMenus(actions) {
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

  document.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenus();
      const fn = actions[btn.dataset.act];
      if (fn) fn();
    });
  });

  document.getElementById('sample-select').addEventListener('change', (e) => {
    const v = e.target.value;
    if (v === 'blank') actions['new-doc']();
    else actions[`sample-${v}`]?.();
  });
  document.getElementById('render-mode').addEventListener('change', (e) => {
    actions[`render-${e.target.value}`]?.();
  });

  // File Inputs
  document.getElementById('file-svg-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    const text = await file.text();
    if (await state.engine.call('loadSvg', text)) {
      state.selectedIds = [];
      state.nodeEditId = null;
      state.recordHistory(`Open ${file.name}`);
      await state.refreshUI();
      state.fitPage();
      state.setStatus(`Opened ${file.name}`);
    }
    e.target.value = '';
  });

  document.getElementById('file-img-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = reader.result;
      const img = new Image();
      img.onload = async () => {
        const maxDim = 360;
        const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.round(img.width * sc), h = Math.round(img.height * sc);
        const id = await state.engine.call('addImage', dataUri, (state.docWidth - w) / 2, (state.docHeight - h) / 2, w, h);
        if (id) {
          state.selectedIds = [id];
          state.recordHistory(`Import ${file.name}`);
          await state.refreshUI();
          state.render();
          if (typeof state.loadTraceImageFromDataUrl === 'function') {
            state.loadTraceImageFromDataUrl(dataUri);
          }
          state.setStatus(`Imported image ${file.name} (${img.width}×${img.height}).`);
        }
      };
      img.src = dataUri;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  document.getElementById('file-font-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    if (await state.engine.call('addFont', file.name, bin)) {
      state.fonts = JSON.parse(await state.engine.call('listFonts'));
      await state.refreshUI();
      state.render();
      state.setStatus(`Loaded font ${file.name} into Fontconfig VFS (${state.fonts.length} families).`);
    }
    e.target.value = '';
  });

  // Left Toolbox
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
      if (k === 'c' && !e.shiftKey && !e.altKey) { e.preventDefault(); actions.copy(); return; }
      if (k === 'x') { e.preventDefault(); actions.cut(); return; }
      if (k === 'v' && e.shiftKey) { e.preventDefault(); actions['paste-style'](); return; }
      if (k === 'v' && e.altKey) { e.preventDefault(); actions['paste-in-place'](); return; }
      if (k === 'v') { e.preventDefault(); actions.paste(); return; }
      if (k === 'd') { e.preventDefault(); actions.duplicate(); return; }
      if (k === 'g' && !e.shiftKey) { e.preventDefault(); actions.group(); return; }
      if (k === 'g' && e.shiftKey) { e.preventDefault(); actions.ungroup(); return; }
      if (k === 'a' && !e.shiftKey) { e.preventDefault(); actions['select-all'](); return; }
      if (k === 'a' && e.shiftKey) { e.preventDefault(); actions['open-align'](); return; }
      if (k === 'f' && e.shiftKey) { e.preventDefault(); actions['open-fill'](); return; }
      if (k === 'l' && e.shiftKey) { e.preventDefault(); actions['open-layers'](); return; }
      if (k === 'l' && !e.shiftKey) { e.preventDefault(); actions['path-simplify'](); return; }
      if (k === 'c' && e.shiftKey) { e.preventDefault(); actions['obj-to-path'](); return; }
      if (k === 'c' && e.altKey) { e.preventDefault(); actions['stroke-to-path'](); return; }
      if (k === 'k' && !e.shiftKey) { e.preventDefault(); actions['path-combine'](); return; }
      if (k === 'k' && e.shiftKey) { e.preventDefault(); actions['path-break'](); return; }
      if (k === 's') { e.preventDefault(); actions['export-svg'](); return; }
      if (k === 'o') { e.preventDefault(); actions['open-svg'](); return; }
      if (k === 'r') { e.preventDefault(); actions['toggle-rulers'](); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); actions['bool-union'](); return; }
      if (e.key === '-') { e.preventDefault(); actions['bool-diff'](); return; }
      if (e.key === '*') { e.preventDefault(); actions['bool-inters'](); return; }
      if (e.key === '^') { e.preventDefault(); actions['bool-excl'](); return; }
      if (e.key === '(') { e.preventDefault(); actions['path-inset'](); return; }
      if (e.key === ')') { e.preventDefault(); actions['path-outset'](); return; }
      return;
    }

    if (e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'd' && !e.shiftKey) { e.preventDefault(); actions['clone-create'](); return; }
      if (k === 'd' && e.shiftKey) { e.preventDefault(); actions['clone-unlink'](); return; }
      return;
    }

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
    else if (k === 'i') { e.preventDefault(); state.setTool('spiral'); }
    else if (k === 'b' || e.key === 'F6') { e.preventDefault(); state.setTool('pen'); }
    else if (k === 'p') { e.preventDefault(); state.setTool('pencil'); }
    else if (k === 'c') { e.preventDefault(); state.setTool('calligraphy'); }
    else if (k === 't' || e.key === 'F8') { e.preventDefault(); state.setTool('text'); }
    else if (k === 'g') { e.preventDefault(); state.setTool('gradient'); }
    else if (k === 'd') { e.preventDefault(); state.setTool('dropper'); }
    else if (k === 'x') { e.preventDefault(); state.setTool('eraser'); }
    else if (k === 'a') { e.preventDefault(); state.setTool('spray'); }
    else if (k === 'm') { e.preventDefault(); state.setTool('measure'); }
    else if (k === 'z') { e.preventDefault(); state.setTool('zoom'); }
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
