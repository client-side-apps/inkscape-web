// Dockable Inkscape Dialogs, Contextual Tool Controls (21 Tools), Palette & Status Bar (Pure JS / Async Worker)
import { state, PALETTES, GOOGLE_FONT_PRESETS, hexToHsl, hslToHex, subpathsToSvgD, downloadBlob, pxToUnit, unitToPx } from './state.js';
import { saveAutosave } from './persistence.js';
import { SYMBOLS_LIBRARY, initColorWheel, traceBitmapMultiColor, exportRasterFromPngBuffer } from './pro-tools.js';
import { PYTHON_EXTENSIONS, runPythonExtension } from './pyodide-ext.js';

let hsvWheelApi = null;

const LPE_SCHEMAS = {
  fillet_chamfer: {
    name: 'Corners (Fillet / Chamfer)',
    fields: [
      { key: 'radius', label: 'Radius', type: 'range', min: 0, max: 60, step: 1, def: 16 },
      { key: 'chamfer', label: 'Chamfer (straight cut)', type: 'bool', def: 0 },
    ],
  },
  mirror_symmetry: {
    name: 'Mirror Symmetry',
    fields: [
      { key: 'mode', label: 'Axis', type: 'select', options: ['vertical', 'horizontal'], def: 'vertical' },
      { key: 'gap', label: 'Gap', type: 'range', min: -40, max: 100, step: 1, def: 0 },
      { key: 'fuse', label: 'Fuse overlapping', type: 'bool', def: 0 },
    ],
  },
  offset: {
    name: 'Live Offset (Livarot)',
    fields: [
      { key: 'offset', label: 'Offset', type: 'range', min: -40, max: 60, step: 1, def: 10 },
    ],
  },
  pattern_along_path: {
    name: 'Pattern Along Path',
    fields: [
      { key: 'motif', label: 'Motif', type: 'select', options: ['diamond', 'triangle', 'bar'], def: 'diamond' },
      { key: 'copies', label: 'Copies', type: 'range', min: 4, max: 48, step: 1, def: 16 },
      { key: 'width', label: 'Size', type: 'range', min: 4, max: 40, step: 1, def: 14 },
    ],
  },
  envelope: {
    name: 'Envelope / Perspective Warp',
    fields: [
      { key: 'top_bend', label: 'Top', type: 'range', min: -80, max: 80, step: 2, def: -28 },
      { key: 'bottom_bend', label: 'Bot', type: 'range', min: -80, max: 80, step: 2, def: 28 },
      { key: 'taper', label: 'Taper', type: 'range', min: -60, max: 60, step: 2, def: 25 },
    ],
  },
  roughen: {
    name: 'Roughen / Sketch',
    fields: [
      { key: 'amplitude', label: 'Amp', type: 'range', min: 0, max: 25, step: 0.5, def: 5 },
      { key: 'segments', label: 'Detail', type: 'range', min: 2, max: 18, step: 1, def: 6 },
    ],
  },
  bend: {
    name: 'Bend / Wave',
    fields: [
      { key: 'amount', label: 'Bend', type: 'range', min: -100, max: 100, step: 2, def: 24 },
      { key: 'frequency', label: 'Waves', type: 'range', min: 0.5, max: 5, step: 0.5, def: 1 },
    ],
  },
  copy_rotate: {
    name: 'Copy Rotate (Kaleidoscope)',
    fields: [
      { key: 'copies', label: 'Copies', type: 'range', min: 2, max: 16, step: 1, def: 6 },
      { key: 'radius_offset', label: 'Orbit', type: 'range', min: -120, max: 120, step: 4, def: 0 },
    ],
  },
  simplify: {
    name: 'Live Simplify',
    fields: [
      { key: 'threshold', label: 'Thresh', type: 'range', min: 0.2, max: 12, step: 0.2, def: 1.5 },
    ],
  },
};

