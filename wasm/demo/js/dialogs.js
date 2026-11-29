// Dockable Inkscape Dialogs, Contextual Tool Controls Bar, Palette Bar & Status Bar (Pure JS)
import { state, PALETTE, hexToHsl, hslToHex, subpathsToSvgD, downloadBlob } from './state.js';

export function initDialogs(actions) {
  // 1. Dock Tabs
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
      const w = Math.max(220, Math.min(520, startW + (startX - ev.clientX)));
      dock.style.width = `${w}px`;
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
    btn.addEventListener('click', () => {
      state.fsTab = btn.dataset.fs;
      document.querySelectorAll('#fs-subtabs .subtab').forEach((b) => b.classList.toggle('active', b === btn));
      const isStyle = state.fsTab === 'style';
      document.getElementById('fs-paint-section').classList.toggle('hidden', isStyle);
      document.getElementById('fs-style-section').classList.toggle('hidden', !isStyle);
      syncFillStrokeControls();
    });
  });

  // Paint mode buttons (None / Flat / Linear / Radial)
  document.querySelectorAll('.pm-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.pm;
      state.paintMode = mode;
      document.querySelectorAll('.pm-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('fs-flat-controls').classList.toggle('hidden', mode !== 'flat');
      document.getElementById('fs-grad-controls').classList.toggle('hidden', mode !== 'linear' && mode !== 'radial');
      document.getElementById('fs-grad-angle-row').classList.toggle('hidden', mode !== 'linear');

      const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
      if (mode === 'none') {
        applyStyleToSelection(prop, 'none', true);
      } else if (mode === 'flat') {
        applyStyleToSelection(prop, document.getElementById('fs-color-hex').value || '#3584e4', true);
      } else {
        applyGradientToSelection();
      }
    });
  });

  // Flat color controls (native picker, hex input, H/S/L sliders)
  const nativeCol = document.getElementById('fs-color-native');
  const hexInput = document.getElementById('fs-color-hex');
  const slH = document.getElementById('fs-h');
  const slS = document.getElementById('fs-s');
  const slL = document.getElementById('fs-l');

  function setFlatColor(hex, commit) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    nativeCol.value = hex;
    hexInput.value = hex;
    const { h, s, l } = hexToHsl(hex);
    slH.value = h;
    slS.value = s;
    slL.value = l;
    document.getElementById('fs-h-val').textContent = `${h}°`;
    document.getElementById('fs-s-val').textContent = `${s}%`;
    document.getElementById('fs-l-val').textContent = `${l}%`;

    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    if (prop === 'fill') state.defaultFill = hex;
    else state.defaultStroke = hex;
    applyStyleToSelection(prop, hex, commit);
  }

  nativeCol.addEventListener('input', (e) => setFlatColor(e.target.value, false));
  nativeCol.addEventListener('change', (e) => setFlatColor(e.target.value, true));
  hexInput.addEventListener('change', (e) => {
    let v = e.target.value.trim();
    if (/^[0-9a-f]{6}$/i.test(v)) v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) setFlatColor(v, true);
  });

  for (const sl of [slH, slS, slL]) {
    sl.addEventListener('input', () => {
      const hex = hslToHex(Number(slH.value), Number(slS.value), Number(slL.value));
      setFlatColor(hex, false);
    });
    sl.addEventListener('change', () => {
      if (state.session && state.selectedIds.length) state.session.commitUndo('Change color');
    });
  }

  // Gradient controls
  const gradAngle = document.getElementById('fs-grad-angle');
  gradAngle.addEventListener('input', () => {
    document.getElementById('fs-grad-angle-val').textContent = `${gradAngle.value}°`;
  });
  document.getElementById('btn-apply-grad').addEventListener('click', applyGradientToSelection);

  function applyGradientToSelection() {
    if (!state.session || !state.selectedIds.length) return;
    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    const c1 = document.getElementById('fs-g1').value;
    const c2 = document.getElementById('fs-g2').value;
    const ang = Number(gradAngle.value);
    for (const id of state.selectedIds) {
      if (state.paintMode === 'radial') {
        state.session.setRadialGradient(id, prop, c1, c2);
      } else {
        state.session.setLinearGradient(id, prop, c1, c2, ang);
      }
    }
    state.refreshUI();
    state.render();
  }

  // Stroke style controls
  const strokeW = document.getElementById('fs-stroke-w');
  strokeW.addEventListener('change', () => {
    state.defaultStrokeW = Number(strokeW.value) || 0;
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

  // Blur & Opacity
  const slBlur = document.getElementById('fs-blur');
  slBlur.addEventListener('input', () => {
    document.getElementById('fs-blur-val').textContent = Number(slBlur.value).toFixed(1);
  });
  slBlur.addEventListener('change', () => {
    if (!state.session || !state.selectedIds.length) return;
    const v = Number(slBlur.value);
    for (const id of state.selectedIds) state.session.setBlur(id, v);
    state.refreshUI();
    state.render();
  });

  const slOp = document.getElementById('fs-opacity');
  slOp.addEventListener('input', () => {
    document.getElementById('fs-opacity-val').textContent = `${slOp.value}%`;
    applyStyleToSelection('opacity', String(Number(slOp.value) / 100), false);
  });
  slOp.addEventListener('change', () => {
    if (state.session && state.selectedIds.length) state.session.commitUndo('Change opacity');
    state.refreshUI();
  });

  // 4. Align & Distribute
  document.querySelectorAll('[data-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.session || !state.selectedIds.length) return;
      const rel = document.getElementById('align-relative').value;
      state.session.alignObjects(state.selectedIds.join(','), btn.dataset.align, rel);
      state.refreshUI();
      state.render();
    });
  });
  document.querySelectorAll('[data-distribute]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.session || state.selectedIds.length < 3) {
        state.setStatus('Select at least 3 objects to distribute.');
        return;
      }
      state.session.distributeObjects(state.selectedIds.join(','), btn.dataset.distribute);
      state.refreshUI();
      state.render();
    });
  });

  // 5. Document & Export Dialog
  document.getElementById('btn-doc-resize').addEventListener('click', () => {
    if (!state.session) return;
    const w = Number(document.getElementById('doc-w').value) || 800;
    const h = Number(document.getElementById('doc-h').value) || 600;
    state.session.setDocumentSize(w, h);
    state.fitPage();
    state.refreshUI();
  });
  document.querySelectorAll('[data-docpreset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.session) return;
      const [w, h] = btn.dataset.docpreset.split(',').map(Number);
      document.getElementById('doc-w').value = w;
      document.getElementById('doc-h').value = h;
      state.session.setDocumentSize(w, h);
      state.fitPage();
      state.refreshUI();
    });
  });
  document.getElementById('btn-export-png-custom').addEventListener('click', () => {
    if (!state.session) return;
    const dpi = Number(document.getElementById('export-dpi').value) || 96;
    const view = state.session.exportPng(dpi);
    const bytes = new Uint8Array(view.length);
    bytes.set(view);
    downloadBlob(new Blob([bytes], { type: 'image/png' }), `inkscape-${dpi}dpi.png`);
  });

  // 6. XML Editor
  document.getElementById('btn-xml-refresh').addEventListener('click', () => {
    if (state.session) document.getElementById('xml-editor').value = state.session.exportSvg();
  });
  document.getElementById('btn-xml-apply').addEventListener('click', () => {
    if (!state.session) return;
    const src = document.getElementById('xml-editor').value;
    if (state.session.loadSvg(src)) {
      state.selectedIds = [];
      state.nodeEditId = null;
      state.refreshUI();
      state.render();
      state.setStatus('Applied XML changes to SPDocument.');
    } else {
      state.setStatus('Invalid SVG XML — could not parse.');
    }
  });

  // 7. Bottom Color Swatch Palette Strip
  const palEl = document.getElementById('palette-bar');
  const noneBtn = document.createElement('button');
  noneBtn.className = 'swatch none-swatch';
  noneBtn.title = 'None (Click: clear Fill · Shift+Click: clear Stroke)';
  noneBtn.textContent = '✕';
  noneBtn.addEventListener('click', (e) => {
    const prop = e.shiftKey ? 'stroke' : 'fill';
    applyStyleToSelection(prop, 'none', true);
  });
  palEl.appendChild(noneBtn);

  for (const hex of PALETTE) {
    const sw = document.createElement('button');
    sw.className = 'swatch';
    sw.style.background = hex;
    sw.title = `${hex} (Click: Fill · Shift+Click: Stroke)`;
    sw.addEventListener('click', (e) => {
      const prop = e.shiftKey ? 'stroke' : 'fill';
      if (prop === 'fill') state.defaultFill = hex;
      else state.defaultStroke = hex;
      applyStyleToSelection(prop, hex, true);
    });
    palEl.appendChild(sw);
  }

  // 8. Status Bar Layer & Zoom Selectors
  document.getElementById('status-layer-select').addEventListener('change', (e) => {
    if (state.session && e.target.value) {
      state.session.setActiveLayer(e.target.value);
      state.refreshUI();
    }
  });
  document.getElementById('status-zoom-select').addEventListener('change', (e) => {
    if (e.target.value === 'fit') {
      state.fitPage();
    } else {
      const z = Number(e.target.value);
      if (z > 0) {
        const vp = document.getElementById('viewport');
        const cx = vp.clientWidth / 2;
        const cy = vp.clientHeight / 2;
        state.panX = cx - ((cx - state.panX) / state.zoom) * z;
        state.panY = cy - ((cy - state.panY) / state.zoom) * z;
        state.zoom = z;
        state.render();
      }
    }
  });

  state.refreshUI = () => refreshUI(actions);
  state.setStatus = (msg) => {
    document.getElementById('status-msg').textContent = msg;
  };
}

