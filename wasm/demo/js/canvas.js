// Interactive Canvas Viewport, Live Pixel Rulers, Overlays & All 11 Tools (Pure JS)
import { state, subpathsToSvgD } from './state.js';
import { applyStyleToSelection } from './dialogs.js';

const TOOL_HINTS = {
  select: 'Select (S): Click to select, drag to move, drag empty area for marquee, click again for Rotate handles.',
  node: 'Node Tool (N): Click a path/shape to show 2Geom Bezier nodes. Drag squares (anchors) or circles (handles).',
  rect: 'Rectangle (R): Drag on canvas to draw a rectangle (hold Shift for square).',
  ellipse: 'Ellipse (E): Drag on canvas to draw an ellipse (hold Shift for circle).',
  star: 'Star / Polygon (*): Drag from center outward to draw a star.',
  pen: 'Bezier Pen (B): Click to add points, click+drag for curves, click start node to close, Enter/double-click to finish.',
  pencil: 'Freehand Pencil (P): Drag to draw a freehand stroke (auto-smoothed with Inkscape Livarot simplify).',
  text: 'Text Tool (T): Click canvas to place new text (or click existing text to edit it).',
  dropper: 'Eyedropper (D): Click canvas to pick Fill color (Shift+Click for Stroke color).',
  zoom: 'Zoom Tool (Z): Click to zoom in, Shift+Click to zoom out.',
  pan: 'Pan Tool (Space): Drag canvas to pan. Scroll wheel to zoom.',
};