export function initDialogs(actions) {
  // 1. Dock Tabs & Mobile Slide-Over / Bottom-Sheet Inspector Drawer
  const dockEl = document.getElementById('dock');
  const mobileDockBtn = document.getElementById('btn-mobile-dock');
  const mobileDockBackdrop = document.getElementById('mobile-dock-backdrop');
  const mobileDockClose = document.getElementById('btn-dock-close');
  const mobileDockHdr = dockEl?.querySelector('.dock-mobile-hdr');

  function setMobileDockOpen(open) {
    if (!dockEl) return;
    dockEl.classList.toggle('mobile-open', open);
    mobileDockBackdrop?.classList.toggle('hidden', !open);
    mobileDockBtn?.classList.toggle('active', open);
  }
  state.setMobileDockOpen = setMobileDockOpen;

  mobileDockBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setMobileDockOpen(!dockEl.classList.contains('mobile-open'));
  });
  mobileDockClose?.addEventListener('click', () => setMobileDockOpen(false));
  mobileDockBackdrop?.addEventListener('click', () => setMobileDockOpen(false));

  // Swipe-down on bottom-sheet header to close drawer on phones
  if (mobileDockHdr) {
    let sheetStartY = 0;
    mobileDockHdr.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      sheetStartY = e.clientY;
    });
    mobileDockHdr.addEventListener('pointerup', (e) => {
      if (sheetStartY && e.clientY - sheetStartY > 45) setMobileDockOpen(false);
      sheetStartY = 0;
    });
  }

  document.querySelectorAll('.dock-tab').forEach((btn) => {
    btn.addEventListener('click', () => openDialog(btn.dataset.dialog));
  });
  state.openDialog = openDialog;

  // 2. Draggable Dock Splitter
  const splitter = document.getElementById('dock-splitter');
  const dock = document.getElementById('dock');
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = dock.getBoundingClientRect().width;
    const onMove = (ev) => {
      dock.style.width = `${Math.max(240, Math.min(540, startW + (startX - ev.clientX)))}px`;
      state.render();
    };
    const onUp = () => {
      splitter.removeEventListener('pointermove', onMove);
      splitter.removeEventListener('pointerup', onUp);
    };
    splitter.addEventListener('pointermove', onMove);
    splitter.addEventListener('pointerup', onUp);
  });

  // 3. Fill & Stroke Subtabs
  document.querySelectorAll('#fs-subtabs .subtab').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.fsTab = btn.dataset.fs;
      document.querySelectorAll('#fs-subtabs .subtab').forEach((b) => b.classList.toggle('active', b === btn));
      const isStyle = state.fsTab === 'style';
      document.getElementById('fs-paint-section').classList.toggle('hidden', isStyle);
      document.getElementById('fs-style-section').classList.toggle('hidden', !isStyle);
      await state.refreshUI();
    });
  });

  // Paint Modes (None / Flat / Linear / Radial / Pattern)
  function updatePaintModeVisibility(mode) {
    document.querySelectorAll('.pm-btn').forEach((b) => b.classList.toggle('active', b.dataset.pm === mode));
    // Authentic Inkscape UX: HSV Color Wheel + HSL sliders stay visible for Flat AND Linear/Radial gradients (to recolor active stop live!)
    document.getElementById('fs-flat-controls').classList.toggle('hidden', mode !== 'flat' && mode !== 'linear' && mode !== 'radial');
    document.getElementById('fs-grad-controls').classList.toggle('hidden', mode !== 'linear' && mode !== 'radial');
    document.getElementById('fs-pat-controls').classList.toggle('hidden', mode !== 'pattern');
    document.getElementById('fs-grad-angle-row').classList.toggle('hidden', mode !== 'linear');
  }

  function isEditingGradient() {
    if (state.fsTab === 'style') return false;
    return (state.paintMode === 'linear' || state.paintMode === 'radial' || state.tool === 'gradient') &&
      state.gradStops.length >= 2;
  }

  document.querySelectorAll('.pm-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.pm;
      state.paintMode = mode;
      updatePaintModeVisibility(mode);

      const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
      if (mode === 'none') {
        await applyStyleToSelection(prop, 'none', true);
      } else if (mode === 'flat') {
        await applyStyleToSelection(prop, document.getElementById('fs-color-hex').value || '#3584e4', true);
      } else if (mode === 'pattern') {
        await applyPatternToSelection();
      } else {
        await applyMultiStopGradient(true);
      }
    });
  });

  async function applyPatternToSelection() {
    if (!state.engine || !state.selectedIds.length) return;
    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    const type = document.getElementById('fs-pat-type').value;
    const fg = document.getElementById('fs-pat-fg').value;
    const bg = document.getElementById('fs-pat-bg').value;
    const sc = Number(document.getElementById('fs-pat-scale').value) || 18;
    for (const id of state.selectedIds) {
      await state.engine.call('setPatternFill', id, prop, type, fg, bg, sc);
    }
    state.recordHistory(`Apply ${type} pattern`);
    await state.refreshUI();
    state.render();
  }
  document.getElementById('btn-apply-pat').addEventListener('click', applyPatternToSelection);

  // Interactive HSV Color Wheel + Flat / Active-Gradient-Stop color controls
  const nativeCol = document.getElementById('fs-color-native');
  const hexInput = document.getElementById('fs-color-hex');
  const slH = document.getElementById('fs-h');
  const slS = document.getElementById('fs-s');
  const slL = document.getElementById('fs-l');

  function setWheelDisplayOnly(hex, fromWheel = false) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    nativeCol.value = hex;
    hexInput.value = hex;
    const { h, s, l } = hexToHsl(hex);
    slH.value = h; slS.value = s; slL.value = l;
    document.getElementById('fs-h-val').textContent = `${h}°`;
    document.getElementById('fs-s-val').textContent = `${s}%`;
    document.getElementById('fs-l-val').textContent = `${l}%`;
    if (!fromWheel && hsvWheelApi) hsvWheelApi.setHex(hex);
  }

  function syncActiveGradStopToWheel() {
    if (!state.gradStops.length) return;
    state.selectedGradStop = Math.max(0, Math.min(state.gradStops.length - 1, state.selectedGradStop));
    const st = state.gradStops[state.selectedGradStop];
    const offEl = document.getElementById('grad-stop-offset');
    if (offEl) offEl.value = String(Math.round(st.offset * 100));
    const hintEl = document.getElementById('grad-stop-hint');
    if (hintEl) {
      hintEl.textContent = `Editing Stop ${state.selectedGradStop + 1}/${state.gradStops.length} (${Math.round(st.offset * 100)}%) — drag wheel or click palette swatch to recolor live.`;
    }
    const delBtn = document.getElementById('btn-grad-del-stop');
    if (delBtn) delBtn.disabled = state.gradStops.length <= 2;
    if (st.color && /^#[0-9a-f]{6}$/i.test(st.color)) {
      setWheelDisplayOnly(st.color);
    }
    renderGradStopsUI();
  }
  state.syncActiveGradStopToWheel = syncActiveGradStopToWheel;

  async function pushGradLiveOrCommit(commit, historyLabel = 'Edit gradient') {
    if (!state.engine || !state.selectedIds.length) return;
    if (state.activeGradient) {
      state.activeGradient.stops = state.gradStops.map((s) => ({ offset: s.offset, color: s.color }));
      await state.pushActiveGradient(commit);
      if (commit) {
        state.recordHistory(historyLabel);
        await state.refreshUI();
      }
      state.render(null, commit ? 1.0 : 0.5);
    } else {
      await applyMultiStopGradient(commit);
    }
  }

  function setFlatColor(hex, commit, fromWheel = false) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    setWheelDisplayOnly(hex, fromWheel);

    // Direct Live Gradient Stop Recoloring (just like desktop Inkscape!)
    if (isEditingGradient() && state.selectedIds.length) {
      const idx = Math.max(0, Math.min(state.gradStops.length - 1, state.selectedGradStop));
      state.gradStops[idx].color = hex;
      if (state.activeGradient && state.activeGradient.stops[idx]) {
        state.activeGradient.stops[idx].color = hex;
      }
      renderGradStopsUI();
      pushGradLiveOrCommit(commit, 'Recolor gradient stop');
      return;
    }

    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    if (prop === 'fill') state.defaultFill = hex;
    else state.defaultStroke = hex;
    applyStyleToSelection(prop, hex, commit);
  }

  hsvWheelApi = initColorWheel(document.getElementById('hsv-wheel'), (hex, commit) => setFlatColor(hex, commit, true));

  nativeCol.addEventListener('input', (e) => setFlatColor(e.target.value, false));
  nativeCol.addEventListener('change', (e) => setFlatColor(e.target.value, true));
  hexInput.addEventListener('change', (e) => {
    let v = e.target.value.trim();
    if (/^[0-9a-f]{6}$/i.test(v)) v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) setFlatColor(v, true);
  });

  for (const sl of [slH, slS, slL]) {
    sl.addEventListener('input', () => {
      setFlatColor(hslToHex(Number(slH.value), Number(slS.value), Number(slL.value)), false);
    });
    sl.addEventListener('change', async () => {
      if (state.engine && state.selectedIds.length) {
        if (isEditingGradient()) {
          await pushGradLiveOrCommit(true, 'Recolor gradient stop');
        } else {
          await state.engine.call('commitUndo', 'Change color');
          state.recordHistory('Change color');
        }
      }
    });
  }

  // Direct Interactive Gradient Ramp & Live Controls (No Apply Button!)
  const gradBar = document.getElementById('grad-preview-bar');
  const gradAngle = document.getElementById('fs-grad-angle');
  const gradStopOffset = document.getElementById('grad-stop-offset');

  gradBar.addEventListener('dblclick', async (e) => {
    const rect = gradBar.getBoundingClientRect();
    const t = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const newStop = { offset: Number(t.toFixed(3)), color: hexInput.value || state.defaultFill };
    state.gradStops.push(newStop);
    state.gradStops.sort((a, b) => a.offset - b.offset);
    state.selectedGradStop = state.gradStops.indexOf(newStop);
    syncActiveGradStopToWheel();
    await pushGradLiveOrCommit(true, 'Add gradient stop');
  });

  gradStopOffset.addEventListener('input', () => {
    const st = state.gradStops[state.selectedGradStop];
    if (!st) return;
    st.offset = Math.max(0, Math.min(1, (Number(gradStopOffset.value) || 0) / 100));
    renderGradStopsUI();
    pushGradLiveOrCommit(false);
  });
  gradStopOffset.addEventListener('change', async () => {
    const st = state.gradStops[state.selectedGradStop];
    if (!st) return;
    state.gradStops.sort((a, b) => a.offset - b.offset);
    state.selectedGradStop = state.gradStops.indexOf(st);
    syncActiveGradStopToWheel();
    await pushGradLiveOrCommit(true, 'Move gradient stop');
  });

  async function applyGradAngle(commit) {
    document.getElementById('fs-grad-angle-val').textContent = `${gradAngle.value}°`;
    if (!state.engine || !state.selectedIds.length) return;
    const rad = (Number(gradAngle.value) * Math.PI) / 180;
    const id = state.selectedIds[0];
    let b = state.bboxes[id];
    if (!b) {
      const bj = await state.engine.call('getObjectBBox', id);
      if (bj && bj !== 'null') { b = JSON.parse(bj); state.bboxes[id] = b; }
    }
    b = b || { x: 0, y: 0, width: 100, height: 100 };
    const mx = b.x + b.width / 2, my = b.y + b.height / 2;
    const dx = Math.cos(rad) * b.width * 0.5;
    const dy = Math.sin(rad) * b.height * 0.5;
    if (state.activeGradient && state.activeGradient.type === 'linear') {
      state.activeGradient.x1 = mx - dx;
      state.activeGradient.y1 = my - dy;
      state.activeGradient.x2 = mx + dx;
      state.activeGradient.y2 = my + dy;
      await pushGradLiveOrCommit(commit, 'Rotate gradient angle');
    } else {
      await applyMultiStopGradient(commit);
    }
  }
  gradAngle.addEventListener('input', () => applyGradAngle(false));
  gradAngle.addEventListener('change', () => applyGradAngle(true));

  document.getElementById('btn-grad-add-stop').addEventListener('click', async () => {
    const i = Math.max(0, Math.min(state.gradStops.length - 1, state.selectedGradStop));
    const cur = state.gradStops[i];
    const next = state.gradStops[i + 1] || state.gradStops[i - 1];
    const off = next ? Number(((cur.offset + next.offset) / 2).toFixed(3)) : 0.5;
    const added = { offset: off, color: state.defaultFill };
    state.gradStops.push(added);
    state.gradStops.sort((a, b) => a.offset - b.offset);
    state.selectedGradStop = state.gradStops.indexOf(added);
    syncActiveGradStopToWheel();
    await pushGradLiveOrCommit(true, 'Add gradient stop');
  });

  document.getElementById('btn-grad-del-stop').addEventListener('click', async () => {
    if (state.gradStops.length <= 2) return;
    state.gradStops.splice(state.selectedGradStop, 1);
    state.selectedGradStop = Math.max(0, Math.min(state.gradStops.length - 1, state.selectedGradStop));
    syncActiveGradStopToWheel();
    await pushGradLiveOrCommit(true, 'Delete gradient stop');
  });

  document.getElementById('btn-grad-reverse').addEventListener('click', async () => {
    state.gradStops = state.gradStops
      .map((s) => ({ offset: Number((1 - s.offset).toFixed(3)), color: s.color }))
      .sort((a, b) => a.offset - b.offset);
    state.selectedGradStop = state.gradStops.length - 1 - state.selectedGradStop;
    syncActiveGradStopToWheel();
    await pushGradLiveOrCommit(true, 'Reverse gradient');
  });

  document.getElementById('btn-grad-edit-canvas').addEventListener('click', () => state.setTool('gradient'));

  async function applyMultiStopGradient(commit) {
    if (!state.engine || !state.selectedIds.length) return;
    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    const stopsJson = JSON.stringify(state.gradStops);
    const rad = (Number(gradAngle.value) * Math.PI) / 180;
    for (const id of state.selectedIds) {
      let b = state.bboxes[id];
      if (!b) {
        const bj = await state.engine.call('getObjectBBox', id);
        if (bj && bj !== 'null') { b = JSON.parse(bj); state.bboxes[id] = b; }
      }
      b = b || { x: 0, y: 0, width: 100, height: 100 };
      const mx = b.x + b.width / 2, my = b.y + b.height / 2;
      if (state.paintMode === 'radial') {
        const r = Math.max(b.width, b.height) * 0.55;
        await state.engine.call('setRadialGradientStops', id, prop, mx, my, r, stopsJson, commit);
      } else {
        const dx = Math.cos(rad) * b.width * 0.5;
        const dy = Math.sin(rad) * b.height * 0.5;
        await state.engine.call('setLinearGradientStops', id, prop, mx - dx, my - dy, mx + dx, my + dy, stopsJson, commit);
      }
    }
    if (commit) {
      state.recordHistory('Apply gradient');
      await state.refreshUI();
    }
    state.render();
  }

  // Stroke Style & Markers
  document.getElementById('fs-stroke-w').addEventListener('change', (e) => {
    state.defaultStrokeW = Number(e.target.value) || 0;
    applyStyleToSelection('stroke-width', String(state.defaultStrokeW), true);
  });
  document.getElementById('fs-stroke-dash').addEventListener('change', (e) => {
    applyStyleToSelection('stroke-dasharray', e.target.value || 'none', true);
  });
  document.querySelectorAll('#fs-cap-group button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#fs-cap-group button').forEach((b) => b.classList.toggle('active', b === btn));
      applyStyleToSelection('stroke-linecap', btn.dataset.cap, true);
    });
  });
  document.querySelectorAll('#fs-join-group button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#fs-join-group button').forEach((b) => b.classList.toggle('active', b === btn));
      applyStyleToSelection('stroke-linejoin', btn.dataset.join, true);
    });
  });
  for (const pos of ['start', 'mid', 'end']) {
    document.getElementById(`fs-marker-${pos}`).addEventListener('change', async (e) => {
      if (!state.engine || !state.selectedIds.length) return;
      for (const id of state.selectedIds) await state.engine.call('setMarker', id, pos, e.target.value);
      state.recordHistory(`Set ${pos} marker`);
      await state.refreshUI();
      state.render();
    });
  }

  // Blend Mode, Filter Presets & Opacity
  document.getElementById('fs-blend').addEventListener('change', async (e) => {
    if (!state.engine || !state.selectedIds.length) return;
    for (const id of state.selectedIds) await state.engine.call('setBlendMode', id, e.target.value);
    state.recordHistory(`Blend mode: ${e.target.value}`);
    await state.refreshUI();
    state.render();
  });

  const selFilter = document.getElementById('fs-filter-preset');
  const slBlur = document.getElementById('fs-blur');
  const applyFilter = async () => {
    if (!state.engine || !state.selectedIds.length) return;
    const preset = selFilter.value;
    const amt = Number(slBlur.value);
    for (const id of state.selectedIds) await state.engine.call('setFilterPreset', id, preset, amt);
    state.recordHistory(`Filter: ${preset}`);
    await state.refreshUI();
    state.render();
  };
  selFilter.addEventListener('change', applyFilter);
  slBlur.addEventListener('input', () => {
    document.getElementById('fs-blur-val').textContent = Number(slBlur.value).toFixed(1);
  });
  slBlur.addEventListener('change', () => {
    if (selFilter.value === 'none' && Number(slBlur.value) > 0) selFilter.value = 'blur';
    applyFilter();
  });

  const slOp = document.getElementById('fs-opacity');
  slOp.addEventListener('input', () => {
    document.getElementById('fs-opacity-val').textContent = `${slOp.value}%`;
    applyStyleToSelection('opacity', String(Number(slOp.value) / 100), false);
  });
  slOp.addEventListener('change', async () => {
    if (state.engine && state.selectedIds.length) {
      await state.engine.call('commitUndo', 'Change opacity');
      state.recordHistory('Change opacity');
      await state.refreshUI();
    }
  });

  // 4. Live Path Effects (LPE) Panel
  document.getElementById('btn-lpe-add').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) {
      state.setStatus('Select a shape or path first to add a Live Path Effect.');
      return;
    }
    const effectType = document.getElementById('lpe-type-select').value;
    const resStr = await state.engine.call('applyLpe', state.selectedIds[0], effectType, '{}');
    if (resStr) {
      const res = JSON.parse(resStr);
      if (res.itemId) state.selectedIds = [res.itemId];
      state.recordHistory(`Add LPE: ${effectType}`);
      await state.refreshUI();
      state.render();
      state.setStatus(`Applied non-destructive LPE "${effectType}" to #${res.itemId}.`);
    }
  });

  document.getElementById('btn-lpe-flatten').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) return;
    if (await state.engine.call('flattenLpe', state.selectedIds[0])) {
      state.recordHistory('Flatten LPE');
      await state.refreshUI();
      state.render();
      state.setStatus('Flattened Live Path Effects into permanent SVG path.');
    }
  });

  // 5. Potrace Trace Bitmap Panel
  let traceSourceCanvas = document.createElement('canvas');
  let traceSourceDataUrl = null;
  const tracePreview = document.getElementById('trace-preview-canvas');
  const traceThresh = document.getElementById('trace-thresh');
  const traceTurd = document.getElementById('trace-turd');
  const traceAlpha = document.getElementById('trace-alpha');
  const traceInvert = document.getElementById('trace-invert');

  function updateTracePreview() {
    if (!traceSourceCanvas.width || !traceSourceCanvas.height) return;
    const pctx = tracePreview.getContext('2d');
    const pw = tracePreview.width, ph = tracePreview.height;
    pctx.fillStyle = '#ffffff';
    pctx.fillRect(0, 0, pw, ph);
    const sc = Math.min(pw / traceSourceCanvas.width, ph / traceSourceCanvas.height);
    const dw = Math.round(traceSourceCanvas.width * sc);
    const dh = Math.round(traceSourceCanvas.height * sc);
    const ox = Math.floor((pw - dw) / 2), oy = Math.floor((ph - dh) / 2);
    pctx.drawImage(traceSourceCanvas, ox, oy, dw, dh);

    const img = pctx.getImageData(ox, oy, dw, dh);
    const d = img.data;
    const th = Number(traceThresh.value);
    const inv = traceInvert.checked;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255;
      const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
      let dark = lum < th;
      if (inv) dark = !dark;
      const c = dark ? 15 : 255;
      d[i] = d[i + 1] = d[i + 2] = c;
      d[i + 3] = 255;
    }
    pctx.putImageData(img, ox, oy);
  }

  function loadTraceImageFromDataUrl(dataUrl) {
    traceSourceDataUrl = dataUrl;
    const img = new Image();
    img.onload = () => {
      const maxDim = 256;
      const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
      traceSourceCanvas.width = Math.max(16, Math.round(img.width * sc));
      traceSourceCanvas.height = Math.max(16, Math.round(img.height * sc));
      const sctx = traceSourceCanvas.getContext('2d');
      sctx.fillStyle = '#ffffff';
      sctx.fillRect(0, 0, traceSourceCanvas.width, traceSourceCanvas.height);
      sctx.drawImage(img, 0, 0, traceSourceCanvas.width, traceSourceCanvas.height);
      updateTracePreview();
    };
    img.src = dataUrl;
  }
  state.loadTraceImageFromDataUrl = loadTraceImageFromDataUrl;

  function loadSampleTraceBitmap() {
    traceSourceCanvas.width = 200;
    traceSourceCanvas.height = 160;
    const sctx = traceSourceCanvas.getContext('2d');
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, 200, 160);
    // Crisp multi-color emblem (works for both Monochrome & Multi-Color K-Means Potrace!)
    sctx.save();
    sctx.translate(100, 80);
    sctx.fillStyle = '#1d4ed8';
    for (let i = 0; i < 8; i++) {
      sctx.rotate(Math.PI / 4);
      sctx.fillRect(-12, -62, 24, 24);
    }
    sctx.beginPath(); sctx.arc(0, 0, 48, 0, Math.PI * 2); sctx.fill();
    sctx.fillStyle = '#ec4899';
    sctx.beginPath(); sctx.arc(0, 0, 35, 0, Math.PI * 2); sctx.fill();
    sctx.fillStyle = '#facc15';
    sctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 26 : 12;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      if (i === 0) sctx.moveTo(r * Math.cos(a), r * Math.sin(a));
      else sctx.lineTo(r * Math.cos(a), r * Math.sin(a));
    }
    sctx.closePath();
    sctx.fill();
    sctx.restore();
    traceSourceDataUrl = traceSourceCanvas.toDataURL('image/png');
    updateTracePreview();
  }
  loadSampleTraceBitmap();

  const traceModeSel = document.getElementById('trace-mode');
  const traceColorsSl = document.getElementById('trace-colors');
  traceModeSel.addEventListener('change', () => {
    const isMulti = traceModeSel.value === 'multicolor';
    document.getElementById('trace-mono-row').classList.toggle('hidden', isMulti);
    document.getElementById('trace-colors-row').classList.toggle('hidden', !isMulti);
    if (isMulti) {
      const pctx = tracePreview.getContext('2d');
      pctx.fillStyle = '#ffffff';
      pctx.fillRect(0, 0, tracePreview.width, tracePreview.height);
      const sc = Math.min(tracePreview.width / traceSourceCanvas.width, tracePreview.height / traceSourceCanvas.height);
      const dw = Math.round(traceSourceCanvas.width * sc), dh = Math.round(traceSourceCanvas.height * sc);
      pctx.drawImage(traceSourceCanvas, Math.floor((tracePreview.width - dw) / 2), Math.floor((tracePreview.height - dh) / 2), dw, dh);
    } else {
      updateTracePreview();
    }
  });
  traceColorsSl.addEventListener('input', () => {
    document.getElementById('trace-colors-val').textContent = traceColorsSl.value;
  });

  document.getElementById('btn-trace-upload').addEventListener('click', () => document.getElementById('file-trace-input').click());
  document.getElementById('file-trace-input').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => loadTraceImageFromDataUrl(reader.result);
    reader.readAsDataURL(f);
    e.target.value = '';
  });
  document.getElementById('btn-trace-sample').addEventListener('click', loadSampleTraceBitmap);

  traceThresh.addEventListener('input', () => {
    document.getElementById('trace-thresh-val').textContent = traceThresh.value;
    updateTracePreview();
  });
  traceTurd.addEventListener('input', () => {
    document.getElementById('trace-turd-val').textContent = traceTurd.value;
  });
  traceAlpha.addEventListener('input', () => {
    document.getElementById('trace-alpha-val').textContent = Number(traceAlpha.value).toFixed(2);
  });
  traceInvert.addEventListener('change', updateTracePreview);

  document.getElementById('btn-trace-run').addEventListener('click', async () => {
    if (!state.engine || !traceSourceCanvas.width) return;
    if (traceModeSel.value === 'multicolor') {
      const k = Number(traceColorsSl.value) || 4;
      state.setStatus(`Running ${k}-color K-Means + C++ Potrace layered vectorization…`);
      const ids = await traceBitmapMultiColor(
        traceSourceCanvas, k, Number(traceTurd.value), Number(traceAlpha.value),
        state.docWidth, state.docHeight, state.engine
      );
      if (ids.length) {
        state.selectedIds = ids;
        state.recordHistory(`Multi-Color Trace (${k} layers)`);
        await state.refreshUI();
        state.render();
        state.setStatus(`Traced ${k}-color vector illustration into #${ids[0]} via C++ Potrace.`);
      }
      return;
    }

    const sctx = traceSourceCanvas.getContext('2d');
    const img = sctx.getImageData(0, 0, traceSourceCanvas.width, traceSourceCanvas.height);
    const bytes = new Uint8Array(img.data.buffer.slice(0));
    const fill = document.getElementById('trace-fill').value || '#0f172a';
    const w = traceSourceCanvas.width, h = traceSourceCanvas.height;
    const targetW = Math.min(260, state.docWidth * 0.45);
    const targetH = targetW * (h / w);
    const tx = (state.docWidth - targetW) / 2;
    const ty = (state.docHeight - targetH) / 2;

    state.setStatus('Tracing bitmap via C++ libpotrace in Web Worker…');
    const id = await state.engine.callTransfer(
      'traceBitmap',
      [bytes, w, h, Number(traceThresh.value), traceInvert.checked, Number(traceTurd.value), Number(traceAlpha.value), fill, tx, ty, targetW, targetH],
      [bytes.buffer]
    );
    if (id) {
      state.selectedIds = [id];
      state.recordHistory('Trace Bitmap (Potrace)');
      await state.refreshUI();
      state.render();
      state.setStatus(`Traced bitmap to editable vector path #${id} via C++ Potrace.`);
    } else {
      state.setStatus('Potrace found no contours at current threshold.');
    }
  });

  document.getElementById('btn-trace-embed').addEventListener('click', async () => {
    if (!state.engine || !traceSourceDataUrl) return;
    const w = traceSourceCanvas.width, h = traceSourceCanvas.height;
    const id = await state.engine.call('addImage', traceSourceDataUrl, (state.docWidth - w) / 2, (state.docHeight - h) / 2, w, h);
    if (id) {
      state.selectedIds = [id];
      state.recordHistory('Embed raster image');
      await state.refreshUI();
      state.render();
    }
  });

  // 6. Text & Fonts Dialog + Google Fonts Loader
  const txtFontSel = document.getElementById('txt-font-select');
  const txtSize = document.getElementById('txt-size');
  const txtArea = document.getElementById('txt-content-area');
  const txtLS = document.getElementById('txt-letter-spacing');

  txtFontSel.addEventListener('change', () => {
    state.textFont = txtFontSel.value;
    if (state.selectedIds.length) applyStyleToSelection('font-family', `'${state.textFont}',sans-serif`, true);
  });
  txtSize.addEventListener('change', () => {
    state.textSize = Math.max(6, Number(txtSize.value) || 24);
    if (state.selectedIds.length) applyStyleToSelection('font-size', `${state.textSize}px`, true);
  });
  document.getElementById('txt-btn-bold').addEventListener('click', (e) => {
    state.textBold = !state.textBold;
    e.currentTarget.classList.toggle('active', state.textBold);
    if (state.selectedIds.length) applyStyleToSelection('font-weight', state.textBold ? 'bold' : 'normal', true);
  });
  document.getElementById('txt-btn-italic').addEventListener('click', (e) => {
    state.textItalic = !state.textItalic;
    e.currentTarget.classList.toggle('active', state.textItalic);
    if (state.selectedIds.length) applyStyleToSelection('font-style', state.textItalic ? 'italic' : 'normal', true);
  });
  document.querySelectorAll('#txt-align-group button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.textAlign = btn.dataset.talign;
      document.querySelectorAll('#txt-align-group button').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.selectedIds.length) applyStyleToSelection('text-anchor', state.textAlign, true);
    });
  });
  txtLS.addEventListener('input', () => {
    document.getElementById('txt-letter-spacing-val').textContent = txtLS.value;
    if (state.selectedIds.length) applyStyleToSelection('letter-spacing', `${txtLS.value}px`, false);
  });
  txtLS.addEventListener('change', async () => {
    if (state.engine && state.selectedIds.length) {
      await state.engine.call('commitUndo', 'Letter spacing');
      state.recordHistory('Letter spacing');
    }
  });
  let txtAreaLiveTimer = null;
  txtArea.addEventListener('input', () => {
    if (!state.engine || !state.selectedIds.length) return;
    const obj = state.objects.find((o) => o.id === state.selectedIds[0]);
    if (!obj || !obj.isText) return;
    const val = txtArea.value.replace(/\r/g, '');
    if (txtAreaLiveTimer) clearTimeout(txtAreaLiveTimer);
    txtAreaLiveTimer = setTimeout(async () => {
      txtAreaLiveTimer = null;
      if (!val.trim()) return;
      await state.engine.call('setTextContent', obj.id, val);
      state.render(null, 0.5);
    }, 75);
  });
  document.getElementById('btn-txt-apply').addEventListener('click', async () => {
    if (!state.engine) return;
    if (txtAreaLiveTimer) { clearTimeout(txtAreaLiveTimer); txtAreaLiveTimer = null; }
    const val = txtArea.value.replace(/\r/g, '');
    const obj = state.selectedIds.length ? state.objects.find((o) => o.id === state.selectedIds[0]) : null;
    if (obj && obj.isText) {
      await state.engine.call('setTextContent', obj.id, val);
      state.recordHistory('Update text');
      await state.refreshUI();
      state.render(null, 1.0);
      state.setStatus(`Updated text #${obj.id}.`);
    } else if (val.trim()) {
      const id = await state.engine.call('addText', 80, 120, val, state.textSize, state.textFont, state.defaultFill);
      if (id) {
        if (state.textBold) await state.engine.call('setStyleProperty', id, 'font-weight', 'bold');
        if (state.textItalic) await state.engine.call('setStyleProperty', id, 'font-style', 'italic');
        if (state.textAlign && state.textAlign !== 'start') {
          await state.engine.call('setStyleProperty', id, 'text-anchor', state.textAlign);
        }
        state.selectedIds = [id];
        state.recordHistory('Create text');
        await state.refreshUI();
        state.render(null, 1.0);
        state.setStatus(`Created text #${id}.`);
      }
    }
  });

  const gfContainer = document.getElementById('gfonts-list');
  for (const gf of GOOGLE_FONT_PRESETS) {
    const b = document.createElement('button');
    b.textContent = `+ ${gf.name}`;
    b.addEventListener('click', async () => {
      if (!state.engine) return;
      b.disabled = true;
      b.textContent = `Loading ${gf.name}…`;
      try {
        const resp = await fetch(gf.url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = new Uint8Array(await resp.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        await state.engine.call('addFont', gf.file, bin);
        state.fonts = JSON.parse(await state.engine.call('listFonts'));
        state.textFont = gf.name;
        if (state.selectedIds.length) await applyStyleToSelection('font-family', `'${gf.name}',sans-serif`, true);
        await state.refreshUI();
        state.render();
        b.textContent = `✓ ${gf.name}`;
        state.setStatus(`Loaded Google Font "${gf.name}" into Fontconfig VFS.`);
      } catch (err) {
        b.disabled = false;
        b.textContent = `+ ${gf.name}`;
        state.setStatus(`Could not download ${gf.name}: ${err.message}`);
      }
    });
    gfContainer.appendChild(b);
  }

  document.getElementById('btn-txt-flowbox').addEventListener('click', async () => {
    if (!state.engine) return;
    const txt = txtArea.value.trim() || 'Flowed text box automatically wrapping paragraphs inside SVG2 shape-inside using Inkscape Pango layout!';
    const id = await state.engine.call('addFlowedText', 80, 140, 260, 160, txt, Math.min(state.textSize, 22), state.textFont, state.defaultFill);
    if (id) {
      state.selectedIds = [id];
      state.recordHistory('Add Flowed Text');
      await state.refreshUI();
      state.render();
      state.setStatus(`Created SVG2 Flowed Text #${id}.`);
    }
  });

  // 7A. Numeric Transform & Create Tiled Clones
  document.getElementById('btn-xf-move').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) return;
    const dx = Number(document.getElementById('xf-dx').value) || 0;
    const dy = Number(document.getElementById('xf-dy').value) || 0;
    for (const id of state.selectedIds) await state.engine.call('translateObject', id, dx, dy);
    state.recordHistory(`Move (${dx}, ${dy})`); await state.refreshUI(); state.render();
  });
  document.getElementById('btn-xf-scale').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) return;
    const sx = (Number(document.getElementById('xf-sx').value) || 100) / 100;
    const sy = (Number(document.getElementById('xf-sy').value) || 100) / 100;
    for (const id of state.selectedIds) await state.engine.call('scaleObject', id, sx, sy);
    state.recordHistory(`Scale (${Math.round(sx * 100)}%)`); await state.refreshUI(); state.render();
  });
  document.getElementById('btn-xf-rot').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) return;
    const deg = Number(document.getElementById('xf-rot').value) || 0;
    for (const id of state.selectedIds) await state.engine.call('rotateObject', id, deg);
    state.recordHistory(`Rotate ${deg}°`); await state.refreshUI(); state.render();
  });
  document.getElementById('btn-xf-skew').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) return;
    const skx = Number(document.getElementById('xf-skx').value) || 0;
    const sky = Number(document.getElementById('xf-sky').value) || 0;
    for (const id of state.selectedIds) await state.engine.call('skewObject', id, skx, sky);
    state.recordHistory(`Skew (${skx}°, ${sky}°)`); await state.refreshUI(); state.render();
  });

  document.getElementById('btn-tc-create').addEventListener('click', async () => {
    if (!state.engine || !state.selectedIds.length) {
      state.setStatus('Select an object first to create Tiled Clones.');
      return;
    }
    const mode = document.getElementById('tc-mode').value;
    const rows = Number(document.getElementById('tc-rows').value) || 3;
    const cols = Number(document.getElementById('tc-cols').value) || 4;
    const sx = Number(document.getElementById('tc-sx').value) || 10;
    const sy = Number(document.getElementById('tc-sy').value) || 10;
    const scStep = Number(document.getElementById('tc-scale').value) || 0;
    const rotStep = Number(document.getElementById('tc-rot').value) || 0;
    const gid = await state.engine.call('createTiledClones', state.selectedIds[0], rows, cols, sx, sy, scStep, rotStep, 4, mode);
    if (gid) {
      state.selectedIds = [gid];
      state.recordHistory(`Tiled Clones (${mode})`);
      await state.refreshUI(); state.render();
      state.setStatus(`Created ${rows}×${cols} Tiled Clones (${mode}) -> #${gid}.`);
    }
  });

  // 7B. Symbols Library (<symbol> + <use>)
  const symGrid = document.getElementById('symbols-grid');
  for (const sym of SYMBOLS_LIBRARY) {
    const btn = document.createElement('button');
    btn.className = 'sym-btn';
    btn.title = `Insert ${sym.name} symbol`;
    btn.innerHTML = `<svg viewBox="${sym.vb}">${sym.inner}</svg><span>${sym.name}</span>`;
    btn.addEventListener('click', async () => {
      if (!state.engine) return;
      const x = state.docWidth / 2 - 36 + (Math.random() - 0.5) * 60;
      const y = state.docHeight / 2 - 36 + (Math.random() - 0.5) * 60;
      const id = await state.engine.call('addSymbolInstance', sym.id, sym.inner, sym.vb, x, y, 72, 72);
      if (id) {
        state.selectedIds = [id];
        state.recordHistory(`Insert symbol ${sym.name}`);
        await state.refreshUI(); state.render();
        state.setStatus(`Inserted <symbol> "${sym.name}" -> #${id}.`);
      }
    });
    symGrid.appendChild(btn);
  }

  // 7C. Python Extensions (Pyodide CPython Runtime)
  const pySelect = document.getElementById('py-preset-select');
  const pyEditor = document.getElementById('py-code-editor');
  const pyOutput = document.getElementById('py-output');
  for (const ext of PYTHON_EXTENSIONS) {
    const opt = document.createElement('option');
    opt.value = ext.id; opt.textContent = ext.name;
    pySelect.appendChild(opt);
  }
  pyEditor.value = PYTHON_EXTENSIONS[0].code;
  pySelect.addEventListener('change', () => {
    const found = PYTHON_EXTENSIONS.find((x) => x.id === pySelect.value);
    if (found) pyEditor.value = found.code;
  });
  document.getElementById('btn-py-run').addEventListener('click', async () => {
    if (!state.engine) return;
    const btn = document.getElementById('btn-py-run');
    btn.disabled = true;
    try {
      const svg = await state.engine.call('exportSvg');
      const res = await runPythonExtension(svg, state.selectedIds, pyEditor.value, (msg) => {
        pyOutput.textContent = msg;
        state.setStatus(msg);
      });
      if (res.svg && await state.engine.call('loadSvg', res.svg)) {
        state.recordHistory(`Python: ${pySelect.options[pySelect.selectedIndex]?.text || 'Script'}`);
        await state.refreshUI();
        state.render();
        pyOutput.textContent = (res.stdout || 'Executed successfully.') + '\n✓ Applied modified SVG to SPDocument.';
        state.setStatus('Python extension completed and updated SPDocument.');
      }
    } catch (err) {
      pyOutput.textContent = `Python Error:\n${err?.message || err}`;
      state.setStatus(`Python extension error: ${err?.message || err}`);
    } finally {
      btn.disabled = false;
    }
  });

  // 7D. Live Multiplayer Collaboration (BroadcastChannel + Serverless WebRTC P2P)
  function renderCollabPeers() {
    const list = document.getElementById('collab-peers-list');
    const cmdBtn = document.getElementById('cmd-collab');
    if (cmdBtn) cmdBtn.classList.toggle('active', Boolean(state.collab?.isConnected));
    if (!list) return;
    list.innerHTML = '';
    if (!state.collab?.isConnected) {
      list.innerHTML = '<p class="hint">Not connected to a room.</p>';
      return;
    }
    const selfRow = document.createElement('div');
    selfRow.className = 'history-row current';
    selfRow.innerHTML = `<span style="color:${state.collab.peerColor}">●</span><span>${state.collab.peerName} (You)</span><span class="history-time">${state.collab.roomId || 'P2P'}</span>`;
    list.appendChild(selfRow);
    for (const p of state.remotePeers) {
      const r = document.createElement('div');
      r.className = 'history-row';
      r.innerHTML = `<span style="color:${p.color}">●</span><span>${p.name}</span><span class="history-time">online</span>`;
      list.appendChild(r);
    }
  }
  state.renderCollabPeers = renderCollabPeers;

  document.getElementById('btn-collab-join').addEventListener('click', () => {
    const room = document.getElementById('collab-room-id').value.trim() || 'studio-1';
    const name = document.getElementById('collab-name').value.trim() || 'Designer';
    state.collab?.joinRoom(room, name);
    renderCollabPeers();
  });
  document.getElementById('btn-collab-leave').addEventListener('click', () => {
    state.collab?.leaveRoom();
    renderCollabPeers();
  });
  document.getElementById('btn-collab-open-tab').addEventListener('click', () => {
    const room = document.getElementById('collab-room-id').value.trim() || 'studio-1';
    if (!state.collab?.isConnected) state.collab?.joinRoom(room, document.getElementById('collab-name').value);
    const url = new URL(window.location.href);
    url.searchParams.set('room', room);
    url.searchParams.set('fresh', '1');
    window.open(url.toString(), '_blank');
  });
  const rtcBox = document.getElementById('rtc-signal-box');
  document.getElementById('btn-rtc-offer').addEventListener('click', async () => {
    rtcBox.value = 'Generating WebRTC Offer…';
    rtcBox.value = await state.collab.createWebRtcOffer();
    state.setStatus('Created WebRTC Offer token — copy & paste it into Peer tab.');
  });
  document.getElementById('btn-rtc-accept-offer').addEventListener('click', async () => {
    try {
      const ans = await state.collab.acceptWebRtcOffer(rtcBox.value);
      rtcBox.value = ans;
      state.setStatus('Created WebRTC Answer — send it back to Host to connect.');
    } catch (e) { state.setStatus(`WebRTC Offer error: ${e.message}`); }
  });
  document.getElementById('btn-rtc-accept-answer').addEventListener('click', async () => {
    try {
      await state.collab.acceptWebRtcAnswer(rtcBox.value);
      state.setStatus('Accepted WebRTC Answer — connecting peer DataChannel…');
    } catch (e) { state.setStatus(`WebRTC Answer error: ${e.message}`); }
  });

  // 7. Align & Distribute + Smart Snapping Controls
  document.querySelectorAll('[data-align]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.engine || !state.selectedIds.length) return;
      const rel = document.getElementById('align-relative').value;
      await state.engine.call('alignObjects', state.selectedIds.join(','), btn.dataset.align, rel);
      state.recordHistory(`Align ${btn.dataset.align}`);
      await state.refreshUI();
      state.render();
    });
  });
  document.querySelectorAll('[data-distribute]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.engine || state.selectedIds.length < 3) {
        state.setStatus('Select at least 3 objects to distribute.');
        return;
      }
      await state.engine.call('distributeObjects', state.selectedIds.join(','), btn.dataset.distribute);
      state.recordHistory('Distribute');
      await state.refreshUI();
      state.render();
    });
  });

  const bindSnapChk = (elId, key, mirrorId = null) => {
    const el = document.getElementById(elId);
    const mirror = mirrorId ? document.getElementById(mirrorId) : null;
    if (!el) return;
    const sync = (checked) => {
      state.snapConfig[key] = checked;
      el.checked = checked;
      if (mirror) mirror.checked = checked;
      if (key === 'enabled') document.getElementById('cmd-snap').classList.toggle('active', checked);
    };
    el.addEventListener('change', () => sync(el.checked));
    if (mirror) mirror.addEventListener('change', () => sync(mirror.checked));
  };
  bindSnapChk('snap-master', 'enabled');
  bindSnapChk('snap-nodes', 'nodes', 'pop-snap-nodes');
  bindSnapChk('snap-bbox', 'bbox', 'pop-snap-bbox');
  bindSnapChk('snap-guides', 'guides', 'pop-snap-guides');
  bindSnapChk('snap-page', 'page', 'pop-snap-page');
  bindSnapChk('snap-grid', 'grid', 'pop-snap-grid');
  document.getElementById('snap-grid-step').addEventListener('change', (e) => {
    state.gridStep = Math.max(4, Number(e.target.value) || 20);
    state.redrawOverlays();
  });

  // Top-Right Inkscape Snapping Popover Dropdown
  const snapPopBtn = document.getElementById('snap-popover-btn');
  const snapPopover = document.getElementById('snap-popover');
  if (snapPopBtn && snapPopover) {
    snapPopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = snapPopover.classList.contains('hidden');
      snapPopover.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        const r = snapPopBtn.getBoundingClientRect();
        snapPopover.style.left = `${Math.max(8, Math.min(window.innerWidth - 230, r.left - 140))}px`;
        snapPopover.style.top = `${r.bottom + 4}px`;
      }
    });
    snapPopover.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => snapPopover.classList.add('hidden'));
  }

  // 8. History & Autosave Controls
  document.getElementById('btn-autosave-now').addEventListener('click', async () => {
    if (!state.engine) return;
    const svg = await state.engine.call('exportSvg');
    await saveAutosave(svg);
    state.lastAutosaveTs = Date.now();
    renderHistoryPanel();
    state.setStatus('Saved document to IndexedDB.');
  });
  state.renderHistoryPanel = renderHistoryPanel;

  // 9. Multi-Page Manager & Export
  document.getElementById('btn-add-page').addEventListener('click', async () => {
    if (!state.engine) return;
    let rightMost = 0;
    for (const pg of state.pages) rightMost = Math.max(rightMost, pg.x + pg.width);
    const nx = rightMost + 40;
    const pid = await state.engine.call('addPage', nx, 0, state.docWidth, state.docHeight, `Page ${state.pages.length + 1}`);
    if (pid) state.selectedPageId = pid;
    state.recordHistory('Add Page');
    await state.refreshUI();
    state.render();
    state.setStatus(`Added Page ${state.pages.length} at X=${Math.round(nx)}.`);
  });
  document.getElementById('btn-page-tool').addEventListener('click', () => state.setTool('page'));

  document.getElementById('btn-doc-resize').addEventListener('click', async () => {
    if (!state.engine) return;
    const w = Number(document.getElementById('doc-w').value) || 800;
    const h = Number(document.getElementById('doc-h').value) || 600;
    await state.engine.call('setDocumentSize', w, h);
    state.recordHistory(`Resize ${w}×${h}`);
    await state.refreshUI();
    state.fitPage();
  });
  document.querySelectorAll('[data-docpreset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.engine) return;
      const [w, h] = btn.dataset.docpreset.split(',').map(Number);
      document.getElementById('doc-w').value = w;
      document.getElementById('doc-h').value = h;
      await state.engine.call('setDocumentSize', w, h);
      state.recordHistory(`Resize ${w}×${h}`);
      await state.refreshUI();
      state.fitPage();
    });
  });
  document.getElementById('btn-export-png-custom').addEventListener('click', async () => {
    if (!state.engine) return;
    const dpi = Number(document.getElementById('export-dpi').value) || 96;
    const buf = await state.engine.exportBinary('exportPng', dpi);
    downloadBlob(new Blob([buf], { type: 'image/png' }), `inkweb-${dpi}dpi.png`);
  });
  document.getElementById('btn-export-webp').addEventListener('click', async () => {
    if (!state.engine) return;
    const dpi = Number(document.getElementById('export-dpi').value) || 96;
    const buf = await state.engine.exportBinary('exportPng', dpi);
    const sz = await exportRasterFromPngBuffer(buf, 'image/webp', `inkweb-${dpi}dpi.webp`);
    state.setStatus(`Exported WebP (${(sz / 1024).toFixed(1)} KB).`);
  });
  document.getElementById('btn-export-jpeg').addEventListener('click', async () => {
    if (!state.engine) return;
    const dpi = Number(document.getElementById('export-dpi').value) || 96;
    const buf = await state.engine.exportBinary('exportPng', dpi);
    const sz = await exportRasterFromPngBuffer(buf, 'image/jpeg', `inkweb-${dpi}dpi.jpg`);
    state.setStatus(`Exported JPEG (${(sz / 1024).toFixed(1)} KB).`);
  });

  // 10. XML Editor
  document.getElementById('btn-xml-refresh').addEventListener('click', async () => {
    if (state.engine) document.getElementById('xml-editor').value = await state.engine.call('exportSvg');
  });
  document.getElementById('btn-xml-apply').addEventListener('click', async () => {
    if (!state.engine) return;
    const src = document.getElementById('xml-editor').value;
    if (await state.engine.call('loadSvg', src)) {
      state.selectedIds = [];
      state.nodeEditId = null;
      state.recordHistory('Apply XML edit');
      await state.refreshUI();
      state.render();
      state.setStatus('Applied XML changes to SPDocument.');
    } else {
      state.setStatus('Invalid SVG XML — could not parse.');
    }
  });

  // 11. Bottom Inkscape Color Swatch Palette Strip + 5-Palette Switcher + Drag-to-Canvas
  const palEl = document.getElementById('palette-bar');
  const palMenuBtn = document.getElementById('btn-palette-menu');
  const palMenu = document.getElementById('palette-menu');

  function renderPaletteBar(name = state.activePaletteName) {
    state.activePaletteName = PALETTES[name] ? name : 'Inkscape Default';
    const colors = PALETTES[state.activePaletteName];
    palEl.innerHTML = '';

    const noneBtn = document.createElement('button');
    noneBtn.className = 'swatch none-swatch';
    noneBtn.title = 'None (Click: clear Fill · Shift+Click: clear Stroke)';
    noneBtn.textContent = '✕';
    noneBtn.addEventListener('click', (e) => applyStyleToSelection(e.shiftKey ? 'stroke' : 'fill', 'none', true));
    palEl.appendChild(noneBtn);

    for (const hex of colors) {
      const sw = document.createElement('button');
      sw.className = 'swatch';
      sw.style.background = hex;
      sw.draggable = true;
      sw.title = `${hex} (Click: Fill / Active Gradient Stop · Shift+Click: Stroke · Drag onto canvas)`;
      sw.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-inkscape-color', hex);
        e.dataTransfer.effectAllowed = 'copy';
      });
      sw.addEventListener('click', (e) => {
        const prop = e.shiftKey ? 'stroke' : 'fill';
        // Authentic Inkscape behavior: if editing a gradient on this paint target, clicking a swatch recolors the active stop LIVE!
        const matchesActiveGrad = isEditingGradient() && state.selectedIds.length &&
          ((prop === 'fill' && state.fsTab !== 'stroke') || (prop === 'stroke' && state.fsTab === 'stroke'));
        if (matchesActiveGrad) {
          setFlatColor(hex, true);
          return;
        }
        if (prop === 'fill') state.defaultFill = hex;
        else state.defaultStroke = hex;
        applyStyleToSelection(prop, hex, true);
      });
      palEl.appendChild(sw);
    }
  }
  renderPaletteBar(state.activePaletteName);

  if (palMenuBtn && palMenu) {
    palMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = palMenu.classList.contains('hidden');
      palMenu.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        palMenu.innerHTML = '';
        for (const pName of Object.keys(PALETTES)) {
          const item = document.createElement('button');
          item.textContent = (pName === state.activePaletteName ? '✓ ' : '   ') + pName;
          item.addEventListener('click', (ev) => {
            ev.stopPropagation();
            palMenu.classList.add('hidden');
            renderPaletteBar(pName);
            state.setStatus(`Switched color palette to "${pName}".`);
          });
          palMenu.appendChild(item);
        }
        const r = palMenuBtn.getBoundingClientRect();
        palMenu.style.left = `${Math.max(8, r.right - 190)}px`;
        palMenu.style.top = `${Math.max(8, r.top - (Object.keys(PALETTES).length * 26 + 14))}px`;
      }
    });
    document.addEventListener('click', () => palMenu.classList.add('hidden'));
  }

  // 12. Authentic Interactive Inkscape Status Bar (Fill/Stroke chips + Right-click Swap + Inline W/O + Layer + Zoom)
  const paintMenu = document.getElementById('paint-context-menu');
  const openPaintMenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!paintMenu) return;
    paintMenu.classList.remove('hidden');
    paintMenu.style.left = `${Math.max(6, Math.min(window.innerWidth - 200, e.clientX))}px`;
    paintMenu.style.top = `${Math.max(6, e.clientY - 145)}px`;
  };
  document.addEventListener('click', () => paintMenu?.classList.add('hidden'));

  const selectFsSubtab = async (tab) => {
    await openDialog('fill');
    const btn = document.querySelector(`#fs-subtabs .subtab[data-fs="${tab}"]`);
    if (btn) btn.click();
  };
  document.getElementById('btn-status-fill')?.addEventListener('click', () => selectFsSubtab('fill'));
  document.getElementById('btn-status-stroke')?.addEventListener('click', () => selectFsSubtab('stroke'));
  document.getElementById('btn-status-fill')?.addEventListener('contextmenu', openPaintMenu);
  document.getElementById('btn-status-stroke')?.addEventListener('contextmenu', openPaintMenu);

  document.getElementById('pcm-swap')?.addEventListener('click', async () => {
    paintMenu?.classList.add('hidden');
    if (actions['swap-fill-stroke']) await actions['swap-fill-stroke']();
  });
  document.getElementById('pcm-none-fill')?.addEventListener('click', () => {
    paintMenu?.classList.add('hidden');
    applyStyleToSelection('fill', 'none', true);
  });
  document.getElementById('pcm-none-stroke')?.addEventListener('click', () => {
    paintMenu?.classList.add('hidden');
    applyStyleToSelection('stroke', 'none', true);
  });
  document.getElementById('pcm-edit-grad')?.addEventListener('click', () => {
    paintMenu?.classList.add('hidden');
    state.setTool('gradient');
  });
  document.getElementById('pcm-open-fs')?.addEventListener('click', () => {
    paintMenu?.classList.add('hidden');
    openDialog('fill');
  });

  const statusStrokeW = document.getElementById('status-stroke-w');
  statusStrokeW?.addEventListener('change', (e) => {
    state.defaultStrokeW = Math.max(0, Number(e.target.value) || 0);
    applyStyleToSelection('stroke-width', String(state.defaultStrokeW), true);
  });
  const statusOpacityNum = document.getElementById('status-opacity-num');
  statusOpacityNum?.addEventListener('change', (e) => {
    const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
    e.target.value = String(pct);
    applyStyleToSelection('opacity', String(pct / 100), true);
  });

  document.getElementById('status-layer-select').addEventListener('change', async (e) => {
    if (state.engine && e.target.value) {
      await state.engine.call('setActiveLayer', e.target.value);
      await state.refreshUI();
    }
  });
  document.getElementById('status-zoom-select').addEventListener('change', (e) => {
    if (e.target.value === 'fit') {
      state.fitPage();
    } else {
      const z = Number(e.target.value);
      if (z > 0) {
        const vp = document.getElementById('viewport');
        const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
        state.panX = cx - ((cx - state.panX) / state.zoom) * z;
        state.panY = cy - ((cy - state.panY) / state.zoom) * z;
        state.zoom = z;
        state.render();
      }
    }
  });

  state.refreshUI = () => refreshUI(actions, { updatePaintModeVisibility, syncActiveGradStopToWheel, setWheelDisplayOnly, pushGradLiveOrCommit });
  state.refreshSelection = () => refreshSelection(actions, { updatePaintModeVisibility, syncActiveGradStopToWheel, setWheelDisplayOnly, pushGradLiveOrCommit });
  state.setStatus = (msg) => { document.getElementById('status-msg').textContent = msg; };
}

