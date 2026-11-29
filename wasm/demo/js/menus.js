// Classic Inkscape Menubar, Context Menu, Shortcuts, Nudging, Group Isolation & Importers/Exporters (Pure JS)
import { state, SAMPLES, downloadBlob } from './state.js';
import { clearAutosave } from './persistence.js';
import { openLocalSvgWithFSA, saveLocalSvgWithFSA } from './pro-tools.js';
import { parseDxfToSvg, exportDocumentToDxf, importPdfOrAiToSvg } from './importers.js';

export function buildActions() {
  const loadSample = async (key) => {
    if (!state.engine || !state.engine.ready) return;
    if (key === 'blank') await state.engine.call('createBlankDocument', 800, 600);
    else await state.engine.call('loadSvg', SAMPLES[key] || SAMPLES.showcase);
    state.selectedIds = [];
    state.activeContainer = '';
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
    state.setStatus(`Rendering PNG at ${dpi} DPI in SIMD Web Worker…`);
    const buf = await state.engine.exportBinary('exportPng', dpi);
    downloadBlob(new Blob([buf], { type: 'image/png' }), `inkweb-${dpi}dpi.png`);
    state.setStatus(`Exported PNG at ${dpi} DPI (${(buf.byteLength / 1024).toFixed(1)} KB).`);
  };

  let lastInternalCopyText = '';

  const copySelection = async () => {
    if (!state.engine || !state.selectedIds.length) return false;
    const xmls = [];
    for (const id of state.selectedIds) {
      const xml = await state.engine.call('getObjectXml', id);
      if (xml) xmls.push(xml);
    }
    state.clipboardXml = xmls;
    state.clipboardStyle = await state.engine.call('getObjectStyle', state.selectedIds[0]);
    lastInternalCopyText = xmls.join('\n');
    // Best-effort sync to system clipboard so users can copy/paste between tabs or external SVG editors
    if (lastInternalCopyText && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(lastInternalCopyText).catch(() => {});
    }
    state.setStatus(`Copied ${xmls.length} object(s) to clipboard.`);
    return xmls.length > 0;
  };

  const wrapSvgForPaste = (elMarkup) =>
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:xlink="http://www.w3.org/1999/xlink">${elMarkup}</svg>`;

  const pasteExternalSvgOrText = async (rawText, dx = 20, dy = 20) => {
    if (!state.engine || !rawText || !rawText.trim()) return false;
    const trimmed = rawText.trim();
    // Full <svg> document pasted from another app/tab -> extract drawable child elements
    if (/^<\?xml|^<svg[\s>]/i.test(trimmed)) {
      try {
        const parsed = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
        const svgEl = parsed.querySelector('svg');
        if (svgEl) {
          const ser = new XMLSerializer();
          const created = [];
          for (const ch of Array.from(svgEl.children)) {
            const tag = ch.tagName.toLowerCase();
            if (tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'metadata' || tag.includes('namedview')) continue;
            const nid = await state.engine.call('pasteXml', wrapSvgForPaste(ser.serializeToString(ch)), dx, dy);
            if (nid) created.push(nid);
          }
          if (created.length) {
            state.selectedIds = created;
            state.recordHistory('Paste SVG');
            await state.refreshUI();
            state.render();
            state.setStatus(`Pasted ${created.length} SVG object(s) from clipboard.`);
            return true;
          }
        }
      } catch {}
    }
    // Single SVG element snippet (<path .../>, <rect .../>, <g ...>, <text ...>, etc.)
    if (/^<(?:svg:)?(?:path|rect|circle|ellipse|polygon|polyline|line|text|g|use|image)\b/i.test(trimmed)) {
      const nid = await state.engine.call('pasteXml', wrapSvgForPaste(trimmed), dx, dy);
      if (nid) {
        state.selectedIds = [nid];
        state.recordHistory('Paste SVG');
        await state.refreshUI();
        state.render();
        state.setStatus(`Pasted SVG element #${nid} from clipboard.`);
        return true;
      }
    }
    // Plain text -> create a new <text> object at viewport center!
    const vp = document.getElementById('viewport');
    const docX = vp ? (vp.clientWidth * 0.35 - state.panX) / state.zoom : 80;
    const docY = vp ? (vp.clientHeight * 0.45 - state.panY) / state.zoom : 120;
    const id = await state.engine.call('addText', docX, docY, trimmed.slice(0, 2000), state.textSize, state.textFont, state.defaultFill);
    if (id) {
      state.selectedIds = [id];
      state.recordHistory('Paste text');
      await state.refreshUI();
      state.render();
      state.setStatus(`Pasted text from clipboard as #${id}.`);
      return true;
    }
    return false;
  };

  const pasteImageBlob = async (blob) => {
    if (!state.engine || !blob) return false;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUri = reader.result;
        const img = new Image();
        img.onload = async () => {
          const maxDim = 380;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const vp = document.getElementById('viewport');
          const cx = vp ? (vp.clientWidth / 2 - state.panX) / state.zoom : (state.docWidth / 2);
          const cy = vp ? (vp.clientHeight / 2 - state.panY) / state.zoom : (state.docHeight / 2);
          const id = await state.engine.call('addImage', dataUri, cx - w / 2, cy - h / 2, w, h);
          if (id) {
            state.selectedIds = [id];
            state.recordHistory('Paste image');
            await state.refreshUI();
            state.render();
            if (typeof state.loadTraceImageFromDataUrl === 'function') {
              state.loadTraceImageFromDataUrl(dataUri);
            }
            state.setStatus(`Pasted image (${img.width}×${img.height}) from clipboard as #${id}.`);
            resolve(true);
          } else {
            resolve(false);
          }
        };
        img.onerror = () => resolve(false);
        img.src = dataUri;
      };
      reader.onerror = () => resolve(false);
      reader.readAsDataURL(blob);
    });
  };

  const pasteSelection = async (dx, dy, label) => {
    if (!state.engine) return;
    if (state.clipboardXml.length) {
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
        return;
      }
    }
    // Fallback to OS clipboard (e.g. clicking Edit -> Paste with external SVG or text)
    if (navigator.clipboard?.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt && await pasteExternalSvgOrText(txt, dx, dy)) return;
      } catch {}
    }
    state.setStatus('Clipboard is empty (Copy an object with Ctrl+C or paste an image/SVG/text).');
  };

  state.handleSystemPaste = async (clipboardData) => {
    if (!state.engine || !state.engine.ready) return;
    // 1. Check pasted raster images / screenshots first
    const items = Array.from(clipboardData?.items || []);
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file && await pasteImageBlob(file)) return;
      }
    }
    // 2. Check text / SVG payload
    const text = clipboardData?.getData('text/plain') || clipboardData?.getData('image/svg+xml') || '';
    if (text && text === lastInternalCopyText && state.clipboardXml.length) {
      await pasteSelection(20, 20, 'Paste');
      return;
    }
    if (text && text.trim()) {
      if (await pasteExternalSvgOrText(text, 20, 20)) return;
    }
    // 3. Fallback to internal Inkweb clipboard
    if (state.clipboardXml.length) {
      await pasteSelection(20, 20, 'Paste');
    }
  };

  const actions = {
    'new-doc': () => loadSample('blank'),
    'sample-showcase': () => loadSample('showcase'),
    'sample-booleans': () => loadSample('booleans'),
    'sample-icon': () => loadSample('icon'),

    'open-svg': async () => {
      // Try Chromium File System Access API first for direct disk read/write
      const fsa = await openLocalSvgWithFSA();
      if (fsa?.aborted) return;
      if (fsa?.text && state.engine) {
        if (await state.engine.call('loadSvg', fsa.text)) {
          state.selectedIds = [];
          state.recordHistory(`Open ${fsa.name}`);
          await state.refreshUI();
          state.fitPage();
          state.setStatus(`Opened ${fsa.name} (Ctrl+S saves directly back to disk).`);
        }
        return;
      }
      document.getElementById('file-svg-input').click();
    },
    'import-image': () => document.getElementById('file-img-input').click(),
    'import-pdf': () => document.getElementById('file-pdf-input').click(),
    'import-dxf': () => document.getElementById('file-dxf-input').click(),
    'upload-font': () => document.getElementById('file-font-input').click(),

    'export-svg': async () => {
      if (!state.engine) return;
      const svg = await state.engine.call('exportSvg');
      const res = await saveLocalSvgWithFSA(svg, false);
      if (res?.aborted) return;
      state.setStatus(res?.mode === 'fsa' ? `Saved directly to ${res.name} on disk.` : 'Downloaded Inkscape SVG.');
    },
    'export-plain-svg': async () => {
      if (!state.engine) return;
      const svg = await state.engine.call('exportPlainSvg');
      downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'inkweb-plain.svg');
      state.setStatus(`Exported clean Plain SVG (${(svg.length / 1024).toFixed(1)} KB, stripped inkscape:*).`);
    },
    'export-png-96': () => exportPng(96),
    'export-png-300': () => exportPng(300),
    'export-sel-png': async () => {
      if (!state.engine || !state.selectedIds.length) {
        state.setStatus('Select one or more objects to export Selection PNG.');
        return;
      }
      const dpi = Number(document.getElementById('export-dpi')?.value) || 96;
      const buf = await state.engine.exportBinary('exportSelectionPng', state.selectedIds.join(','), dpi);
      downloadBlob(new Blob([buf], { type: 'image/png' }), `inkweb-selection-${dpi}dpi.png`);
      state.setStatus(`Exported Selection PNG (${(buf.byteLength / 1024).toFixed(1)} KB).`);
    },
    'export-pdf': async () => {
      if (!state.engine) return;
      state.setStatus('Generating Multi-Page Vector PDF via Cairo…');
      const buf = await state.engine.exportBinary('exportPdf');
      downloadBlob(new Blob([buf], { type: 'application/pdf' }), 'inkweb-drawing.pdf');
      state.setStatus(`Exported Multi-Page PDF (${(buf.byteLength / 1024).toFixed(1)} KB, ${state.pages.length || 1} page(s)).`);
    },
    'export-eps': async () => {
      if (!state.engine) return;
      state.setStatus('Generating Vector EPS via Cairo PostScript surface…');
      const buf = await state.engine.exportBinary('exportEps');
      downloadBlob(new Blob([buf], { type: 'application/postscript' }), 'inkweb-drawing.eps');
      state.setStatus(`Exported Vector EPS (${(buf.byteLength / 1024).toFixed(1)} KB).`);
    },
    'export-dxf': async () => {
      if (!state.engine) return;
      const dxf = await exportDocumentToDxf(state.engine, state.objects, state.docHeight);
      downloadBlob(new Blob([dxf], { type: 'application/dxf' }), 'inkweb-drawing.dxf');
      state.setStatus(`Exported AutoCAD R12 DXF (${(dxf.length / 1024).toFixed(1)} KB).`);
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
      for (const id of state.selectedIds) await state.engine.call('applyStyleString', id, state.clipboardStyle);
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
      // Authentic Inkscape behavior: Delete on an intermediate gradient stop removes just that stop!
      if (state.showDirectGradientHandles?.() && state.activeGradient && state.gradStops.length > 2 &&
          state.selectedGradStop > 0 && state.selectedGradStop < state.gradStops.length - 1) {
        state.gradStops.splice(state.selectedGradStop, 1);
        state.activeGradient.stops = state.gradStops.map((s) => ({ offset: s.offset, color: s.color }));
        state.selectedGradStop = Math.max(0, state.selectedGradStop - 1);
        await state.pushActiveGradient(true);
        state.recordHistory('Delete gradient stop');
        await state.refreshUI();
        state.render();
        state.setStatus('Deleted intermediate gradient stop.');
        return;
      }
      for (const id of state.selectedIds) await state.engine.call('deleteObject', id);
      state.selectedIds = [];
      state.rotationPivot = null;
      state.nodeEditId = null;
      state.nodeSubpaths = [];
      state.recordHistory('Delete');
      await state.refreshUI();
      state.render();
    },
    'swap-fill-stroke': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('swapFillStroke', id);
      state.recordHistory('Swap Fill & Stroke');
      await state.refreshUI();
      state.render();
      state.setStatus('Swapped Fill and Stroke paints.');
    },
    'select-all': async () => {
      const parentScope = state.activeContainer || null;
      state.selectedIds = state.objects
        .filter((o) => !o.isLayer && o.visible && !o.locked && (!parentScope || o.parentId === parentScope))
        .map((o) => o.id);
      await state.refreshUI();
      state.redrawOverlays();
    },
    'deselect': async () => {
      if (state.activeContainer) {
        await actions['exit-group']();
        return;
      }
      state.selectedIds = [];
      state.penPoints = [];
      state.connectorStartId = null;
      await state.refreshUI();
      state.redrawOverlays();
    },

    // Group Isolation Mode
    'enter-group': async () => {
      if (!state.engine || state.selectedIds.length !== 1) return;
      const obj = state.objects.find((o) => o.id === state.selectedIds[0]);
      if (!obj || !obj.isGroup || obj.isLayer) {
        state.setStatus('Select a Group (<g>) to enter Group Isolation Mode.');
        return;
      }
      await state.engine.call('setActiveContainer', obj.id);
      state.activeContainer = obj.id;
      state.selectedIds = [];
      await state.refreshUI();
      state.redrawOverlays();
      state.setStatus(`Entered group #${obj.id} — click objects inside to edit, press Esc to exit.`);
    },
    'exit-group': async () => {
      if (!state.engine || !state.activeContainer) return;
      const prev = state.activeContainer;
      await state.engine.call('setActiveContainer', '');
      state.activeContainer = '';
      state.selectedIds = [prev];
      await state.refreshUI();
      state.redrawOverlays();
      state.setStatus('Exited Group Isolation Mode.');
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

    'toggle-cmyk': async () => {
      state.cmykProofing = !state.cmykProofing;
      document.getElementById('cmd-cmyk').classList.toggle('active', state.cmykProofing);
      if (state.engine) await state.engine.call('setCmykProofing', state.cmykProofing);
      state.render();
      state.setStatus(state.cmykProofing ? 'CMYK Soft-Proofing enabled (LittleCMS2 CIELAB print gamut).' : 'CMYK Soft-Proofing disabled.');
    },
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
    },

    'add-layer': async () => {
      if (!state.engine) return;
      const n = state.objects.filter((o) => o.isLayer).length + 1;
      const id = await state.engine.call('addLayer', `Layer ${n}`);
      if (id) {
        state.openDialog('layers');
        state.recordHistory(`Add Layer ${n}`);
        await state.refreshUI();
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

    'clip-set': async () => {
      if (!state.engine || state.selectedIds.length !== 2) { state.setStatus('Select 2 objects to Set Clip.'); return; }
      if (await state.engine.call('setClip', state.selectedIds[0], state.selectedIds[1])) {
        state.selectedIds = [state.selectedIds[0]];
        state.recordHistory('Set Clip'); await state.refreshUI(); state.render();
      }
    },
    'clip-release': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('releaseClip', id);
      state.recordHistory('Release Clip'); await state.refreshUI(); state.render();
    },
    'mask-set': async () => {
      if (!state.engine || state.selectedIds.length !== 2) { state.setStatus('Select 2 objects to Set Mask.'); return; }
      if (await state.engine.call('setMask', state.selectedIds[0], state.selectedIds[1])) {
        state.selectedIds = [state.selectedIds[0]];
        state.recordHistory('Set Mask'); await state.refreshUI(); state.render();
      }
    },
    'mask-release': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('releaseMask', id);
      state.recordHistory('Release Mask'); await state.refreshUI(); state.render();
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
        state.recordHistory('Create Clone'); await state.refreshUI(); state.render();
      }
    },
    'clone-unlink': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) out.push((await state.engine.call('unlinkClone', id)) || id);
      state.selectedIds = out;
      state.recordHistory('Unlink Clone'); await state.refreshUI(); state.render();
    },
    'obj-to-pattern': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const pid = await state.engine.call('objectToPattern', state.selectedIds[0]);
      if (pid) {
        await state.engine.call('setStyleProperty', state.selectedIds[0], 'fill', `url(#${pid})`);
        state.recordHistory('Object to Pattern'); await state.refreshUI(); state.render();
        state.setStatus(`Created custom SVG <pattern id="${pid}"> from selection.`);
      }
    },

    'raise': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('raiseObject', id); state.recordHistory('Raise'); await state.refreshUI(); state.render(); },
    'lower': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('lowerObject', id); state.recordHistory('Lower'); await state.refreshUI(); state.render(); },
    'raise-top': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('raiseToTop', id); state.recordHistory('Raise to Top'); await state.refreshUI(); state.render(); },
    'lower-bottom': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('lowerToBottom', id); state.recordHistory('Lower to Bottom'); await state.refreshUI(); state.render(); },

    'rotate-cw': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('rotateObject', id, 90); state.recordHistory('Rotate 90° CW'); await state.refreshUI(); state.render(); },
    'rotate-ccw': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('rotateObject', id, -90); state.recordHistory('Rotate 90° CCW'); await state.refreshUI(); state.render(); },
    'flip-h': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('flipObject', id, true); state.recordHistory('Flip Horizontal'); await state.refreshUI(); state.render(); },
    'flip-v': async () => { if (!state.engine || !state.selectedIds.length) return; for (const id of state.selectedIds) await state.engine.call('flipObject', id, false); state.recordHistory('Flip Vertical'); await state.refreshUI(); state.render(); },

    'obj-to-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const converted = [];
      for (const id of state.selectedIds) converted.push((await state.engine.call('objectToPath', id)) || id);
      state.selectedIds = converted;
      if (state.tool === 'node') state.nodeEditId = converted[0];
      state.recordHistory('Object to Path'); await state.refreshUI(); state.render();
    },
    'stroke-to-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const converted = [];
      for (const id of state.selectedIds) converted.push((await state.engine.call('strokeToPath', id)) || id);
      state.selectedIds = converted;
      state.recordHistory('Stroke to Path'); await state.refreshUI(); state.render();
    },
    'path-inset': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) out.push((await state.engine.call('pathOffset', id, -6.0)) || id);
      state.selectedIds = out;
      state.recordHistory('Path Inset'); await state.refreshUI(); state.render();
    },
    'path-outset': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const out = [];
      for (const id of state.selectedIds) out.push((await state.engine.call('pathOffset', id, 6.0)) || id);
      state.selectedIds = out;
      state.recordHistory('Path Outset'); await state.refreshUI(); state.render();
    },
    'bool-union': () => runBool('union'),
    'bool-diff': () => runBool('difference'),
    'bool-inters': () => runBool('intersection'),
    'bool-excl': () => runBool('exclusion'),
    'bool-div': () => runBool('division'),
    'path-fracture': async () => {
      if (!state.engine || state.selectedIds.length < 2) { state.setStatus('Select 2+ overlapping shapes to Fracture.'); return; }
      const ids = JSON.parse(await state.engine.call('pathFracture', state.selectedIds.join(',')));
      if (ids.length) { state.selectedIds = ids; state.recordHistory('Path Fracture'); await state.refreshUI(); state.render(); state.setStatus(`Fractured into ${ids.length} non-overlapping regions.`); }
    },
    'path-flatten': async () => {
      if (!state.engine || state.selectedIds.length < 2) { state.setStatus('Select 2+ overlapping shapes to Flatten.'); return; }
      const ids = JSON.parse(await state.engine.call('pathFlatten', state.selectedIds.join(',')));
      if (ids.length) { state.selectedIds = ids; state.recordHistory('Path Flatten'); await state.refreshUI(); state.render(); state.setStatus(`Flattened ${ids.length} shapes in z-order.`); }
    },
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
      if (!state.engine || state.selectedIds.length !== 2) { state.setStatus('Select 1 Text and 1 Path/Shape to Put Text on Path.'); return; }
      const o0 = state.objects.find((o) => o.id === state.selectedIds[0]);
      const o1 = state.objects.find((o) => o.id === state.selectedIds[1]);
      const textObj = o0?.isText ? o0 : (o1?.isText ? o1 : null);
      const pathObj = textObj === o0 ? o1 : o0;
      if (!textObj || !pathObj) { state.setStatus('Select 1 Text object and 1 Shape/Path.'); return; }
      if (await state.engine.call('putTextOnPath', textObj.id, pathObj.id)) {
        state.recordHistory('Put Text on Path'); await state.refreshUI(); state.render();
      }
    },
    'text-flow-shape': async () => {
      if (!state.engine || state.selectedIds.length !== 2) { state.setStatus('Select 1 Text and 1 Shape to Flow Text into Shape.'); return; }
      const o0 = state.objects.find((o) => o.id === state.selectedIds[0]);
      const o1 = state.objects.find((o) => o.id === state.selectedIds[1]);
      const textObj = o0?.isText ? o0 : (o1?.isText ? o1 : null);
      const shapeObj = textObj === o0 ? o1 : o0;
      if (!textObj || !shapeObj) return;
      if (await state.engine.call('flowTextIntoShape', textObj.id, shapeObj.id)) {
        state.recordHistory('Flow Text in Shape'); await state.refreshUI(); state.render();
        state.setStatus(`Flowed #${textObj.id} inside #${shapeObj.id} via SVG2 shape-inside.`);
      }
    },
    'text-remove-path': async () => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('removeTextFromPath', id);
      state.recordHistory('Remove Text from Path'); await state.refreshUI(); state.render();
    },

    'open-fill': () => state.openDialog('fill'),
    'open-layers': () => state.openDialog('layers'),
    'open-lpe': () => state.openDialog('lpe'),
    'open-trace': () => state.openDialog('trace'),
    'open-text': () => state.openDialog('text'),
    'open-transform': () => state.openDialog('transform'),
    'open-align': () => state.openDialog('transform'),
    'open-symbols': () => state.openDialog('symbols'),
    'open-python': () => state.openDialog('python'),
    'open-collab': () => state.openDialog('collab'),
    'open-history': () => state.openDialog('history'),
    'open-doc': () => state.openDialog('doc'),
    'open-xml': () => state.openDialog('xml'),
    'open-about': () => {
      document.getElementById('about-backdrop')?.classList.remove('hidden');
    },
    'open-shortcuts': () => {
      document.getElementById('shortcuts-backdrop')?.classList.remove('hidden');
    },
    'open-cmd-palette': () => {
      document.getElementById('btn-cmd-palette')?.click();
    },
  };

  return actions;
}

