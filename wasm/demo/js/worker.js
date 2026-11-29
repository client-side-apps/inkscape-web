// Dedicated Web Worker running inkscape-core.wasm off the main UI thread
import createInkscapeModule from '../inkscape-core.js';

let session = null;

self.onmessage = async (ev) => {
  const { id, type, method, args } = ev.data;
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
      const [w, h, panX, panY, zoom, checkerboard] = args;
      const t0 = performance.now();
      const view = session.renderViewport(w, h, panX, panY, zoom, checkerboard);
      const dt = performance.now() - t0;
      const copy = new Uint8ClampedArray(view.length);
      copy.set(view);
      self.postMessage(
        { id, ok: true, result: { rgba: copy.buffer, w, h, dt } },
        [copy.buffer]
      );
      return;
    }

    if (type === 'snapshot') {
      const { selectedIds = [], nodeEditId = null, gradId = null, gradProp = 'fill', includeXml = false } = args || {};
      const objects = JSON.parse(session.listObjects());
      const validSet = new Set(objects.map((o) => o.id));
      const cleanSelected = selectedIds.filter((oid) => validSet.has(oid));

      const bboxes = {};
      for (const oid of cleanSelected) {
        const bj = session.getObjectBBox(oid);
        if (bj && bj !== 'null') bboxes[oid] = JSON.parse(bj);
      }

      const primaryId = cleanSelected[0] || null;
      const activeLpes = primaryId ? JSON.parse(session.listLpes(primaryId)) : [];
      const activeStyle = primaryId ? session.getObjectStyle(primaryId) : '';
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
        pages: JSON.parse(session.listPages()),
        guides: JSON.parse(session.listGuides()),
        bboxes,
        activeLpes,
        activeStyle,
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