export async function openDialog(name, openMobileDrawer = true) {
  state.activeDialog = name;
  let tabLabel = name;
  document.querySelectorAll('.dock-tab').forEach((b) => {
    const isAct = b.dataset.dialog === name;
    b.classList.toggle('active', isAct);
    if (isAct) tabLabel = b.textContent.trim();
  });
  document.querySelectorAll('.dock-pane').forEach((p) => p.classList.toggle('active', p.id === `dlg-${name}`));
  const titleEl = document.getElementById('dock-mobile-title');
  if (titleEl) titleEl.textContent = tabLabel;
  if (openMobileDrawer && window.innerWidth <= 900 && typeof state.setMobileDockOpen === 'function') {
    state.setMobileDockOpen(true);
  }
  if (name === 'xml' && state.engine && state.engine.ready) {
    document.getElementById('xml-editor').value = await state.engine.call('exportSvg');
  }
  if (name === 'text' && state.engine && state.engine.ready) {
    const txtArea = document.getElementById('txt-content-area');
    const primaryObj = state.objects.find((o) => o.id === state.selectedIds[0]);
    if (txtArea && primaryObj && primaryObj.isText) {
      txtArea.value = await state.engine.call('getTextContent', primaryObj.id);
    }
  }
  if (name === 'history') renderHistoryPanel();
  if (name === 'lpe') renderLpePanel();
  if (name === 'doc') renderPageList();
  state.redrawOverlays();
}

