// Track 4 Importers & Exporters (Pure JS):
// 1. Lazy-Loaded PDF & Adobe Illustrator (.ai) Vector Importer (PDF.js operator list -> editable SVG)
// 2. AutoCAD DXF CAD Importer & Exporter (LINE, LWPOLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE, TEXT, LAYERS)

const ACI_COLORS = {
  1: '#ef4444', 2: '#facc15', 3: '#22c55e', 4: '#06b6d4',
  5: '#3b82f6', 6: '#d946ef', 7: '#0f172a', 8: '#64748b', 9: '#94a3b8',
};

function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============================================================================
// 1. AutoCAD DXF CAD Importer (R12 / R2000+) -> Editable Inkscape SVG
// ============================================================================
export function parseDxfToSvg(dxfText) {
  const rawLines = dxfText.replace(/\r/g, '').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    pairs.push([parseInt(rawLines[i].trim(), 10), rawLines[i + 1].trim()]);
  }

  let inEntities = false;
  const entities = [];
  let cur = null;

  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];
    if (code === 0 && val === 'SECTION') {
      const next = pairs[i + 1];
      if (next && next[0] === 2 && next[1] === 'ENTITIES') { inEntities = true; i++; }
      continue;
    }
    if (code === 0 && val === 'ENDSEC') {
      if (cur) { entities.push(cur); cur = null; }
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;

    if (code === 0) {
      if (cur) entities.push(cur);
      cur = { type: val, layer: '0', color: 7, pts: [], props: {} };
    } else if (cur) {
      if (code === 8) cur.layer = val || '0';
      else if (code === 62) cur.color = parseInt(val, 10) || 7;
      else if (cur.type === 'LWPOLYLINE' && code === 10) cur.pts.push([parseFloat(val), 0]);
      else if (cur.type === 'LWPOLYLINE' && code === 20 && cur.pts.length) cur.pts[cur.pts.length - 1][1] = parseFloat(val);
      else if (cur.type === 'SPLINE' && code === 10) cur.pts.push([parseFloat(val), 0]);
      else if (cur.type === 'SPLINE' && code === 20 && cur.pts.length) cur.pts[cur.pts.length - 1][1] = parseFloat(val);
      else cur.props[code] = val;
    }
  }
  if (cur) entities.push(cur);

  // Merge POLYLINE + VERTEX sequences
  const merged = [];
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type === 'POLYLINE') {
      const poly = { type: 'LWPOLYLINE', layer: e.layer, color: e.color, pts: [], props: { 70: e.props[70] || '0' } };
      while (i + 1 < entities.length && entities[i + 1].type !== 'SEQEND') {
        i++;
        if (entities[i].type === 'VERTEX') {
          poly.pts.push([parseFloat(entities[i].props[10] || 0), parseFloat(entities[i].props[20] || 0)]);
        }
      }
      merged.push(poly);
    } else if (e.type !== 'VERTEX' && e.type !== 'SEQEND') {
      merged.push(e);
    }
  }

  // Compute bounds to flip DXF Y-up into SVG Y-down nicely
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const include = (x, y) => {
    if (!isFinite(x) || !isFinite(y)) return;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  };

  for (const e of merged) {
    const p = e.props;
    if (e.type === 'LINE') {
      include(parseFloat(p[10]), parseFloat(p[20]));
      include(parseFloat(p[11]), parseFloat(p[21]));
    } else if (e.type === 'CIRCLE' || e.type === 'ARC') {
      const cx = parseFloat(p[10] || 0), cy = parseFloat(p[20] || 0), r = parseFloat(p[40] || 10);
      include(cx - r, cy - r); include(cx + r, cy + r);
    } else if (e.type === 'LWPOLYLINE' || e.type === 'SPLINE') {
      for (const [x, y] of e.pts) include(x, y);
    } else if (e.type === 'TEXT' || e.type === 'MTEXT') {
      include(parseFloat(p[10] || 0), parseFloat(p[20] || 0));
    }
  }
  if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 800; maxY = 540; }

  const rawW = Math.max(10, maxX - minX);
  const rawH = Math.max(10, maxY - minY);
  const targetW = 720, targetH = 460;
  const sc = Math.min(targetW / rawW, targetH / rawH);
  const padX = (800 - rawW * sc) / 2;
  const padY = (540 - rawH * sc) / 2;
  const tx = (x) => (padX + (x - minX) * sc).toFixed(2);
  const ty = (y) => (padY + (maxY - y) * sc).toFixed(2);

  const layerMap = new Map();
  const pushElem = (layer, el) => {
    if (!layerMap.has(layer)) layerMap.set(layer, []);
    layerMap.get(layer).push(el);
  };

  for (const e of merged) {
    const p = e.props;
    const stroke = ACI_COLORS[e.color] || '#0f172a';
    if (e.type === 'LINE') {
      const x1 = parseFloat(p[10] || 0), y1 = parseFloat(p[20] || 0);
      const x2 = parseFloat(p[11] || 0), y2 = parseFloat(p[21] || 0);
      pushElem(e.layer, `<path d="M ${tx(x1)},${ty(y1)} L ${tx(x2)},${ty(y2)}" style="fill:none;stroke:${stroke};stroke-width:2;stroke-linecap:round"/>`);
    } else if (e.type === 'CIRCLE') {
      const cx = parseFloat(p[10] || 0), cy = parseFloat(p[20] || 0), r = parseFloat(p[40] || 10) * sc;
      pushElem(e.layer, `<circle cx="${tx(cx)}" cy="${ty(cy)}" r="${r.toFixed(2)}" style="fill:none;stroke:${stroke};stroke-width:2"/>`);
    } else if (e.type === 'ARC') {
      const cx = parseFloat(p[10] || 0), cy = parseFloat(p[20] || 0), r = parseFloat(p[40] || 10);
      const a0 = parseFloat(p[50] || 0) * Math.PI / 180;
      let a1 = parseFloat(p[51] || 180) * Math.PI / 180;
      if (a1 <= a0) a1 += Math.PI * 2;
      const steps = Math.max(12, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 48));
      const cmds = [];
      for (let k = 0; k <= steps; k++) {
        const a = a0 + ((a1 - a0) * k) / steps;
        cmds.push(`${k === 0 ? 'M' : 'L'} ${tx(cx + r * Math.cos(a))},${ty(cy + r * Math.sin(a))}`);
      }
      pushElem(e.layer, `<path d="${cmds.join(' ')}" style="fill:none;stroke:${stroke};stroke-width:2"/>`);
    } else if ((e.type === 'LWPOLYLINE' || e.type === 'SPLINE') && e.pts.length >= 2) {
      const closed = (parseInt(p[70] || '0', 10) & 1) === 1;
      const cmds = e.pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'} ${tx(x)},${ty(y)}`);
      if (closed) cmds.push('Z');
      pushElem(e.layer, `<path d="${cmds.join(' ')}" style="fill:none;stroke:${stroke};stroke-width:2;stroke-linejoin:round"/>`);
    } else if (e.type === 'TEXT' || e.type === 'MTEXT') {
      const x = parseFloat(p[10] || 0), y = parseFloat(p[20] || 0);
      const sz = Math.max(10, Math.min(48, parseFloat(p[40] || 12) * sc));
      const txt = (p[1] || '').replace(/\\P/g, ' ');
      if (txt) {
        pushElem(e.layer, `<text x="${tx(x)}" y="${ty(y)}" style="font-size:${sz.toFixed(1)}px;font-family:'Noto Sans',sans-serif;fill:${stroke}">${escXml(txt)}</text>`);
      }
    }
  }

  const layerBlocks = [];
  let li = 1;
  for (const [layerName, elems] of layerMap.entries()) {
    layerBlocks.push(`  <g inkscape:groupmode="layer" inkscape:label="${escXml(layerName)}" id="dxf-layer-${li++}">\n    ${elems.join('\n    ')}\n  </g>`);
  }
  if (!layerBlocks.length) {
    layerBlocks.push('  <g inkscape:groupmode="layer" inkscape:label="DXF Layer 0" id="dxf-layer-1"/>');
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="800" height="540" viewBox="0 0 800 540">
${layerBlocks.join('\n')}
</svg>`;
}

// ============================================================================
// 2. AutoCAD DXF CAD Exporter (R12 compatible LINE/POLYLINE from SPDocument)
// ============================================================================
export async function exportDocumentToDxf(engine, objects, docHeight) {
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];

  for (const obj of objects) {
    if (obj.isLayer || !obj.isShape || !obj.visible) continue;
    const subpaths = JSON.parse(await engine.call('getPathNodes', obj.id));
    for (const sub of subpaths) {
      const ns = sub.nodes;
      if (!ns || ns.length < 2) continue;
      // Flatten cubic curves into high-res CAD polyline segments
      const poly = [];
      const segs = sub.closed ? ns.length : ns.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = ns[i], b = ns[(i + 1) % ns.length];
        const steps = 8;
        for (let k = 0; k < steps; k++) {
          const t = k / steps, mt = 1 - t;
          const x = mt * mt * mt * a.x + 3 * mt * mt * t * a.outX + 3 * mt * t * t * b.inX + t * t * t * b.x;
          const y = mt * mt * mt * a.y + 3 * mt * mt * t * a.outY + 3 * mt * t * t * b.inY + t * t * t * b.y;
          poly.push([x, docHeight - y]); // DXF Y-up
        }
      }
      if (!sub.closed) {
        const last = ns[ns.length - 1];
        poly.push([last.x, docHeight - last.y]);
      }
      for (let i = 0; i < poly.length - 1; i++) {
        out.push('0', 'LINE', '8', '0', '10', poly[i][0].toFixed(3), '20', poly[i][1].toFixed(3), '11', poly[i + 1][0].toFixed(3), '21', poly[i + 1][1].toFixed(3));
      }
      if (sub.closed && poly.length > 2) {
        const last = poly[poly.length - 1], first = poly[0];
        out.push('0', 'LINE', '8', '0', '10', last[0].toFixed(3), '20', last[1].toFixed(3), '11', first[0].toFixed(3), '21', first[1].toFixed(3));
      }
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

// ============================================================================
// 3. Lazy-Loaded PDF & Adobe Illustrator (.ai) Vector Importer via PDF.js
// ============================================================================
let pdfjsLibPromise = null;
async function loadPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';
      return mod;
    });
  }
  return pdfjsLibPromise;
}

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function rgbToHex(r, g, b) {
  const norm = (v) => Math.round(Math.max(0, Math.min(255, v <= 1 ? v * 255 : v))).toString(16).padStart(2, '0');
  return `#${norm(r)}${norm(g)}${norm(b)}`;
}

