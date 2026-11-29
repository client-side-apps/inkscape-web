// Interactive Canvas Viewport, Live Rulers, Guides, Smart Snapping, Dirty-Rect Blit, Touch/Stylus & 21 Tools (Pure JS)
import { state, subpathsToSvgD, polylineToRibbonD } from './state.js';
import { applyStyleToSelection } from './dialogs.js';
import { floodFillToMask } from './pro-tools.js';
import { parseDxfToSvg, importPdfOrAiToSvg } from './importers.js';

const TOOL_HINTS = {
  select: 'Select (S): Click/drag to move, drag empty area for marquee, double-click Text to edit or Group to isolate, right-click for menu.',
  node: 'Node Tool (N): Drag anchors/handles, drag empty area to marquee-select multiple nodes, double-click segment to insert node.',
  shapebuilder: 'Shape Builder (Shift+B): Select 2+ overlapping shapes first. Drag across regions to merge, Alt+click/drag to delete.',
  rect: 'Rectangle (R): Drag on canvas to draw a rectangle (hold Shift for square).',
  ellipse: 'Ellipse (E): Drag on canvas to draw an ellipse (hold Shift for circle).',
  star: 'Star / Polygon (*): Drag from center outward to draw a star.',
  spiral: 'Spiral (I): Drag from center outward to create a spiral path.',
  pen: 'Bezier Pen (B): Click for corners, click+drag for curves, click start node to close, Enter/double-click to finish.',
  pencil: 'Freehand Pencil (P): Drag to draw a freehand stroke (auto-smoothed with Livarot simplify).',
  calligraphy: 'Calligraphy (C): Drag with mouse or pressure-sensitive stylus to paint angled ribbon strokes.',
  text: 'Text Tool (T): Click for inline text, or drag a rectangle to create an auto-wrapping SVG2 Flowed Text box.',
  gradient: 'Gradient Tool (G): Drag handles or stops on canvas, click stop to recolor, double-click gradient line to insert stop.',
  bucket: 'Paint Bucket (U): Click any enclosed visual area to flood-fill & vectorize with C++ Potrace.',
  dropper: 'Eyedropper (D): Click canvas to pick Fill color (Shift+Click for Stroke color).',
  eraser: 'Eraser (X): Drag across shapes to boolean-subtract the erased stroke via Livarot.',
  spray: 'Spray Tool (A): Select an object first, then drag to spray rotated copies across the canvas.',
  connector: 'Connector Tool (O): Click source object, then click target object to draw a live auto-updating diagram connector.',
  measure: 'Measure Tool (M): Drag between any two points to measure exact px, mm, ΔX, ΔY, and angle.',
  page: 'Page Tool: Drag page corners to resize, drag empty area to create a new multi-page artboard.',
  zoom: 'Zoom Tool (Z): Click to zoom in, Shift+Click to zoom out.',
  pan: 'Pan Tool (Space): Drag canvas to pan. Two-finger pinch/pan supported on touchscreens.',
};

// Evaluate cubic Bezier at t
function cubicAt(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
  };
}