export async function applyStyleToSelection(prop, val, commit) {
  if (!state.engine || !state.engine.ready) return;
  if (!state.selectedIds.length) {
    await state.refreshUI();
    return;
  }
  for (const id of state.selectedIds) {
    if (commit) await state.engine.call('setStyleProperty', id, prop, val);
    else state.engine.call('setStylePropertyLive', id, prop, val);
  }
  if (commit) {
    state.recordHistory(`Set ${prop}`);
    await state.refreshUI();
  }
  state.render(null, commit ? 1.0 : 0.5);
}

function parsePaintVal(raw) {
  if (!raw) return 'none';
  return raw.replace(/^(?:fill|stroke)\s*:\s*/i, '').replace(/;\s*$/, '').trim() || 'none';
}

let _gradHooks = null;

function renderGradStopsUI() {
  const bar = document.getElementById('grad-preview-bar');
  const track = document.getElementById('grad-pin-track');
  if (!bar || !track) return;
  const stops = state.gradStops || [];
  if (stops.length < 2) return;
  const cssStops = stops.map((s) => `${s.color} ${Math.round(s.offset * 100)}%`).join(', ');
  bar.style.background = `linear-gradient(90deg, ${cssStops})`;
  track.innerHTML = '';

  stops.forEach((st, idx) => {
    const pin = document.createElement('button');
    pin.className = 'grad-pin' + (idx === state.selectedGradStop ? ' active' : '');
    pin.style.left = `${Math.max(0, Math.min(100, st.offset * 100))}%`;
    pin.style.background = st.color || '#38bdf8';
    pin.title = `Stop ${idx + 1} (${Math.round(st.offset * 100)}%, ${st.color}) — Click to select, drag to slide offset`;

    pin.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pin.setPointerCapture(e.pointerId);
      state.selectedGradStop = idx;
      if (_gradHooks?.syncActiveGradStopToWheel) _gradHooks.syncActiveGradStopToWheel();
      state.redrawOverlays();

      const trackRect = track.getBoundingClientRect();
      let moved = false;
      const draggedObj = st;

      const onMove = (ev) => {
        const t = Math.max(0, Math.min(1, (ev.clientX - trackRect.left) / Math.max(1, trackRect.width)));
        draggedObj.offset = Number(t.toFixed(3));
        moved = true;
        pin.style.left = `${t * 100}%`;
        const offEl = document.getElementById('grad-stop-offset');
        if (offEl) offEl.value = String(Math.round(t * 100));
        const sortedCss = [...state.gradStops].sort((a, b) => a.offset - b.offset)
          .map((x) => `${x.color} ${Math.round(x.offset * 100)}%`).join(', ');
        bar.style.background = `linear-gradient(90deg, ${sortedCss})`;
        if (_gradHooks?.pushGradLiveOrCommit) _gradHooks.pushGradLiveOrCommit(false);
      };
      const onUp = async () => {
        pin.removeEventListener('pointermove', onMove);
        pin.removeEventListener('pointerup', onUp);
        if (moved) {
          state.gradStops.sort((a, b) => a.offset - b.offset);
          state.selectedGradStop = state.gradStops.indexOf(draggedObj);
          if (_gradHooks?.syncActiveGradStopToWheel) _gradHooks.syncActiveGradStopToWheel();
          if (_gradHooks?.pushGradLiveOrCommit) await _gradHooks.pushGradLiveOrCommit(true, 'Slide gradient stop');
        }
      };
      pin.addEventListener('pointermove', onMove);
      pin.addEventListener('pointerup', onUp);
    });
    track.appendChild(pin);
  });
}