export function openDialog(name) {
  state.activeDialog = name;
  document.querySelectorAll('.dock-tab').forEach((b) => b.classList.toggle('active', b.dataset.dialog === name));
  document.querySelectorAll('.dock-pane').forEach((p) => p.classList.toggle('active', p.id === `dlg-${name}`));
  if (name === 'xml' && state.session) {
    document.getElementById('xml-editor').value = state.session.exportSvg();
  }
}

export function applyStyleToSelection(prop, val, commit) {
  if (!state.session) return;
  if (!state.selectedIds.length) {
    state.refreshUI();
    return;
  }
  for (const id of state.selectedIds) {
    if (commit) state.session.setStyleProperty(id, prop, val);
    else state.session.setStylePropertyLive(id, prop, val);
  }
  if (commit) state.refreshUI();
  state.render();
}

function parsePaintVal(raw) {
  if (!raw) return 'none';
  return raw.replace(/^(?:fill|stroke)\s*:\s*/i, '').replace(/;\s*$/, '').trim() || 'none';
}

function syncFillStrokeControls() {
  const primary = state.objects.find((o) => o.id === state.selectedIds[0]);
  const fillVal = primary ? parsePaintVal(primary.fill) : state.defaultFill;
  const strokeVal = primary ? parsePaintVal(primary.stroke) : state.defaultStroke;
  const targetVal = state.fsTab === 'stroke' ? strokeVal : fillVal;

  if (/^#[0-9a-f]{6}$/i.test(targetVal)) {
    document.getElementById('fs-color-native').value = targetVal;
    document.getElementById('fs-color-hex').value = targetVal;
    const { h, s, l } = hexToHsl(targetVal);
    document.getElementById('fs-h').value = h;
    document.getElementById('fs-s').value = s;
    document.getElementById('fs-l').value = l;
    document.getElementById('fs-h-val').textContent = `${h}°`;
    document.getElementById('fs-s-val').textContent = `${s}%`;
    document.getElementById('fs-l-val').textContent = `${l}%`;
  }

  if (primary) {
    document.getElementById('fs-stroke-w').value = Number(primary.strokeWidth || 0).toFixed(1);
    const opPct = Math.round((primary.opacity ?? 1) * 100);
    document.getElementById('fs-opacity').value = opPct;
    document.getElementById('fs-opacity-val').textContent = `${opPct}%`;
    document.getElementById('status-opacity').textContent = `O: ${opPct}%`;
  }

  const chipFill = document.getElementById('chip-fill');
  const chipStroke = document.getElementById('chip-stroke');
  chipFill.style.background = fillVal.startsWith('#') ? fillVal : (fillVal.startsWith('url(') ? 'linear-gradient(90deg,#38bdf8,#ec4899)' : 'transparent');
  chipStroke.style.background = strokeVal.startsWith('#') ? strokeVal : 'transparent';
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
    inp.step = String(step);
    inp.min = String(min);
    inp.max = String(max);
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

  if (state.tool === 'select') {
    addBadge(state.selectMode === 'rotate' ? 'Select (Rotate)' : 'Select (Scale)');
    const primaryId = state.selectedIds[0];
    let b = { x: 0, y: 0, width: 0, height: 0 };
    if (primaryId && state.session) {
      const bj = state.session.getObjectBBox(primaryId);
      if (bj && bj !== 'null') b = JSON.parse(bj);
    }
    const applyGeom = () => {
      if (!primaryId || !state.session) return;
      state.session.setObjectBBox(primaryId, Number(inX.value), Number(inY.value), Number(inW.value), Number(inH.value));
      state.refreshUI();
      state.render();
    };
    const inX = addNum('X:', b.x, 1, applyGeom);
    const inY = addNum('Y:', b.y, 1, applyGeom);
    const inW = addNum('W:', b.width, 1, applyGeom, 1);
    const inH = addNum('H:', b.height, 1, applyGeom, 1);
    if (!primaryId) { inX.disabled = inY.disabled = inW.disabled = inH.disabled = true; }
    addSep();
    addBtn(state.selectMode === 'scale' ? 'Mode: Scale ⇄ Rotate' : 'Mode: Rotate ⇄ Scale', () => {
      state.selectMode = state.selectMode === 'scale' ? 'rotate' : 'scale';
      renderToolControls(actions);
      state.render();
    }, state.selectMode === 'rotate');
  } else if (state.tool === 'node') {
    addBadge('Node Tool (2Geom)');
    addBtn('Object → Path', () => actions['obj-to-path']());
    addBtn('Simplify', () => actions['path-simplify']());
    addBtn('Reverse', () => actions['path-reverse']());
    addSep();
    addBtn('Make Smooth', () => {
      if (!state.selectedNode || !state.nodeEditId) return;
      const { subIdx, nodeIdx } = state.selectedNode;
      const sub = state.nodeSubpaths[subIdx];
      if (!sub) return;
      const n = sub.nodes[nodeIdx];
      const prev = sub.nodes[(nodeIdx - 1 + sub.nodes.length) % sub.nodes.length];
      const next = sub.nodes[(nodeIdx + 1) % sub.nodes.length];
      const dx = (next.x - prev.x) * 0.2;
      const dy = (next.y - prev.y) * 0.2;
      n.inX = n.x - dx; n.inY = n.y - dy;
      n.outX = n.x + dx; n.outY = n.y + dy;
      const newId = state.session.setPathD(state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.refreshUI();
      state.render();
    });
    addBtn('Make Corner', () => {
      if (!state.selectedNode || !state.nodeEditId) return;
      const { subIdx, nodeIdx } = state.selectedNode;
      const n = state.nodeSubpaths[subIdx]?.nodes[nodeIdx];
      if (!n) return;
      n.inX = n.x; n.inY = n.y; n.outX = n.x; n.outY = n.y;
      const newId = state.session.setPathD(state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.refreshUI();
      state.render();
    });
    addBtn('Delete Node', () => {
      if (!state.selectedNode || !state.nodeEditId) return;
      const { subIdx, nodeIdx } = state.selectedNode;
      const sub = state.nodeSubpaths[subIdx];
      if (!sub || sub.nodes.length <= 2) return;
      sub.nodes.splice(nodeIdx, 1);
      state.selectedNode = null;
      const newId = state.session.setPathD(state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
      if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
      state.refreshUI();
      state.render();
    });
    addSep();
    addBtn('Show Handles', () => {
      state.showNodeHandles = !state.showNodeHandles;
      renderToolControls(actions);
      state.render();
    }, state.showNodeHandles);
  } else if (state.tool === 'rect') {
    addBadge('Rectangle Tool');
    addNum('Corner Rx:', state.rectRx, 1, (v) => { state.rectRx = Math.max(0, v); }, 0, 200);
  } else if (state.tool === 'ellipse') {
    addBadge('Ellipse Tool');
    const hint = document.createElement('span');
    hint.className = 'tc-label';
    hint.textContent = 'Drag on canvas to draw ellipse (hold Shift for circle)';
    bar.appendChild(hint);
  } else if (state.tool === 'star') {
    addBadge('Star / Polygon Tool');
    addNum('Corners:', state.starPoints, 1, (v) => { state.starPoints = Math.max(3, Math.min(32, Math.round(v))); }, 3, 32);
    addNum('Spoke Ratio:', state.starRatio, 0.05, (v) => { state.starRatio = Math.max(0.1, Math.min(1, v)); }, 0.1, 1);
  } else if (state.tool === 'pen') {
    addBadge('Bezier Pen Tool');
    addNum('Stroke W:', state.defaultStrokeW, 0.5, (v) => { state.defaultStrokeW = Math.max(0.5, v); }, 0.5, 50);
    addBtn('Finish Path (Enter)', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    addBtn('Cancel (Esc)', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  } else if (state.tool === 'pencil') {
    addBadge('Freehand Pencil');
    addNum('Stroke W:', state.defaultStrokeW, 0.5, (v) => { state.defaultStrokeW = Math.max(0.5, v); }, 0.5, 50);
    addNum('Smoothing:', state.pencilSmooth * 1000, 1, (v) => { state.pencilSmooth = Math.max(0.0005, v / 1000); }, 0, 40);
  } else if (state.tool === 'text') {
    addBadge('Text Tool (Pango + HarfBuzz)');
    const sel = document.createElement('select');
    for (const f of ['Noto Sans', 'Noto Serif', 'Adwaita Mono']) {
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
  } else if (state.tool === 'dropper') {
    addBadge('Eyedropper');
    const hint = document.createElement('span');
    hint.className = 'tc-label';
    hint.textContent = 'Click canvas to pick Fill color (Shift+Click to pick Stroke color)';
    bar.appendChild(hint);
  } else if (state.tool === 'zoom') {
    addBadge('Zoom Tool');
    addBtn('1:1 (100%)', () => actions['zoom-100']());
    addBtn('Fit Page (5)', () => actions['zoom-fit']());
    addBtn('Zoom In (+)', () => actions['zoom-in']());
    addBtn('Zoom Out (−)', () => actions['zoom-out']());
  } else if (state.tool === 'pan') {
    addBadge('Pan Hand Tool');
    addBtn('Fit Page', () => actions['zoom-fit']());
  }
}

export function refreshUI(actions) {
  if (!state.session) return;
  state.objects = JSON.parse(state.session.listObjects());
  const validSet = new Set(state.objects.map((o) => o.id));
  state.selectedIds = state.selectedIds.filter((id) => validSet.has(id));

  // Sync document dimensions inputs
  document.getElementById('doc-w').value = Math.round(state.session.getWidth());
  document.getElementById('doc-h').value = Math.round(state.session.getHeight());

  // Sync boolean buttons
  const canBool = state.selectedIds.length === 2;
  document.querySelectorAll('.bool-btn').forEach((b) => { b.disabled = !canBool; });

  // Sync Layers & Objects tree
  const tree = document.getElementById('obj-list');
  const layerSelect = document.getElementById('status-layer-select');
  const activeLayer = state.session.getActiveLayer();
  tree.innerHTML = '';
  layerSelect.innerHTML = '';

  for (const obj of state.objects) {
    if (obj.isLayer) {
      const opt = document.createElement('option');
      opt.value = obj.id;
      opt.textContent = obj.label || obj.id;
      if (obj.id === activeLayer) opt.selected = true;
      layerSelect.appendChild(opt);
    }

    const row = document.createElement('div');
    row.className = 'obj-row'
      + (obj.isLayer ? ' layer-row' : '')
      + (obj.isLayer && obj.id === activeLayer ? ' active-layer' : '')
      + (state.selectedIds.includes(obj.id) ? ' selected' : '');
    row.style.paddingLeft = `${6 + obj.depth * 14}px`;

    // Visibility toggle
    const eye = document.createElement('button');
    eye.className = 'obj-eye' + (obj.visible ? '' : ' off');
    eye.textContent = obj.visible ? '👁' : '◌';
    eye.title = obj.visible ? 'Hide' : 'Show';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      state.session.setObjectVisible(obj.id, !obj.visible);
      state.refreshUI();
      state.render();
    });
    row.appendChild(eye);

    // Lock toggle
    const lock = document.createElement('button');
    lock.className = 'obj-lock' + (obj.locked ? ' on' : '');
    lock.textContent = obj.locked ? '🔒' : '·';
    lock.title = obj.locked ? 'Unlock' : 'Lock';
    lock.addEventListener('click', (e) => {
      e.stopPropagation();
      state.session.setObjectLocked(obj.id, !obj.locked);
      state.refreshUI();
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

    const tag = document.createElement('span');
    tag.className = 'obj-tag';
    tag.textContent = obj.isLayer ? 'layer' : obj.tag.replace(/^svg:/, '');
    row.appendChild(tag);

    row.addEventListener('click', (e) => {
      if (obj.isLayer) {
        state.session.setActiveLayer(obj.id);
        state.refreshUI();
        return;
      }
      if (e.shiftKey) {
        if (state.selectedIds.includes(obj.id)) {
          state.selectedIds = state.selectedIds.filter((x) => x !== obj.id);
        } else {
          state.selectedIds = [...state.selectedIds, obj.id];
        }
      } else {
        state.selectedIds = [obj.id];
      }
      if (state.tool === 'node') {
        state.nodeEditId = state.selectedIds[0] || null;
        state.nodeSubpaths = state.nodeEditId ? JSON.parse(state.session.getPathNodes(state.nodeEditId)) : [];
        state.selectedNode = null;
      }
      state.refreshUI();
      state.render();
    });

    row.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const next = prompt('Rename object / layer:', obj.label || obj.id);
      if (next && next.trim()) {
        state.session.setObjectLabel(obj.id, next.trim());
        state.refreshUI();
      }
    });

    tree.appendChild(row);
  }

  // Keep node editor synced if active
  if (state.tool === 'node' && state.nodeEditId && validSet.has(state.nodeEditId)) {
    state.nodeSubpaths = JSON.parse(state.session.getPathNodes(state.nodeEditId));
  }

  syncFillStrokeControls();
  renderToolControls(actions);

  if (state.activeDialog === 'xml') {
    document.getElementById('xml-editor').value = state.session.exportSvg();
  }
}