export function initCanvas(actions) {
  const canvas = document.getElementById('inkscape-canvas');
  const ctx = canvas.getContext('2d');
  const viewportEl = document.getElementById('viewport');
  const rulerH = document.getElementById('ruler-h');
  const rulerV = document.getElementById('ruler-v');
  const inlineBox = document.getElementById('inline-text-box');
  const inlineInput = document.getElementById('inline-text-input');
  const inlineOk = document.getElementById('inline-text-ok');

  let cursorScreen = null;
  let drag = null;
  let inlineTextTarget = null; // { mode: 'new'|'edit', x, y, id? }

  const s2dX = (sx) => (sx - state.panX) / state.zoom;
  const s2dY = (sy) => (sy - state.panY) / state.zoom;
  const d2sX = (dx) => state.panX + dx * state.zoom;
  const d2sY = (dy) => state.panY + dy * state.zoom;
  const snapVal = (v) => (state.snapGrid ? Math.round(v / state.gridStep) * state.gridStep : v);

  function resizeCanvases() {
    const rect = viewportEl.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (state.showRulers) {
      if (rulerH.width !== w || rulerH.height !== 20) { rulerH.width = w; rulerH.height = 20; }
      if (rulerV.width !== 20 || rulerV.height !== h) { rulerV.width = 20; rulerV.height = h; }
    }
  }

  function drawRulers() {
    if (!state.showRulers) return;
    const stepCandidates = [5, 10, 20, 25, 50, 100, 200, 500, 1000];
    let major = 100;
    for (const c of stepCandidates) {
      if (c * state.zoom >= 55) { major = c; break; }
    }
    const minor = major / 5;

    // Horizontal ruler
    const hctx = rulerH.getContext('2d');
    const hw = rulerH.width;
    hctx.fillStyle = '#222222';
    hctx.fillRect(0, 0, hw, 20);
    hctx.strokeStyle = '#555555';
    hctx.fillStyle = '#9a9a9a';
    hctx.font = '9px system-ui, sans-serif';
    const startX = Math.floor(s2dX(0) / minor) * minor;
    const endX = s2dX(hw);
    hctx.beginPath();
    for (let x = startX; x <= endX; x += minor) {
      const sx = Math.round(d2sX(x)) + 0.5;
      const isMajor = Math.abs(x % major) < 1e-4;
      hctx.moveTo(sx, isMajor ? 5 : 13);
      hctx.lineTo(sx, 20);
      if (isMajor) hctx.fillText(String(Math.round(x)), sx + 3, 11);
    }
    hctx.stroke();
    if (cursorScreen) {
      hctx.strokeStyle = '#38bdf8';
      hctx.beginPath();
      hctx.moveTo(cursorScreen.x + 0.5, 0);
      hctx.lineTo(cursorScreen.x + 0.5, 20);
      hctx.stroke();
    }

    // Vertical ruler
    const vctx = rulerV.getContext('2d');
    const vh = rulerV.height;
    vctx.fillStyle = '#222222';
    vctx.fillRect(0, 0, 20, vh);
    vctx.strokeStyle = '#555555';
    vctx.fillStyle = '#9a9a9a';
    vctx.font = '9px system-ui, sans-serif';
    const startY = Math.floor(s2dY(0) / minor) * minor;
    const endY = s2dY(vh);
    vctx.beginPath();
    for (let y = startY; y <= endY; y += minor) {
      const sy = Math.round(d2sY(y)) + 0.5;
      const isMajor = Math.abs(y % major) < 1e-4;
      vctx.moveTo(isMajor ? 5 : 13, sy);
      vctx.lineTo(20, sy);
      if (isMajor) {
        vctx.save();
        vctx.translate(11, sy + 3);
        vctx.rotate(-Math.PI / 2);
        vctx.fillText(String(Math.round(y)), 0, 0);
        vctx.restore();
      }
    }
    vctx.stroke();
    if (cursorScreen) {
      vctx.strokeStyle = '#38bdf8';
      vctx.beginPath();
      vctx.moveTo(0, cursorScreen.y + 0.5);
      vctx.lineTo(20, cursorScreen.y + 0.5);
      vctx.stroke();
    }
  }

  function getSelectionUnionBBox() {
    if (!state.session || !state.selectedIds.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of state.selectedIds) {
      const bj = state.session.getObjectBBox(id);
      if (!bj || bj === 'null') continue;
      const b = JSON.parse(bj);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    }
    if (!isFinite(minX)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  function getScaleHandles(b) {
    const sx = d2sX(b.x), sy = d2sY(b.y), sw = b.width * state.zoom, sh = b.height * state.zoom;
    return [
      { id: 'nw', x: sx,          y: sy,          ax: b.x + b.width, ay: b.y + b.height, cursor: 'nwse-resize' },
      { id: 'n',  x: sx + sw / 2, y: sy,          ax: b.x + b.width / 2, ay: b.y + b.height, cursor: 'ns-resize' },
      { id: 'ne', x: sx + sw,     y: sy,          ax: b.x,           ay: b.y + b.height, cursor: 'nesw-resize' },
      { id: 'e',  x: sx + sw,     y: sy + sh / 2, ax: b.x,           ay: b.y + b.height / 2, cursor: 'ew-resize' },
      { id: 'se', x: sx + sw,     y: sy + sh,     ax: b.x,           ay: b.y, cursor: 'nwse-resize' },
      { id: 's',  x: sx + sw / 2, y: sy + sh,     ax: b.x + b.width / 2, ay: b.y, cursor: 'ns-resize' },
      { id: 'sw', x: sx,          y: sy + sh,     ax: b.x + b.width, ay: b.y, cursor: 'nesw-resize' },
      { id: 'w',  x: sx,          y: sy + sh / 2, ax: b.x + b.width, ay: b.y + b.height / 2, cursor: 'ew-resize' },
    ];
  }

  function drawOverlays() {
    ctx.save();

    // 1. Optional Page Grid
    if (state.showGrid && state.session) {
      const dw = state.session.getWidth();
      const dh = state.session.getHeight();
      const step = state.gridStep;
      const px0 = d2sX(0), py0 = d2sY(0), pw = dw * state.zoom, ph = dh * state.zoom;
      ctx.save();
      ctx.beginPath();
      ctx.rect(px0, py0, pw, ph);
      ctx.clip();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= dw; x += step) {
        const sx = Math.round(d2sX(x)) + 0.5;
        ctx.moveTo(sx, py0);
        ctx.lineTo(sx, py0 + ph);
      }
      for (let y = 0; y <= dh; y += step) {
        const sy = Math.round(d2sY(y)) + 0.5;
        ctx.moveTo(px0, sy);
        ctx.lineTo(px0 + pw, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 2. Select tool overlays (BBox + 8 scale handles or 4 corner rotate handles)
    if (state.tool === 'select' && state.selectedIds.length > 0) {
      const b = getSelectionUnionBBox();
      if (b) {
        const sx = d2sX(b.x), sy = d2sY(b.y), sw = b.width * state.zoom, sh = b.height * state.zoom;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.setLineDash([]);

        if (state.selectMode === 'scale') {
          const handles = getScaleHandles(b);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#0284c7';
          ctx.lineWidth = 1.4;
          for (const h of handles) {
            ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
            ctx.strokeRect(h.x - 4, h.y - 4, 8, 8);
          }
        } else {
          // Rotate mode: corner circular handles + center pivot crosshair
          const corners = [
            [sx, sy], [sx + sw, sy], [sx + sw, sy + sh], [sx, sy + sh]
          ];
          ctx.fillStyle = '#38bdf8';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.4;
          for (const [cx, cy] of corners) {
            ctx.beginPath();
            ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          // Center rotation pivot crosshair
          const mx = sx + sw / 2, my = sy + sh / 2;
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.moveTo(mx - 6, my); ctx.lineTo(mx + 6, my);
          ctx.moveTo(mx, my - 6); ctx.lineTo(mx, my + 6);
          ctx.stroke();
        }
      }
    }

    // 3. Node Tool overlays (2Geom Bezier paths + anchor squares + handle circles)
    if (state.tool === 'node' && state.nodeSubpaths.length > 0) {
      // Draw crisp path skeleton
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      for (const sub of state.nodeSubpaths) {
        const ns = sub.nodes;
        if (ns.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(d2sX(ns[0].x), d2sY(ns[0].y));
        for (let i = 0; i < ns.length - 1; i++) {
          const a = ns[i], b = ns[i + 1];
          ctx.bezierCurveTo(d2sX(a.outX), d2sY(a.outY), d2sX(b.inX), d2sY(b.inY), d2sX(b.x), d2sY(b.y));
        }
        if (sub.closed) {
          const a = ns[ns.length - 1], b = ns[0];
          ctx.bezierCurveTo(d2sX(a.outX), d2sY(a.outY), d2sX(b.inX), d2sY(b.inY), d2sX(b.x), d2sY(b.y));
        }
        ctx.stroke();
      }

      // Draw handles and anchor nodes
      for (let s = 0; s < state.nodeSubpaths.length; s++) {
        const ns = state.nodeSubpaths[s].nodes;
        for (let i = 0; i < ns.length; i++) {
          const n = ns[i];
          const nx = d2sX(n.x), ny = d2sY(n.y);
          const isSel = state.selectedNode && state.selectedNode.subIdx === s && state.selectedNode.nodeIdx === i;

          if (state.showNodeHandles) {
            const drawHandle = (hx, hy) => {
              if (Math.hypot(hx - nx, hy - ny) < 2) return;
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(nx, ny);
              ctx.lineTo(hx, hy);
              ctx.stroke();
              ctx.fillStyle = isSel ? '#facc15' : '#38bdf8';
              ctx.strokeStyle = '#0f172a';
              ctx.beginPath();
              ctx.arc(hx, hy, 4, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            };
            drawHandle(d2sX(n.inX), d2sY(n.inY));
            drawHandle(d2sX(n.outX), d2sY(n.outY));
          }

          ctx.fillStyle = isSel ? '#facc15' : '#ffffff';
          ctx.strokeStyle = isSel ? '#b45309' : '#0284c7';
          ctx.lineWidth = 1.5;
          ctx.fillRect(nx - 4.5, ny - 4.5, 9, 9);
          ctx.strokeRect(nx - 4.5, ny - 4.5, 9, 9);
        }
      }
    }

    // 4. Pen Tool live preview
    if (state.tool === 'pen' && state.penPoints.length > 0) {
      const pts = state.penPoints;
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(d2sX(pts[0].x), d2sY(pts[0].y));
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        ctx.bezierCurveTo(d2sX(a.outX), d2sY(a.outY), d2sX(b.inX), d2sY(b.inY), d2sX(b.x), d2sY(b.y));
      }
      if (state.penCursor) {
        const last = pts[pts.length - 1];
        ctx.bezierCurveTo(d2sX(last.outX), d2sY(last.outY), d2sX(state.penCursor.x), d2sY(state.penCursor.y), d2sX(state.penCursor.x), d2sY(state.penCursor.y));
      }
      ctx.stroke();

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const px = d2sX(p.x), py = d2sY(p.y);
        ctx.fillStyle = i === 0 ? '#ef4444' : '#ffffff';
        ctx.strokeStyle = '#0f172a';
        ctx.fillRect(px - 4, py - 4, 8, 8);
        ctx.strokeRect(px - 4, py - 4, 8, 8);
      }
    }

    // 5. Active drag preview (marquee, rect, ellipse, star, pencil)
    if (drag) {
      if (drag.kind === 'marquee') {
        const x = Math.min(drag.startX, drag.curX);
        const y = Math.min(drag.startY, drag.curY);
        const w = Math.abs(drag.curX - drag.startX);
        const h = Math.abs(drag.curY - drag.startY);
        ctx.fillStyle = 'rgba(53, 132, 228, 0.16)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
      } else if (drag.kind === 'draw-rect' || drag.kind === 'draw-ellipse') {
        const x0 = d2sX(Math.min(drag.dx0, drag.dx1));
        const y0 = d2sY(Math.min(drag.dy0, drag.dy1));
        const w = Math.abs(drag.dx1 - drag.dx0) * state.zoom;
        const h = Math.abs(drag.dy1 - drag.dy0) * state.zoom;
        ctx.strokeStyle = '#38bdf8';
        ctx.fillStyle = 'rgba(53, 132, 228, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        if (drag.kind === 'draw-rect') {
          ctx.fillRect(x0, y0, w, h);
          ctx.strokeRect(x0, y0, w, h);
        } else {
          ctx.beginPath();
          ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.setLineDash([]);
      } else if (drag.kind === 'draw-star') {
        const r = Math.hypot(drag.dx1 - drag.dx0, drag.dy1 - drag.dy0);
        const rIn = r * state.starRatio;
        const pts = state.starPoints;
        ctx.strokeStyle = '#38bdf8';
        ctx.fillStyle = 'rgba(250, 204, 21, 0.28)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < pts * 2; i++) {
          const rad = i % 2 === 0 ? r : rIn;
          const a = (i * Math.PI) / pts - Math.PI / 2;
          const sx = d2sX(drag.dx0 + rad * Math.cos(a));
          const sy = d2sY(drag.dy0 + rad * Math.sin(a));
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (drag.kind === 'pencil' && drag.pts.length > 1) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(1.5, state.defaultStrokeW * state.zoom);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(d2sX(drag.pts[0][0]), d2sY(drag.pts[0][1]));
        for (let i = 1; i < drag.pts.length; i++) {
          ctx.lineTo(d2sX(drag.pts[i][0]), d2sY(drag.pts[i][1]));
        }
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  function render() {
    if (!state.session) return;
    resizeCanvases();
    const t0 = performance.now();
    const view = state.session.renderViewport(canvas.width, canvas.height, state.panX, state.panY, state.zoom, state.checkerboard);
    const copy = new Uint8ClampedArray(view.length);
    copy.set(view);
    state.lastFrameRgba = copy;
    state.lastFrameW = canvas.width;
    state.lastFrameH = canvas.height;
    ctx.putImageData(new ImageData(copy, canvas.width, canvas.height), 0, 0);
    const dt = performance.now() - t0;

    drawOverlays();
    drawRulers();

    document.getElementById('status-render').textContent = `${dt.toFixed(1)} ms`;
    const zSel = document.getElementById('status-zoom-select');
    const pct = Math.round(state.zoom * 100);
    const match = Array.from(zSel.options).find((o) => Math.abs(Number(o.value) * 100 - pct) < 1);
    if (match) zSel.value = match.value;
  }

  function fitPage() {
    if (!state.session) return;
    resizeCanvases();
    const dw = state.session.getWidth() || 800;
    const dh = state.session.getHeight() || 600;
    const pad = 42;
    state.zoom = Math.max(0.1, Math.min((canvas.width - pad * 2) / dw, (canvas.height - pad * 2) / dh, 2.0));
    state.panX = Math.round((canvas.width - dw * state.zoom) / 2);
    state.panY = Math.round((canvas.height - dh * state.zoom) / 2);
    render();
  }

  function setTool(nextTool) {
    // Commit pending pen path if leaving pen tool
    if (state.tool === 'pen' && nextTool !== 'pen' && state.penPoints.length >= 2) {
      finishPenPath(false);
    }
    state.tool = nextTool;
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === nextTool));

    if (nextTool === 'node') {
      state.nodeEditId = state.selectedIds[0] || null;
      state.nodeSubpaths = (state.nodeEditId && state.session) ? JSON.parse(state.session.getPathNodes(state.nodeEditId)) : [];
      state.selectedNode = null;
    } else {
      state.nodeEditId = null;
      state.nodeSubpaths = [];
      state.selectedNode = null;
    }

    const cursors = {
      select: 'default', node: 'crosshair', rect: 'crosshair', ellipse: 'crosshair',
      star: 'crosshair', pen: 'crosshair', pencil: 'crosshair', text: 'text',
      dropper: 'copy', zoom: 'zoom-in', pan: 'grab',
    };
    canvas.style.cursor = cursors[nextTool] || 'default';
    state.setStatus(TOOL_HINTS[nextTool] || '');
    state.refreshUI();
    render();
  }

  function finishPenPath(closed) {
    if (!state.session || state.penPoints.length < 2) {
      state.penPoints = [];
      render();
      return;
    }
    const d = subpathsToSvgD([{ closed, nodes: state.penPoints }]);
    const fill = closed ? state.defaultFill : 'none';
    const id = state.session.addPath(d, fill, state.defaultStroke, state.defaultStrokeW);
    state.penPoints = [];
    state.penCursor = null;
    if (id) state.selectedIds = [id];
    state.refreshUI();
    render();
    state.setStatus(`Created Bezier path #${id}`);
  }

  // Inline text commit
  function commitInlineText() {
    if (!inlineTextTarget || !state.session) return;
    const text = inlineInput.value.trim();
    inlineBox.classList.add('hidden');
    if (text) {
      if (inlineTextTarget.mode === 'edit' && inlineTextTarget.id) {
        state.session.setTextContent(inlineTextTarget.id, text);
        state.selectedIds = [inlineTextTarget.id];
      } else {
        const id = state.session.addText(inlineTextTarget.x, inlineTextTarget.y, text, state.textSize, state.textFont, state.defaultFill);
        if (id) {
          if (state.textBold) state.session.setStyleProperty(id, 'font-weight', 'bold');
          if (state.textItalic) state.session.setStyleProperty(id, 'font-style', 'italic');
          state.selectedIds = [id];
        }
      }
      state.refreshUI();
      render();
    }
    inlineTextTarget = null;
  }

  inlineOk.addEventListener('click', commitInlineText);
  inlineInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitInlineText(); }
    if (e.key === 'Escape') { inlineBox.classList.add('hidden'); inlineTextTarget = null; }
  });

  // Node tool hit-testing helper
  function hitTestNodeOrHandle(sx, sy) {
    const tol = 8;
    // Check handles first
    if (state.showNodeHandles) {
      for (let s = 0; s < state.nodeSubpaths.length; s++) {
        const ns = state.nodeSubpaths[s].nodes;
        for (let i = 0; i < ns.length; i++) {
          const n = ns[i];
          if (Math.hypot(d2sX(n.inX) - sx, d2sY(n.inY) - sy) <= tol && Math.hypot(d2sX(n.inX) - d2sX(n.x), d2sY(n.inY) - d2sY(n.y)) > 2) {
            return { part: 'in', subIdx: s, nodeIdx: i };
          }
          if (Math.hypot(d2sX(n.outX) - sx, d2sY(n.outY) - sy) <= tol && Math.hypot(d2sX(n.outX) - d2sX(n.x), d2sY(n.outY) - d2sY(n.y)) > 2) {
            return { part: 'out', subIdx: s, nodeIdx: i };
          }
        }
      }
    }
    // Then check anchors
    for (let s = 0; s < state.nodeSubpaths.length; s++) {
      const ns = state.nodeSubpaths[s].nodes;
      for (let i = 0; i < ns.length; i++) {
        const n = ns[i];
        if (Math.hypot(d2sX(n.x) - sx, d2sY(n.y) - sy) <= tol) {
          return { part: 'anchor', subIdx: s, nodeIdx: i };
        }
      }
    }
    return null;
  }

  // Pointer Events
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.session) return;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const dx = snapVal(s2dX(sx));
    const dy = snapVal(s2dY(sy));

    // Middle mouse or Pan tool
    if (state.tool === 'pan' || e.button === 1) {
      drag = { kind: 'pan', startX: sx, startY: sy, origPanX: state.panX, origPanY: state.panY };
      canvas.style.cursor = 'grabbing';
      return;
    }

    if (state.tool === 'zoom') {
      const factor = e.shiftKey || e.button === 2 ? 1 / 1.4 : 1.4;
      const nz = Math.min(16, Math.max(0.1, state.zoom * factor));
      state.panX = sx - ((sx - state.panX) / state.zoom) * nz;
      state.panY = sy - ((sy - state.panY) / state.zoom) * nz;
      state.zoom = nz;
      render();
      return;
    }

    if (state.tool === 'dropper') {
      if (state.lastFrameRgba) {
        const px = Math.max(0, Math.min(state.lastFrameW - 1, Math.floor(sx)));
        const py = Math.max(0, Math.min(state.lastFrameH - 1, Math.floor(sy)));
        const idx = (py * state.lastFrameW + px) * 4;
        const r = state.lastFrameRgba[idx];
        const g = state.lastFrameRgba[idx + 1];
        const b = state.lastFrameRgba[idx + 2];
        const hex = '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
        const prop = e.shiftKey ? 'stroke' : 'fill';
        if (prop === 'fill') state.defaultFill = hex;
        else state.defaultStroke = hex;
        applyStyleToSelection(prop, hex, true);
        state.setStatus(`Picked ${hex} -> ${prop}`);
      }
      return;
    }

    if (state.tool === 'text') {
      const hit = state.session.pickAt(sx, sy, state.panX, state.panY, state.zoom);
      const hitObj = state.objects.find((o) => o.id === hit);
      inlineBox.style.left = `${Math.min(canvas.width - 270, Math.max(8, sx))}px`;
      inlineBox.style.top = `${Math.min(canvas.height - 40, Math.max(8, sy - 16))}px`;
      inlineBox.classList.remove('hidden');
      if (hitObj && hitObj.isText) {
        inlineTextTarget = { mode: 'edit', id: hit, x: dx, y: dy };
        inlineInput.value = state.session.getTextContent(hit);
      } else {
        inlineTextTarget = { mode: 'new', x: dx, y: dy };
        inlineInput.value = '';
      }
      inlineInput.focus();
      inlineInput.select();
      return;
    }

    if (state.tool === 'rect' || state.tool === 'ellipse' || state.tool === 'star') {
      drag = { kind: `draw-${state.tool}`, dx0: dx, dy0: dy, dx1: dx, dy1: dy };
      return;
    }

    if (state.tool === 'pencil') {
      drag = { kind: 'pencil', pts: [[dx, dy]] };
      return;
    }

    if (state.tool === 'pen') {
      // Close if clicking near starting point
      if (state.penPoints.length >= 3) {
        const p0 = state.penPoints[0];
        if (Math.hypot(d2sX(p0.x) - sx, d2sY(p0.y) - sy) < 10) {
          finishPenPath(true);
          return;
        }
      }
      const pt = { x: dx, y: dy, inX: dx, inY: dy, outX: dx, outY: dy };
      state.penPoints.push(pt);
      drag = { kind: 'pen-handle', pt };
      render();
      return;
    }

    if (state.tool === 'node') {
      const hitNode = hitTestNodeOrHandle(sx, sy);
      if (hitNode) {
        state.selectedNode = { subIdx: hitNode.subIdx, nodeIdx: hitNode.nodeIdx };
        drag = { kind: 'node-drag', ...hitNode, moved: false };
        state.refreshUI();
        render();
        return;
      }
      // Otherwise pick a shape to enter node edit
      const picked = state.session.pickAt(sx, sy, state.panX, state.panY, state.zoom);
      if (picked) {
        state.selectedIds = [picked];
        state.nodeEditId = picked;
        state.nodeSubpaths = JSON.parse(state.session.getPathNodes(picked));
        state.selectedNode = null;
        state.refreshUI();
        render();
      }
      return;
    }

    // Select tool
    if (state.tool === 'select') {
      const b = getSelectionUnionBBox();
      if (b && state.selectedIds.length > 0) {
        if (state.selectMode === 'scale') {
          for (const h of getScaleHandles(b)) {
            if (Math.hypot(h.x - sx, h.y - sy) <= 7) {
              drag = { kind: 'scale', handle: h, lastX: sx, lastY: sy, origBBox: b, moved: false };
              return;
            }
          }
        } else {
          const sx0 = d2sX(b.x), sy0 = d2sY(b.y), sw = b.width * state.zoom, sh = b.height * state.zoom;
          const corners = [[sx0, sy0], [sx0 + sw, sy0], [sx0 + sw, sy0 + sh], [sx0, sy0 + sh]];
          for (const [cx, cy] of corners) {
            if (Math.hypot(cx - sx, cy - sy) <= 9) {
              const mx = sx0 + sw / 2, my = sy0 + sh / 2;
              drag = { kind: 'rotate', cx: mx, cy: my, lastAngle: Math.atan2(sy - my, sx - mx), moved: false };
              return;
            }
          }
        }
      }

      const picked = state.session.pickAt(sx, sy, state.panX, state.panY, state.zoom);
      if (picked) {
        const alreadySingle = state.selectedIds.length === 1 && state.selectedIds[0] === picked;
        if (e.shiftKey) {
          if (state.selectedIds.includes(picked)) {
            state.selectedIds = state.selectedIds.filter((x) => x !== picked);
          } else {
            state.selectedIds = [...state.selectedIds, picked];
          }
          state.selectMode = 'scale';
        } else if (!state.selectedIds.includes(picked)) {
          state.selectedIds = [picked];
          state.selectMode = 'scale';
        }
        drag = { kind: 'move', ids: [...state.selectedIds], lastDocX: dx, lastDocY: dy, moved: false, toggleRotateOnClick: alreadySingle && !e.shiftKey };
        state.refreshUI();
        render();
      } else {
        if (!e.shiftKey) state.selectedIds = [];
        state.selectMode = 'scale';
        drag = { kind: 'marquee', startX: sx, startY: sy, curX: sx, curY: sy };
        state.refreshUI();
        render();
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    cursorScreen = { x: sx, y: sy };
    const dx = s2dX(sx), dy = s2dY(sy);
    document.getElementById('status-cursor').textContent = `X: ${dx.toFixed(0)}  Y: ${dy.toFixed(0)}`;

    if (!drag) {
      if (state.tool === 'pen' && state.penPoints.length > 0) {
        state.penCursor = { x: snapVal(dx), y: snapVal(dy) };
        render();
      } else {
        drawRulers();
      }
      return;
    }

    if (drag.kind === 'pan') {
      state.panX = drag.origPanX + (sx - drag.startX);
      state.panY = drag.origPanY + (sy - drag.startY);
      render();
    } else if (drag.kind === 'marquee') {
      drag.curX = sx;
      drag.curY = sy;
      render();
    } else if (drag.kind === 'move') {
      const sdx = snapVal(dx), sdy = snapVal(dy);
      const mx = sdx - drag.lastDocX;
      const my = sdy - drag.lastDocY;
      if (Math.abs(mx) > 0.25 || Math.abs(my) > 0.25) {
        for (const id of drag.ids) state.session.translateObjectLive(id, mx, my);
        drag.lastDocX = sdx;
        drag.lastDocY = sdy;
        drag.moved = true;
        render();
      }
    } else if (drag.kind === 'scale') {
      const b = getSelectionUnionBBox();
      if (!b) return;
      const h = drag.handle;
      const curDocX = snapVal(dx), curDocY = snapVal(dy);
      let scaleX = 1, scaleY = 1;
      if (h.id.includes('e')) scaleX = Math.max(0.05, (curDocX - h.ax) / Math.max(1, b.width));
      if (h.id.includes('w')) scaleX = Math.max(0.05, (h.ax - curDocX) / Math.max(1, b.width));
      if (h.id.includes('s')) scaleY = Math.max(0.05, (curDocY - h.ay) / Math.max(1, b.height));
      if (h.id.includes('n')) scaleY = Math.max(0.05, (h.ay - curDocY) / Math.max(1, b.height));
      if (e.shiftKey && h.id.length === 2) {
        const u = (scaleX + scaleY) / 2;
        scaleX = scaleY = u;
      }
      if (Math.abs(scaleX - 1) > 0.005 || Math.abs(scaleY - 1) > 0.005) {
        for (const id of state.selectedIds) {
          state.session.scaleObjectAbout(id, scaleX, scaleY, h.ax, h.ay, false);
        }
        drag.moved = true;
        render();
      }
    } else if (drag.kind === 'rotate') {
      const ang = Math.atan2(sy - drag.cy, sx - drag.cx);
      const deg = ((ang - drag.lastAngle) * 180) / Math.PI;
      if (Math.abs(deg) > 0.2) {
        for (const id of state.selectedIds) state.session.rotateObjectLive(id, deg);
        drag.lastAngle = ang;
        drag.moved = true;
        render();
      }
    } else if (drag.kind === 'node-drag') {
      const n = state.nodeSubpaths[drag.subIdx]?.nodes[drag.nodeIdx];
      if (!n) return;
      const sdx = snapVal(dx), sdy = snapVal(dy);
      if (drag.part === 'anchor') {
        const ddx = sdx - n.x, ddy = sdy - n.y;
        n.x = sdx; n.y = sdy;
        n.inX += ddx; n.inY += ddy;
        n.outX += ddx; n.outY += ddy;
      } else if (drag.part === 'in') {
        n.inX = sdx; n.inY = sdy;
        if (!e.shiftKey) { n.outX = 2 * n.x - sdx; n.outY = 2 * n.y - sdy; }
      } else if (drag.part === 'out') {
        n.outX = sdx; n.outY = sdy;
        if (!e.shiftKey) { n.inX = 2 * n.x - sdx; n.inY = 2 * n.y - sdy; }
      }
      const newId = state.session.setPathD(state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), false);
      if (newId && newId !== state.nodeEditId) {
        state.nodeEditId = newId;
        state.selectedIds = [newId];
      }
      drag.moved = true;
      render();
    } else if (drag.kind === 'pen-handle') {
      const sdx = snapVal(dx), sdy = snapVal(dy);
      drag.pt.outX = sdx;
      drag.pt.outY = sdy;
      drag.pt.inX = 2 * drag.pt.x - sdx;
      drag.pt.inY = 2 * drag.pt.y - sdy;
      render();
    } else if (drag.kind === 'draw-rect' || drag.kind === 'draw-ellipse' || drag.kind === 'draw-star') {
      let tx = snapVal(dx), ty = snapVal(dy);
      if (e.shiftKey && drag.kind !== 'draw-star') {
        const side = Math.max(Math.abs(tx - drag.dx0), Math.abs(ty - drag.dy0));
        tx = drag.dx0 + Math.sign(tx - drag.dx0 || 1) * side;
        ty = drag.dy0 + Math.sign(ty - drag.dy0 || 1) * side;
      }
      drag.dx1 = tx;
      drag.dy1 = ty;
      render();
    } else if (drag.kind === 'pencil') {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(dx - last[0], dy - last[1]) > 2.5) {
        drag.pts.push([dx, dy]);
        render();
      }
    }
  });

  canvas.addEventListener('pointerup', () => {
    if (!drag) return;
    const finished = drag;
    drag = null;

    if (finished.kind === 'pan') {
      canvas.style.cursor = state.tool === 'pan' ? 'grab' : 'default';
    } else if (finished.kind === 'move') {
      if (finished.moved) {
        state.session.commitUndo('Move object');
        state.refreshUI();
      } else if (finished.toggleRotateOnClick) {
        state.selectMode = state.selectMode === 'scale' ? 'rotate' : 'scale';
        state.refreshUI();
        render();
      }
    } else if (finished.kind === 'scale' && finished.moved) {
      state.session.commitUndo('Scale object');
      state.refreshUI();
    } else if (finished.kind === 'rotate' && finished.moved) {
      state.session.commitUndo('Rotate object');
      state.refreshUI();
    } else if (finished.kind === 'node-drag' && finished.moved) {
      state.session.commitUndo('Edit path nodes');
      state.refreshUI();
    } else if (finished.kind === 'marquee') {
      const x = s2dX(Math.min(finished.startX, finished.curX));
      const y = s2dY(Math.min(finished.startY, finished.curY));
      const w = Math.abs(finished.curX - finished.startX) / state.zoom;
      const h = Math.abs(finished.curY - finished.startY) / state.zoom;
      if (w > 3 && h > 3) {
        state.selectedIds = JSON.parse(state.session.pickInRect(x, y, w, h));
      }
      state.refreshUI();
      render();
    } else if (finished.kind === 'draw-rect') {
      const x = Math.min(finished.dx0, finished.dx1);
      const y = Math.min(finished.dy0, finished.dy1);
      const w = Math.abs(finished.dx1 - finished.dx0);
      const h = Math.abs(finished.dy1 - finished.dy0);
      if (w > 2 && h > 2) {
        const id = state.session.addRect(x, y, w, h, state.rectRx, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.refreshUI();
      }
      render();
    } else if (finished.kind === 'draw-ellipse') {
      const x = Math.min(finished.dx0, finished.dx1);
      const y = Math.min(finished.dy0, finished.dy1);
      const rx = Math.abs(finished.dx1 - finished.dx0) / 2;
      const ry = Math.abs(finished.dy1 - finished.dy0) / 2;
      if (rx > 1.5 && ry > 1.5) {
        const id = state.session.addEllipse(x + rx, y + ry, rx, ry, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.refreshUI();
      }
      render();
    } else if (finished.kind === 'draw-star') {
      const r = Math.hypot(finished.dx1 - finished.dx0, finished.dy1 - finished.dy0);
      if (r > 4) {
        const id = state.session.addStar(finished.dx0, finished.dy0, r, r * state.starRatio, state.starPoints, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.refreshUI();
      }
      render();
    } else if (finished.kind === 'pencil') {
      if (finished.pts.length >= 2) {
        const d = finished.pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        const id = state.session.addPath(d, 'none', state.defaultStroke, state.defaultStrokeW);
        if (id) {
          if (state.pencilSmooth > 0) state.session.simplifyPath(id, state.pencilSmooth);
          state.selectedIds = [id];
          state.refreshUI();
        }
      }
      render();
    }
  });

  canvas.addEventListener('dblclick', () => {
    if (state.tool === 'pen' && state.penPoints.length >= 2) {
      finishPenPath(false);
    } else if (state.tool === 'select' && state.selectedIds.length === 1) {
      const obj = state.objects.find((o) => o.id === state.selectedIds[0]);
      if (obj && obj.isShape) setTool('node');
    }
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nz = Math.min(16, Math.max(0.1, state.zoom * factor));
    state.panX = mx - ((mx - state.panX) / state.zoom) * nz;
    state.panY = my - ((my - state.panY) / state.zoom) * nz;
    state.zoom = nz;
    render();
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (state.tool === 'pen') {
      if (e.key === 'Enter') { e.preventDefault(); finishPenPath(false); }
      if (e.key === 'Escape') { state.penPoints = []; state.penCursor = null; render(); }
    }
  });

  window.addEventListener('resize', render);

  state.render = render;
  state.fitPage = fitPage;
  state.setTool = setTool;
}