function renderLpePanel() {
  const list = document.getElementById('lpe-active-list');
  if (!list) return;
  list.innerHTML = '';

  const primaryId = state.selectedIds[0];
  if (!primaryId) {
    list.innerHTML = '<p class="hint">Select a shape or path to view or add Live Path Effects.</p>';
    return;
  }
  if (!state.activeLpes.length) {
    list.innerHTML = `<p class="hint">No Live Path Effects on <code>#${primaryId}</code> yet. Pick one above and click <strong>+ Add Effect</strong>.</p>`;
    return;
  }

  for (const lpe of state.activeLpes) {
    const schema = LPE_SCHEMAS[lpe.effect] || { name: lpe.effect, fields: [] };
    const card = document.createElement('div');
    card.className = 'lpe-card';

    const hdr = document.createElement('div');
    hdr.className = 'lpe-card-hdr';
    const vis = document.createElement('button');
    const isVis = lpe.is_visible !== 'false' && lpe.is_visible !== '0';
    vis.textContent = isVis ? '👁' : '◌';
    vis.title = isVis ? 'Disable effect' : 'Enable effect';
    vis.addEventListener('click', async () => {
      await state.engine.call('updateLpe', primaryId, lpe.id, JSON.stringify({ is_visible: isVis ? 'false' : 'true' }));
      state.recordHistory('Toggle LPE');
      await state.refreshUI();
      state.render();
    });
    const title = document.createElement('span');
    title.className = 'lpe-title';
    title.textContent = schema.name;
    const rem = document.createElement('button');
    rem.className = 'danger';
    rem.textContent = '✕';
    rem.title = 'Remove LPE';
    rem.addEventListener('click', async () => {
      await state.engine.call('removeLpe', primaryId, lpe.id);
      state.recordHistory(`Remove LPE ${lpe.effect}`);
      await state.refreshUI();
      state.render();
    });
    hdr.append(vis, title, rem);
    card.appendChild(hdr);

    for (const f of schema.fields) {
      const curVal = lpe[f.key] ?? f.def;
      if (f.type === 'range') {
        const row = document.createElement('div');
        row.className = 'slider-row';
        const lbl = document.createElement('label');
        lbl.textContent = f.label;
        const inp = document.createElement('input');
        inp.type = 'range';
        inp.min = String(f.min); inp.max = String(f.max); inp.step = String(f.step);
        inp.value = String(curVal);
        const valSpan = document.createElement('span');
        valSpan.textContent = String(curVal);
        inp.addEventListener('input', async () => {
          valSpan.textContent = inp.value;
          await state.engine.call('updateLpe', primaryId, lpe.id, JSON.stringify({ [f.key]: inp.value }));
          state.render();
        });
        inp.addEventListener('change', async () => {
          state.recordHistory(`Adjust ${f.label}`);
          await state.refreshUI();
        });
        row.append(lbl, inp, valSpan);
        card.appendChild(row);
      } else if (f.type === 'bool') {
        const lbl = document.createElement('label');
        lbl.className = 'chk-lbl';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = Number(curVal) >= 0.5 || curVal === 'true';
        chk.addEventListener('change', async () => {
          await state.engine.call('updateLpe', primaryId, lpe.id, JSON.stringify({ [f.key]: chk.checked ? '1' : '0' }));
          state.recordHistory(`Toggle ${f.label}`);
          await state.refreshUI();
          state.render();
        });
        lbl.append(chk, document.createTextNode(f.label));
        card.appendChild(lbl);
      } else if (f.type === 'select') {
        const row = document.createElement('div');
        row.className = 'row';
        const lbl = document.createElement('label');
        lbl.textContent = f.label;
        const sel = document.createElement('select');
        for (const optVal of f.options) {
          const opt = document.createElement('option');
          opt.value = optVal; opt.textContent = optVal;
          if (String(curVal) === optVal) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.addEventListener('change', async () => {
          await state.engine.call('updateLpe', primaryId, lpe.id, JSON.stringify({ [f.key]: sel.value }));
          state.recordHistory(`Change ${f.label}`);
          await state.refreshUI();
          state.render();
        });
        row.append(lbl, sel);
        card.appendChild(row);
      }
    }
    list.appendChild(card);
  }
}

function renderHistoryPanel() {
  const statusEl = document.getElementById('autosave-status');
  if (statusEl) {
    statusEl.textContent = state.lastAutosaveTs
      ? `Last saved to IndexedDB at ${new Date(state.lastAutosaveTs).toLocaleTimeString()}`
      : 'Not yet saved to IndexedDB (saves automatically after edits).';
  }
  const list = document.getElementById('history-list');
  if (!list) return;
  list.innerHTML = '';
  state.history.forEach((entry, idx) => {
    const row = document.createElement('div');
    row.className = 'history-row' + (idx === state.historyIndex ? ' current' : '') + (idx > state.historyIndex ? ' future' : '');
    row.innerHTML = `<span>${idx + 1}. ${entry.label}</span><span class="history-time">${entry.time}</span>`;
    row.addEventListener('click', async () => {
      if (!state.engine || idx === state.historyIndex) return;
      const diff = idx - state.historyIndex;
      const steps = Math.abs(diff);
      const method = diff < 0 ? 'undo' : 'redo';
      for (let i = 0; i < steps; i++) {
        const ok = await state.engine.call(method);
        if (!ok) break;
        state.historyIndex += diff < 0 ? -1 : 1;
      }
      await state.refreshUI();
      state.render();
      state.scheduleAutosave();
      renderHistoryPanel();
    });
    list.appendChild(row);
  });
}

function renderPageList() {
  const list = document.getElementById('page-list');
  if (!list) return;
  list.innerHTML = '';
  for (const pg of state.pages) {
    const row = document.createElement('div');
    row.className = 'page-row' + (pg.id === state.selectedPageId ? ' active' : '');
    const lbl = document.createElement('span');
    lbl.textContent = pg.label || pg.id;
    const dim = document.createElement('span');
    dim.className = 'page-dim';
    dim.textContent = `${Math.round(pg.width)}×${Math.round(pg.height)}`;
    row.append(lbl, dim);
    if (pg.id !== 'root-page' && state.pages.length > 1) {
      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Delete page';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await state.engine.call('deletePage', pg.id);
        state.recordHistory('Delete Page');
        await state.refreshUI();
        state.render();
      });
      row.appendChild(del);
    }
    row.addEventListener('click', () => {
      state.selectedPageId = pg.id;
      const vp = document.getElementById('viewport');
      state.panX = Math.round(vp.clientWidth / 2 - (pg.x + pg.width / 2) * state.zoom);
      state.panY = Math.round(vp.clientHeight / 2 - (pg.y + pg.height / 2) * state.zoom);
      renderPageList();
      state.render();
    });
    list.appendChild(row);
  }
}