export async function importPdfOrAiToSvg(arrayBuffer) {
  const pdfjs = await loadPdfJs();
  const OPS = pdfjs.OPS;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;

  const firstPage = await doc.getPage(1);
  const vp0 = firstPage.getViewport({ scale: 1.0 });
  const docW = Math.round(vp0.width);
  const docH = Math.round(vp0.height);

  const layers = [];
  const pageNodes = [];
  let pageOffsetX = 0;

  for (let pNum = 1; pNum <= Math.min(doc.numPages, 8); pNum++) {
    const page = await doc.getPage(pNum);
    const vp = page.getViewport({ scale: 1.0 });
    const pw = Math.round(vp.width), ph = Math.round(vp.height);
    if (doc.numPages > 1) {
      pageNodes.push(`<inkscape:page x="${pageOffsetX}" y="0" width="${pw}" height="${ph}" id="pdf-page-${pNum}" inkscape:label="Page ${pNum}"/>`);
    }

    const opList = await page.getOperatorList();
    const elems = [];
    // PDF Y-up -> SVG Y-down transform + pageOffsetX
    let ctm = [1, 0, 0, -1, pageOffsetX, ph];
    const stack = [];
    let fillColor = '#000000';
    let strokeColor = '#000000';
    let lineWidth = 1;
    let curPath = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) {
        stack.push({ ctm: [...ctm], fillColor, strokeColor, lineWidth });
      } else if (fn === OPS.restore) {
        const s = stack.pop();
        if (s) { ctm = s.ctm; fillColor = s.fillColor; strokeColor = s.strokeColor; lineWidth = s.lineWidth; }
      } else if (fn === OPS.transform) {
        ctm = mulMat(ctm, args);
      } else if (fn === OPS.setFillRGBColor) {
        fillColor = rgbToHex(args[0], args[1], args[2]);
      } else if (fn === OPS.setFillGray) {
        fillColor = rgbToHex(args[0], args[0], args[0]);
      } else if (fn === OPS.setStrokeRGBColor) {
        strokeColor = rgbToHex(args[0], args[1], args[2]);
      } else if (fn === OPS.setStrokeGray) {
        strokeColor = rgbToHex(args[0], args[0], args[0]);
      } else if (fn === OPS.setLineWidth) {
        lineWidth = Math.max(0.5, args[0] || 1);
      } else if (fn === OPS.constructPath) {
        const [subOps, coords] = args;
        let ci = 0;
        for (const sop of subOps) {
          if (sop === OPS.moveTo) {
            const [x, y] = applyMat(ctm, coords[ci++], coords[ci++]);
            curPath.push(`M ${x.toFixed(2)},${y.toFixed(2)}`);
          } else if (sop === OPS.lineTo) {
            const [x, y] = applyMat(ctm, coords[ci++], coords[ci++]);
            curPath.push(`L ${x.toFixed(2)},${y.toFixed(2)}`);
          } else if (sop === OPS.curveTo) {
            const [x1, y1] = applyMat(ctm, coords[ci++], coords[ci++]);
            const [x2, y2] = applyMat(ctm, coords[ci++], coords[ci++]);
            const [x3, y3] = applyMat(ctm, coords[ci++], coords[ci++]);
            curPath.push(`C ${x1.toFixed(2)},${y1.toFixed(2)} ${x2.toFixed(2)},${y2.toFixed(2)} ${x3.toFixed(2)},${y3.toFixed(2)}`);
          } else if (sop === OPS.rectangle) {
            const rx = coords[ci++], ry = coords[ci++], rw = coords[ci++], rh = coords[ci++];
            const p0 = applyMat(ctm, rx, ry);
            const p1 = applyMat(ctm, rx + rw, ry);
            const p2 = applyMat(ctm, rx + rw, ry + rh);
            const p3 = applyMat(ctm, rx, ry + rh);
            curPath.push(`M ${p0[0].toFixed(2)},${p0[1].toFixed(2)} L ${p1[0].toFixed(2)},${p1[1].toFixed(2)} L ${p2[0].toFixed(2)},${p2[1].toFixed(2)} L ${p3[0].toFixed(2)},${p3[1].toFixed(2)} Z`);
          } else if (sop === OPS.closePath) {
            curPath.push('Z');
          }
        }
      } else if (fn === OPS.stroke || fn === OPS.closeStroke) {
        if (curPath.length) {
          if (fn === OPS.closeStroke) curPath.push('Z');
          elems.push(`<path d="${curPath.join(' ')}" style="fill:none;stroke:${strokeColor};stroke-width:${lineWidth.toFixed(2)}"/>`);
          curPath = [];
        }
      } else if (fn === OPS.fill || fn === OPS.eoFill) {
        if (curPath.length) {
          elems.push(`<path d="${curPath.join(' ')}" style="fill:${fillColor};stroke:none"/>`);
          curPath = [];
        }
      } else if (fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke) {
        if (curPath.length) {
          elems.push(`<path d="${curPath.join(' ')}" style="fill:${fillColor};stroke:${strokeColor};stroke-width:${lineWidth.toFixed(2)}"/>`);
          curPath = [];
        }
      } else if (fn === OPS.endPath) {
        curPath = [];
      }
    }

    // Extract editable text runs
    const tc = await page.getTextContent();
    for (const item of tc.items) {
      if (!item.str || !item.str.trim()) continue;
      const tr = item.transform; // [a,b,c,d,tx,ty]
      const fsize = Math.max(6, Math.hypot(tr[0], tr[1]));
      const x = pageOffsetX + tr[4];
      const y = ph - tr[5];
      elems.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" style="font-size:${fsize.toFixed(1)}px;font-family:'Noto Sans',sans-serif;fill:#0f172a">${escXml(item.str)}</text>`);
    }

    layers.push(`  <g inkscape:groupmode="layer" inkscape:label="PDF Page ${pNum}" id="pdf-layer-${pNum}">\n    ${elems.join('\n    ')}\n  </g>`);
    pageOffsetX += pw + 40;
  }

  const namedView = pageNodes.length
    ? `  <sodipodi:namedview id="namedview1">\n    ${pageNodes.join('\n    ')}\n  </sodipodi:namedview>\n`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" width="${docW}" height="${docH}" viewBox="0 0 ${docW} ${docH}">
${namedView}${layers.join('\n')}
</svg>`;
}