// De Casteljau split of cubic Bezier (a -> b) at parameter t
function splitCubicSegment(a, b, t) {
  const lerp = (p, q) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  const p0 = { x: a.x, y: a.y };
  const p1 = { x: a.outX, y: a.outY };
  const p2 = { x: b.inX, y: b.inY };
  const p3 = { x: b.x, y: b.y };
  const q0 = lerp(p0, p1);
  const q1 = lerp(p1, p2);
  const q2 = lerp(p2, p3);
  const r0 = lerp(q0, q1);
  const r1 = lerp(q1, q2);
  const s = lerp(r0, r1);
  a.outX = q0.x; a.outY = q0.y;
  b.inX = q2.x; b.inY = q2.y;
  return { x: s.x, y: s.y, inX: r0.x, inY: r0.y, outX: r1.x, outY: r1.y };
}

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
  let measureLine = null;
  let inlineTextTarget = null;
  let snapReqSeq = 0;
  const activeTouches = new Map();
  let pinchState = null;
  let multiTouchPeak = 0;
  let multiTouchMoved = false;
  let multiTouchStartTs = 0;
  let blockUntilTouchesClear = false;
  let longPressTimer = null;
  let longPressOrigin = null;
  let lastTouchTap = { ts: 0, x: 0, y: 0 };

  const hitTol = (e, mouseTol) => (e && e.pointerType === 'touch' ? Math.max(22, mouseTol * 2) : mouseTol);
  const clearLongPress = () => {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    longPressOrigin = null;
  };

  const s2dX = (sx) => (sx - state.panX) / state.zoom;
  const s2dY = (sy) => (sy - state.panY) / state.zoom;
  const d2sX = (dx) => state.panX + dx * state.zoom;
  const d2sY = (dy) => state.panY + dy * state.zoom;

  let dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  let cssW = 1;
  let cssH = 1;
  const pickAtCss = (sx, sy) => state.engine.call('pickAt', sx * dpr, sy * dpr, state.panX * dpr, state.panY * dpr, state.zoom * dpr);

  // Offscreen cached frame canvas for 120fps GPU pan/zoom/pinch & half-res interactive upscaling
  const frameCanvas = document.createElement('canvas');
  const frameCtx = frameCanvas.getContext('2d');
  let frameCam = { panX: 0, panY: 0, zoom: 1, w: 0, h: 0, dpr: 1, valid: false };
  let sharpRenderTimer = null;

  // Synchronous 0.05ms JS Smart Snapping (zero Worker round-trip during drag!)
  function smartSnap(docX, docY, excludeIds = []) {
    const sc = state.snapConfig;
    if (!sc.enabled) {
      state.snapIndicator = null;
      return { x: docX, y: docY };
    }
    const excl = new Set(excludeIds);
    const thresh = 10 / Math.max(0.1, state.zoom);
    let bestPtDist = thresh;
    let bestPt = null;
    let bestXDist = thresh;
    let bestX = null;
    let bestYDist = thresh;
    let bestY = null;

    const tryPt = (px, py, label) => {
      const d = Math.hypot(px - docX, py - docY);
      if (d < bestPtDist) { bestPtDist = d; bestPt = { x: px, y: py, label }; }
    };
    const tryX = (px, label) => {
      const d = Math.abs(px - docX);
      if (d < bestXDist) { bestXDist = d; bestX = { x: px, label }; }
    };
    const tryY = (py, label) => {
      const d = Math.abs(py - docY);
      if (d < bestYDist) { bestYDist = d; bestY = { y: py, label }; }
    };

    if (sc.guides && state.guides.length) {
      for (const g of state.guides) {
        if (g.horizontal) tryY(g.y, 'Guide');
        else tryX(g.x, 'Guide');
      }
    }

    if (sc.page) {
      const pages = state.pages.length ? state.pages : [{ x: 0, y: 0, width: state.docWidth, height: state.docHeight }];
      for (const pg of pages) {
        const cx = pg.x + pg.width / 2, cy = pg.y + pg.height / 2;
        tryPt(cx, cy, 'Page center');
        tryX(pg.x, 'Page left'); tryX(pg.x + pg.width, 'Page right'); tryX(cx, 'Page center');
        tryY(pg.y, 'Page top'); tryY(pg.y + pg.height, 'Page bottom'); tryY(cy, 'Page center');
      }
    }

    if (sc.bbox && state.allBBoxes) {
      for (const [id, b] of Object.entries(state.allBBoxes)) {
        if (excl.has(id) || !b) continue;
        const x1 = b.x + b.width, y1 = b.y + b.height;
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        tryPt(b.x, b.y, 'Corner'); tryPt(x1, b.y, 'Corner');
        tryPt(b.x, y1, 'Corner'); tryPt(x1, y1, 'Corner');
        tryPt(cx, cy, 'Center');
        tryX(b.x, 'Edge'); tryX(x1, 'Edge'); tryX(cx, 'Center');
        tryY(b.y, 'Edge'); tryY(y1, 'Edge'); tryY(cy, 'Center');
      }
    }

    if (sc.nodes && state.nodeSubpaths.length) {
      for (const sub of state.nodeSubpaths) {
        for (const n of sub.nodes) tryPt(n.x, n.y, 'Node');
      }
    }

    if (sc.grid && state.gridStep > 0) {
      const gx = Math.round(docX / state.gridStep) * state.gridStep;
      const gy = Math.round(docY / state.gridStep) * state.gridStep;
      if (Math.hypot(gx - docX, gy - docY) < bestPtDist) {
        bestPt = { x: gx, y: gy, label: 'Grid' };
      }
    }

    if (bestPt) {
      state.snapIndicator = { snapped: true, x: bestPt.x, y: bestPt.y, hasAlignX: false, hasAlignY: false, label: bestPt.label };
      return { x: bestPt.x, y: bestPt.y };
    }
    if (bestX || bestY) {
      const rx = bestX ? bestX.x : docX;
      const ry = bestY ? bestY.y : docY;
      state.snapIndicator = {
        snapped: true, x: rx, y: ry,
        hasAlignX: Boolean(bestX), alignX: bestX ? bestX.x : 0,
        hasAlignY: Boolean(bestY), alignY: bestY ? bestY.y : 0,
        label: bestX ? bestX.label : bestY.label,
      };
      return { x: rx, y: ry };
    }
    state.snapIndicator = null;
    return { x: docX, y: docY };
  }

  function resizeCanvases() {
    const rect = viewportEl.getBoundingClientRect();
    dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    cssW = Math.max(1, Math.floor(rect.width));
    cssH = Math.max(1, Math.floor(rect.height));
    const bw = Math.round(cssW * dpr);
    const bh = Math.round(cssH * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    if (state.showRulers) {
      const rH = Math.round(20 * dpr);
      if (rulerH.width !== bw || rulerH.height !== rH) { rulerH.width = bw; rulerH.height = rH; }
      if (rulerV.width !== rH || rulerV.height !== bh) { rulerV.width = rH; rulerV.height = bh; }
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

    const hctx = rulerH.getContext('2d');
    const hw = cssW;
    hctx.save();
    hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    hctx.restore();

    const vctx = rulerV.getContext('2d');
    const vh = cssH;
    vctx.save();
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    vctx.restore();
  }

  function getSelectionUnionBBox() {
    if (!state.selectedIds.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of state.selectedIds) {
      const b = state.bboxes[id];
      if (!b) continue;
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
    const pad = 10;
    return [
      { id: 'nw', x: sx - pad,       y: sy - pad,       ang: Math.PI / 4,      ax: b.x + b.width, ay: b.y + b.height },
      { id: 'n',  x: sx + sw / 2,    y: sy - pad,       ang: Math.PI / 2,      ax: b.x + b.width / 2, ay: b.y + b.height },
      { id: 'ne', x: sx + sw + pad,  y: sy - pad,       ang: -Math.PI / 4,     ax: b.x,           ay: b.y + b.height },
      { id: 'e',  x: sx + sw + pad,  y: sy + sh / 2,    ang: 0,                ax: b.x,           ay: b.y + b.height / 2 },
      { id: 'se', x: sx + sw + pad,  y: sy + sh + pad,  ang: Math.PI / 4,      ax: b.x,           ay: b.y },
      { id: 's',  x: sx + sw / 2,    y: sy + sh + pad,  ang: Math.PI / 2,      ax: b.x + b.width / 2, ay: b.y },
      { id: 'sw', x: sx - pad,       y: sy + sh + pad,  ang: -Math.PI / 4,     ax: b.x + b.width, ay: b.y },
      { id: 'w',  x: sx - pad,       y: sy + sh / 2,    ang: 0,                ax: b.x + b.width, ay: b.y + b.height / 2 },
    ];
  }

  function getRotateSkewHandles(b) {
    const sx = d2sX(b.x), sy = d2sY(b.y), sw = b.width * state.zoom, sh = b.height * state.zoom;
    const pad = 11;
    return {
      rot: [
        { id: 'rot-nw', x: sx - pad,      y: sy - pad,      quad: 0 },
        { id: 'rot-ne', x: sx + sw + pad, y: sy - pad,      quad: 1 },
        { id: 'rot-se', x: sx + sw + pad, y: sy + sh + pad, quad: 2 },
        { id: 'rot-sw', x: sx - pad,      y: sy + sh + pad, quad: 3 },
      ],
      skew: [
        { id: 'skew-n', x: sx + sw / 2,   y: sy - pad,      axis: 'x', sign: -1, anchorX: b.x + b.width / 2, anchorY: b.y + b.height },
        { id: 'skew-s', x: sx + sw / 2,   y: sy + sh + pad, axis: 'x', sign: 1,  anchorX: b.x + b.width / 2, anchorY: b.y },
        { id: 'skew-w', x: sx - pad,      y: sy + sh / 2,   axis: 'y', sign: -1, anchorX: b.x + b.width,     anchorY: b.y + b.height / 2 },
        { id: 'skew-e', x: sx + sw + pad, y: sy + sh / 2,   axis: 'y', sign: 1,  anchorX: b.x,               anchorY: b.y + b.height / 2 },
      ],
    };
  }

  function drawInkscapeDoubleArrow(x, y, angle, hovered) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-8.5, 0);
    ctx.lineTo(-4, -4); ctx.lineTo(-4, -1.6);
    ctx.lineTo(4, -1.6); ctx.lineTo(4, -4);
    ctx.lineTo(8.5, 0);
    ctx.lineTo(4, 4); ctx.lineTo(4, 1.6);
    ctx.lineTo(-4, 1.6); ctx.lineTo(-4, 4);
    ctx.closePath();
    ctx.fillStyle = hovered ? '#3584e4' : '#0f172a';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.3;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawInkscapeRotateArrow(x, y, quad, hovered) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((quad * Math.PI) / 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.6;
    ctx.beginPath();
    ctx.arc(4, 4, 7.5, Math.PI, Math.PI * 1.5);
    ctx.stroke();
    ctx.strokeStyle = hovered ? '#3584e4' : '#0f172a';
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    ctx.arc(4, 4, 7.5, Math.PI, Math.PI * 1.5);
    ctx.stroke();
    // Arrowheads at both arc ends
    ctx.fillStyle = hovered ? '#3584e4' : '#0f172a';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(-6, 4); ctx.lineTo(-1, 4); ctx.lineTo(-3.5, 8); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4, -6); ctx.lineTo(4, -1); ctx.lineTo(8, -3.5); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function classifyNodeType(n) {
    const inDx = n.inX - n.x, inDy = n.inY - n.y;
    const outDx = n.outX - n.x, outDy = n.outY - n.y;
    const inL = Math.hypot(inDx, inDy), outL = Math.hypot(outDx, outDy);
    if (inL < 1.5 || outL < 1.5) return 'cusp';
    const dot = (inDx * outDx + inDy * outDy) / (inL * outL);
    if (dot < -0.985) {
      return Math.abs(inL - outL) < Math.max(2, Math.min(inL, outL) * 0.12) ? 'symmetric' : 'smooth';
    }
    return 'cusp';
  }

  function showDirectGradientHandles() {
    if (!state.activeGradient || !state.selectedIds.length) return false;
    if (state.tool === 'gradient') return true;
    return state.tool === 'select' && state.activeDialog === 'fill' && (state.paintMode === 'linear' || state.paintMode === 'radial');
  }

  function getShapeHandles() {
    const sp = state.activeShapeParams;
    if (!sp || state.selectedIds.length !== 1) return [];
    if (sp.kind === 'rect' && (state.tool === 'rect' || state.tool === 'node')) {
      return [
        { id: 'rect-tl', shape: 'square', x: d2sX(sp.x), y: d2sY(sp.y) },
        { id: 'rect-br', shape: 'square', x: d2sX(sp.x + sp.width), y: d2sY(sp.y + sp.height) },
        { id: 'rect-rx', shape: 'circle', x: d2sX(sp.x + sp.width), y: d2sY(sp.y + Math.max(0, sp.rx)) },
      ];
    }
    if ((sp.kind === 'circle' || sp.kind === 'ellipse') && (state.tool === 'ellipse' || state.tool === 'node')) {
      return [
        { id: 'ell-r', shape: 'square', x: d2sX(sp.cx + sp.rx), y: d2sY(sp.cy) },
        { id: 'ell-t', shape: 'square', x: d2sX(sp.cx), y: d2sY(sp.cy - sp.ry) },
      ];
    }
    return [];
  }

  function getGradHandleCoords(g) {
    if (!g) return null;
    if (g.type === 'linear') {
      const p1 = { x: d2sX(g.x1), y: d2sY(g.y1) };
      const p2 = { x: d2sX(g.x2), y: d2sY(g.y2) };
      const stops = (g.stops || []).map((st, idx) => ({
        idx,
        offset: st.offset,
        color: st.color,
        sx: p1.x + (p2.x - p1.x) * st.offset,
        sy: p1.y + (p2.y - p1.y) * st.offset,
      }));
      return { type: 'linear', p1, p2, stops };
    }
    const pc = { x: d2sX(g.cx), y: d2sY(g.cy) };
    const pr = { x: d2sX(g.cx + g.r), y: d2sY(g.cy) };
    const prY = { x: d2sX(g.cx), y: d2sY(g.cy - g.r) };
    const stops = (g.stops || []).map((st, idx) => ({
      idx,
      offset: st.offset,
      color: st.color,
      sx: pc.x + (pr.x - pc.x) * st.offset,
      sy: pc.y + (pr.y - pc.y) * st.offset,
    }));
    return { type: 'radial', pc, pr, prY, stops };
  }

  function drawOverlays() {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Optional Page Grid
    if (state.showGrid) {
      const dw = state.docWidth;
      const dh = state.docHeight;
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

    // 2. Guides (SPGuide lines in cyan)
    for (const g of state.guides) {
      const isMoving = drag && drag.kind === 'move-guide' && drag.guide.id === g.id;
      ctx.strokeStyle = isMoving ? '#f43f5e' : 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = isMoving ? 1.5 : 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (g.horizontal) {
        const sy = Math.round(d2sY(g.y)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(cssW, sy);
      } else {
        const sx = Math.round(d2sX(g.x)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cssH);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (drag && drag.kind === 'new-guide') {
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      if (drag.horizontal) {
        const sy = Math.round(d2sY(drag.docPos)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(cssW, sy);
      } else {
        const sx = Math.round(d2sX(drag.docPos)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cssH);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 3. Page Tool overlays (all SPPages + corner handles)
    if (state.tool === 'page' || state.pages.length > 1) {
      for (const pg of state.pages) {
        const sx = d2sX(pg.x), sy = d2sY(pg.y), sw = pg.width * state.zoom, sh = pg.height * state.zoom;
        const isSel = state.tool === 'page' && pg.id === state.selectedPageId;
        ctx.strokeStyle = isSel ? '#38bdf8' : 'rgba(148, 163, 184, 0.6)';
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.setLineDash(state.tool === 'page' ? [] : [4, 4]);
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.setLineDash([]);

        ctx.fillStyle = isSel ? '#0284c7' : '#334155';
        const lbl = `${pg.label || pg.id} (${Math.round(pg.width)}×${Math.round(pg.height)})`;
        ctx.font = '10.5px system-ui, sans-serif';
        const tw = ctx.measureText(lbl).width + 10;
        ctx.fillRect(sx, sy - 18, tw, 17);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(lbl, sx + 5, sy - 6);

        if (state.tool === 'page') {
          const corners = [[sx, sy], [sx + sw, sy], [sx + sw, sy + sh], [sx, sy + sh]];
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#0284c7';
          ctx.lineWidth = 1.5;
          for (const [cx, cy] of corners) {
            ctx.fillRect(cx - 4.5, cy - 4.5, 9, 9);
            ctx.strokeRect(cx - 4.5, cy - 4.5, 9, 9);
          }
        }
      }
    }

    // 4. Authentic Inkscape Select Tool Overlays (Black/White Dashed Box + Double-Headed Arrows + Rotate/Skew + Draggable Pivot)
    if (state.tool === 'select' && state.selectedIds.length > 0) {
      const b = getSelectionUnionBBox();
      if (b) {
        const sx = Math.round(d2sX(b.x)) + 0.5, sy = Math.round(d2sY(b.y)) + 0.5;
        const sw = b.width * state.zoom, sh = b.height * state.zoom;
        // Authentic Inkscape alternating black & white dashed bounding box
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#ffffff';
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = 0;
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.strokeStyle = '#000000';
        ctx.lineDashOffset = 4;
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;

        if (state.selectMode === 'scale') {
          for (const h of getScaleHandles(b)) {
            drawInkscapeDoubleArrow(h.x, h.y, h.ang, state.hoverHandle === h.id);
          }
        } else {
          const rs = getRotateSkewHandles(b);
          for (const rh of rs.rot) {
            drawInkscapeRotateArrow(rh.x, rh.y, rh.quad, state.hoverHandle === rh.id);
          }
          for (const shH of rs.skew) {
            drawInkscapeDoubleArrow(shH.x, shH.y, shH.axis === 'x' ? 0 : Math.PI / 2, state.hoverHandle === shH.id);
          }
          // Draggable Rotation Center Crosshair (+)
          const pivDoc = state.rotationPivot || { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          const px = d2sX(pivDoc.x), py = d2sY(pivDoc.y);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(px - 8, py); ctx.lineTo(px + 8, py);
          ctx.moveTo(px, py - 8); ctx.lineTo(px, py + 8);
          ctx.stroke();
          ctx.strokeStyle = state.hoverHandle === 'pivot' ? '#f97316' : '#0f172a';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px - 8, py); ctx.lineTo(px + 8, py);
          ctx.moveTo(px, py - 8); ctx.lineTo(px, py + 8);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // 4B. Live On-Canvas Parametric Shape Handles (<rect> rx corner rounding & <ellipse> radii)
    const shapeHandles = getShapeHandles();
    if (shapeHandles.length > 0) {
      for (const sh of shapeHandles) {
        const isHov = state.hoverHandle === sh.id;
        ctx.fillStyle = isHov ? '#f97316' : '#ffffff';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.4;
        if (sh.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(sh.x, sh.y, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(sh.x - 4.5, sh.y - 4.5, 9, 9);
          ctx.strokeRect(sh.x - 4.5, sh.y - 4.5, 9, 9);
        }
      }
      if (state.activeShapeParams?.kind === 'rect' && state.activeShapeParams.rx > 0.5) {
        const sp = state.activeShapeParams;
        const rxX = d2sX(sp.x + sp.width) + 10, rxY = d2sY(sp.y + sp.rx) + 4;
        ctx.font = '10px ui-monospace, monospace';
        const lbl = `rx: ${sp.rx.toFixed(0)}px`;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(rxX - 3, rxY - 11, ctx.measureText(lbl).width + 6, 14);
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(lbl, rxX, rxY);
      }
    }

    // 5. Authentic Inkscape Direct On-Canvas Gradient Handles (Square start · Diamond mid · Circle end · L-radial axes)
    if (showDirectGradientHandles()) {
      const gh = getGradHandleCoords(state.activeGradient);
      if (gh) {
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        if (gh.type === 'linear') {
          ctx.moveTo(gh.p1.x, gh.p1.y); ctx.lineTo(gh.p2.x, gh.p2.y);
        } else {
          ctx.moveTo(gh.prY.x, gh.prY.y); ctx.lineTo(gh.pc.x, gh.pc.y); ctx.lineTo(gh.pr.x, gh.pr.y);
        }
        ctx.stroke();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (gh.type === 'linear') {
          ctx.moveTo(gh.p1.x, gh.p1.y); ctx.lineTo(gh.p2.x, gh.p2.y);
        } else {
          ctx.moveTo(gh.prY.x, gh.prY.y); ctx.lineTo(gh.pc.x, gh.pc.y); ctx.lineTo(gh.pr.x, gh.pr.y);
        }
        ctx.stroke();

        if (gh.type === 'radial') {
          const radPx = Math.hypot(gh.pr.x - gh.pc.x, gh.pr.y - gh.pc.y);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
          ctx.setLineDash([4, 3]);
          ctx.beginPath(); ctx.arc(gh.pc.x, gh.pc.y, radPx, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([]);
          // Vertical Y-radius circle handle (Inkscape L-axis)
          ctx.fillStyle = gh.stops[gh.stops.length - 1]?.color || '#ffffff';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.arc(gh.prY.x, gh.prY.y, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }

        // Draw Inkscape stop shapes with dark halo for high contrast: Start = Square, Mid = Diamond, End = Circle
        const lastIdx = gh.stops.length - 1;
        for (const st of gh.stops) {
          const isSel = st.idx === state.selectedGradStop;
          const strokeCol = isSel ? '#facc15' : '#ffffff';
          const drawStopPath = () => {
            if (st.idx === 0) {
              ctx.beginPath(); ctx.rect(st.sx - 6, st.sy - 6, 12, 12);
            } else if (st.idx === lastIdx) {
              ctx.beginPath(); ctx.arc(st.sx, st.sy, isSel ? 7 : 6, 0, Math.PI * 2);
            } else {
              const r = isSel ? 8 : 6.5;
              ctx.beginPath();
              ctx.moveTo(st.sx, st.sy - r);
              ctx.lineTo(st.sx + r, st.sy);
              ctx.lineTo(st.sx, st.sy + r);
              ctx.lineTo(st.sx - r, st.sy);
              ctx.closePath();
            }
          };
          drawStopPath();
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = isSel ? 5.0 : 3.6;
          ctx.stroke();
          ctx.fillStyle = st.color || '#ffffff';
          ctx.fill();
          ctx.strokeStyle = strokeCol;
          ctx.lineWidth = isSel ? 2.4 : 1.7;
          ctx.stroke();
        }
      }
    }

    // 6. Authentic Inkscape Node Tool Overlays (Diamond=Cusp, Square=Smooth, Circle=Symmetric + Curve Drag)
    if (state.tool === 'node' && state.nodeSubpaths.length > 0 && !shapeHandles.length) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.25;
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

      for (let s = 0; s < state.nodeSubpaths.length; s++) {
        const ns = state.nodeSubpaths[s].nodes;
        for (let i = 0; i < ns.length; i++) {
          const n = ns[i];
          const nx = d2sX(n.x), ny = d2sY(n.y);
          const key = `${s}:${i}`;
          const isSel = state.selectedNodes.has(key) ||
            (state.selectedNode && state.selectedNode.subIdx === s && state.selectedNode.nodeIdx === i);
          const isHov = state.hoverNodeKey === key;

          if (state.showNodeHandles) {
            const drawHandle = (hx, hy) => {
              if (Math.hypot(hx - nx, hy - ny) < 2) return;
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1;
              ctx.beginPath(); ctx.moveTo(nx, ny); ctx.lineTo(hx, hy); ctx.stroke();
              ctx.fillStyle = isSel ? '#38bdf8' : '#ffffff';
              ctx.strokeStyle = '#0f172a';
              ctx.beginPath(); ctx.arc(hx, hy, 3.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            };
            drawHandle(d2sX(n.inX), d2sY(n.inY));
            drawHandle(d2sX(n.outX), d2sY(n.outY));
          }

          const nType = classifyNodeType(n);
          ctx.fillStyle = isHov ? '#f97316' : (isSel ? '#38bdf8' : '#e2e8f0');
          ctx.strokeStyle = isSel ? '#ffffff' : '#0f172a';
          ctx.lineWidth = 1.4;
          if (nType === 'cusp') {
            ctx.save();
            ctx.translate(nx, ny);
            ctx.rotate(Math.PI / 4);
            ctx.fillRect(-4.5, -4.5, 9, 9);
            ctx.strokeRect(-4.5, -4.5, 9, 9);
            ctx.restore();
          } else if (nType === 'symmetric') {
            ctx.beginPath(); ctx.arc(nx, ny, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          } else {
            ctx.fillRect(nx - 4.5, ny - 4.5, 9, 9);
            ctx.strokeRect(nx - 4.5, ny - 4.5, 9, 9);
          }
        }
      }
    }

    // 7. Pen Tool live preview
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

    // 8. Active drag previews
    if (drag) {
      if (drag.kind === 'marquee' || drag.kind === 'node-marquee') {
        const x = Math.min(drag.startX, drag.curX);
        const y = Math.min(drag.startY, drag.curY);
        const w = Math.abs(drag.curX - drag.startX);
        const h = Math.abs(drag.curY - drag.startY);
        ctx.fillStyle = drag.kind === 'node-marquee' ? 'rgba(250, 204, 21, 0.14)' : 'rgba(53, 132, 228, 0.16)';
        ctx.strokeStyle = drag.kind === 'node-marquee' ? '#facc15' : '#38bdf8';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
      } else if (drag.kind === 'draw-rect' || drag.kind === 'draw-ellipse' || drag.kind === 'draw-page') {
        const x0 = d2sX(Math.min(drag.dx0, drag.dx1));
        const y0 = d2sY(Math.min(drag.dy0, drag.dy1));
        const w = Math.abs(drag.dx1 - drag.dx0) * state.zoom;
        const h = Math.abs(drag.dy1 - drag.dy0) * state.zoom;
        ctx.strokeStyle = drag.kind === 'draw-page' ? '#22c55e' : '#38bdf8';
        ctx.fillStyle = drag.kind === 'draw-page' ? 'rgba(34, 197, 94, 0.12)' : 'rgba(53, 132, 228, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        if (drag.kind === 'draw-ellipse') {
          ctx.beginPath();
          ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(x0, y0, w, h);
          ctx.strokeRect(x0, y0, w, h);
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
      } else if (drag.kind === 'draw-spiral') {
        const rMax = Math.hypot(drag.dx1 - drag.dx0, drag.dy1 - drag.dy0);
        const steps = Math.max(32, Math.round(state.spiralTurns * 36));
        const maxA = state.spiralTurns * Math.PI * 2;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(1.5, state.defaultStrokeW * state.zoom);
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const r = rMax * Math.pow(t, Math.max(0.2, state.spiralDivergence));
          const sx = d2sX(drag.dx0 + r * Math.cos(t * maxA));
          const sy = d2sY(drag.dy0 + r * Math.sin(t * maxA));
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      } else if (drag.kind === 'pencil' && drag.pts.length > 1) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(1.5, state.defaultStrokeW * state.zoom);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(d2sX(drag.pts[0][0]), d2sY(drag.pts[0][1]));
        for (let i = 1; i < drag.pts.length; i++) ctx.lineTo(d2sX(drag.pts[i][0]), d2sY(drag.pts[i][1]));
        ctx.stroke();
      } else if ((drag.kind === 'calligraphy' || drag.kind === 'eraser') && drag.pts.length > 1) {
        ctx.strokeStyle = drag.kind === 'eraser' ? 'rgba(239, 68, 68, 0.55)' : state.defaultFill;
        ctx.lineWidth = (drag.kind === 'eraser' ? state.eraserWidth : state.calligraphyWidth) * state.zoom;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(d2sX(drag.pts[0].x), d2sY(drag.pts[0].y));
        for (let i = 1; i < drag.pts.length; i++) ctx.lineTo(d2sX(drag.pts[i].x), d2sY(drag.pts[i].y));
        ctx.stroke();
      } else if (drag.kind === 'grad-new') {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(d2sX(drag.dx0), d2sY(drag.dy0));
        ctx.lineTo(d2sX(drag.dx1), d2sY(drag.dy1));
        ctx.stroke();
      }
    }

    // 9. Measure Tool Caliper HUD
    if (measureLine) {
      const x1 = d2sX(measureLine.x1), y1 = d2sY(measureLine.y1);
      const x2 = d2sX(measureLine.x2), y2 = d2sY(measureLine.y2);
      const ddx = measureLine.x2 - measureLine.x1;
      const ddy = measureLine.y2 - measureLine.y1;
      const distPx = Math.hypot(ddx, ddy);
      const distMm = distPx * 25.4 / 96.0;
      const deg = (Math.atan2(-ddy, ddx) * 180) / Math.PI;

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      for (const [cx, cy] of [[x1, y1], [x2, y2]]) {
        ctx.beginPath();
        ctx.moveTo(cx - 6, cy); ctx.lineTo(cx + 6, cy);
        ctx.moveTo(cx, cy - 6); ctx.lineTo(cx, cy + 6);
        ctx.stroke();
      }

      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - 22;
      const label = `${distPx.toFixed(1)} px (${distMm.toFixed(1)} mm) · Δ(${ddx.toFixed(0)}, ${ddy.toFixed(0)}) · ${deg.toFixed(1)}°`;
      ctx.font = '11px ui-monospace, monospace';
      const tw = ctx.measureText(label).width + 14;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(mx - tw / 2, my - 11, tw, 22, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e0f2fe';
      ctx.fillText(label, mx - tw / 2 + 7, my + 4);
    }

    // 10. Smart Snap Magenta Crosshair & Alignment Guides
    if (state.snapIndicator && state.snapIndicator.snapped) {
      const sn = state.snapIndicator;
      const sx = d2sX(sn.x), sy = d2sY(sn.y);
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.75)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      if (sn.hasAlignX) {
        const ax = Math.round(d2sX(sn.alignX)) + 0.5;
        ctx.beginPath(); ctx.moveTo(ax, 0); ctx.lineTo(ax, cssH); ctx.stroke();
      }
      if (sn.hasAlignY) {
        const ay = Math.round(d2sY(sn.alignY)) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, ay); ctx.lineTo(cssW, ay); ctx.stroke();
      }
      ctx.setLineDash([]);

      ctx.strokeStyle = '#e879f9';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx - 7, sy - 7); ctx.lineTo(sx + 7, sy + 7);
      ctx.moveTo(sx + 7, sy - 7); ctx.lineTo(sx - 7, sy + 7);
      ctx.stroke();

      if (sn.label) {
        ctx.font = '10px system-ui, sans-serif';
        const tw = ctx.measureText(sn.label).width + 10;
        ctx.fillStyle = 'rgba(134, 25, 143, 0.92)';
        ctx.fillRect(sx + 9, sy - 18, tw, 16);
        ctx.fillStyle = '#fdf4ff';
        ctx.fillText(sn.label, sx + 14, sy - 6);
      }
    }

    // 11. Shape Builder Planar Regions Overlay
    if (state.tool === 'shapebuilder' && state.shapeBuilderRegions.length > 0) {
      ctx.save();
      ctx.translate(state.panX, state.panY);
      ctx.scale(state.zoom, state.zoom);
      for (const reg of state.shapeBuilderRegions) {
        if (!reg.path2d) reg.path2d = new Path2D(reg.d);
        const isDel = state.shapeBuilderDeleted.has(reg.idx);
        const isHov = reg.idx === state.shapeBuilderHover;
        const inDrag = drag && drag.kind === 'sb-drag' && drag.idxs.includes(reg.idx);
        if (isDel) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.45)';
          ctx.strokeStyle = '#ef4444';
        } else if (inDrag) {
          ctx.fillStyle = drag.alt ? 'rgba(239, 68, 68, 0.55)' : 'rgba(56, 189, 248, 0.52)';
          ctx.strokeStyle = drag.alt ? '#ef4444' : '#38bdf8';
        } else if (isHov) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
          ctx.strokeStyle = '#38bdf8';
        } else {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.65)';
        }
        ctx.lineWidth = 1.5 / state.zoom;
        ctx.fill(reg.path2d);
        ctx.stroke(reg.path2d);
      }
      if (drag && drag.kind === 'sb-drag' && drag.trail.length > 1) {
        ctx.strokeStyle = drag.alt ? '#ef4444' : '#22d3ee';
        ctx.lineWidth = 3 / state.zoom;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(drag.trail[0][0], drag.trail[0][1]);
        for (let i = 1; i < drag.trail.length; i++) ctx.lineTo(drag.trail[i][0], drag.trail[i][1]);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 12. Connector Start Highlight & Flowed Text Drag Preview
    if (state.tool === 'connector' && state.connectorStartId && state.bboxes[state.connectorStartId]) {
      const b = state.bboxes[state.connectorStartId];
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      ctx.strokeRect(d2sX(b.x) - 3, d2sY(b.y) - 3, b.width * state.zoom + 6, b.height * state.zoom + 6);
    }
    if (drag && drag.kind === 'draw-flowtext') {
      const x0 = d2sX(Math.min(drag.dx0, drag.dx1)), y0 = d2sY(Math.min(drag.dy0, drag.dy1));
      const w = Math.abs(drag.dx1 - drag.dx0) * state.zoom, h = Math.abs(drag.dy1 - drag.dy0) * state.zoom;
      ctx.strokeStyle = '#a855f7';
      ctx.fillStyle = 'rgba(168, 85, 247, 0.14)';
      ctx.setLineDash([4, 3]);
      ctx.fillRect(x0, y0, w, h);
      ctx.strokeRect(x0, y0, w, h);
      ctx.setLineDash([]);
    }

    // 13. Real-Time Multiplayer Remote Collaborator Cursors
    for (const peer of state.remotePeers) {
      if (peer.x === null || peer.y === null || !isFinite(peer.x)) continue;
      const px = d2sX(peer.x), py = d2sY(peer.y);
      ctx.fillStyle = peer.color || '#38bdf8';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + 11, py + 9);
      ctx.lineTo(px + 5, py + 10);
      ctx.lineTo(px + 2, py + 15);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.font = '10px system-ui, sans-serif';
      const lbl = peer.name || 'Peer';
      const tw = ctx.measureText(lbl).width + 10;
      ctx.fillStyle = peer.color || '#38bdf8';
      ctx.fillRect(px + 10, py + 12, tw, 15);
      ctx.fillStyle = '#0f172a';
      ctx.fillText(lbl, px + 15, py + 23);
    }

    ctx.restore();
  }

  function paintGpuCameraPreview() {
    if (!frameCam.valid || frameCanvas.width === 0 || frameCanvas.height === 0) {
      redrawOverlays();
      return;
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#25272c';
    ctx.fillRect(0, 0, cssW, cssH);
    const scale = state.zoom / frameCam.zoom;
    const tx = state.panX - frameCam.panX * scale;
    const ty = state.panY - frameCam.panY * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(frameCanvas, tx, ty, frameCam.w * scale, frameCam.h * scale);
    ctx.restore();
    drawOverlays();
    drawRulers();

    const zSel = document.getElementById('status-zoom-select');
    const pct = Math.round(state.zoom * 100);
    const match = Array.from(zSel.options).find((o) => Math.abs(Number(o.value) * 100 - pct) < 1);
    if (match) zSel.value = match.value;
  }

  function scheduleDebouncedSharpRender(delayMs = 95) {
    if (sharpRenderTimer) clearTimeout(sharpRenderTimer);
    sharpRenderTimer = setTimeout(() => {
      sharpRenderTimer = null;
      render(null, 1.0);
    }, delayMs);
  }

  // Instant 60–120fps main-thread overlay repaint using cached offscreen GPU canvas
  function redrawOverlays() {
    if (frameCam.valid && frameCanvas.width > 0 && frameCanvas.height > 0) {
      const sameCam = Math.abs(frameCam.panX - state.panX) < 0.01 &&
        Math.abs(frameCam.panY - state.panY) < 0.01 &&
        Math.abs(frameCam.zoom - state.zoom) < 1e-5;
      if (sameCam) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = frameCanvas.width !== canvas.width;
        ctx.drawImage(frameCanvas, 0, 0, canvas.width, canvas.height);
        ctx.restore();
      } else {
        paintGpuCameraPreview();
        return;
      }
    } else if (state.lastFrameImageData && state.lastFrameW === canvas.width && state.lastFrameH === canvas.height) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(state.lastFrameImageData, 0, 0);
      ctx.restore();
    }
    drawOverlays();
    drawRulers();
  }

  function render(dirtyRect = null, renderScale = 1.0) {
    if (!state.engine || !state.engine.ready) return;
    if (renderScale >= 1.0 && sharpRenderTimer) {
      clearTimeout(sharpRenderTimer);
      sharpRenderTimer = null;
    }
    resizeCanvases();
    const curDpr = dpr;
    const curCssW = cssW;
    const curCssH = cssH;
    const w = canvas.width;
    const h = canvas.height;
    const sc = renderScale < 1.0
      ? Math.max(0.25, Math.min(1.0, renderScale / curDpr))
      : 1.0;
    const canDirty = Boolean(sc === 1.0 && dirtyRect && state.lastFrameImageData && state.lastFrameW === w && state.lastFrameH === h && frameCanvas.width === w && frameCanvas.height === h);
    const bDirty = canDirty ? {
      x: Math.floor(dirtyRect.x * curDpr),
      y: Math.floor(dirtyRect.y * curDpr),
      w: Math.ceil(dirtyRect.w * curDpr),
      h: Math.ceil(dirtyRect.h * curDpr),
    } : null;

    state.engine.scheduleRender(w, h, state.panX * curDpr, state.panY * curDpr, state.zoom * curDpr, state.checkerboard, (frame) => {
      const rgba = new Uint8ClampedArray(frame.rgba);
      if (frame.fullW === canvas.width && frame.fullH === canvas.height) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (frame.renderScale < 1.0) {
          // Half-res interactive frame: upload tiny surface to offscreen canvas & GPU-upscale
          if (frameCanvas.width !== frame.surfW || frameCanvas.height !== frame.surfH) {
            frameCanvas.width = frame.surfW;
            frameCanvas.height = frame.surfH;
          }
          frameCtx.putImageData(new ImageData(rgba, frame.surfW, frame.surfH), 0, 0);
          frameCam = { panX: frame.panX / curDpr, panY: frame.panY / curDpr, zoom: frame.zoom / curDpr, w: curCssW, h: curCssH, dpr: curDpr, valid: true };
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(frameCanvas, 0, 0, canvas.width, canvas.height);
          // Recycle half-res buffer immediately back to Worker (zero-GC!)
          state.engine.recycleBuffer(frame.rgba);
        } else if (frame.isDirty && state.lastFrameImageData && state.lastFrameW === frame.fullW && state.lastFrameH === frame.fullH) {
          // Patch dirty sub-rectangle into cached full-frame ImageData + GPU frameCanvas
          const dst = state.lastFrameImageData.data;
          const rowBytes = frame.w * 4;
          for (let row = 0; row < frame.h; row++) {
            const dstOff = ((frame.y + row) * frame.fullW + frame.x) * 4;
            dst.set(rgba.subarray(row * rowBytes, (row + 1) * rowBytes), dstOff);
          }
          state.lastFrameRgba = dst;
          if (frameCanvas.width !== frame.fullW || frameCanvas.height !== frame.fullH) {
            frameCanvas.width = frame.fullW;
            frameCanvas.height = frame.fullH;
          }
          frameCtx.putImageData(new ImageData(rgba, frame.w, frame.h), frame.x, frame.y);
          frameCam = { panX: frame.panX / curDpr, panY: frame.panY / curDpr, zoom: frame.zoom / curDpr, w: curCssW, h: curCssH, dpr: curDpr, valid: true };
          ctx.drawImage(frameCanvas, 0, 0);
          state.engine.recycleBuffer(frame.rgba);
        } else {
          // Full sharp 1.0 frame (keep lastFrameImageData for eyedropper / paint bucket / dirty-rect patching)
          const oldBuf = state.lastFrameImageData?.data?.buffer;
          state.lastFrameRgba = rgba;
          state.lastFrameW = frame.fullW;
          state.lastFrameH = frame.fullH;
          state.lastFrameImageData = new ImageData(rgba, frame.fullW, frame.fullH);
          if (frameCanvas.width !== frame.fullW || frameCanvas.height !== frame.fullH) {
            frameCanvas.width = frame.fullW;
            frameCanvas.height = frame.fullH;
          }
          frameCtx.putImageData(state.lastFrameImageData, 0, 0);
          frameCam = { panX: frame.panX / curDpr, panY: frame.panY / curDpr, zoom: frame.zoom / curDpr, w: curCssW, h: curCssH, dpr: curDpr, valid: true };
          ctx.drawImage(frameCanvas, 0, 0);
          if (oldBuf && oldBuf !== frame.rgba) state.engine.recycleBuffer(oldBuf);
        }
        ctx.restore();
      } else {
        state.engine.recycleBuffer(frame.rgba);
      }

      drawOverlays();
      drawRulers();

      const tag = frame.renderScale < 1.0 ? ' ½×' : (frame.isDirty ? ' ⚡' : (curDpr > 1 ? ` @${curDpr}×` : ''));
      document.getElementById('status-render').textContent = `${frame.dt.toFixed(1)} ms${tag}`;
      const zSel = document.getElementById('status-zoom-select');
      const pct = Math.round(state.zoom * 100);
      const match = Array.from(zSel.options).find((o) => Math.abs(Number(o.value) * 100 - pct) < 1);
      if (match) zSel.value = match.value;
    }, bDirty, sc);
  }

  function fitPage() {
    resizeCanvases();
    const dw = state.docWidth || 800;
    const dh = state.docHeight || 600;
    const pad = 42;
    state.zoom = Math.max(0.1, Math.min((cssW - pad * 2) / dw, (cssH - pad * 2) / dh, 2.0));
    state.panX = Math.round((cssW - dw * state.zoom) / 2);
    state.panY = Math.round((cssH - dh * state.zoom) / 2);
    render();
  }

  async function setTool(nextTool) {
    if (state.tool === 'pen' && nextTool !== 'pen' && state.penPoints.length >= 2) {
      await finishPenPath(false);
    }
    state.tool = nextTool;
    state.snapIndicator = null;
    if (nextTool !== 'measure') measureLine = null;
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === nextTool));

    if (nextTool === 'node') {
      state.nodeEditId = state.selectedIds[0] || null;
      state.selectedNode = null;
      state.selectedNodes = new Set();
    } else {
      state.nodeEditId = null;
      state.nodeSubpaths = [];
      state.selectedNode = null;
      state.selectedNodes = new Set();
    }

    if (nextTool === 'page' && state.pages.length && !state.selectedPageId) {
      state.selectedPageId = state.pages[0].id;
    }

    if (nextTool === 'shapebuilder') {
      state.shapeBuilderGroups = [];
      state.shapeBuilderDeleted = new Set();
      state.shapeBuilderHover = -1;
      if (state.selectedIds.length >= 2 && state.engine) {
        state.shapeBuilderSourceIds = [...state.selectedIds];
        const rJson = await state.engine.call('shapeBuilderRegions', state.selectedIds.join(','));
        state.shapeBuilderRegions = JSON.parse(rJson || '[]');
      } else {
        state.shapeBuilderSourceIds = [];
        state.shapeBuilderRegions = [];
      }
    } else {
      state.shapeBuilderRegions = [];
      state.shapeBuilderSourceIds = [];
      state.shapeBuilderHover = -1;
    }

    if (nextTool !== 'connector') state.connectorStartId = null;

    const cursors = {
      select: 'default', node: 'crosshair', shapebuilder: 'crosshair', rect: 'crosshair', ellipse: 'crosshair',
      star: 'crosshair', spiral: 'crosshair', pen: 'crosshair', pencil: 'crosshair',
      calligraphy: 'crosshair', text: 'text', gradient: 'crosshair', bucket: 'cell', dropper: 'copy',
      eraser: 'cell', spray: 'crosshair', connector: 'crosshair', measure: 'crosshair', page: 'crosshair',
      zoom: 'zoom-in', pan: 'grab',
    };
    canvas.style.cursor = cursors[nextTool] || 'default';
    state.setStatus(TOOL_HINTS[nextTool] || '');
    await state.refreshUI();
    render();
  }

  async function finishPenPath(closed) {
    if (!state.engine || state.penPoints.length < 2) {
      state.penPoints = [];
      redrawOverlays();
      return;
    }
    const d = subpathsToSvgD([{ closed, nodes: state.penPoints }]);
    const fill = closed ? state.defaultFill : 'none';
    const id = await state.engine.call('addPath', d, fill, state.defaultStroke, state.defaultStrokeW);
    state.penPoints = [];
    state.penCursor = null;
    if (id) state.selectedIds = [id];
    state.recordHistory('Create Bezier path');
    await state.refreshUI();
    render();
    state.setStatus(`Created Bezier path #${id}`);
  }

  // Helper: Find topmost visible, unlocked <text> object whose bbox contains doc point (fixes picking inside/between letters!)
  function findTextAtDocPoint(docX, docY) {
    const pad = 6 / Math.max(0.1, state.zoom);
    for (let i = state.objects.length - 1; i >= 0; i--) {
      const o = state.objects[i];
      if (!o.isText || !o.visible || o.locked) continue;
      const b = state.allBBoxes?.[o.id] || state.bboxes?.[o.id];
      if (!b) continue;
      if (docX >= b.x - pad && docX <= b.x + b.width + pad && docY >= b.y - pad && docY <= b.y + b.height + pad) {
        return o;
      }
    }
    return null;
  }

  let inlineLiveTimer = null;

  function positionInlineTextBox(sx, sy) {
    const vpRect = viewportEl.getBoundingClientRect();
    const vw = viewportEl.clientWidth || cssW || 800;
    let vh = viewportEl.clientHeight || cssH || 600;
    // On mobile, clamp inside visualViewport so the soft keyboard never covers the inline text editor
    if (window.visualViewport) {
      const vvBottom = window.visualViewport.offsetTop + window.visualViewport.height;
      const visibleVpH = Math.floor(vvBottom - vpRect.top);
      if (visibleVpH > 110 && visibleVpH < vh) vh = visibleVpH;
    }
    const boxW = Math.min(300, Math.max(180, vw - 16));
    inlineBox.style.left = `${Math.max(8, Math.min(vw - boxW - 8, sx))}px`;
    inlineBox.style.top = `${Math.max(8, Math.min(vh - 88, sy - 18))}px`;
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (!inlineTextTarget) return;
      positionInlineTextBox(d2sX(inlineTextTarget.x), d2sY(inlineTextTarget.y) + 10);
    });
  }

  async function openInlineTextEditor(opts) {
    if (inlineTextTarget) await commitInlineText();
    const { mode, id = null, sx, sy, x, y, initialText = '' } = opts;
    positionInlineTextBox(sx, sy);
    inlineInput.style.fontFamily = state.textFont ? `'${state.textFont}', system-ui, sans-serif` : '';
    inlineInput.style.fontWeight = state.textBold ? '700' : '400';
    inlineInput.style.fontStyle = state.textItalic ? 'italic' : 'normal';
    inlineInput.style.textAlign = state.textAlign === 'middle' ? 'center' : (state.textAlign === 'end' ? 'right' : 'left');
    inlineBox.classList.remove('hidden');
    inlineTextTarget = { mode, id, x, y, origText: initialText };
    inlineInput.value = initialText;
    // Focus inside rAF so pointerup on canvas never steals focus back!
    requestAnimationFrame(() => {
      inlineInput.focus();
      if (mode === 'edit') inlineInput.select();
    });
  }
  state.editTextObject = async (id) => {
    const obj = state.objects.find((o) => o.id === id && o.isText);
    if (!obj || !state.engine) return;
    state.selectedIds = [id];
    state.selectMode = 'scale';
    const content = await state.engine.call('getTextContent', id);
    const b = state.allBBoxes?.[id] || state.bboxes?.[id] || { x: 80, y: 100, width: 120, height: 32 };
    await openInlineTextEditor({
      mode: 'edit',
      id,
      sx: d2sX(b.x),
      sy: d2sY(b.y + b.height + 8),
      x: b.x,
      y: b.y + b.height,
      initialText: content,
    });
    redrawOverlays();
  };

  // Multi-line Inline Text Commit
  async function commitInlineText() {
    if (inlineLiveTimer) { clearTimeout(inlineLiveTimer); inlineLiveTimer = null; }
    if (!inlineTextTarget || !state.engine) return;
    const target = inlineTextTarget;
    inlineTextTarget = null;
    const text = inlineInput.value.replace(/\r/g, '');
    inlineBox.classList.add('hidden');
    if (text.trim()) {
      if (target.mode === 'edit' && target.id) {
        await state.engine.call('setTextContent', target.id, text);
        state.selectedIds = [target.id];
        state.recordHistory('Edit text');
      } else {
        const id = await state.engine.call('addText', target.x, target.y, text, state.textSize, state.textFont, state.defaultFill);
        if (id) {
          if (state.textBold) await state.engine.call('setStyleProperty', id, 'font-weight', 'bold');
          if (state.textItalic) await state.engine.call('setStyleProperty', id, 'font-style', 'italic');
          if (state.textAlign && state.textAlign !== 'start') {
            await state.engine.call('setStyleProperty', id, 'text-anchor', state.textAlign);
          }
          state.selectedIds = [id];
          state.recordHistory('Create text');
        }
      }
      await state.refreshUI();
      render(null, 1.0);
    }
  }

  // Prevent clicks inside inline text box from bubbling to canvas
  inlineBox.addEventListener('pointerdown', (e) => e.stopPropagation());
  inlineBox.addEventListener('click', (e) => e.stopPropagation());
  inlineOk.addEventListener('click', (e) => { e.stopPropagation(); commitInlineText(); });
  // Live on-canvas Pango preview while typing in edit mode!
  inlineInput.addEventListener('input', () => {
    if (!inlineTextTarget || inlineTextTarget.mode !== 'edit' || !inlineTextTarget.id || !state.engine) return;
    const id = inlineTextTarget.id;
    const val = inlineInput.value.replace(/\r/g, '');
    if (inlineLiveTimer) clearTimeout(inlineLiveTimer);
    inlineLiveTimer = setTimeout(async () => {
      inlineLiveTimer = null;
      if (!val.trim()) return;
      await state.engine.call('setTextContent', id, val);
      render(null, 0.5);
    }, 65);
  });
  inlineInput.addEventListener('keydown', async (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); await commitInlineText(); }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (inlineLiveTimer) { clearTimeout(inlineLiveTimer); inlineLiveTimer = null; }
      const target = inlineTextTarget;
      inlineTextTarget = null;
      inlineBox.classList.add('hidden');
      if (target && target.mode === 'edit' && target.id && target.origText !== undefined && state.engine) {
        await state.engine.call('setTextContent', target.id, target.origText);
        render(null, 1.0);
      }
    }
  });

  // Ruler Drag-to-Create Guides
  function setupRulerGuideDrag(rulerEl, horizontal) {
    rulerEl.addEventListener('pointerdown', (e) => {
      if (!state.engine || !state.engine.ready) return;
      e.preventDefault();
      rulerEl.setPointerCapture(e.pointerId);
      const rect = canvas.getBoundingClientRect();
      const docPos = horizontal ? s2dY(e.clientY - rect.top) : s2dX(e.clientX - rect.left);
      drag = { kind: 'new-guide', horizontal, docPos };
      redrawOverlays();
    });
    rulerEl.addEventListener('pointermove', (e) => {
      if (!drag || drag.kind !== 'new-guide') return;
      const rect = canvas.getBoundingClientRect();
      drag.docPos = drag.horizontal ? s2dY(e.clientY - rect.top) : s2dX(e.clientX - rect.left);
      redrawOverlays();
    });
    rulerEl.addEventListener('pointerup', async (e) => {
      if (!drag || drag.kind !== 'new-guide') return;
      const finished = drag;
      drag = null;
      const rect = canvas.getBoundingClientRect();
      const inside = finished.horizontal ? (e.clientY > rect.top + 4) : (e.clientX > rect.left + 4);
      if (inside) {
        const gx = finished.horizontal ? 0 : finished.docPos;
        const gy = finished.horizontal ? finished.docPos : 0;
        await state.engine.call('addGuide', gx, gy, finished.horizontal);
        state.recordHistory(finished.horizontal ? 'Add horizontal guide' : 'Add vertical guide');
        await state.refreshUI();
        state.setStatus(`Added ${finished.horizontal ? 'horizontal' : 'vertical'} guide at ${Math.round(finished.docPos)}px`);
      }
      redrawOverlays();
    });
  }
  setupRulerGuideDrag(rulerH, true);
  setupRulerGuideDrag(rulerV, false);

  // Drag & Drop Palette Swatch, SVG, DXF, PDF/AI, or Raster Image onto Canvas Viewport
  viewportEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    viewportEl.classList.add('drop-active');
  });
  viewportEl.addEventListener('dragleave', () => viewportEl.classList.remove('drop-active'));
  viewportEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    viewportEl.classList.remove('drop-active');
    if (!state.engine) return;

    // Authentic Inkscape feature: Drop a palette swatch directly onto any shape on canvas!
    const droppedHex = e.dataTransfer?.getData('text/x-inkscape-color');
    if (droppedHex) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const prop = e.shiftKey ? 'stroke' : 'fill';
      const hitId = await pickAtCss(sx, sy);
      if (hitId) {
        await state.engine.call('setStyleProperty', hitId, prop, droppedHex);
        state.selectedIds = [hitId];
        if (prop === 'fill') state.defaultFill = droppedHex;
        else state.defaultStroke = droppedHex;
        state.recordHistory(`Drop ${droppedHex} onto ${prop}`);
        await state.refreshUI();
        render();
        state.setStatus(`Dropped ${droppedHex} onto #${hitId} (${prop}).`);
      } else if (state.selectedIds.length) {
        await applyStyleToSelection(prop, droppedHex, true);
      }
      return;
    }

    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.svg') || file.type === 'image/svg+xml') {
      const text = await file.text();
      if (await state.engine.call('loadSvg', text)) {
        state.selectedIds = [];
        state.nodeEditId = null;
        state.recordHistory(`Drop ${file.name}`);
        await state.refreshUI();
        fitPage();
        state.setStatus(`Loaded dropped SVG: ${file.name}`);
      }
    } else if (lowerName.endsWith('.dxf')) {
      const svg = parseDxfToSvg(await file.text());
      if (await state.engine.call('loadSvg', svg)) {
        state.selectedIds = [];
        state.recordHistory(`Drop DXF ${file.name}`);
        await state.refreshUI();
        fitPage();
        state.setStatus(`Imported dropped AutoCAD DXF: ${file.name}`);
      }
    } else if (lowerName.endsWith('.pdf') || lowerName.endsWith('.ai')) {
      try {
        state.setStatus(`Importing vector paths from ${file.name}…`);
        const svg = await importPdfOrAiToSvg(await file.arrayBuffer());
        if (await state.engine.call('loadSvg', svg)) {
          state.selectedIds = [];
          state.recordHistory(`Drop ${file.name}`);
          await state.refreshUI();
          fitPage();
          state.setStatus(`Imported dropped PDF/AI: ${file.name}`);
        }
      } catch (err) {
        state.setStatus(`PDF/AI import failed: ${err.message}`);
      }
    } else if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUri = reader.result;
        const img = new Image();
        img.onload = async () => {
          const maxDim = 360;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const rect = canvas.getBoundingClientRect();
          const dx = s2dX(e.clientX - rect.left) - w / 2;
          const dy = s2dY(e.clientY - rect.top) - h / 2;
          const id = await state.engine.call('addImage', dataUri, dx, dy, w, h);
          if (id) {
            state.selectedIds = [id];
            state.recordHistory(`Import image ${file.name}`);
            await state.refreshUI();
            render();
            if (typeof state.loadTraceImageFromDataUrl === 'function') {
              state.loadTraceImageFromDataUrl(dataUri);
            }
            state.setStatus(`Imported ${file.name} (${img.width}×${img.height}) — open Trace tab to vectorize with Potrace.`);
          }
        };
        img.src = dataUri;
      };
      reader.readAsDataURL(file);
    }
  });

  // Node hit-testing helper
  function hitTestNodeOrHandle(sx, sy, tol = 8) {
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

  function findClosestBezierSegment(sx, sy, maxDist = 10) {
    let best = null;
    for (let s = 0; s < state.nodeSubpaths.length; s++) {
      const sub = state.nodeSubpaths[s];
      const ns = sub.nodes;
      const segCount = sub.closed ? ns.length : ns.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = ns[i];
        const b = ns[(i + 1) % ns.length];
        const p0 = { x: d2sX(a.x), y: d2sY(a.y) };
        const p1 = { x: d2sX(a.outX), y: d2sY(a.outY) };
        const p2 = { x: d2sX(b.inX), y: d2sY(b.inY) };
        const p3 = { x: d2sX(b.x), y: d2sY(b.y) };
        for (let step = 1; step < 20; step++) {
          const t = step / 20;
          const pt = cubicAt(p0, p1, p2, p3, t);
          const dist = Math.hypot(pt.x - sx, pt.y - sy);
          if (dist < maxDist && (!best || dist < best.dist)) {
            best = { subIdx: s, segIdx: i, t, dist };
          }
        }
      }
    }
    return best;
  }

  async function pushActiveGradient(commit) {
    const g = state.activeGradient;
    const targetId = state.selectedIds[0];
    if (!g || !targetId || !state.engine) return;
    const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
    const stopsJson = JSON.stringify(g.stops);
    if (g.type === 'radial') {
      await state.engine.call('setRadialGradientStops', targetId, prop, g.cx, g.cy, g.r, stopsJson, commit);
    } else {
      await state.engine.call('setLinearGradientStops', targetId, prop, g.x1, g.y1, g.x2, g.y2, stopsJson, commit);
    }
  }

  function hitTestDirectGradientHandle(sx, sy, tol = 10) {
    if (!showDirectGradientHandles() || !state.activeGradient) return null;
    const gh = getGradHandleCoords(state.activeGradient);
    if (!gh) return null;
    if (gh.type === 'radial' && gh.prY && Math.hypot(gh.prY.x - sx, gh.prY.y - sy) <= tol) {
      return { kind: 'grad-radius', stopIdx: gh.stops.length - 1 };
    }
    for (let i = gh.stops.length - 1; i >= 0; i--) {
      const st = gh.stops[i];
      if (Math.hypot(st.sx - sx, st.sy - sy) <= tol) {
        if (gh.type === 'linear' && st.idx === 0) return { kind: 'grad-p1', stopIdx: 0 };
        if (gh.type === 'linear' && st.idx === gh.stops.length - 1) return { kind: 'grad-p2', stopIdx: st.idx };
        if (gh.type === 'radial' && st.idx === 0) return { kind: 'grad-center', stopIdx: 0 };
        if (gh.type === 'radial' && st.idx === gh.stops.length - 1) return { kind: 'grad-radius', stopIdx: st.idx };
        return { kind: 'grad-stop', stopIdx: st.idx };
      }
    }
    return null;
  }

  function hitTestShapeHandle(sx, sy, tol = 10) {
    const handles = getShapeHandles();
    for (const h of handles) {
      if (Math.hypot(h.x - sx, h.y - sy) <= tol) return h;
    }
    return null;
  }

  function hitTestShapeBuilderRegion(docX, docY) {
    for (let i = state.shapeBuilderRegions.length - 1; i >= 0; i--) {
      const reg = state.shapeBuilderRegions[i];
      if (!reg.path2d) reg.path2d = new Path2D(reg.d);
      if (ctx.isPointInPath(reg.path2d, docX, docY)) return reg.idx;
    }
    return -1;
  }

  let activePointerId = null;
  // Pointer Events (including Multi-Touch Pinch/Pan & Stylus Pressure)
  canvas.addEventListener('pointerdown', async (e) => {
    if (!state.engine || !state.engine.ready) return;
    if (e.button === 2) return; // Right-click opens context menu
    // Commit and dismiss any active inline text edit when clicking back onto the canvas
    if (inlineTextTarget) {
      await commitInlineText();
      return;
    }
    activePointerId = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Track touch pointers for 2-finger pinch/pan, 2/3-finger tap Undo/Redo, and 1-finger long-press menu
    if (e.pointerType === 'touch') {
      activeTouches.set(e.pointerId, { x: sx, y: sy, startX: sx, startY: sy });
      if (activeTouches.size === 1) {
        multiTouchPeak = 1;
        multiTouchMoved = false;
        multiTouchStartTs = performance.now();
        blockUntilTouchesClear = false;
        // Start long-press timer for touch context menu (520ms stationary press)
        clearLongPress();
        longPressOrigin = { x: sx, y: sy, clientX: e.clientX, clientY: e.clientY };
        longPressTimer = setTimeout(() => {
          if (activeTouches.size === 1 && !multiTouchMoved && (!drag || !drag.moved)) {
            drag = null;
            blockUntilTouchesClear = true;
            if (navigator.vibrate) navigator.vibrate(15);
            if (typeof state.showContextMenuAt === 'function') {
              state.showContextMenuAt(longPressOrigin.clientX, longPressOrigin.clientY);
            }
            redrawOverlays();
          }
          longPressTimer = null;
        }, 520);
      } else {
        clearLongPress();
        multiTouchPeak = Math.max(multiTouchPeak, activeTouches.size);
        blockUntilTouchesClear = true;
        if (activeTouches.size === 2) {
          const [p1, p2] = Array.from(activeTouches.values());
          pinchState = {
            dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
            midX: (p1.x + p2.x) / 2,
            midY: (p1.y + p2.y) / 2,
            origZoom: state.zoom,
            origPanX: state.panX,
            origPanY: state.panY,
          };
        } else {
          pinchState = null;
        }
        drag = null;
        return;
      }
    }

    const rawDx = s2dX(sx);
    const rawDy = s2dY(sy);

    if (state.tool === 'pan' || e.button === 1) {
      drag = { kind: 'pan', startX: sx, startY: sy, origPanX: state.panX, origPanY: state.panY };
      canvas.style.cursor = 'grabbing';
      return;
    }

    // Shape Builder Tool (Shift+B)
    if (state.tool === 'shapebuilder') {
      if (!state.shapeBuilderRegions.length) {
        state.setStatus('Select 2+ overlapping shapes first (Shift+Click in Select tool), then activate Shape Builder.');
        return;
      }
      const hitIdx = hitTestShapeBuilderRegion(rawDx, rawDy);
      if (hitIdx >= 0) {
        drag = { kind: 'sb-drag', idxs: [hitIdx], trail: [[rawDx, rawDy]], alt: e.altKey };
        redrawOverlays();
      }
      return;
    }

    // Paint Bucket / Flood Fill -> Potrace Vector Path (U)
    if (state.tool === 'bucket') {
      if (!state.lastFrameRgba) return;
      const fillRes = floodFillToMask(state.lastFrameRgba, state.lastFrameW, state.lastFrameH, Math.floor(sx * dpr), Math.floor(sy * dpr), state.bucketTolerance);
      if (!fillRes) {
        state.setStatus('Paint Bucket: enclosed region too small or out of bounds.');
        return;
      }
      const docX = s2dX(fillRes.x / dpr), docY = s2dY(fillRes.y / dpr);
      const docW = fillRes.w / (state.zoom * dpr), docH = fillRes.h / (state.zoom * dpr);
      state.setStatus('Vectorizing flood-filled region via C++ Potrace…');
      const id = await state.engine.callTransfer(
        'traceBitmap',
        [fillRes.maskRgba, fillRes.w, fillRes.h, 128, false, 2, 1.0, state.defaultFill, docX, docY, docW, docH],
        [fillRes.maskRgba.buffer]
      );
      if (id) {
        state.selectedIds = [id];
        state.recordHistory('Paint Bucket fill');
        await state.refreshUI();
        render();
        state.setStatus(`Created flood-filled vector path #${id} (${fillRes.count} px traced).`);
      }
      return;
    }

    // Diagram Connector Tool (O)
    if (state.tool === 'connector') {
      const hit = await pickAtCss(sx, sy);
      if (!hit) { state.connectorStartId = null; redrawOverlays(); return; }
      if (!state.connectorStartId) {
        state.connectorStartId = hit;
        state.selectedIds = [hit];
        await state.refreshUI();
        redrawOverlays();
        state.setStatus(`Connector start: #${hit}. Now click destination object.`);
      } else if (state.connectorStartId !== hit) {
        const cid = await state.engine.call('addConnector', state.connectorStartId, hit, state.connectorRouting, state.defaultStroke, Math.max(2, state.defaultStrokeW));
        state.connectorStartId = null;
        if (cid) {
          state.selectedIds = [cid];
          state.recordHistory('Create connector');
          await state.refreshUI();
          render();
          state.setStatus(`Created live ${state.connectorRouting} connector #${cid} (auto-updates when shapes move!).`);
        }
      }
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
        const px = Math.max(0, Math.min(state.lastFrameW - 1, Math.floor(sx * dpr)));
        const py = Math.max(0, Math.min(state.lastFrameH - 1, Math.floor(sy * dpr)));
        const idx = (py * state.lastFrameW + px) * 4;
        const hex = '#' + [state.lastFrameRgba[idx], state.lastFrameRgba[idx + 1], state.lastFrameRgba[idx + 2]]
          .map((c) => c.toString(16).padStart(2, '0')).join('');
        const prop = e.shiftKey ? 'stroke' : 'fill';
        if (prop === 'fill') state.defaultFill = hex;
        else state.defaultStroke = hex;
        await applyStyleToSelection(prop, hex, true);
        state.setStatus(`Picked ${hex} -> ${prop}`);
      }
      return;
    }

    if (state.tool === 'measure') {
      measureLine = { x1: rawDx, y1: rawDy, x2: rawDx, y2: rawDy };
      drag = { kind: 'measure' };
      redrawOverlays();
      return;
    }

    if (state.tool === 'text') {
      // Synchronous bbox hit-test (0ms, zero async race with pointerup!) so clicking inside/between letters ALWAYS finds <text>, and fast clicks on empty space ALWAYS open the inline editor!
      const hitObj = findTextAtDocPoint(rawDx, rawDy);
      if (hitObj) {
        e.preventDefault();
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
        state.selectedIds = [hitObj.id];
        const content = await state.engine.call('getTextContent', hitObj.id);
        const b = state.allBBoxes?.[hitObj.id] || state.bboxes?.[hitObj.id];
        await openInlineTextEditor({
          mode: 'edit',
          id: hitObj.id,
          sx: b ? d2sX(b.x) : sx,
          sy: b ? d2sY(b.y + b.height + 10) : sy,
          x: rawDx,
          y: rawDy,
          initialText: content,
        });
        await (state.refreshSelection ? state.refreshSelection() : state.refreshUI());
        redrawOverlays();
        return;
      }
      // Click opens inline text; drag creates a Flowed Text Box (SVG2 shape-inside)!
      drag = { kind: 'draw-flowtext', sx0: sx, sy0: sy, dx0: rawDx, dy0: rawDy, dx1: rawDx, dy1: rawDy, moved: false };
      return;
    }

    // Page Tool
    if (state.tool === 'page') {
      for (const pg of state.pages) {
        const psx = d2sX(pg.x), psy = d2sY(pg.y), psw = pg.width * state.zoom, psh = pg.height * state.zoom;
        const corners = [
          { id: 'nw', x: psx, y: psy },
          { id: 'ne', x: psx + psw, y: psy },
          { id: 'se', x: psx + psw, y: psy + psh },
          { id: 'sw', x: psx, y: psy + psh },
        ];
        for (const c of corners) {
          if (Math.hypot(c.x - sx, c.y - sy) <= 9) {
            state.selectedPageId = pg.id;
            drag = { kind: 'resize-page', page: { ...pg }, corner: c.id };
            redrawOverlays();
            return;
          }
        }
        if (sx >= psx && sx <= psx + psw && sy >= psy && sy <= psy + psh) {
          state.selectedPageId = pg.id;
          drag = { kind: 'move-page', page: { ...pg }, startDocX: rawDx, startDocY: rawDy, moved: false };
          await state.refreshUI();
          redrawOverlays();
          return;
        }
      }
      drag = { kind: 'draw-page', dx0: rawDx, dy0: rawDy, dx1: rawDx, dy1: rawDy };
      return;
    }

    // Direct On-Canvas Gradient Handle Editing (works in Gradient Tool AND directly in Select Tool when Fill & Stroke is open!)
    const hitGrad = hitTestDirectGradientHandle(sx, sy, hitTol(e, 10));
    if (hitGrad) {
      state.selectedGradStop = hitGrad.stopIdx;
      drag = { kind: hitGrad.kind, stopIdx: hitGrad.stopIdx, moved: false };
      if (typeof state.syncActiveGradStopToWheel === 'function') state.syncActiveGradStopToWheel();
      redrawOverlays();
      return;
    }

    // Live Parametric Shape Handles (<rect> size & corner-rounding rx, <ellipse> rx/ry)
    const hitShape = hitTestShapeHandle(sx, sy, hitTol(e, 10));
    if (hitShape && state.activeShapeParams && state.selectedIds[0]) {
      drag = {
        kind: 'shape-handle',
        handleId: hitShape.id,
        id: state.selectedIds[0],
        orig: { ...state.activeShapeParams },
        cur: { ...state.activeShapeParams },
        moved: false,
      };
      redrawOverlays();
      return;
    }

    // Gradient Tool (G)
    if (state.tool === 'gradient') {
      // Click to select object or drag to create a fresh linear gradient on it
      let picked = await pickAtCss(sx, sy);
      // If user clicked inside a <text> bbox that sits ABOVE what pickAt hit (e.g. clicking inside/between letters over a backdrop), prefer the text!
      const textUnder = findTextAtDocPoint(rawDx, rawDy);
      if (textUnder) {
        const pickedIdx = picked ? state.objects.findIndex((o) => o.id === picked) : -1;
        const textIdx = state.objects.findIndex((o) => o.id === textUnder.id);
        if (textIdx > pickedIdx) picked = textUnder.id;
      }
      if (picked) {
        state.selectedIds = [picked];
        state.rotationPivot = null;
        if (activePointerId === e.pointerId) {
          drag = { kind: 'grad-new', targetId: picked, dx0: rawDx, dy0: rawDy, dx1: rawDx, dy1: rawDy, moved: false };
        }
        await state.refreshUI();
        redrawOverlays();
      }
      return;
    }

    const snapped = smartSnap(rawDx, rawDy, []);
    const dx = snapped.x, dy = snapped.y;

    if (state.tool === 'rect' || state.tool === 'ellipse' || state.tool === 'star' || state.tool === 'spiral') {
      drag = { kind: `draw-${state.tool}`, dx0: dx, dy0: dy, dx1: dx, dy1: dy };
      return;
    }

    if (state.tool === 'pencil') {
      drag = { kind: 'pencil', pts: [[dx, dy]] };
      return;
    }

    if (state.tool === 'calligraphy') {
      const hw = state.calligraphyWidth * 0.5 * (0.45 + 0.75 * (e.pressure || 0.5));
      drag = { kind: 'calligraphy', pts: [{ x: dx, y: dy, hw }] };
      return;
    }

    if (state.tool === 'eraser') {
      drag = { kind: 'eraser', pts: [{ x: dx, y: dy, hw: state.eraserWidth * 0.5 }] };
      return;
    }

    if (state.tool === 'spray') {
      if (!state.selectedIds.length) {
        state.setStatus('Select an object first, then drag with Spray Tool (A).');
        return;
      }
      drag = { kind: 'spray', sourceId: state.selectedIds[0], lastX: rawDx, lastY: rawDy, count: 0, busy: false };
      return;
    }

    if (state.tool === 'pen') {
      if (state.penPoints.length >= 3) {
        const p0 = state.penPoints[0];
        if (Math.hypot(d2sX(p0.x) - sx, d2sY(p0.y) - sy) < 10) {
          await finishPenPath(true);
          return;
        }
      }
      const pt = { x: dx, y: dy, inX: dx, inY: dy, outX: dx, outY: dy };
      state.penPoints.push(pt);
      drag = { kind: 'pen-handle', pt };
      redrawOverlays();
      return;
    }

    if (state.tool === 'node') {
      const hitNode = hitTestNodeOrHandle(sx, sy, hitTol(e, 8));
      if (hitNode) {
        const key = `${hitNode.subIdx}:${hitNode.nodeIdx}`;
        if (e.shiftKey && hitNode.part === 'anchor') {
          if (state.selectedNodes.has(key)) state.selectedNodes.delete(key);
          else state.selectedNodes.add(key);
        } else if (!state.selectedNodes.has(key)) {
          state.selectedNodes = new Set([key]);
        }
        state.selectedNode = { subIdx: hitNode.subIdx, nodeIdx: hitNode.nodeIdx };
        drag = { kind: 'node-drag', ...hitNode, lastDocX: dx, lastDocY: dy, moved: false };
        await state.refreshUI();
        redrawOverlays();
        return;
      }
      // Authentic Inkscape feature: Drag directly on any Bezier curve segment to bend it!
      if (state.nodeEditId && state.nodeSubpaths.length > 0 && !getShapeHandles().length) {
        const hitSeg = findClosestBezierSegment(sx, sy, hitTol(e, 10));
        if (hitSeg) {
          drag = { kind: 'bend-segment', subIdx: hitSeg.subIdx, segIdx: hitSeg.segIdx, t: hitSeg.t, lastDocX: rawDx, lastDocY: rawDy, moved: false };
          redrawOverlays();
          return;
        }
      }
      const picked = await pickAtCss(sx, sy);
      if (picked && picked !== state.nodeEditId) {
        state.selectedIds = [picked];
        state.nodeEditId = picked;
        state.rotationPivot = null;
        state.selectedNode = null;
        state.selectedNodes = new Set();
        await state.refreshUI();
        redrawOverlays();
      } else {
        // Marquee multi-node selection
        if (!e.shiftKey) state.selectedNodes = new Set();
        if (activePointerId === e.pointerId) {
          drag = { kind: 'node-marquee', startX: sx, startY: sy, curX: sx, curY: sy };
        }
        redrawOverlays();
      }
      return;
    }

    // Select tool
    if (state.tool === 'select') {
      // Check existing guides first
      const guideTol = hitTol(e, 6);
      for (const g of state.guides) {
        const dist = g.horizontal ? Math.abs(d2sY(g.y) - sy) : Math.abs(d2sX(g.x) - sx);
        if (dist <= guideTol) {
          drag = { kind: 'move-guide', guide: g };
          redrawOverlays();
          return;
        }
      }

      const b = getSelectionUnionBBox();
      if (b && state.selectedIds.length > 0) {
        const hTol = hitTol(e, 11);
        const rTol = hitTol(e, 12);
        if (state.selectMode === 'scale') {
          for (const h of getScaleHandles(b)) {
            if (Math.hypot(h.x - sx, h.y - sy) <= hTol) {
              drag = { kind: 'scale', handle: h, origBBox: { ...b }, curBBox: { ...b }, moved: false };
              return;
            }
          }
        } else {
          const rs = getRotateSkewHandles(b);
          const pivDoc = state.rotationPivot || { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          const px = d2sX(pivDoc.x), py = d2sY(pivDoc.y);
          // 1. Draggable Rotation Center Crosshair (+): Shift+Click resets to center
          if (Math.hypot(px - sx, py - sy) <= hTol) {
            if (e.shiftKey) {
              state.rotationPivot = null;
              state.setStatus('Reset rotation center (+) to object center.');
              redrawOverlays();
              return;
            }
            drag = { kind: 'drag-pivot', moved: false };
            return;
          }
          // 2. Corner Curved Rotation Arrows
          for (const rh of rs.rot) {
            if (Math.hypot(rh.x - sx, rh.y - sy) <= rTol) {
              drag = {
                kind: 'rotate',
                pivDoc: { ...pivDoc },
                cx: px,
                cy: py,
                lastAngle: Math.atan2(sy - py, sx - px),
                moved: false,
              };
              return;
            }
          }
          // 3. Edge Skew Arrows
          for (const shH of rs.skew) {
            if (Math.hypot(shH.x - sx, shH.y - sy) <= rTol) {
              drag = {
                kind: 'skew',
                handle: shH,
                span: Math.max(20, shH.axis === 'x' ? b.height : b.width),
                lastDocX: rawDx,
                lastDocY: rawDy,
                moved: false,
              };
              return;
            }
          }
        }
      }

      let picked = await pickAtCss(sx, sy);
      // If user clicked inside a <text> bbox that sits ABOVE what pickAt hit (e.g. clicking inside/between letters over a backdrop), prefer the text!
      const textUnder = findTextAtDocPoint(rawDx, rawDy);
      if (textUnder) {
        const pickedIdx = picked ? state.objects.findIndex((o) => o.id === picked) : -1;
        const textIdx = state.objects.findIndex((o) => o.id === textUnder.id);
        if (textIdx > pickedIdx) picked = textUnder.id;
      }
      if (picked) {
        const alreadySingle = state.selectedIds.length === 1 && state.selectedIds[0] === picked;
        if (e.shiftKey) {
          if (state.selectedIds.includes(picked)) state.selectedIds = state.selectedIds.filter((x) => x !== picked);
          else state.selectedIds = [...state.selectedIds, picked];
          state.selectMode = 'scale';
          state.rotationPivot = null;
        } else if (!state.selectedIds.includes(picked)) {
          state.selectedIds = [picked];
          state.selectMode = 'scale';
          state.rotationPivot = null;
        }
        if (activePointerId === e.pointerId) {
          drag = {
            kind: 'move',
            ids: [...state.selectedIds],
            lastDocX: rawDx,
            lastDocY: rawDy,
            moved: false,
            toggleRotateOnClick: alreadySingle && !e.shiftKey,
          };
        } else if (alreadySingle && !e.shiftKey) {
          state.selectMode = state.selectMode === 'scale' ? 'rotate' : 'scale';
        }
        await (state.refreshSelection ? state.refreshSelection() : state.refreshUI());
        redrawOverlays();
      } else {
        if (!e.shiftKey) state.selectedIds = [];
        state.selectMode = 'scale';
        state.rotationPivot = null;
        if (activePointerId === e.pointerId) {
          drag = { kind: 'marquee', startX: sx, startY: sy, curX: sx, curY: sy };
        }
        await (state.refreshSelection ? state.refreshSelection() : state.refreshUI());
        redrawOverlays();
      }
    }
  });

  canvas.addEventListener('pointermove', async (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
      const prev = activeTouches.get(e.pointerId);
      if (Math.hypot(sx - prev.startX, sy - prev.startY) > 10) {
        multiTouchMoved = true;
        clearLongPress();
      }
      activeTouches.set(e.pointerId, { ...prev, x: sx, y: sy });
      if (activeTouches.size === 2 && pinchState) {
        const [p1, p2] = Array.from(activeTouches.values());
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
        if (Math.abs(dist - pinchState.dist) > 8 || Math.hypot(midX - pinchState.midX, midY - pinchState.midY) > 8) {
          multiTouchMoved = true;
        }
        const nz = Math.min(16, Math.max(0.1, pinchState.origZoom * (dist / pinchState.dist)));
        state.panX = midX - ((pinchState.midX - pinchState.origPanX) / pinchState.origZoom) * nz;
        state.panY = midY - ((pinchState.midY - pinchState.origPanY) / pinchState.origZoom) * nz;
        state.zoom = nz;
        // 120fps instant GPU transform preview + debounced sharp Cairo re-render!
        paintGpuCameraPreview();
        scheduleDebouncedSharpRender(95);
        return;
      }
      if (blockUntilTouchesClear || activeTouches.size > 1) return;
    }

    cursorScreen = { x: sx, y: sy };
    const rawDx = s2dX(sx), rawDy = s2dY(sy);
    document.getElementById('status-cursor').textContent = `X: ${rawDx.toFixed(0)}  Y: ${rawDy.toFixed(0)}`;
    if (state.collab && state.collab.isConnected) state.collab.broadcastCursor(rawDx, rawDy);

    if (!drag) {
      let needsOverlay = false;
      let nextHov = null;
      let nextNodeHov = null;

      if (state.tool === 'select' && state.selectedIds.length > 0) {
        const b = getSelectionUnionBBox();
        if (b) {
          if (state.selectMode === 'scale') {
            for (const h of getScaleHandles(b)) {
              if (Math.hypot(h.x - sx, h.y - sy) <= 11) { nextHov = h.id; break; }
            }
          } else {
            const rs = getRotateSkewHandles(b);
            const pivDoc = state.rotationPivot || { x: b.x + b.width / 2, y: b.y + b.height / 2 };
            if (Math.hypot(d2sX(pivDoc.x) - sx, d2sY(pivDoc.y) - sy) <= 11) {
              nextHov = 'pivot';
            } else {
              for (const rh of rs.rot) { if (Math.hypot(rh.x - sx, rh.y - sy) <= 12) { nextHov = rh.id; break; } }
              if (!nextHov) {
                for (const shH of rs.skew) { if (Math.hypot(shH.x - sx, shH.y - sy) <= 12) { nextHov = shH.id; break; } }
              }
            }
          }
        }
      }
      const shHit = hitTestShapeHandle(sx, sy);
      if (shHit) nextHov = shHit.id;

      if (state.tool === 'node' && state.nodeSubpaths.length > 0 && !getShapeHandles().length) {
        const nh = hitTestNodeOrHandle(sx, sy);
        if (nh && nh.part === 'anchor') nextNodeHov = `${nh.subIdx}:${nh.nodeIdx}`;
      }

      if (nextHov !== state.hoverHandle) { state.hoverHandle = nextHov; needsOverlay = true; }
      if (nextNodeHov !== state.hoverNodeKey) { state.hoverNodeKey = nextNodeHov; needsOverlay = true; }

      if (state.tool === 'shapebuilder' && state.shapeBuilderRegions.length) {
        const hIdx = hitTestShapeBuilderRegion(rawDx, rawDy);
        if (hIdx !== state.shapeBuilderHover) {
          state.shapeBuilderHover = hIdx;
          needsOverlay = true;
        }
      } else if (state.tool === 'pen' && state.penPoints.length > 0) {
        const sn = smartSnap(rawDx, rawDy, []);
        state.penCursor = { x: sn.x, y: sn.y };
        needsOverlay = true;
      }

      if (needsOverlay) redrawOverlays();
      else drawRulers();
      return;
    }

    if (drag.kind === 'sb-drag') {
      drag.trail.push([rawDx, rawDy]);
      const hIdx = hitTestShapeBuilderRegion(rawDx, rawDy);
      if (hIdx >= 0 && !drag.idxs.includes(hIdx)) drag.idxs.push(hIdx);
      redrawOverlays();
      return;
    }

    if (drag.kind === 'draw-flowtext') {
      drag.dx1 = rawDx; drag.dy1 = rawDy;
      if (Math.hypot(sx - drag.sx0, sy - drag.sy0) > 8) drag.moved = true;
      redrawOverlays();
      return;
    }

    if (drag.kind === 'pan') {
      state.panX = drag.origPanX + (sx - drag.startX);
      state.panY = drag.origPanY + (sy - drag.startY);
      paintGpuCameraPreview();
      scheduleDebouncedSharpRender(90);
    } else if (drag.kind === 'measure') {
      measureLine.x2 = rawDx;
      measureLine.y2 = rawDy;
      redrawOverlays();
    } else if (drag.kind === 'move-guide') {
      if (drag.guide.horizontal) drag.guide.y = rawDy;
      else drag.guide.x = rawDx;
      redrawOverlays();
    } else if (drag.kind === 'marquee' || drag.kind === 'node-marquee') {
      drag.curX = sx;
      drag.curY = sy;
      redrawOverlays();
    } else if (drag.kind === 'move') {
      const sn = smartSnap(rawDx, rawDy, drag.ids);
      const mx = sn.x - drag.lastDocX;
      const my = sn.y - drag.lastDocY;
      if (Math.abs(mx) > 0.25 || Math.abs(my) > 0.25) {
        drag.lastDocX = sn.x;
        drag.lastDocY = sn.y;
        drag.moved = true;
        // Compute screen-space dirty rect covering old + new object bounds for partial Cairo blitting!
        const oldB = getSelectionUnionBBox();
        for (const id of drag.ids) {
          if (state.bboxes[id]) {
            state.bboxes[id].x += mx;
            state.bboxes[id].y += my;
          }
          state.engine.call('translateObjectLive', id, mx, my);
        }
        const newB = getSelectionUnionBBox();
        let dirtyRect = null;
        if (oldB && newB) {
          const pad = 28;
          const x0 = Math.min(d2sX(oldB.x), d2sX(newB.x)) - pad;
          const y0 = Math.min(d2sY(oldB.y), d2sY(newB.y)) - pad;
          const x1 = Math.max(d2sX(oldB.x + oldB.width), d2sX(newB.x + newB.width)) + pad;
          const y1 = Math.max(d2sY(oldB.y + oldB.height), d2sY(newB.y + newB.height)) + pad;
          dirtyRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        }
        render(dirtyRect);
      }
    } else if (drag.kind === 'scale') {
      const b = drag.curBBox;
      if (!b) return;
      const h = drag.handle;
      const sn = smartSnap(rawDx, rawDy, state.selectedIds);
      let scaleX = 1, scaleY = 1;
      if (h.id.includes('e')) scaleX = Math.max(0.05, (sn.x - h.ax) / Math.max(1, b.width));
      if (h.id.includes('w')) scaleX = Math.max(0.05, (h.ax - sn.x) / Math.max(1, b.width));
      if (h.id.includes('s')) scaleY = Math.max(0.05, (sn.y - h.ay) / Math.max(1, b.height));
      if (h.id.includes('n')) scaleY = Math.max(0.05, (h.ay - sn.y) / Math.max(1, b.height));
      if (e.shiftKey && h.id.length === 2) {
        const u = (scaleX + scaleY) / 2;
        scaleX = scaleY = u;
      }
      if (Math.abs(scaleX - 1) > 0.006 || Math.abs(scaleY - 1) > 0.006) {
        drag.moved = true;
        for (const id of state.selectedIds) {
          state.engine.call('scaleObjectAbout', id, scaleX, scaleY, h.ax, h.ay, false);
          if (state.bboxes[id]) {
            const ob = state.bboxes[id];
            ob.x = h.ax + (ob.x - h.ax) * scaleX;
            ob.y = h.ay + (ob.y - h.ay) * scaleY;
            ob.width *= scaleX;
            ob.height *= scaleY;
          }
        }
        b.x = h.ax + (b.x - h.ax) * scaleX;
        b.y = h.ay + (b.y - h.ay) * scaleY;
        b.width *= scaleX;
        b.height *= scaleY;
        render(null, 0.5);
      }
    } else if (drag.kind === 'drag-pivot') {
      const sn = smartSnap(rawDx, rawDy, []);
      state.rotationPivot = { x: sn.x, y: sn.y };
      drag.moved = true;
      redrawOverlays();
    } else if (drag.kind === 'rotate') {
      const ang = Math.atan2(sy - drag.cy, sx - drag.cx);
      const deg = ((ang - drag.lastAngle) * 180) / Math.PI;
      if (Math.abs(deg) > 0.25) {
        drag.lastAngle = ang;
        drag.moved = true;
        for (const id of state.selectedIds) {
          state.engine.call('rotateObjectAbout', id, deg, drag.pivDoc.x, drag.pivDoc.y, false);
        }
        render(null, 0.5);
      }
    } else if (drag.kind === 'skew') {
      const h = drag.handle;
      const ddx = rawDx - drag.lastDocX;
      const ddy = rawDy - drag.lastDocY;
      const delta = h.axis === 'x' ? ddx : ddy;
      if (Math.abs(delta) > 0.5) {
        drag.lastDocX = rawDx;
        drag.lastDocY = rawDy;
        drag.moved = true;
        const deg = Math.max(-25, Math.min(25, (Math.atan2(delta * h.sign, drag.span) * 180) / Math.PI));
        const sxDeg = h.axis === 'x' ? deg : 0;
        const syDeg = h.axis === 'y' ? deg : 0;
        for (const id of state.selectedIds) {
          state.engine.call('skewObjectAbout', id, sxDeg, syDeg, h.anchorX, h.anchorY, false);
        }
        render(null, 0.5);
      }
    } else if (drag.kind === 'shape-handle') {
      const cur = drag.cur;
      if (cur.kind === 'rect') {
        if (drag.handleId === 'rect-rx') {
          const maxR = Math.min(cur.width, cur.height) / 2;
          cur.rx = Math.max(0, Math.min(maxR, rawDy - cur.y));
          state.rectRx = Math.round(cur.rx);
        } else if (drag.handleId === 'rect-br') {
          cur.width = Math.max(4, rawDx - cur.x);
          cur.height = Math.max(4, rawDy - cur.y);
          cur.rx = Math.min(cur.rx, Math.min(cur.width, cur.height) / 2);
        } else if (drag.handleId === 'rect-tl') {
          const r = drag.orig.x + drag.orig.width;
          const btm = drag.orig.y + drag.orig.height;
          cur.x = Math.min(r - 4, rawDx);
          cur.y = Math.min(btm - 4, rawDy);
          cur.width = r - cur.x;
          cur.height = btm - cur.y;
          cur.rx = Math.min(cur.rx, Math.min(cur.width, cur.height) / 2);
        }
        state.activeShapeParams = { ...cur };
        drag.moved = true;
        state.engine.call('setRectParams', drag.id, cur.x, cur.y, cur.width, cur.height, cur.rx, false);
        render(null, 0.5);
      } else if (cur.kind === 'circle' || cur.kind === 'ellipse') {
        if (drag.handleId === 'ell-r') {
          cur.rx = Math.max(2, Math.abs(rawDx - cur.cx));
          if (e.shiftKey) cur.ry = cur.rx;
        } else if (drag.handleId === 'ell-t') {
          cur.ry = Math.max(2, Math.abs(cur.cy - rawDy));
          if (e.shiftKey) cur.rx = cur.ry;
        }
        state.activeShapeParams = { ...cur };
        drag.moved = true;
        state.engine.call('setEllipseParams', drag.id, cur.cx, cur.cy, cur.rx, cur.ry, false);
        render(null, 0.5);
      }
    } else if (drag.kind === 'bend-segment') {
      const sub = state.nodeSubpaths[drag.subIdx];
      if (!sub) return;
      const a = sub.nodes[drag.segIdx];
      const b = sub.nodes[(drag.segIdx + 1) % sub.nodes.length];
      if (!a || !b) return;
      const ddx = rawDx - drag.lastDocX;
      const ddy = rawDy - drag.lastDocY;
      drag.lastDocX = rawDx;
      drag.lastDocY = rawDy;
      const wA = (1 - drag.t) * 1.65;
      const wB = drag.t * 1.65;
      a.outX += ddx * wA;
      a.outY += ddy * wA;
      b.inX += ddx * wB;
      b.inY += ddy * wB;
      drag.moved = true;
      const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), false);
      if (newId && newId !== state.nodeEditId) {
        state.nodeEditId = newId;
        state.selectedIds = [newId];
      }
      render(null, 0.5);
    } else if (drag.kind === 'node-drag') {
      const sn = smartSnap(rawDx, rawDy, state.nodeEditId ? [state.nodeEditId] : []);
      if (drag.part === 'anchor') {
        const ddx = sn.x - drag.lastDocX;
        const ddy = sn.y - drag.lastDocY;
        drag.lastDocX = sn.x;
        drag.lastDocY = sn.y;
        const keys = state.selectedNodes.size > 0 ? Array.from(state.selectedNodes) : [`${drag.subIdx}:${drag.nodeIdx}`];
        for (const k of keys) {
          const [si, ni] = k.split(':').map(Number);
          const n = state.nodeSubpaths[si]?.nodes[ni];
          if (!n) continue;
          n.x += ddx; n.y += ddy;
          n.inX += ddx; n.inY += ddy;
          n.outX += ddx; n.outY += ddy;
        }
      } else {
        const n = state.nodeSubpaths[drag.subIdx]?.nodes[drag.nodeIdx];
        if (!n) return;
        if (drag.part === 'in') {
          n.inX = sn.x; n.inY = sn.y;
          if (!e.shiftKey) { n.outX = 2 * n.x - sn.x; n.outY = 2 * n.y - sn.y; }
        } else if (drag.part === 'out') {
          n.outX = sn.x; n.outY = sn.y;
          if (!e.shiftKey) { n.inX = 2 * n.x - sn.x; n.inY = 2 * n.y - sn.y; }
        }
      }
      drag.moved = true;
      const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), false);
      if (newId && newId !== state.nodeEditId) {
        state.nodeEditId = newId;
        state.selectedIds = [newId];
      }
      render(null, 0.5);
    } else if (drag.kind === 'grad-p1' || drag.kind === 'grad-p2' || drag.kind === 'grad-center' || drag.kind === 'grad-radius' || drag.kind === 'grad-stop') {
      const g = state.activeGradient;
      if (!g) return;
      if (drag.kind === 'grad-p1') { g.x1 = rawDx; g.y1 = rawDy; }
      else if (drag.kind === 'grad-p2') { g.x2 = rawDx; g.y2 = rawDy; }
      else if (drag.kind === 'grad-center') { g.cx = rawDx; g.cy = rawDy; }
      else if (drag.kind === 'grad-radius') { g.r = Math.max(4, Math.hypot(rawDx - g.cx, rawDy - g.cy)); }
      else if (drag.kind === 'grad-stop') {
        const x1 = g.type === 'linear' ? g.x1 : g.cx;
        const y1 = g.type === 'linear' ? g.y1 : g.cy;
        const x2 = g.type === 'linear' ? g.x2 : g.cx + g.r;
        const y2 = g.type === 'linear' ? g.y2 : g.cy;
        const vx = x2 - x1, vy = y2 - y1;
        const len2 = vx * vx + vy * vy || 1;
        const t = Math.max(0.01, Math.min(0.99, ((rawDx - x1) * vx + (rawDy - y1) * vy) / len2));
        const draggedStop = g.stops[drag.stopIdx];
        if (draggedStop) {
          draggedStop.offset = Number(t.toFixed(3));
          g.stops.sort((a, b) => a.offset - b.offset);
          const nextIdx = g.stops.indexOf(draggedStop);
          drag.stopIdx = nextIdx;
          state.selectedGradStop = nextIdx;
          state.gradStops = g.stops.map((s) => ({ offset: s.offset, color: s.color }));
          if (typeof state.syncActiveGradStopToWheel === 'function') state.syncActiveGradStopToWheel();
        }
      }
      drag.moved = true;
      await pushActiveGradient(false);
      render(null, 0.5);
    } else if (drag.kind === 'grad-new') {
      drag.dx1 = rawDx;
      drag.dy1 = rawDy;
      drag.moved = true;
      redrawOverlays();
    } else if (drag.kind === 'pen-handle') {
      const sn = smartSnap(rawDx, rawDy, []);
      drag.pt.outX = sn.x; drag.pt.outY = sn.y;
      drag.pt.inX = 2 * drag.pt.x - sn.x; drag.pt.inY = 2 * drag.pt.y - sn.y;
      redrawOverlays();
    } else if (drag.kind === 'draw-rect' || drag.kind === 'draw-ellipse' || drag.kind === 'draw-star' || drag.kind === 'draw-spiral' || drag.kind === 'draw-page') {
      const sn = smartSnap(rawDx, rawDy, []);
      let tx = sn.x, ty = sn.y;
      if (e.shiftKey && (drag.kind === 'draw-rect' || drag.kind === 'draw-ellipse')) {
        const side = Math.max(Math.abs(tx - drag.dx0), Math.abs(ty - drag.dy0));
        tx = drag.dx0 + Math.sign(tx - drag.dx0 || 1) * side;
        ty = drag.dy0 + Math.sign(ty - drag.dy0 || 1) * side;
      }
      drag.dx1 = tx; drag.dy1 = ty;
      redrawOverlays();
    } else if (drag.kind === 'resize-page') {
      const p = state.pages.find((x) => x.id === drag.page.id);
      if (!p) return;
      if (drag.corner.includes('e')) p.width = Math.max(40, rawDx - p.x);
      if (drag.corner.includes('s')) p.height = Math.max(40, rawDy - p.y);
      if (drag.corner.includes('w')) {
        const right = drag.page.x + drag.page.width;
        p.x = Math.min(right - 40, rawDx);
        p.width = right - p.x;
      }
      if (drag.corner.includes('n')) {
        const bottom = drag.page.y + drag.page.height;
        p.y = Math.min(bottom - 40, rawDy);
        p.height = bottom - p.y;
      }
      drag.moved = true;
      redrawOverlays();
    } else if (drag.kind === 'move-page') {
      const p = state.pages.find((x) => x.id === drag.page.id);
      if (!p) return;
      p.x = drag.page.x + (rawDx - drag.startDocX);
      p.y = drag.page.y + (rawDy - drag.startDocY);
      drag.moved = true;
      redrawOverlays();
    } else if (drag.kind === 'pencil') {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(rawDx - last[0], rawDy - last[1]) > 2.5) {
        drag.pts.push([rawDx, rawDy]);
        redrawOverlays();
      }
    } else if (drag.kind === 'calligraphy' || drag.kind === 'eraser') {
      const last = drag.pts[drag.pts.length - 1];
      const dist = Math.hypot(rawDx - last.x, rawDy - last.y);
      if (dist > 3) {
        const hw = drag.kind === 'eraser'
          ? state.eraserWidth * 0.5
          : state.calligraphyWidth * 0.5 * Math.max(0.35, Math.min(1.2, (e.pressure || 0.55) * (1.25 - Math.min(0.6, dist / 45))));
        drag.pts.push({ x: rawDx, y: rawDy, hw });
        redrawOverlays();
      }
    } else if (drag.kind === 'spray') {
      if (!drag.busy && Math.hypot(rawDx - drag.lastX, rawDy - drag.lastY) > 22) {
        drag.busy = true;
        drag.lastX = rawDx;
        drag.lastY = rawDy;
        const srcBox = state.bboxes[drag.sourceId];
        const nid = await state.engine.call('duplicateObject', drag.sourceId);
        if (nid) {
          const ang = Math.random() * Math.PI * 2;
          const rad = Math.random() * state.sprayRadius;
          const tx = rawDx + Math.cos(ang) * rad - (srcBox ? (srcBox.x + srcBox.width / 2 + 18) : rawDx);
          const ty = rawDy + Math.sin(ang) * rad - (srcBox ? (srcBox.y + srcBox.height / 2 + 18) : rawDy);
          await state.engine.call('translateObjectLive', nid, tx, ty);
          await state.engine.call('rotateObjectLive', nid, (Math.random() - 0.5) * 70);
          drag.count++;
          render();
        }
        drag.busy = false;
      }
    }
  });

  canvas.addEventListener('pointercancel', (e) => {
    if (activePointerId === e.pointerId) activePointerId = null;
    clearLongPress();
    if (e.pointerType === 'touch') {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) pinchState = null;
      if (activeTouches.size === 0) {
        multiTouchPeak = 0;
        blockUntilTouchesClear = false;
      }
    }
    drag = null;
    state.snapIndicator = null;
    redrawOverlays();
  });

  canvas.addEventListener('pointerup', async (e) => {
    if (activePointerId === e.pointerId) activePointerId = null;
    clearLongPress();
    if (e.pointerType === 'touch') {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) pinchState = null;

      if (activeTouches.size === 0) {
        const dt = performance.now() - multiTouchStartTs;
        const peak = multiTouchPeak;
        const moved = multiTouchMoved;
        const wasBlocked = blockUntilTouchesClear;
        multiTouchPeak = 0;
        blockUntilTouchesClear = false;

        // 2-finger quick tap -> Undo · 3-finger quick tap -> Redo
        if (!moved && dt < 340) {
          if (peak === 2) {
            await actions.undo();
            state.setStatus('Undo (2-finger tap)');
            return;
          }
          if (peak >= 3) {
            await actions.redo();
            state.setStatus('Redo (3-finger tap)');
            return;
          }
        }
        if (wasBlocked) {
          drag = null;
          return;
        }
        // Single-finger double-tap detection for touchscreens
        if (peak === 1 && !moved && (!drag || !drag.moved)) {
          const now = performance.now();
          if (now - lastTouchTap.ts < 320 && Math.hypot(sx - lastTouchTap.x, sy - lastTouchTap.y) < 26) {
            lastTouchTap = { ts: 0, x: 0, y: 0 };
            drag = null;
            await handleDoubleAction(sx, sy, true);
            return;
          }
          lastTouchTap = { ts: now, x: sx, y: sy };
        }
      } else if (blockUntilTouchesClear) {
        return;
      }
    }
    if (!drag) return;
    const finished = drag;
    drag = null;
    state.snapIndicator = null;

    if (finished.kind === 'sb-drag') {
      if (finished.idxs.length > 0 && state.shapeBuilderSourceIds.length >= 2) {
        const groups = finished.alt ? [] : (finished.idxs.length >= 2 ? [finished.idxs] : []);
        const del = finished.alt ? finished.idxs : [];
        if (groups.length || del.length) {
          const created = JSON.parse(await state.engine.call(
            'shapeBuilderCommit',
            state.shapeBuilderSourceIds.join(','),
            JSON.stringify(groups),
            JSON.stringify(del)
          ));
          state.selectedIds = created;
          state.shapeBuilderSourceIds = created;
          state.shapeBuilderRegions = created.length >= 2
            ? JSON.parse(await state.engine.call('shapeBuilderRegions', created.join(',')))
            : [];
          state.recordHistory(finished.alt ? 'Shape Builder Delete' : 'Shape Builder Merge');
          await state.refreshUI();
          render();
          state.setStatus(finished.alt ? `Deleted ${del.length} region(s).` : `Merged ${finished.idxs.length} region(s) via Shape Builder.`);
        }
      }
      redrawOverlays();
      return;
    }

    if (finished.kind === 'draw-flowtext') {
      if (finished.moved) {
        const x = Math.min(finished.dx0, finished.dx1), y = Math.min(finished.dy0, finished.dy1);
        const w = Math.max(80, Math.abs(finished.dx1 - finished.dx0));
        const h = Math.max(40, Math.abs(finished.dy1 - finished.dy0));
        const id = await state.engine.call(
          'addFlowedText', x, y, w, h,
          'Flowed SVG2 text box wrapping automatically with Inkscape Pango layout.',
          Math.min(state.textSize, 22), state.textFont, state.defaultFill
        );
        if (id) {
          state.selectedIds = [id];
          state.recordHistory('Create flowed text box');
          await state.refreshUI();
          render();
          state.setStatus(`Created SVG2 shape-inside Flowed Text #${id}.`);
        }
      } else {
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
        await openInlineTextEditor({
          mode: 'new',
          sx: finished.sx0,
          sy: finished.sy0,
          x: finished.dx0,
          y: finished.dy0,
          initialText: '',
        });
      }
      return;
    }

    if (finished.kind === 'pan') {
      canvas.style.cursor = state.tool === 'pan' ? 'grab' : 'default';
      render(null, 1.0);
    } else if (finished.kind === 'move-guide') {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      if ((finished.guide.horizontal && sy < 6) || (!finished.guide.horizontal && sx < 6)) {
        await state.engine.call('deleteGuide', finished.guide.id);
        state.recordHistory('Delete guide');
        state.setStatus('Deleted guide.');
      } else {
        await state.engine.call('moveGuide', finished.guide.id, finished.guide.x, finished.guide.y);
        state.recordHistory('Move guide');
      }
      await state.refreshUI();
      redrawOverlays();
    } else if (finished.kind === 'move') {
      if (finished.moved) {
        await state.engine.call('commitUndo', 'Move object');
        state.recordHistory('Move object');
        await state.refreshUI();
      } else if (finished.toggleRotateOnClick) {
        state.selectMode = state.selectMode === 'scale' ? 'rotate' : 'scale';
        await (state.refreshSelection ? state.refreshSelection() : state.refreshUI());
        redrawOverlays();
      }
    } else if (finished.kind === 'scale' && finished.moved) {
      await state.engine.call('commitUndo', 'Scale object');
      state.recordHistory('Scale object');
      await state.refreshUI();
      render(null, 1.0);
    } else if (finished.kind === 'drag-pivot') {
      state.setStatus('Moved rotation center (+). Shift+Click crosshair to reset to center.');
      redrawOverlays();
    } else if (finished.kind === 'rotate' && finished.moved) {
      await state.engine.call('commitUndo', 'Rotate object');
      state.recordHistory('Rotate object');
      await state.refreshUI();
      render(null, 1.0);
    } else if (finished.kind === 'skew' && finished.moved) {
      await state.engine.call('commitUndo', 'Skew object');
      state.recordHistory('Skew object');
      await state.refreshUI();
      render(null, 1.0);
    } else if (finished.kind === 'shape-handle' && finished.moved) {
      const cur = finished.cur;
      if (cur.kind === 'rect') {
        await state.engine.call('setRectParams', finished.id, cur.x, cur.y, cur.width, cur.height, cur.rx, true);
        state.recordHistory(finished.handleId === 'rect-rx' ? `Round corners (rx=${Math.round(cur.rx)})` : 'Resize rectangle');
      } else {
        await state.engine.call('setEllipseParams', finished.id, cur.cx, cur.cy, cur.rx, cur.ry, true);
        state.recordHistory('Resize ellipse');
      }
      await state.refreshUI();
      render();
    } else if (finished.kind === 'bend-segment' && finished.moved) {
      await state.engine.call('commitUndo', 'Bend curve segment');
      state.recordHistory('Bend curve segment');
      await state.refreshUI();
      render();
    } else if (finished.kind === 'node-drag' && finished.moved) {
      await state.engine.call('commitUndo', 'Edit path nodes');
      state.recordHistory('Edit path nodes');
      await state.refreshUI();
      render(null, 1.0);
    } else if (finished.kind === 'node-marquee') {
      const x0 = Math.min(finished.startX, finished.curX), x1 = Math.max(finished.startX, finished.curX);
      const y0 = Math.min(finished.startY, finished.curY), y1 = Math.max(finished.startY, finished.curY);
      for (let s = 0; s < state.nodeSubpaths.length; s++) {
        const ns = state.nodeSubpaths[s].nodes;
        for (let i = 0; i < ns.length; i++) {
          const nx = d2sX(ns[i].x), ny = d2sY(ns[i].y);
          if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) {
            state.selectedNodes.add(`${s}:${i}`);
            state.selectedNode = { subIdx: s, nodeIdx: i };
          }
        }
      }
      await state.refreshUI();
      redrawOverlays();
    } else if (finished.kind === 'grad-p1' || finished.kind === 'grad-p2' || finished.kind === 'grad-center' || finished.kind === 'grad-radius' || finished.kind === 'grad-stop') {
      if (finished.moved) {
        await pushActiveGradient(true);
        state.recordHistory('Edit gradient');
        await state.refreshUI();
        render();
      }
    } else if (finished.kind === 'grad-new') {
      if (finished.moved && Math.hypot(finished.dx1 - finished.dx0, finished.dy1 - finished.dy0) > 6) {
        const prop = state.fsTab === 'stroke' ? 'stroke' : 'fill';
        await state.engine.call('setLinearGradientStops', finished.targetId, prop, finished.dx0, finished.dy0, finished.dx1, finished.dy1, JSON.stringify(state.gradStops), true);
        state.recordHistory('Apply linear gradient');
        await state.refreshUI();
        render();
      }
    } else if (finished.kind === 'marquee') {
      const x = s2dX(Math.min(finished.startX, finished.curX));
      const y = s2dY(Math.min(finished.startY, finished.curY));
      const w = Math.abs(finished.curX - finished.startX) / state.zoom;
      const h = Math.abs(finished.curY - finished.startY) / state.zoom;
      if (w > 3 && h > 3) {
        state.selectedIds = JSON.parse(await state.engine.call('pickInRect', x, y, w, h));
      }
      await state.refreshUI();
      redrawOverlays();
    } else if (finished.kind === 'draw-rect') {
      const x = Math.min(finished.dx0, finished.dx1), y = Math.min(finished.dy0, finished.dy1);
      const w = Math.abs(finished.dx1 - finished.dx0), h = Math.abs(finished.dy1 - finished.dy0);
      if (w > 2 && h > 2) {
        const id = await state.engine.call('addRect', x, y, w, h, state.rectRx, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.recordHistory('Create rectangle');
        await state.refreshUI();
      }
      render();
    } else if (finished.kind === 'draw-ellipse') {
      const x = Math.min(finished.dx0, finished.dx1), y = Math.min(finished.dy0, finished.dy1);
      const rx = Math.abs(finished.dx1 - finished.dx0) / 2, ry = Math.abs(finished.dy1 - finished.dy0) / 2;
      if (rx > 1.5 && ry > 1.5) {
        const id = await state.engine.call('addEllipse', x + rx, y + ry, rx, ry, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.recordHistory('Create ellipse');
        await state.refreshUI();
      }
      render();
    } else if (finished.kind === 'draw-star') {
      const r = Math.hypot(finished.dx1 - finished.dx0, finished.dy1 - finished.dy0);
      if (r > 4) {
        const id = await state.engine.call('addStar', finished.dx0, finished.dy0, r, r * state.starRatio, state.starPoints, state.defaultFill, state.defaultStroke);
        if (id) state.selectedIds = [id];
        state.recordHistory('Create star');
        await state.refreshUI();
      }
      render();
    } else if (finished.kind === 'draw-spiral') {
      const r = Math.hypot(finished.dx1 - finished.dx0, finished.dy1 - finished.dy0);
      if (r > 6) {
        const id = await state.engine.call('addSpiral', finished.dx0, finished.dy0, r, state.spiralTurns, state.spiralDivergence, state.defaultStroke, state.defaultStrokeW);
        if (id) state.selectedIds = [id];
        state.recordHistory('Create spiral');
        await state.refreshUI();
      }
      render();
    } else if (finished.kind === 'pencil') {
      if (finished.pts.length >= 2) {
        const d = finished.pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        const id = await state.engine.call('addPath', d, 'none', state.defaultStroke, state.defaultStrokeW);
        if (id) {
          if (state.pencilSmooth > 0) await state.engine.call('simplifyPath', id, state.pencilSmooth);
          state.selectedIds = [id];
          state.recordHistory('Freehand stroke');
          await state.refreshUI();
        }
      }
      render();
    } else if (finished.kind === 'calligraphy') {
      if (finished.pts.length >= 2) {
        const angleRad = (state.calligraphyAngle * Math.PI) / 180;
        const d = polylineToRibbonD(finished.pts, state.calligraphyWidth * 0.5, angleRad);
        const id = await state.engine.call('addPath', d, state.defaultFill, 'none', 0);
        if (id) {
          state.selectedIds = [id];
          state.recordHistory('Calligraphy stroke');
          await state.refreshUI();
        }
      }
      render();
    } else if (finished.kind === 'eraser') {
      if (finished.pts.length >= 2) {
        const d = polylineToRibbonD(finished.pts, state.eraserWidth * 0.5, null);
        const modified = await state.engine.call('eraseWithPath', d);
        if (modified > 0) {
          state.recordHistory(`Erase (${modified} shape${modified > 1 ? 's' : ''})`);
          await state.refreshUI();
          state.setStatus(`Erased from ${modified} overlapping shape(s).`);
        }
      }
      render();
    } else if (finished.kind === 'spray') {
      if (finished.count > 0) {
        await state.engine.call('commitUndo', 'Spray objects');
        state.recordHistory(`Spray (${finished.count} copies)`);
        await state.refreshUI();
        state.setStatus(`Sprayed ${finished.count} copies.`);
      }
    } else if (finished.kind === 'draw-page') {
      const x = Math.min(finished.dx0, finished.dx1), y = Math.min(finished.dy0, finished.dy1);
      const w = Math.abs(finished.dx1 - finished.dx0), h = Math.abs(finished.dy1 - finished.dy0);
      if (w > 30 && h > 30) {
        const pid = await state.engine.call('addPage', x, y, w, h, `Page ${state.pages.length + 1}`);
        if (pid) state.selectedPageId = pid;
        state.recordHistory('Add page');
        await state.refreshUI();
        render();
      }
    } else if ((finished.kind === 'resize-page' || finished.kind === 'move-page') && finished.moved) {
      const p = state.pages.find((x) => x.id === finished.page.id);
      if (p) {
        await state.engine.call('updatePage', p.id, p.x, p.y, p.width, p.height);
        state.recordHistory('Update page');
        await state.refreshUI();
        render();
      }
    }
  });

  async function handleDoubleAction(sx, sy, isTouch = false) {
    if (state.tool === 'pen' && state.penPoints.length >= 2) {
      await finishPenPath(false);
    } else if (state.tool === 'select' && state.selectedIds.length === 1) {
      const obj = state.objects.find((o) => o.id === state.selectedIds[0]);
      if (obj && obj.isText) {
        // Authentic Inkscape UX: Double-clicking a <text> object in Select Tool opens inline text editing immediately!
        await state.editTextObject(obj.id);
      } else if (obj && obj.isGroup && !obj.isLayer) {
        await actions['enter-group']();
      } else if (obj && obj.isShape) {
        await setTool('node');
      }
    } else if (state.tool === 'node' && state.nodeEditId) {
      // Insert node on segment via de Casteljau subdivision
      const hit = findClosestBezierSegment(sx, sy, isTouch ? 24 : 10);
      if (hit) {
        const sub = state.nodeSubpaths[hit.subIdx];
        const a = sub.nodes[hit.segIdx];
        const b = sub.nodes[(hit.segIdx + 1) % sub.nodes.length];
        const inserted = splitCubicSegment(a, b, hit.t);
        sub.nodes.splice(hit.segIdx + 1, 0, inserted);
        state.selectedNode = { subIdx: hit.subIdx, nodeIdx: hit.segIdx + 1 };
        state.selectedNodes = new Set([`${hit.subIdx}:${hit.segIdx + 1}`]);
        const newId = await state.engine.call('setPathD', state.nodeEditId, subpathsToSvgD(state.nodeSubpaths), true);
        if (newId) { state.nodeEditId = newId; state.selectedIds = [newId]; }
        state.recordHistory('Insert node');
        await state.refreshUI();
        render();
        state.setStatus('Inserted node via de Casteljau Bezier subdivision.');
      }
    } else if (showDirectGradientHandles() && state.activeGradient) {
      // Double-click along gradient line inserts a new stop
      const g = state.activeGradient;
      const dx = s2dX(sx), dy = s2dY(sy);
      const x1 = g.type === 'linear' ? g.x1 : g.cx;
      const y1 = g.type === 'linear' ? g.y1 : g.cy;
      const x2 = g.type === 'linear' ? g.x2 : g.cx + g.r;
      const y2 = g.type === 'linear' ? g.y2 : g.cy;
      const vx = x2 - x1, vy = y2 - y1;
      const len2 = vx * vx + vy * vy || 1;
      const t = Math.max(0.05, Math.min(0.95, ((dx - x1) * vx + (dy - y1) * vy) / len2));
      g.stops.push({ offset: Number(t.toFixed(3)), color: state.defaultFill });
      g.stops.sort((a, b) => a.offset - b.offset);
      state.selectedGradStop = g.stops.findIndex((s) => Math.abs(s.offset - t) < 0.01);
      await pushActiveGradient(true);
      state.recordHistory('Add gradient stop');
      await state.refreshUI();
      render();
      state.setStatus(`Added gradient stop at ${Math.round(t * 100)}%.`);
    }
  }

  canvas.addEventListener('dblclick', async (e) => {
    const rect = canvas.getBoundingClientRect();
    await handleDoubleAction(e.clientX - rect.left, e.clientY - rect.top, false);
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
    // Instant 120fps GPU zoom preview + debounced sharp Cairo re-render!
    paintGpuCameraPreview();
    scheduleDebouncedSharpRender(85);
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (state.tool === 'pen') {
      if (e.key === 'Enter') { e.preventDefault(); finishPenPath(false); }
      if (e.key === 'Escape') { state.penPoints = []; state.penCursor = null; redrawOverlays(); }
    }
  });

  window.addEventListener('resize', render);

  state.render = render;
  state.redrawOverlays = redrawOverlays;
  state.fitPage = fitPage;
  state.setTool = setTool;
  state.pushActiveGradient = pushActiveGradient;
  state.showDirectGradientHandles = showDirectGradientHandles;
}