function syncFillStrokeControls(hooks) {
  const primary = state.objects.find((o) => o.id === state.selectedIds[0]);
  const fillVal = primary ? parsePaintVal(primary.fill) : state.defaultFill;
  const strokeVal = primary ? parsePaintVal(primary.stroke) : state.defaultStroke;
  const targetVal = state.fsTab === 'stroke' ? strokeVal : fillVal;

  // Authentic Inkscape auto-detection of selected object's paint mode!
  if (primary && state.fsTab !== 'style') {
    if (state.activeGradient && (state.activeGradient.type === 'linear' || state.activeGradient.type === 'radial')) {
      state.paintMode = state.activeGradient.type;
    } else if (targetVal === 'none' || !targetVal) {
      state.paintMode = 'none';
    } else if (targetVal.startsWith('url(')) {
      state.paintMode = 'pattern';
    } else {
      state.paintMode = 'flat';
    }
    if (hooks?.updatePaintModeVisibility) hooks.updatePaintModeVisibility(state.paintMode);
  }

  if (state.activeGradient && Array.isArray(state.activeGradient.stops) && state.activeGradient.stops.length >= 2) {
    state.gradStops = state.activeGradient.stops.map((s) => ({ offset: s.offset, color: s.color }));
    state.selectedGradStop = Math.max(0, Math.min(state.gradStops.length - 1, state.selectedGradStop));
    if (state.activeGradient.type === 'linear') {
      const deg = Math.round(((Math.atan2(state.activeGradient.y2 - state.activeGradient.y1, state.activeGradient.x2 - state.activeGradient.x1) * 180) / Math.PI + 360) % 360);
      const ga = document.getElementById('fs-grad-angle');
      const gv = document.getElementById('fs-grad-angle-val');
      if (ga) ga.value = String(deg);
      if (gv) gv.textContent = `${deg}°`;
    }
    if (hooks?.syncActiveGradStopToWheel) hooks.syncActiveGradStopToWheel();
    else renderGradStopsUI();
  } else {
    if (/^#[0-9a-f]{6}$/i.test(targetVal) && hooks?.setWheelDisplayOnly) {
      hooks.setWheelDisplayOnly(targetVal);
    }
    renderGradStopsUI();
  }

  if (primary) {
    const swStr = Number(primary.strokeWidth || 0).toFixed(1);
    document.getElementById('fs-stroke-w').value = swStr;
    const statusSw = document.getElementById('status-stroke-w');
    if (statusSw) statusSw.value = swStr;
    const opPct = Math.round((primary.opacity ?? 1) * 100);
    document.getElementById('fs-opacity').value = opPct;
    document.getElementById('fs-opacity-val').textContent = `${opPct}%`;
    const statusOp = document.getElementById('status-opacity-num');
    if (statusOp) statusOp.value = String(opPct);
  }

  const chipFill = document.getElementById('chip-fill');
  const chipStroke = document.getElementById('chip-stroke');
  const gradCss = (state.activeGradient && state.activeGradient.stops?.length >= 2)
    ? `linear-gradient(90deg, ${state.activeGradient.stops.map((s) => `${s.color} ${Math.round(s.offset * 100)}%`).join(', ')})`
    : 'linear-gradient(90deg,#38bdf8,#ec4899)';
  chipFill.style.background = fillVal.startsWith('#') ? fillVal : (fillVal.startsWith('url(') ? gradCss : 'transparent');
  chipStroke.style.background = strokeVal.startsWith('#') ? strokeVal : (strokeVal.startsWith('url(') ? gradCss : 'transparent');
}

