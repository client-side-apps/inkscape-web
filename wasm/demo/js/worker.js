// Dedicated Web Worker running inkscape-core.wasm (SIMD + DrawingCache + Half-Res + Dirty-Rect + Buffer Pool)
import createInkscapeModule from '../inkscape-core.js';

let session = null;
const bufferPool = [];

function acquireBuffer(byteLen) {
  for (let i = bufferPool.length - 1; i >= 0; i--) {
    if (bufferPool[i].byteLength === byteLen) {
      return bufferPool.splice(i, 1)[0];
    }
  }
  return new ArrayBuffer(byteLen);
}

self.onmessage = async (ev) => {
  const { id, type, method, args, buf } = ev.data;

  // Return transferred pixel buffer to pool (zero-GC frame pipeline)
  if (type === 'recycle') {
    if (buf && buf.byteLength > 0 && bufferPool.length < 4) {
      bufferPool.push(buf);
    }
    return;
  }

  try {
    if (type === 'init') {
      const Module = await createInkscapeModule({
        locateFile: (file) => new URL(`../${file}`, import.meta.url).href,
      });
      session = new Module.InkscapeSession();
      self.postMessage({
        id,
        ok: true,
        result: {
          version: session.version(),
          fonts: JSON.parse(session.listFonts()),
        },
      });
      return;
    }

    if (!session) throw new Error('WASM session not initialized');

    if (type === 'render') {
      const [w, h, panX, panY, zoom, checkerboard, dirty, renderScale = 1.0] = args;
      const sc = Math.max(0.25, Math.min(1.0, Number(renderScale) || 1.0));
      const surfW = Math.max(1, Math.round(w * sc));
      const surfH = Math.max(1, Math.round(h * sc));
      const t0 = performance.now();

      let rx = 0, ry = 0, rw = surfW, rh = surfH;
      let view;
      const useDirty = Boolean(sc === 1.0 && dirty && dirty.w > 0 && dirty.h > 0 && dirty.w * dirty.h < w * h * 0.72);
      if (useDirty) {
        rx = Math.max(0, Math.floor(dirty.x));
        ry = Math.max(0, Math.floor(dirty.y));
        rw = Math.min(w - rx, Math.ceil(dirty.w));
        rh = Math.min(h - ry, Math.ceil(dirty.h));
        view = session.renderViewportScaled(w, h, panX, panY, zoom, checkerboard, rx, ry, rw, rh, 1.0);
        if (view.length === w * h * 4) { rx = 0; ry = 0; rw = w; rh = h; }
      } else {
        view = session.renderViewportScaled(w, h, panX, panY, zoom, checkerboard, 0, 0, w, h, sc);
        rx = 0; ry = 0; rw = surfW; rh = surfH;
      }
      const dt = performance.now() - t0;
      const outBuf = acquireBuffer(view.length);
      new Uint8ClampedArray(outBuf).set(view);
      const isDirty = (sc === 1.0) && !(rx === 0 && ry === 0 && rw === surfW && rh === surfH);
      self.postMessage(
        {
          id,
          ok: true,
          result: {
            rgba: outBuf,
            x: rx, y: ry, w: rw, h: rh,
            surfW, surfH,
            fullW: w, fullH: h,
            panX, panY, zoom,
            renderScale: sc,
            dt,
            isDirty,
          },
        },
        [outBuf]
      );
      return;
    }

    // Fast selection-only snapshot (skips full listObjects / pages / guides serialization!)
    if (type === 'selectionSnapshot') {
      const { selectedIds = [], nodeEditId = null, gradId = null, gradProp = 'fill' } = args || {};
      const bboxes = {};
      for (const oid of selectedIds) {
        const bj = session.getObjectBBox(oid);
        if (bj && bj !== 'null') bboxes[oid] = JSON.parse(bj);
      }
      const primaryId = selectedIds[0] || null;
      const activeLpes = primaryId ? JSON.parse(session.listLpes(primaryId)) : [];
      const activeStyle = primaryId ? session.getObjectStyle(primaryId) : '';
      let activeShapeParams = null;
      if (primaryId) {
        const spj = session.getShapeParams(primaryId);
        if (spj && spj !== 'null') activeShapeParams = JSON.parse(spj);
      }
      let activeGradient = null;
      const gTarget = gradId || primaryId;
      if (gTarget) {
        const gj = session.getObjectGradient(gTarget, gradProp || 'fill');
        if (gj && gj !== 'null') activeGradient = JSON.parse(gj);
      }
      let nodeSubpaths = null;
      if (nodeEditId) {
        nodeSubpaths = JSON.parse(session.getPathNodes(nodeEditId));
      }
      self.postMessage({
        id,
        ok: true,
        result: { bboxes, activeLpes, activeStyle, activeShapeParams, activeGradient, nodeSubpaths },
      });
      return;
    }

    if (type === 'snapshot') {
      const { selectedIds = [], nodeEditId = null, gradId = null, gradProp = 'fill', includeXml = false } = args || {};
      const objects = JSON.parse(session.listObjects());
      const validSet = new Set(objects.map((o) => o.id));
      const cleanSelected = selectedIds.filter((oid) => validSet.has(oid));

      const bboxes = {};
      for (const o of objects) {
        if (o.bbox && cleanSelected.includes(o.id)) bboxes[o.id] = o.bbox;
      }
      for (const oid of cleanSelected) {
        if (!bboxes[oid]) {
          const bj = session.getObjectBBox(oid);
          if (bj && bj !== 'null') bboxes[oid] = JSON.parse(bj);
        }
      }

      const primaryId = cleanSelected[0] || null;
      const activeLpes = primaryId ? JSON.parse(session.listLpes(primaryId)) : [];
      const activeStyle = primaryId ? session.getObjectStyle(primaryId) : '';
      let activeShapeParams = null;
      if (primaryId) {
        const spj = session.getShapeParams(primaryId);
        if (spj && spj !== 'null') activeShapeParams = JSON.parse(spj);
      }
      let activeGradient = null;
      const gTarget = gradId || primaryId;
      if (gTarget && validSet.has(gTarget)) {
        const gj = session.getObjectGradient(gTarget, gradProp || 'fill');
        if (gj && gj !== 'null') activeGradient = JSON.parse(gj);
      }

      let nodeSubpaths = null;
      if (nodeEditId && validSet.has(nodeEditId)) {
        nodeSubpaths = JSON.parse(session.getPathNodes(nodeEditId));
      }

      const result = {
        width: session.getWidth(),
        height: session.getHeight(),
        objects,
        selectedIds: cleanSelected,
        activeLayer: session.getActiveLayer(),
        activeContainer: session.getActiveContainer(),
        pages: JSON.parse(session.listPages()),
        guides: JSON.parse(session.listGuides()),
        bboxes,
        activeLpes,
        activeStyle,
        activeShapeParams,
        activeGradient,
        nodeSubpaths,
        xml: includeXml ? session.exportSvg() : null,
      };
      self.postMessage({ id, ok: true, result });
      return;
    }

    if (type === 'binary') {
      const view = session[method](...(args || []));
      const copy = new Uint8Array(view.length);
      copy.set(view);
      self.postMessage({ id, ok: true, result: copy.buffer }, [copy.buffer]);
      return;
    }

    if (type === 'call') {
      const fn = session[method];
      if (typeof fn !== 'function') throw new Error(`Unknown session method: ${method}`);
      const res = fn.apply(session, args || []);
      self.postMessage({ id, ok: true, result: res });
      return;
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