export function initMenus(actions) {
  let openMenu = null;
  const ctxMenu = document.getElementById('context-menu');

  const closeAllMenus = () => {
    document.querySelectorAll('.menu-item.open').forEach((m) => m.classList.remove('open'));
    ctxMenu.classList.add('hidden');
    openMenu = null;
  };

  document.querySelectorAll('.menu-item').forEach((item) => {
    const trig = item.querySelector('.menu-trigger');
    const drop = item.querySelector('.menu-dropdown');
    const positionDrop = () => {
      if (!drop) return;
      if (window.innerWidth <= 900) {
        const r = trig.getBoundingClientRect();
        drop.style.left = `${Math.max(8, Math.min(window.innerWidth - 235, r.left))}px`;
        drop.style.top = `${r.bottom + 2}px`;
      } else {
        drop.style.left = '';
        drop.style.top = '';
      }
    };
    trig.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = item.classList.contains('open');
      closeAllMenus();
      if (!wasOpen) {
        positionDrop();
        item.classList.add('open');
        openMenu = item;
      }
    });
    item.addEventListener('mouseenter', () => {
      if (openMenu && openMenu !== item) {
        closeAllMenus();
        positionDrop();
        item.classList.add('open');
        openMenu = item;
      }
    });
  });

  // Right-Click & Touch Long-Press Context Menu on Canvas & Layers Tree
  const showContextMenuAt = (clientX, clientY) => {
    closeAllMenus();
    const x = Math.min(window.innerWidth - 210, clientX);
    const y = Math.min(window.innerHeight - 360, clientY);
    ctxMenu.style.left = `${Math.max(6, x)}px`;
    ctxMenu.style.top = `${Math.max(6, y)}px`;
    ctxMenu.classList.remove('hidden');
  };
  state.showContextMenuAt = showContextMenuAt;

  const showContextMenu = (e) => {
    e.preventDefault();
    showContextMenuAt(e.clientX, e.clientY);
  };
  document.getElementById('inkscape-canvas').addEventListener('contextmenu', showContextMenu);
  document.getElementById('obj-list').addEventListener('contextmenu', showContextMenu);

  document.getElementById('btn-mobile-ctx')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenuAt(r.right - 200, Math.max(44, r.top - 340));
  });

  document.addEventListener('click', closeAllMenus);

  // About & Shortcuts Modals wiring (Esc to close)
  const aboutBackdrop = document.getElementById('about-backdrop');
  const closeAbout = () => aboutBackdrop?.classList.add('hidden');
  document.getElementById('btn-about-close')?.addEventListener('click', closeAbout);
  document.getElementById('btn-about-ok')?.addEventListener('click', closeAbout);
  aboutBackdrop?.addEventListener('click', (e) => { if (e.target === aboutBackdrop) closeAbout(); });

  const shortcutsBackdrop = document.getElementById('shortcuts-backdrop');
  const closeShortcuts = () => shortcutsBackdrop?.classList.add('hidden');
  document.getElementById('btn-shortcuts-close')?.addEventListener('click', closeShortcuts);
  document.getElementById('btn-shortcuts-ok')?.addEventListener('click', closeShortcuts);
  shortcutsBackdrop?.addEventListener('click', (e) => { if (e.target === shortcutsBackdrop) closeShortcuts(); });

  document.getElementById('btn-brand-about')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllMenus();
    actions['open-about']();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (aboutBackdrop && !aboutBackdrop.classList.contains('hidden')) closeAbout();
      if (shortcutsBackdrop && !shortcutsBackdrop.classList.contains('hidden')) closeShortcuts();
    }
  });

  // Native OS Clipboard Paste (supports screenshots/images, external SVGs, cross-tab SVG, and plain text!)
  window.addEventListener('paste', async (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (typeof state.handleSystemPaste === 'function') {
      e.preventDefault();
      await state.handleSystemPaste(e.clipboardData);
    }
  });

  document.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllMenus();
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

  // File Inputs (SVG, Raster Image, PDF/AI, AutoCAD DXF, Custom Fonts)
  document.getElementById('file-svg-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    if (await state.engine.call('loadSvg', await file.text())) {
      state.selectedIds = []; state.nodeEditId = null;
      state.recordHistory(`Open ${file.name}`); await state.refreshUI(); state.fitPage();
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
        const sc = Math.min(1, 360 / Math.max(img.width, img.height));
        const w = Math.round(img.width * sc), h = Math.round(img.height * sc);
        const id = await state.engine.call('addImage', dataUri, (state.docWidth - w) / 2, (state.docHeight - h) / 2, w, h);
        if (id) {
          state.selectedIds = [id]; state.recordHistory(`Import ${file.name}`);
          await state.refreshUI(); state.render();
          if (typeof state.loadTraceImageFromDataUrl === 'function') state.loadTraceImageFromDataUrl(dataUri);
        }
      };
      img.src = dataUri;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  document.getElementById('file-pdf-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    try {
      state.setStatus(`Importing vector paths & text from ${file.name} via PDF.js…`);
      const svg = await importPdfOrAiToSvg(await file.arrayBuffer());
      if (await state.engine.call('loadSvg', svg)) {
        state.selectedIds = [];
        state.recordHistory(`Import ${file.name}`);
        await state.refreshUI(); state.fitPage();
        state.setStatus(`Imported editable vectors from ${file.name}.`);
      }
    } catch (err) {
      state.setStatus(`PDF/AI import failed: ${err.message}`);
    }
    e.target.value = '';
  });

  document.getElementById('file-dxf-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.engine) return;
    const svg = parseDxfToSvg(await file.text());
    if (await state.engine.call('loadSvg', svg)) {
      state.selectedIds = [];
      state.recordHistory(`Import DXF ${file.name}`);
      await state.refreshUI(); state.fitPage();
      state.setStatus(`Imported AutoCAD DXF entities from ${file.name}.`);
    }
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
      await state.refreshUI(); state.render();
      state.setStatus(`Loaded font ${file.name} into Fontconfig VFS.`);
    }
    e.target.value = '';
  });

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => state.setTool(btn.dataset.tool));
  });

  // Global Keyboard Shortcuts + Arrow Key Nudging
  window.addEventListener('keydown', async (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    // Arrow key nudging (1px / Shift = 10px)
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && state.selectedIds.length && state.engine) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
      const dy = e.key === 'ArrowUp' ? -step : (e.key === 'ArrowDown' ? step : 0);
      for (const id of state.selectedIds) await state.engine.call('translateObject', id, dx, dy);
      state.recordHistory('Nudge');
      await state.refreshUI();
      state.render();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); actions.undo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); actions.redo(); return; }
      if (k === 'c' && !e.shiftKey && !e.altKey) { e.preventDefault(); actions.copy(); return; }
      if (k === 'x') { e.preventDefault(); actions.cut(); return; }
      if (k === 'v' && e.shiftKey) { e.preventDefault(); actions['paste-style'](); return; }
      if (k === 'v' && e.altKey) { e.preventDefault(); actions['paste-in-place'](); return; }
      if (k === 'v') { return; } // Let native `paste` event fire so OS images, external SVGs & text paste cleanly!
      if (k === 'd') { e.preventDefault(); actions.duplicate(); return; }
      if (k === 'g' && !e.shiftKey) { e.preventDefault(); actions.group(); return; }
      if (k === 'g' && e.shiftKey) { e.preventDefault(); actions.ungroup(); return; }
      if (k === 'a' && !e.shiftKey) { e.preventDefault(); actions['select-all'](); return; }
      if ((k === 'a' || k === 'm') && e.shiftKey) { e.preventDefault(); actions['open-transform'](); return; }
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
    else if (k === 'b' && e.shiftKey) { e.preventDefault(); state.setTool('shapebuilder'); }
    else if (k === 'r' || e.key === 'F4') { e.preventDefault(); state.setTool('rect'); }
    else if (k === 'e' || e.key === 'F5') { e.preventDefault(); state.setTool('ellipse'); }
    else if (e.key === '*') { e.preventDefault(); state.setTool('star'); }
    else if (k === 'i') { e.preventDefault(); state.setTool('spiral'); }
    else if (k === 'b' || e.key === 'F6') { e.preventDefault(); state.setTool('pen'); }
    else if (k === 'p') { e.preventDefault(); state.setTool('pencil'); }
    else if (k === 'c') { e.preventDefault(); state.setTool('calligraphy'); }
    else if (k === 't' || e.key === 'F8') { e.preventDefault(); state.setTool('text'); }
    else if (k === 'g') { e.preventDefault(); state.setTool('gradient'); }
    else if (k === 'u') { e.preventDefault(); state.setTool('bucket'); }
    else if (k === 'd') { e.preventDefault(); state.setTool('dropper'); }
    else if (k === 'x') { e.preventDefault(); state.setTool('eraser'); }
    else if (k === 'a') { e.preventDefault(); state.setTool('spray'); }
    else if (k === 'o') { e.preventDefault(); state.setTool('connector'); }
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
    else if (e.key === '?') { e.preventDefault(); openCommandPalette(); }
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

  // Authentic Inkscape Command Palette (? Quick Search across all Tools, Actions & Dialogs)
  const PALETTE_COMMANDS = [
    // Tools
    { label: 'Select & Transform Tool', cat: 'Tool', kbd: 'S', run: () => state.setTool('select') },
    { label: 'Node Tool (Edit Paths & Curves)', cat: 'Tool', kbd: 'N', run: () => state.setTool('node') },
    { label: 'Shape Builder Tool', cat: 'Tool', kbd: 'Shift+B', run: () => state.setTool('shapebuilder') },
    { label: 'Rectangle Tool', cat: 'Tool', kbd: 'R', run: () => state.setTool('rect') },
    { label: 'Ellipse / Circle Tool', cat: 'Tool', kbd: 'E', run: () => state.setTool('ellipse') },
    { label: 'Star / Polygon Tool', cat: 'Tool', kbd: '*', run: () => state.setTool('star') },
    { label: 'Spiral Tool', cat: 'Tool', kbd: 'I', run: () => state.setTool('spiral') },
    { label: 'Bezier Pen Tool', cat: 'Tool', kbd: 'B', run: () => state.setTool('pen') },
    { label: 'Freehand Pencil Tool', cat: 'Tool', kbd: 'P', run: () => state.setTool('pencil') },
    { label: 'Calligraphy Brush Tool', cat: 'Tool', kbd: 'C', run: () => state.setTool('calligraphy') },
    { label: 'Text & Flowed Text Tool', cat: 'Tool', kbd: 'T', run: () => state.setTool('text') },
    { label: 'Gradient Tool (Direct Canvas Stops)', cat: 'Tool', kbd: 'G', run: () => state.setTool('gradient') },
    { label: 'Paint Bucket (Flood Fill -> Potrace)', cat: 'Tool', kbd: 'U', run: () => state.setTool('bucket') },
    { label: 'Eyedropper Color Picker', cat: 'Tool', kbd: 'D', run: () => state.setTool('dropper') },
    { label: 'Eraser Tool (Boolean Cut)', cat: 'Tool', kbd: 'X', run: () => state.setTool('eraser') },
    { label: 'Spray Objects Tool', cat: 'Tool', kbd: 'A', run: () => state.setTool('spray') },
    { label: 'Diagram Connector Tool', cat: 'Tool', kbd: 'O', run: () => state.setTool('connector') },
    { label: 'Measure Caliper Tool', cat: 'Tool', kbd: 'M', run: () => state.setTool('measure') },
    { label: 'Multi-Page Tool', cat: 'Tool', kbd: '', run: () => state.setTool('page') },
    { label: 'Zoom Tool', cat: 'Tool', kbd: 'Z', run: () => state.setTool('zoom') },
    // Path Operations
    { label: 'Path: Union', cat: 'Path', kbd: 'Ctrl++', run: () => actions['bool-union']() },
    { label: 'Path: Difference', cat: 'Path', kbd: 'Ctrl+-', run: () => actions['bool-diff']() },
    { label: 'Path: Intersection', cat: 'Path', kbd: 'Ctrl+*', run: () => actions['bool-inters']() },
    { label: 'Path: Exclusion', cat: 'Path', kbd: 'Ctrl+^', run: () => actions['bool-excl']() },
    { label: 'Path: Division', cat: 'Path', kbd: '', run: () => actions['bool-div']() },
    { label: 'Path: Fracture (Planar Regions)', cat: 'Path', kbd: '', run: () => actions['path-fracture']() },
    { label: 'Path: Flatten Z-Order', cat: 'Path', kbd: '', run: () => actions['path-flatten']() },
    { label: 'Path: Object to Path', cat: 'Path', kbd: 'Ctrl+Shift+C', run: () => actions['obj-to-path']() },
    { label: 'Path: Stroke to Path', cat: 'Path', kbd: 'Ctrl+Alt+C', run: () => actions['stroke-to-path']() },
    { label: 'Path: Inset (-6px)', cat: 'Path', kbd: 'Ctrl+(', run: () => actions['path-inset']() },
    { label: 'Path: Outset (+6px)', cat: 'Path', kbd: 'Ctrl+)', run: () => actions['path-outset']() },
    { label: 'Path: Simplify', cat: 'Path', kbd: 'Ctrl+L', run: () => actions['path-simplify']() },
    { label: 'Path: Combine', cat: 'Path', kbd: 'Ctrl+K', run: () => actions['path-combine']() },
    { label: 'Path: Break Apart', cat: 'Path', kbd: 'Ctrl+Shift+K', run: () => actions['path-break']() },
    { label: 'Path: Reverse Direction', cat: 'Path', kbd: '', run: () => actions['path-reverse']() },
    // Object & Paint
    { label: 'Object: Swap Fill & Stroke', cat: 'Object', kbd: '', run: () => actions['swap-fill-stroke']() },
    { label: 'Object: Group', cat: 'Object', kbd: 'Ctrl+G', run: () => actions.group() },
    { label: 'Object: Ungroup', cat: 'Object', kbd: 'Ctrl+Shift+G', run: () => actions.ungroup() },
    { label: 'Object: Enter Group (Isolate)', cat: 'Object', kbd: '', run: () => actions['enter-group']() },
    { label: 'Object: Duplicate', cat: 'Object', kbd: 'Ctrl+D', run: () => actions.duplicate() },
    { label: 'Object: Create Clone (<use>)', cat: 'Object', kbd: 'Alt+D', run: () => actions['clone-create']() },
    { label: 'Object: Unlink Clone', cat: 'Object', kbd: 'Shift+Alt+D', run: () => actions['clone-unlink']() },
    { label: 'Object: Set Clip', cat: 'Object', kbd: '', run: () => actions['clip-set']() },
    { label: 'Object: Set Mask', cat: 'Object', kbd: '', run: () => actions['mask-set']() },
    { label: 'Object: Object to Pattern', cat: 'Object', kbd: '', run: () => actions['obj-to-pattern']() },
    { label: 'Object: Rotate 90° CW', cat: 'Object', kbd: ']', run: () => actions['rotate-cw']() },
    { label: 'Object: Rotate 90° CCW', cat: 'Object', kbd: '[', run: () => actions['rotate-ccw']() },
    { label: 'Object: Flip Horizontal', cat: 'Object', kbd: 'H', run: () => actions['flip-h']() },
    { label: 'Object: Flip Vertical', cat: 'Object', kbd: 'V', run: () => actions['flip-v']() },
    { label: 'Text: Put Text on Path', cat: 'Text', kbd: '', run: () => actions['text-on-path']() },
    { label: 'Text: Flow Text into Shape', cat: 'Text', kbd: '', run: () => actions['text-flow-shape']() },
    // View & Display
    { label: 'View: Zoom to Fit Page', cat: 'View', kbd: '5', run: () => actions['zoom-fit']() },
    { label: 'View: Zoom 100% (1:1)', cat: 'View', kbd: '1', run: () => actions['zoom-100']() },
    { label: 'View: Toggle Page Grid', cat: 'View', kbd: '#', run: () => actions['toggle-grid']() },
    { label: 'View: Toggle Smart Snapping', cat: 'View', kbd: '%', run: () => actions['toggle-snap']() },
    { label: 'View: Toggle CMYK Soft-Proofing (lcms2)', cat: 'View', kbd: '', run: () => actions['toggle-cmyk']() },
    { label: 'View: Outline Display Mode', cat: 'View', kbd: '', run: () => actions['render-1']() },
    { label: 'View: Normal Display Mode', cat: 'View', kbd: '', run: () => actions['render-0']() },
    // Dialogs & File
    { label: 'Dialog: Fill & Stroke (Gradient + HSV Wheel)', cat: 'Dialog', kbd: 'Ctrl+Shift+F', run: () => actions['open-fill']() },
    { label: 'Dialog: Layers & Objects', cat: 'Dialog', kbd: 'Ctrl+Shift+L', run: () => actions['open-layers']() },
    { label: 'Dialog: Live Path Effects (Path FX)', cat: 'Dialog', kbd: '', run: () => actions['open-lpe']() },
    { label: 'Dialog: Trace Bitmap (Potrace)', cat: 'Dialog', kbd: '', run: () => actions['open-trace']() },
    { label: 'Dialog: Text & Fonts', cat: 'Dialog', kbd: '', run: () => actions['open-text']() },
    { label: 'Dialog: Transform, Align & Tiled Clones', cat: 'Dialog', kbd: 'Ctrl+Shift+M', run: () => actions['open-transform']() },
    { label: 'Dialog: Symbols Library', cat: 'Dialog', kbd: '', run: () => actions['open-symbols']() },
    { label: 'Dialog: Python Extensions (Pyodide)', cat: 'Dialog', kbd: '', run: () => actions['open-python']() },
    { label: 'Dialog: Live Multiplayer Collab', cat: 'Dialog', kbd: '', run: () => actions['open-collab']() },
    { label: 'Dialog: Undo History & Autosave', cat: 'Dialog', kbd: '', run: () => actions['open-history']() },
    { label: 'Dialog: Pages & Export (SVG/PDF/EPS/DXF/PNG)', cat: 'Dialog', kbd: '', run: () => actions['open-doc']() },
    { label: 'Dialog: XML Editor', cat: 'Dialog', kbd: '', run: () => actions['open-xml']() },
    { label: 'File: Export Multi-Page Vector PDF', cat: 'File', kbd: '', run: () => actions['export-pdf']() },
    { label: 'File: Export Vector EPS (PostScript)', cat: 'File', kbd: '', run: () => actions['export-eps']() },
    { label: 'File: Export AutoCAD DXF', cat: 'File', kbd: '', run: () => actions['export-dxf']() },
    { label: 'Help: Keyboard Shortcuts & Touch Gestures', cat: 'Help', kbd: '', run: () => actions['open-shortcuts']() },
    { label: 'Help: About Inkweb (Repo & Original Inkscape)', cat: 'Help', kbd: '', run: () => actions['open-about']() },
  ];

  const backdrop = document.getElementById('cmd-palette-backdrop');
  const cpInput = document.getElementById('cmd-palette-input');
  const cpList = document.getElementById('cmd-palette-list');
  const cpBtn = document.getElementById('btn-cmd-palette');
  let cpFiltered = [];
  let cpActive = 0;

  function closeCommandPalette() {
    backdrop?.classList.add('hidden');
  }

  function renderCommandPaletteList() {
    if (!cpList || !cpInput) return;
    const q = cpInput.value.trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    cpFiltered = PALETTE_COMMANDS.filter((c) => {
      if (!terms.length) return true;
      const hay = `${c.label} ${c.cat} ${c.kbd}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    cpActive = Math.max(0, Math.min(cpFiltered.length - 1, cpActive));
    cpList.innerHTML = '';
    if (!cpFiltered.length) {
      cpList.innerHTML = '<div class="cmd-palette-item"><span style="color:#94a3b8;">No matching Inkscape commands.</span></div>';
      return;
    }
    cpFiltered.slice(0, 14).forEach((cmd, idx) => {
      const row = document.createElement('button');
      row.className = 'cmd-palette-item' + (idx === cpActive ? ' active' : '');
      row.innerHTML = `<span>${cmd.label}</span><span class="cmd-cat">${cmd.cat}${cmd.kbd ? ` · <kbd>${cmd.kbd}</kbd>` : ''}</span>`;
      row.addEventListener('click', () => {
        closeCommandPalette();
        cmd.run();
      });
      cpList.appendChild(row);
    });
  }

  function openCommandPalette() {
    if (!backdrop || !cpInput) return;
    closeAllMenus();
    backdrop.classList.remove('hidden');
    cpInput.value = '';
    cpActive = 0;
    renderCommandPaletteList();
    cpInput.focus();
  }

  cpBtn?.addEventListener('click', (e) => { e.stopPropagation(); openCommandPalette(); });
  backdrop?.addEventListener('click', (e) => { if (e.target === backdrop) closeCommandPalette(); });
  cpInput?.addEventListener('input', () => { cpActive = 0; renderCommandPaletteList(); });
  cpInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeCommandPalette(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); cpActive = Math.min(Math.min(13, cpFiltered.length - 1), cpActive + 1); renderCommandPaletteList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cpActive = Math.max(0, cpActive - 1); renderCommandPaletteList(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const target = cpFiltered[cpActive];
      if (target) { closeCommandPalette(); target.run(); }
    }
  });
}