export function renderToolControls(actions) {
  const bar = document.getElementById('toolcontrols');
  bar.innerHTML = '';

  const addBadge = (text) => {
    const s = document.createElement('span');
    s.className = 'tc-badge';
    s.textContent = text;
    bar.appendChild(s);
  };
  const addSep = () => {
    const d = document.createElement('div');
    d.className = 'bar-sep';
    bar.appendChild(d);
  };
  const addNum = (label, val, step, onChange, min = -9999, max = 9999) => {
    const g = document.createElement('span');
    g.className = 'tc-group';
    const l = document.createElement('span');
    l.className = 'tc-label';
    l.textContent = label;
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.step = String(step); inp.min = String(min); inp.max = String(max);
    inp.value = Number(val).toFixed(step < 1 ? 1 : 0);
    inp.addEventListener('change', () => onChange(Number(inp.value)));
    g.append(l, inp);
    bar.appendChild(g);
    return inp;
  };
  const addBtn = (text, onClick, active = false) => {
    const b = document.createElement('button');
    b.className = 'text-btn toggle-btn' + (active ? ' active' : '');
    b.textContent = text;
    b.addEventListener('click', onClick);
    bar.appendChild(b);
    return b;
  };
  const addHint = (text) => {
    const h = document.createElement('span');
    h.className = 'tc-label';
    h.textContent = text;
    bar.appendChild(h);
  };

  if (state.tool === 'select') {
    addBadge(state.selectMode === 'rotate' ? 'Select (Rotate / Skew)' : 'Select (Scale)');
    const primaryId = state.selectedIds[0];
    const b = (primaryId && state.bboxes[primaryId]) ? state.bboxes[primaryId] : { x: 0, y: 0, width: 0, height: 0 };
    const uStep = state.displayUnit === 'px' ? 1 : 0.1;
    const applyGeom = async (changedAxis) => {
      if (!primaryId || !state.engine) return;
      let wPx = Math.max(1, unitToPx(Number(inW.value)));
      let hPx = Math.max(1, unitToPx(Number(inH.value)));
      if (state.lockAspect && b.width > 0 && b.height > 0) {
        if (changedAxis === 'w') {
          hPx = Math.max(1, wPx * (b.height / b.width));
          inH.value = pxToUnit(hPx).toFixed(uStep < 1 ? 1 : 0);
        } else if (changedAxis === 'h') {
          wPx = Math.max(1, hPx * (b.width / b.height));
          inW.value = pxToUnit(wPx).toFixed(uStep < 1 ? 1 : 0);
        }
      }
      await state.engine.call('setObjectBBox', primaryId, unitToPx(Number(inX.value)), unitToPx(Number(inY.value)), wPx, hPx);
      state.recordHistory('Set geometry');
      await state.refreshUI();
      state.render();
    };
    const inX = addNum('X:', pxToUnit(b.x), uStep, () => applyGeom('x'));
    const inY = addNum('Y:', pxToUnit(b.y), uStep, () => applyGeom('y'));
    const inW = addNum('W:', pxToUnit(b.width), uStep, () => applyGeom('w'), 0.1);
    const lockBtn = addBtn(state.lockAspect ? '🔒' : '🔓', () => {
      state.lockAspect = !state.lockAspect;
      renderToolControls(actions);
    }, state.lockAspect);
    lockBtn.title = 'Lock Width / Height aspect ratio';
    const inH = addNum('H:', pxToUnit(b.height), uStep, () => applyGeom('h'), 0.1);
    if (!primaryId) { inX.disabled = inY.disabled = inW.disabled = inH.disabled = true; }

    // Authentic Inkscape Unit Switcher (px / mm / cm / in / pt)
    const unitSel = document.createElement('select');
    unitSel.id = 'tc-unit-select';
    unitSel.title = 'Display Units';
    for (const u of ['px', 'mm', 'cm', 'in', 'pt']) {
      const opt = document.createElement('option');
      opt.value = u; opt.textContent = u;
      if (u === state.displayUnit) opt.selected = true;
      unitSel.appendChild(opt);
    }
    unitSel.addEventListener('change', () => {
      state.displayUnit = unitSel.value;
      const rc = document.getElementById('ruler-corner');
      if (rc) rc.textContent = state.displayUnit;
      renderToolControls(actions);
    });
    bar.appendChild(unitSel);

    addSep();
    addBtn(state.selectMode === 'scale' ? 'Scale ⇄ Rotate' : 'Rotate ⇄ Scale', () => {
      state.selectMode = state.selectMode === 'scale' ? 'rotate' : 'scale';
      renderToolControls(actions);
      state.redrawOverlays();
    }, state.selectMode === 'rotate');
    addSep();
    addBtn('Clip', () => actions['clip-set']());
    addBtn('Mask', () => actions['mask-set']());
    addBtn('Clone', () => actions['clone-create']());
    const primaryObj = primaryId ? state.objects.find((o) => o.id === primaryId) : null;
    if (primaryObj && primaryObj.isText) {
      addSep();
      addBtn('✎ Edit Text', () => state.editTextObject && state.editTextObject(primaryObj.id), true);
    }
  } else if (state.tool === 'node') {
    addBadge(`Node Tool (${state.selectedNodes.size} sel)`);
    addBtn('Object → Path', () => actions['obj-to-path']());
    addBtn('Stroke → Path', () => actions['stroke-to-path']());
    addBtn('Simplify', () => actions['path-simplify']());
    addSep();
    addBtn('Smooth', async () => {
      if (!state.selectedNode || !state.nodeEditId) return;
      const { subIdx, nodeIdx } = state.selectedNode;
      const sub = state.nodeSubpaths[subIdx];
      if (!sub) return;
      const n = sub.nodes[nodeIdx];
      const prev = sub.nodes[(nodeIdx - 1 + sub.nodes.length) % sub.nodes.length];
      const next = sub.nodes[(nodeIdx + 1) % sub.nodes.length];
      const dx = (next.x - prev.x) * 0.2, dy = (next.y - prev.y) * 0.2;
      n.inX = n.x - dx; n.inY = n.y - dy; n.outX = n.x + dx; n.outY = n.y + dy;
      const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.recordHistory('Smooth node');
      await state.refreshUI(); state.render();
    });
    addBtn('Corner', async () => {
      if (!state.selectedNode || !state.nodeEditId) return;
      const { subIdx, nodeIdx } = state.selectedNode;
      const n = state.nodeSubpaths[subIdx]?.nodes[nodeIdx];
      if (!n) return;
      n.inX = n.x; n.inY = n.y; n.outX = n.x; n.outY = n.y;
      const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.recordHistory('Corner node');
      await state.refreshUI(); state.render();
    });
    addBtn('Delete Nodes', async () => {
      if (!state.nodeEditId) return;
      const keys = state.selectedNodes.size ? Array.from(state.selectedNodes)
        : (state.selectedNode ? [`${state.selectedNode.subIdx}:${state.selectedNode.nodeIdx}`] : []);
      if (!keys.length) return;
      const grouped = new Map();
      for (const k of keys) {
        const [si, ni] = k.split(':').map(Number);
        if (!grouped.has(si)) grouped.set(si, []);
        grouped.get(si).push(ni);
      }
      for (const [si, idxs] of grouped.entries()) {
        const sub = state.nodeSubpaths[si];
        if (!sub) continue;
        idxs.sort((a, b) => b - a);
        for (const ni of idxs) {
          if (sub.nodes.length > 2) sub.nodes.splice(ni, 1);
        }
      }
      state.selectedNode = null;
      state.selectedNodes = new Set();
      const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.recordHistory('Delete nodes');
      await state.refreshUI(); state.render();
    });
    addBtn('Handles', () => {
      state.showNodeHandles = !state.showNodeHandles;
      renderToolControls(actions);
      state.redrawOverlays();
    }, state.showNodeHandles);
  } else if (state.tool === 'gradient') {
    addBadge('Gradient Tool (G)');
    addBtn('Linear', async () => {
      if (!state.selectedIds.length) return;
      state.paintMode = 'linear';
      const b = state.bboxes[state.selectedIds[0]] || { x: 0, y: 0, width: 100, height: 100 };
      const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
      await state.engine.call('setLinearGradientStops', state.selectedIds[0], prop, b.x, b.y, b.x + b.width, b.y + b.height, JSON.stringify(state.gradStops), true);
      state.recordHistory('Linear gradient');
      await state.refreshUI(); state.render();
    }, state.activeGradient?.type === 'linear');
    addBtn('Radial', async () => {
      if (!state.selectedIds.length) return;
      state.paintMode = 'radial';
      const b = state.bboxes[state.selectedIds[0]] || { x: 0, y: 0, width: 100, height: 100 };
      const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
      await state.engine.call('setRadialGradientStops', state.selectedIds[0], prop, b.x + b.width / 2, b.y + b.height / 2, Math.max(b.width, b.height) * 0.5, JSON.stringify(state.gradStops), true);
      state.recordHistory('Radial gradient');
      await state.refreshUI(); state.render();
    }, state.activeGradient?.type === 'radial');
    addSep();
    addHint('Drag handles/stops · Double-click line to insert stop');
  } else if (state.tool === 'rect') {
    addBadge('Rectangle Tool (R)');
    const sp = state.activeShapeParams?.kind === 'rect' ? state.activeShapeParams : null;
    const rxVal = sp ? sp.rx : state.rectRx;
    addNum('Corner Rx:', rxVal, 1, async (v) => {
      state.rectRx = Math.max(0, v);
      if (sp && state.selectedIds[0] && state.engine) {
        const clamped = Math.min(state.rectRx, Math.min(sp.width, sp.height) / 2);
        await state.engine.call('setRectParams', state.selectedIds[0], sp.x, sp.y, sp.width, sp.height, clamped, true);
        state.recordHistory(`Set Corner Rx=${Math.round(clamped)}`);
        await state.refreshUI();
        state.render();
      }
    }, 0, 200);
    addHint('Drag circular ○ handle on top-right corner to round corners live');
  } else if (state.tool === 'ellipse') {
    addBadge('Ellipse Tool (E)');
    addHint('Drag on canvas to draw ellipse · Drag □ handles to resize Rx/Ry live');
  } else if (state.tool === 'star') {
    addBadge('Star / Polygon');
    addNum('Corners:', state.starPoints, 1, (v) => { state.starPoints = Math.max(3, Math.min(32, Math.round(v))); }, 3, 32);
    addNum('Spoke Ratio:', state.starRatio, 0.05, (v) => { state.starRatio = Math.max(0.1, Math.min(1, v)); }, 0.1, 1);
  } else if (state.tool === 'spiral') {
    addBadge('Spiral Tool (I)');
    addNum('Turns:', state.spiralTurns, 0.5, (v) => { state.spiralTurns = Math.max(0.5, Math.min(15, v)); }, 0.5, 15);
    addNum('Divergence:', state.spiralDivergence, 0.1, (v) => { state.spiralDivergence = Math.max(0.3, Math.min(3, v)); }, 0.3, 3);
  } else if (state.tool === 'pen') {
    addBadge('Bezier Pen Tool');
    addNum('Stroke W:', state.defaultStrokeW, 0.5, (v) => { state.defaultStrokeW = Math.max(0.5, v); }, 0.5, 50);
    addBtn('Finish (Enter)', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    addBtn('Cancel (Esc)', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  } else if (state.tool === 'pencil') {
    addBadge('Freehand Pencil');
    addNum('Stroke W:', state.defaultStrokeW, 0.5, (v) => { state.defaultStrokeW = Math.max(0.5, v); }, 0.5, 50);
    addNum('Smoothing:', state.pencilSmooth * 1000, 1, (v) => { state.pencilSmooth = Math.max(0.0005, v / 1000); }, 0, 40);
  } else if (state.tool === 'calligraphy') {
    addBadge('Calligraphy Brush (C)');
    addNum('Width:', state.calligraphyWidth, 2, (v) => { state.calligraphyWidth = Math.max(2, Math.min(80, v)); }, 2, 80);
    addNum('Angle°:', state.calligraphyAngle, 5, (v) => { state.calligraphyAngle = v; }, -180, 180);
  } else if (state.tool === 'eraser') {
    addBadge('Eraser Tool (X)');
    addNum('Width:', state.eraserWidth, 2, (v) => { state.eraserWidth = Math.max(4, Math.min(100, v)); }, 4, 100);
    addHint('Drag across shapes to cut out with Livarot boolean difference');
  } else if (state.tool === 'spray') {
    addBadge('Spray Tool (A)');
    addNum('Spread:', state.sprayRadius, 4, (v) => { state.sprayRadius = Math.max(8, Math.min(200, v)); }, 8, 200);
    addHint(state.selectedIds.length ? `Spraying #${state.selectedIds[0]}` : 'Select an object first!');
  } else if (state.tool === 'measure') {
    addBadge('Measure Tool (M)');
    addHint('Drag between any two points to measure px, mm, ΔX, ΔY & angle');
  } else if (state.tool === 'page') {
    addBadge(`Page Tool (${state.pages.length} page${state.pages.length === 1 ? '' : 's'})`);
    addBtn('+ Add Page', () => document.getElementById('btn-add-page').click());
    if (state.selectedPageId && state.selectedPageId !== 'root-page' && state.pages.length > 1) {
      addBtn('Delete Page', async () => {
        await state.engine.call('deletePage', state.selectedPageId);
        state.selectedPageId = null;
        state.recordHistory('Delete Page');
        await state.refreshUI(); state.render();
      });
    }
    addHint('Drag corners to resize · Drag empty area to add page');
  } else if (state.tool === 'text') {
    addBadge('Text Tool (Pango + HarfBuzz)');
    const sel = document.createElement('select');
    for (const f of state.fonts) {
      const opt = document.createElement('option');
      opt.value = f; opt.textContent = f;
      if (f === state.textFont) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => {
      state.textFont = sel.value;
      if (state.selectedIds.length) applyStyleToSelection('font-family', `'${state.textFont}',sans-serif`, true);
    });
    bar.appendChild(sel);
    addNum('Size:', state.textSize, 2, (v) => {
      state.textSize = Math.max(6, v);
      if (state.selectedIds.length) applyStyleToSelection('font-size', `${state.textSize}px`, true);
    }, 6, 300);
    addBtn('B', () => {
      state.textBold = !state.textBold;
      if (state.selectedIds.length) applyStyleToSelection('font-weight', state.textBold ? 'bold' : 'normal', true);
      renderToolControls(actions);
    }, state.textBold);
    addBtn('I', () => {
      state.textItalic = !state.textItalic;
      if (state.selectedIds.length) applyStyleToSelection('font-style', state.textItalic ? 'italic' : 'normal', true);
      renderToolControls(actions);
    }, state.textItalic);
    addBtn('Text on Path', () => actions['text-on-path']());
    const selTxt = state.selectedIds[0] ? state.objects.find((o) => o.id === state.selectedIds[0] && o.isText) : null;
    if (selTxt) {
      addBtn('✎ Edit Text', () => state.editTextObject && state.editTextObject(selTxt.id), true);
    } else {
      addHint('Click canvas to type, or click existing text to edit');
    }
  } else if (state.tool === 'shapebuilder') {
    addBadge(`Shape Builder (${state.shapeBuilderRegions.length} regions)`);
    addBtn('Fracture All', () => actions['path-fracture']());
    addBtn('Flatten Z', () => actions['path-flatten']());
    addSep();
    addHint('Drag across regions to merge · Alt+Click/Drag to delete');
  } else if (state.tool === 'bucket') {
    addBadge('Paint Bucket (U)');
    addNum('Tolerance:', state.bucketTolerance, 4, (v) => { state.bucketTolerance = Math.max(2, Math.min(120, v)); }, 2, 120);
    addHint('Click any enclosed region to flood-fill & trace to SVG path via Potrace');
  } else if (state.tool === 'connector') {
    addBadge('Connector Tool (O)');
    addBtn('Orthogonal', () => { state.connectorRouting = 'orthogonal'; renderToolControls(actions); }, state.connectorRouting === 'orthogonal');
    addBtn('Straight', () => { state.connectorRouting = 'polyline'; renderToolControls(actions); }, state.connectorRouting === 'polyline');
    addSep();
    addHint(state.connectorStartId ? `Start: #${state.connectorStartId} — click target` : 'Click source object, then target object');
  } else if (state.tool === 'dropper') {
    addBadge('Eyedropper');
    addHint('Click canvas to pick Fill (Shift+Click for Stroke)');
  } else if (state.tool === 'zoom') {
    addBadge('Zoom Tool');
    addBtn('1:1', () => actions['zoom-100']());
    addBtn('Fit Page', () => actions['zoom-fit']());
    addBtn('+', () => actions['zoom-in']());
    addBtn('−', () => actions['zoom-out']());
  } else if (state.tool === 'pan') {
    addBadge('Pan Hand Tool');
    addBtn('Fit Page', () => actions['zoom-fit']());
  }
}

export async function refreshUI(actions, hooks = _gradHooks) {
  if (hooks) _gradHooks = hooks;
  if (!state.engine || !state.engine.ready) return;
  const snap = await state.engine.snapshot({
    selectedIds: state.selectedIds,
    nodeEditId: state.tool === 'node' ? state.nodeEditId : null,
    gradId: state.selectedIds[0] || null,
    gradProp: state.fsTab === 'stroke' ? 'stroke' : 'fill',
    includeXml: state.activeDialog === 'xml',
  });

  state.docWidth = snap.width || 800;
  state.docHeight = snap.height || 600;
  state.objects = snap.objects || [];
  state.selectedIds = snap.selectedIds || [];
  state.activeLayer = snap.activeLayer || '';
  state.activeContainer = snap.activeContainer || '';
  state.pages = snap.pages || [];

  // Sync Group Isolation Breadcrumb Banner
  const crumb = document.getElementById('group-breadcrumb');
  if (crumb) {
    crumb.classList.toggle('hidden', !state.activeContainer);
    if (state.activeContainer) {
      document.getElementById('group-breadcrumb-label').textContent = `Group Isolation › #${state.activeContainer}`;
    }
  }
  state.guides = snap.guides || [];
  state.bboxes = snap.bboxes || {};
  state.allBBoxes = {};
  for (const o of state.objects) {
    if (o.bbox) state.allBBoxes[o.id] = o.bbox;
  }
  for (const [id, b] of Object.entries(state.bboxes)) {
    state.allBBoxes[id] = b;
  }
  state.activeLpes = snap.activeLpes || [];
  state.activeStyle = snap.activeStyle || '';
  state.activeGradient = snap.activeGradient || null;
  state.activeShapeParams = snap.activeShapeParams || null;
  if (snap.nodeSubpaths) state.nodeSubpaths = snap.nodeSubpaths;

  document.getElementById('doc-w').value = Math.round(state.docWidth);
  document.getElementById('doc-h').value = Math.round(state.docHeight);

  const canBool = state.selectedIds.length === 2;
  document.querySelectorAll('.bool-btn').forEach((b) => { b.disabled = !canBool; });

  // Populate font select in Text dialog
  const txtFontSel = document.getElementById('txt-font-select');
  if (txtFontSel) {
    txtFontSel.innerHTML = '';
    for (const f of state.fonts) {
      const opt = document.createElement('option');
      opt.value = f; opt.textContent = f;
      if (f === state.textFont) opt.selected = true;
      txtFontSel.appendChild(opt);
    }
  }
  const primaryObj = state.objects.find((o) => o.id === state.selectedIds[0]);
  if (primaryObj && primaryObj.isText) {
    syncTextControlsFromStyle(state.activeStyle);
    if (state.activeDialog === 'text') {
      const txtAreaEl = document.getElementById('txt-content-area');
      if (txtAreaEl && document.activeElement !== txtAreaEl) {
        txtAreaEl.value = await state.engine.call('getTextContent', primaryObj.id);
      }
    }
  }

  // Sync Layers & Objects tree
  const tree = document.getElementById('obj-list');
  const layerSelect = document.getElementById('status-layer-select');
  tree.innerHTML = '';
  layerSelect.innerHTML = '';

  for (const obj of state.objects) {
    if (obj.isLayer) {
      const opt = document.createElement('option');
      opt.value = obj.id;
      opt.textContent = obj.label || obj.id;
      if (obj.id === state.activeLayer) opt.selected = true;
      layerSelect.appendChild(opt);
    }

    const row = document.createElement('div');
    row.dataset.oid = obj.id;
    row.className = 'obj-row'
      + (obj.isLayer ? ' layer-row' : '')
      + (obj.isLayer && obj.id === state.activeLayer ? ' active-layer' : '')
      + (state.selectedIds.includes(obj.id) ? ' selected' : '');
    row.style.paddingLeft = `${6 + obj.depth * 14}px`;

    const eye = document.createElement('button');
    eye.className = 'obj-eye' + (obj.visible ? '' : ' off');
    eye.textContent = obj.visible ? '👁' : '◌';
    eye.addEventListener('click', async (e) => {
      e.stopPropagation();
      await state.engine.call('setObjectVisible', obj.id, !obj.visible);
      state.recordHistory('Toggle visibility');
      await state.refreshUI();
      state.render();
    });
    row.appendChild(eye);

    const lock = document.createElement('button');
    lock.className = 'obj-lock' + (obj.locked ? ' on' : '');
    lock.textContent = obj.locked ? '🔒' : '·';
    lock.addEventListener('click', async (e) => {
      e.stopPropagation();
      await state.engine.call('setObjectLocked', obj.id, !obj.locked);
      await state.refreshUI();
    });
    row.appendChild(lock);

    if (!obj.isLayer) {
      const sw = document.createElement('span');
      sw.className = 'obj-swatch';
      const f = parsePaintVal(obj.fill);
      sw.style.background = f.startsWith('#') ? f : (f.startsWith('url(') ? 'linear-gradient(135deg,#38bdf8,#ec4899)' : '#475569');
      row.appendChild(sw);
    }

    const name = document.createElement('span');
    name.className = 'obj-name';
    name.textContent = obj.label || obj.id;
    row.appendChild(name);

    if (obj.hasLpe) {
      const b = document.createElement('span'); b.className = 'obj-badge lpe'; b.textContent = 'LPE'; row.appendChild(b);
    }
    if (obj.isClone) {
      const b = document.createElement('span'); b.className = 'obj-badge clone'; b.textContent = 'USE'; row.appendChild(b);
    }
    if (obj.hasClip) {
      const b = document.createElement('span'); b.className = 'obj-badge clip'; b.textContent = 'CLIP'; row.appendChild(b);
    }
    if (obj.hasMask) {
      const b = document.createElement('span'); b.className = 'obj-badge clip'; b.textContent = 'MASK'; row.appendChild(b);
    }

    const tag = document.createElement('span');
    tag.className = 'obj-tag';
    tag.textContent = obj.isLayer ? 'layer' : obj.tag.replace(/^svg:/, '');
    row.appendChild(tag);

    row.addEventListener('click', async (e) => {
      if (obj.isLayer) {
        await state.engine.call('setActiveLayer', obj.id);
        await state.refreshUI();
        return;
      }
      if (e.shiftKey) {
        if (state.selectedIds.includes(obj.id)) state.selectedIds = state.selectedIds.filter((x) => x !== obj.id);
        else state.selectedIds = [...state.selectedIds, obj.id];
      } else {
        state.selectedIds = [obj.id];
      }
      if (state.tool === 'node') {
        state.nodeEditId = state.selectedIds[0] || null;
        state.selectedNode = null;
        state.selectedNodes = new Set();
      }
      await state.refreshSelection();
      state.redrawOverlays();
    });

    row.addEventListener('dblclick', async (e) => {
      e.stopPropagation();
      const next = prompt('Rename object / layer:', obj.label || obj.id);
      if (next && next.trim()) {
        await state.engine.call('setObjectLabel', obj.id, next.trim());
        state.recordHistory('Rename');
        await state.refreshUI();
      }
    });

    tree.appendChild(row);
  }

  syncFillStrokeControls(_gradHooks);
  renderToolControls(actions);
  renderLpePanel();
  renderPageList();
  renderHistoryPanel();

  // Authentic Inkscape Contextual Status Bar Description
  if (state.selectedIds.length === 1 && primaryObj) {
    const layerObj = state.objects.find((o) => o.id === state.activeLayer);
    const layerName = layerObj ? (layerObj.label || layerObj.id) : 'Layer 1';
    const niceTag = primaryObj.tag.replace(/^svg:/, '');
    const kindLabel = niceTag === 'rect' ? 'Rectangle' : (niceTag === 'circle' ? 'Circle' : (niceTag === 'ellipse' ? 'Ellipse' : (niceTag === 'path' ? 'Path' : (niceTag === 'text' ? 'Text' : (niceTag === 'g' ? 'Group' : niceTag)))));
    let extra = '';
    if (state.tool === 'node' && state.nodeSubpaths.length) {
      const nodeCount = state.nodeSubpaths.reduce((acc, s) => acc + s.nodes.length, 0);
      extra = ` (${nodeCount} nodes)`;
    } else if (state.activeShapeParams?.kind === 'rect' && state.activeShapeParams.rx > 0) {
      extra = ` (rx=${Math.round(state.activeShapeParams.rx)}px)`;
    } else if (state.activeGradient) {
      extra = ` (${state.activeGradient.type} gradient, ${state.activeGradient.stops.length} stops — drag handles directly on canvas!)`;
    }
    const tip = state.tool === 'select'
      ? (state.selectMode === 'scale' ? ' Click again for rotation/skew handles.' : ' Drag (+) crosshair to move rotation center; Shift+Click to reset.')
      : '';
    document.getElementById('status-msg').textContent = `${kindLabel} #${primaryObj.id}${extra} in layer ${layerName}.${tip}`;
  } else if (state.selectedIds.length > 1) {
    document.getElementById('status-msg').textContent = `${state.selectedIds.length} objects selected. Shift+Click to add/remove; Ctrl+G to group; Ctrl++ for Union.`;
  }

  if (state.activeDialog === 'xml' && snap.xml !== null) {
    document.getElementById('xml-editor').value = snap.xml;
  }
}

function syncTextControlsFromStyle(styleStr) {
  if (!styleStr) return;
  const getProp = (prop) => {
    const m = styleStr.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i'));
    return m ? m[1].trim() : '';
  };

  const famRaw = getProp('font-family');
  if (famRaw) {
    const firstFam = famRaw.split(',')[0].replace(/^['"]|['"]$/g, '').trim();
    if (firstFam) {
      const matched = state.fonts.find((f) => f.toLowerCase() === firstFam.toLowerCase())
        || state.fonts.find((f) => f.toLowerCase().includes(firstFam.toLowerCase()))
        || firstFam;
      state.textFont = matched;
    }
  }

  const sizeRaw = getProp('font-size');
  if (sizeRaw) {
    const sm = sizeRaw.match(/^([\d.]+)\s*(px|pt)?/i);
    if (sm) {
      const num = parseFloat(sm[1]);
      if (isFinite(num) && num > 0) {
        state.textSize = Math.round(sm[2]?.toLowerCase() === 'pt' ? num * (4 / 3) : num);
      }
    }
  }

  const weightRaw = getProp('font-weight');
  if (weightRaw) {
    const wNum = parseInt(weightRaw, 10);
    state.textBold = /bold/i.test(weightRaw) || (isFinite(wNum) && wNum >= 600);
  } else {
    state.textBold = false;
  }

  const fStyleRaw = getProp('font-style');
  state.textItalic = /italic|oblique/i.test(fStyleRaw);

  const anchorRaw = getProp('text-anchor').toLowerCase();
  if (anchorRaw === 'start' || anchorRaw === 'middle' || anchorRaw === 'end') {
    state.textAlign = anchorRaw;
  } else {
    state.textAlign = 'start';
  }

  const lsRaw = getProp('letter-spacing');
  const lsNum = lsRaw ? (parseFloat(lsRaw) || 0) : 0;

  const txtFontSel = document.getElementById('txt-font-select');
  if (txtFontSel) {
    if (state.textFont && !Array.from(txtFontSel.options).some((o) => o.value === state.textFont)) {
      const opt = document.createElement('option');
      opt.value = state.textFont;
      opt.textContent = state.textFont;
      txtFontSel.appendChild(opt);
    }
    txtFontSel.value = state.textFont;
  }
  const txtSizeEl = document.getElementById('txt-size');
  if (txtSizeEl && document.activeElement !== txtSizeEl) txtSizeEl.value = String(state.textSize);
  document.getElementById('txt-bold')?.classList.toggle('active', state.textBold);
  document.getElementById('txt-italic')?.classList.toggle('active', state.textItalic);
  document.querySelectorAll('#txt-align-group button').forEach((b) => {
    b.classList.toggle('active', b.dataset.talign === state.textAlign);
  });
  const txtLS = document.getElementById('txt-letter-spacing');
  const txtLSVal = document.getElementById('txt-letter-spacing-val');
  if (txtLS && document.activeElement !== txtLS) txtLS.value = String(lsNum);
  if (txtLSVal) txtLSVal.textContent = String(lsNum);
}

// Fast selection-only refresh: skips full listObjects() & skips rebuilding #obj-list DOM!
export async function refreshSelection(actions, hooks = _gradHooks) {
  if (hooks) _gradHooks = hooks;
  if (!state.engine || !state.engine.ready) return;
  const snap = await state.engine.selectionSnapshot({
    selectedIds: state.selectedIds,
    nodeEditId: state.tool === 'node' ? state.nodeEditId : null,
    gradId: state.selectedIds[0] || null,
    gradProp: state.fsTab === 'stroke' ? 'stroke' : 'fill',
  });
  state.bboxes = snap.bboxes || {};
  for (const [id, b] of Object.entries(state.bboxes)) state.allBBoxes[id] = b;
  state.activeLpes = snap.activeLpes || [];
  state.activeStyle = snap.activeStyle || '';
  state.activeGradient = snap.activeGradient || null;
  state.activeShapeParams = snap.activeShapeParams || null;
  if (snap.nodeSubpaths) state.nodeSubpaths = snap.nodeSubpaths;

  const canBool = state.selectedIds.length === 2;
  document.querySelectorAll('.bool-btn').forEach((b) => { b.disabled = !canBool; });

  // Toggle .selected class in-place on existing Layers rows (zero DOM churn!)
  const selSet = new Set(state.selectedIds);
  document.querySelectorAll('#obj-list .obj-row').forEach((r) => {
    r.classList.toggle('selected', selSet.has(r.dataset.oid));
  });

  const primaryObj = state.objects.find((o) => o.id === state.selectedIds[0]);
  if (primaryObj && primaryObj.isText) {
    syncTextControlsFromStyle(state.activeStyle);
    if (state.activeDialog === 'text') {
      const txtAreaEl = document.getElementById('txt-content-area');
      if (txtAreaEl && document.activeElement !== txtAreaEl) {
        txtAreaEl.value = await state.engine.call('getTextContent', primaryObj.id);
      }
    }
  }

  syncFillStrokeControls(_gradHooks);
  renderToolControls(actions);
  if (state.activeDialog === 'lpe') renderLpePanel();

  if (state.selectedIds.length === 1 && primaryObj) {
    const layerObj = state.objects.find((o) => o.id === state.activeLayer);
    const layerName = layerObj ? (layerObj.label || layerObj.id) : 'Layer 1';
    const niceTag = primaryObj.tag.replace(/^svg:/, '');
    const kindLabel = niceTag === 'rect' ? 'Rectangle' : (niceTag === 'circle' ? 'Circle' : (niceTag === 'ellipse' ? 'Ellipse' : (niceTag === 'path' ? 'Path' : (niceTag === 'text' ? 'Text' : (niceTag === 'g' ? 'Group' : niceTag)))));
    let extra = '';
    if (state.tool === 'node' && state.nodeSubpaths.length) {
      extra = ` (${state.nodeSubpaths.reduce((acc, s) => acc + s.nodes.length, 0)} nodes)`;
    } else if (state.activeShapeParams?.kind === 'rect' && state.activeShapeParams.rx > 0) {
      extra = ` (rx=${Math.round(state.activeShapeParams.rx)}px)`;
    } else if (state.activeGradient) {
      extra = ` (${state.activeGradient.type} gradient, ${state.activeGradient.stops.length} stops — drag handles directly on canvas!)`;
    }
    const tip = state.tool === 'select'
      ? (state.selectMode === 'scale' ? ' Click again for rotation/skew handles.' : ' Drag (+) crosshair to move rotation center; Shift+Click to reset.')
      : '';
    document.getElementById('status-msg').textContent = `${kindLabel} #${primaryObj.id}${extra} in layer ${layerName}.${tip}`;
  } else if (state.selectedIds.length > 1) {
    document.getElementById('status-msg').textContent = `${state.selectedIds.length} objects selected. Shift+Click to add/remove; Ctrl+G to group; Ctrl++ for Union.`;
  }
}
