// Track 1 & 2 Pro Pure-JS Utilities:
// HSV Color Wheel, Symbols Library, Paint Bucket Flood-Fill, Multi-Color Potrace, File System Access API & WebP/JPEG Export
import { downloadBlob } from './state.js';

export const SYMBOLS_LIBRARY = [
  { id: 'sym-arrow-r', name: 'Arrow Right', vb: '0 0 24 24', inner: '<path d="M3 12h16M13 6l6 6-6 6" fill="none" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'sym-arrow-bend', name: 'Curved Arrow', vb: '0 0 24 24', inner: '<path d="M5 19C5 10 10 6 19 6M14 2l5 4-5 4" fill="none" stroke="#a855f7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'sym-star', name: 'Badge Star', vb: '0 0 24 24', inner: '<path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z" fill="#facc15" stroke="#92400e" stroke-width="1.3"/>' },
  { id: 'sym-heart', name: 'Heart', vb: '0 0 24 24', inner: '<path d="M12 21C12 21 3 14.5 3 8.5A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 9 2.5C21 14.5 12 21 12 21z" fill="#f43f5e" stroke="#881337" stroke-width="1.2"/>' },
  { id: 'sym-check', name: 'Check Circle', vb: '0 0 24 24', inner: '<circle cx="12" cy="12" r="10" fill="#22c55e"/><path d="M7.5 12.2l3 3 6-6.5" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'sym-bolt', name: 'Lightning', vb: '0 0 24 24', inner: '<path d="M13 2L4 14h7l-1 8 10-12h-7z" fill="#fbbf24" stroke="#b45309" stroke-width="1.2" stroke-linejoin="round"/>' },
  { id: 'sym-cloud', name: 'Cloud', vb: '0 0 24 24', inner: '<path d="M6.5 19h11a4.5 4.5 0 0 0 .8-8.9A6 6 0 0 0 6.8 8.3 4.2 4.2 0 0 0 6.5 19z" fill="#38bdf8" stroke="#0369a1" stroke-width="1.3"/>' },
  { id: 'sym-gear', name: 'Gear', vb: '0 0 24 24', inner: '<circle cx="12" cy="12" r="7" fill="none" stroke="#94a3b8" stroke-width="4" stroke-dasharray="3.2 2.3"/><circle cx="12" cy="12" r="4.5" fill="#475569" stroke="#e2e8f0" stroke-width="1.3"/>' },
  { id: 'sym-db', name: 'Database', vb: '0 0 24 24', inner: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3" fill="#6366f1" stroke="#c7d2fe" stroke-width="1.2"/><path d="M4.5 5.5v13c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-13" fill="#4f46e5" stroke="#c7d2fe" stroke-width="1.2"/><path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" fill="none" stroke="#c7d2fe" stroke-width="1.2"/>' },
  { id: 'sym-flow-proc', name: 'Flow Process', vb: '0 0 36 24', inner: '<rect x="2" y="2" width="32" height="20" rx="4" fill="#1e40af" stroke="#93c5fd" stroke-width="1.8"/>' },
  { id: 'sym-flow-dec', name: 'Flow Decision', vb: '0 0 32 24', inner: '<path d="M16 2L30 12 16 22 2 12z" fill="#7c2d12" stroke="#fdba74" stroke-width="1.8"/>' },
  { id: 'sym-flow-io', name: 'Flow Data', vb: '0 0 36 24', inner: '<path d="M7 2h27l-5 20H2z" fill="#065f46" stroke="#6ee7b7" stroke-width="1.8"/>' },
  { id: 'sym-user', name: 'User Avatar', vb: '0 0 24 24', inner: '<circle cx="12" cy="8" r="4" fill="#e2e8f0"/><path d="M4.5 20c0-4.2 3.4-7 7.5-7s7.5 2.8 7.5 7z" fill="#94a3b8"/>' },
  { id: 'sym-pin', name: 'Map Pin', vb: '0 0 24 24', inner: '<path d="M12 22s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12z" fill="#ef4444" stroke="#7f1d1d" stroke-width="1.2"/><circle cx="12" cy="10" r="2.6" fill="#fff"/>' },
  { id: 'sym-shield', name: 'Shield', vb: '0 0 24 24', inner: '<path d="M12 2l8 3.5v6.5c0 5.2-3.4 9-8 10-4.6-1-8-4.8-8-10V5.5z" fill="#0ea5e9" stroke="#bae6fd" stroke-width="1.4"/>' },
  { id: 'sym-spark', name: 'Sparkle', vb: '0 0 24 24', inner: '<path d="M12 2c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10z" fill="#ec4899" stroke="#fbcfe8" stroke-width="1.1"/>' },
];

// Interactive HSV Color Wheel + Inner SV Square on <canvas>
export function initColorWheel(canvas, onColor) {
  if (!canvas) return { setHex: () => {} };
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const cx = size / 2, cy = size / 2;
  const rOuter = size / 2 - 4;
  const rInner = rOuter - 15;
  const sqHalf = Math.floor(rInner * 0.67);
  const sqX = cx - sqHalf, sqY = cy - sqHalf, sqSize = sqHalf * 2;

  let hue = 212, sat = 0.76, val = 0.89;
  let dragPart = null;

  function hsvToHex(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    const to2 = (u) => Math.round(Math.max(0, Math.min(1, u + m)) * 255).toString(16).padStart(2, '0');
    return `#${to2(r)}${to2(g)}${to2(b)}`;
  }

  function hexToHsv(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
    if (!m) return;
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    val = mx;
    sat = mx === 0 ? 0 : d / mx;
    if (d !== 0) {
      if (mx === r) hue = (60 * (((g - b) / d) % 6) + 360) % 360;
      else if (mx === g) hue = 60 * ((b - r) / d + 2);
      else hue = 60 * ((r - g) / d + 4);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, size, size);
    // Hue ring
    for (let a = 0; a < 360; a += 2) {
      const r0 = (a * Math.PI) / 180;
      const r1 = ((a + 3) * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(cx, cy, (rOuter + rInner) / 2, r0, r1);
      ctx.strokeStyle = `hsl(${a}, 100%, 50%)`;
      ctx.lineWidth = rOuter - rInner;
      ctx.stroke();
    }
    // Hue cursor
    const hRad = (hue * Math.PI) / 180;
    const hx = cx + Math.cos(hRad) * ((rOuter + rInner) / 2);
    const hy = cy + Math.sin(hRad) * ((rOuter + rInner) / 2);
    ctx.beginPath();
    ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner SV square
    const pure = hsvToHex(hue, 1, 1);
    const gH = ctx.createLinearGradient(sqX, sqY, sqX + sqSize, sqY);
    gH.addColorStop(0, '#ffffff');
    gH.addColorStop(1, pure);
    ctx.fillStyle = gH;
    ctx.fillRect(sqX, sqY, sqSize, sqSize);

    const gV = ctx.createLinearGradient(sqX, sqY, sqX, sqY + sqSize);
    gV.addColorStop(0, 'rgba(0,0,0,0)');
    gV.addColorStop(1, '#000000');
    ctx.fillStyle = gV;
    ctx.fillRect(sqX, sqY, sqSize, sqSize);
    ctx.strokeStyle = '#404040';
    ctx.lineWidth = 1;
    ctx.strokeRect(sqX + 0.5, sqY + 0.5, sqSize - 1, sqSize - 1);

    // SV cursor
    const px = sqX + sat * sqSize;
    const py = sqY + (1 - val) * sqSize;
    ctx.beginPath();
    ctx.arc(px, py, 5.5, 0, Math.PI * 2);
    ctx.strokeStyle = val > 0.5 ? '#0f172a' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function updateFromPointer(e, commit) {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * size;
    const y = ((e.clientY - rect.top) / rect.height) * size;
    if (dragPart === 'ring') {
      hue = ((Math.atan2(y - cy, x - cx) * 180) / Math.PI + 360) % 360;
    } else if (dragPart === 'sv') {
      sat = Math.max(0, Math.min(1, (x - sqX) / sqSize));
      val = Math.max(0, Math.min(1, 1 - (y - sqY) / sqSize));
    }
    draw();
    onColor(hsvToHex(hue, sat, val), commit);
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * size;
    const y = ((e.clientY - rect.top) / rect.height) * size;
    const dist = Math.hypot(x - cx, y - cy);
    if (dist >= rInner - 3 && dist <= rOuter + 4) dragPart = 'ring';
    else if (x >= sqX - 4 && x <= sqX + sqSize + 4 && y >= sqY - 4 && y <= sqY + sqSize + 4) dragPart = 'sv';
    else return;
    updateFromPointer(e, false);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragPart) return;
    updateFromPointer(e, false);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!dragPart) return;
    updateFromPointer(e, true);
    dragPart = null;
  });

  draw();
  return {
    setHex(hex) {
      hexToHsv(hex);
      draw();
    },
  };
}

// Fast BFS Scanline Flood-Fill for Paint Bucket Tool (U) -> produces compact RGBA mask for C++ Potrace
export function floodFillToMask(rgba, w, h, startX, startY, tolerance = 28) {
  const sx = Math.floor(startX), sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;
  const sIdx = (sy * w + sx) * 4;
  const tr = rgba[sIdx], tg = rgba[sIdx + 1], tb = rgba[sIdx + 2], ta = rgba[sIdx + 3];

  const visited = new Uint8Array(w * h);
  const stack = [sx, sy];
  let minX = sx, maxX = sx, minY = sy, maxY = sy;
  let count = 0;
  const maxPixels = Math.min(w * h, 450000);

  const tolSq = tolerance * tolerance * 3;
  const matches = (pos) => {
    const i = pos * 4;
    const dr = rgba[i] - tr, dg = rgba[i + 1] - tg, db = rgba[i + 2] - tb, da = rgba[i + 3] - ta;
    return (dr * dr + dg * dg + db * db + da * da) <= tolSq;
  };

  while (stack.length > 0 && count < maxPixels) {
    const y = stack.pop();
    const x = stack.pop();
    const pos = y * w + x;
    if (visited[pos] || !matches(pos)) continue;

    // Expand horizontally
    let lx = x;
    while (lx > 0 && !visited[y * w + (lx - 1)] && matches(y * w + (lx - 1))) lx--;
    let rx = x;
    while (rx < w - 1 && !visited[y * w + (rx + 1)] && matches(y * w + (rx + 1))) rx++;

    if (lx < minX) minX = lx;
    if (rx > maxX) maxX = rx;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    let spanUp = false, spanDown = false;
    for (let cx = lx; cx <= rx; cx++) {
      visited[y * w + cx] = 1;
      count++;
      if (y > 0) {
        const up = (y - 1) * w + cx;
        if (!visited[up] && matches(up)) {
          if (!spanUp) { stack.push(cx, y - 1); spanUp = true; }
        } else spanUp = false;
      }
      if (y < h - 1) {
        const dn = (y + 1) * w + cx;
        if (!visited[dn] && matches(dn)) {
          if (!spanDown) { stack.push(cx, y + 1); spanDown = true; }
        } else spanDown = false;
      }
    }
  }

  if (count < 9) return null;
  const pad = 2;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad);
  maxY = Math.min(h - 1, maxY + pad);
  const mw = maxX - minX + 1;
  const mh = maxY - minY + 1;

  // Build white background with black filled mask pixels for Potrace
  const maskRgba = new Uint8Array(mw * mh * 4);
  maskRgba.fill(255);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      if (visited[(minY + y) * w + (minX + x)]) {
        const o = (y * mw + x) * 4;
        maskRgba[o] = 0; maskRgba[o + 1] = 0; maskRgba[o + 2] = 0; maskRgba[o + 3] = 255;
      }
    }
  }
  return { maskRgba, x: minX, y: minY, w: mw, h: mh, count };
}

// Multi-Color K-Means Quantizer + Stacked C++ libpotrace Trace Bitmap
export async function traceBitmapMultiColor(sourceCanvas, numColors, turdsize, alphamax, docW, docH, engine) {
  const w = sourceCanvas.width, h = sourceCanvas.height;
  const sctx = sourceCanvas.getContext('2d');
  const data = sctx.getImageData(0, 0, w, h).data;
  const K = Math.max(2, Math.min(10, numColors));

  // Sample non-white/non-transparent pixels for k-means centroids
  const samples = [];
  const stride = Math.max(1, Math.floor((w * h) / 4000));
  for (let i = 0; i < w * h; i += stride) {
    const o = i * 4;
    if (data[o + 3] < 40) continue;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    if (r > 246 && g > 246 && b > 246) continue;
    samples.push([r, g, b]);
  }
  if (!samples.length) return [];

  // Initialize centroids evenly spaced from samples
  const centroids = [];
  for (let k = 0; k < K; k++) {
    centroids.push([...samples[Math.floor((k * samples.length) / K)]]);
  }

  // 8 iterations of k-means
  for (let iter = 0; iter < 8; iter++) {
    const sums = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (const [r, g, b] of samples) {
      let best = 0, bestD = Infinity;
      for (let k = 0; k < K; k++) {
        const dr = r - centroids[k][0], dg = g - centroids[k][1], db = b - centroids[k][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) { bestD = d; best = k; }
      }
      sums[best][0] += r; sums[best][1] += g; sums[best][2] += b; sums[best][3]++;
    }
    for (let k = 0; k < K; k++) {
      if (sums[k][3] > 0) {
        centroids[k][0] = sums[k][0] / sums[k][3];
        centroids[k][1] = sums[k][1] / sums[k][3];
        centroids[k][2] = sums[k][2] / sums[k][3];
      }
    }
  }

  // Sort centroids lightest -> darkest so darker details layer cleanly on top
  centroids.sort((a, b) => (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11) - (a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11));

  // Assign every pixel to nearest centroid (or -1 for background white)
  const labels = new Int8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (data[o + 3] < 40) { labels[i] = -1; continue; }
    const r = data[o], g = data[o + 1], b = data[o + 2];
    if (r > 246 && g > 246 && b > 246) { labels[i] = -1; continue; }
    let best = 0, bestD = Infinity;
    for (let k = 0; k < K; k++) {
      const dr = r - centroids[k][0], dg = g - centroids[k][1], db = b - centroids[k][2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = k; }
    }
    labels[i] = best;
  }

  const targetW = Math.min(280, docW * 0.48);
  const targetH = targetW * (h / w);
  const tx = (docW - targetW) / 2;
  const ty = (docH - targetH) / 2;

  const createdIds = [];
  for (let k = 0; k < K; k++) {
    // Stacked mask: include layer k and all layers >= k to eliminate anti-aliased hairline gaps
    const mask = new Uint8Array(w * h * 4);
    mask.fill(255);
    let hits = 0;
    for (let i = 0; i < w * h; i++) {
      if (labels[i] >= k) {
        const o = i * 4;
        mask[o] = 0; mask[o + 1] = 0; mask[o + 2] = 0; mask[o + 3] = 255;
        hits++;
      }
    }
    if (hits < 12) continue;
    const hex = '#' + centroids[k].map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('');
    const id = await engine.callTransfer(
      'traceBitmap',
      [mask, w, h, 128, false, turdsize, alphamax, hex, tx, ty, targetW, targetH],
      [mask.buffer]
    );
    if (id) createdIds.push(id);
  }

  if (createdIds.length >= 2) {
    const gid = await engine.call('groupObjects', createdIds.join(','));
    return gid ? [gid] : createdIds;
  }
  return createdIds;
}

// File System Access API (Direct Open / Save to Disk in Chromium, graceful fallback elsewhere)
let currentFileHandle = null;

export async function openLocalSvgWithFSA() {
  if (!('showOpenFilePicker' in window)) return null;
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'SVG Vector Graphic', accept: { 'image/svg+xml': ['.svg'] } }],
    });
    currentFileHandle = handle;
    const file = await handle.getFile();
    return { name: file.name, text: await file.text(), handle };
  } catch (err) {
    if (err?.name === 'AbortError') return { aborted: true };
    return null;
  }
}

export async function saveLocalSvgWithFSA(svgText, forceSaveAs = false) {
  if (!('showSaveFilePicker' in window)) {
    downloadBlob(new Blob([svgText], { type: 'image/svg+xml' }), 'inkscape-drawing.svg');
    return { mode: 'download' };
  }
  try {
    if (!currentFileHandle || forceSaveAs) {
      currentFileHandle = await window.showSaveFilePicker({
        suggestedName: 'inkscape-drawing.svg',
        types: [{ description: 'SVG Vector Graphic', accept: { 'image/svg+xml': ['.svg'] } }],
      });
    }
    const writable = await currentFileHandle.createWritable();
    await writable.write(svgText);
    await writable.close();
    return { mode: 'fsa', name: currentFileHandle.name };
  } catch (err) {
    if (err?.name === 'AbortError') return { aborted: true };
    downloadBlob(new Blob([svgText], { type: 'image/svg+xml' }), 'inkscape-drawing.svg');
    return { mode: 'download' };
  }
}

// Export WebP or JPEG from WASM-rendered PNG ArrayBuffer
export async function exportRasterFromPngBuffer(pngArrayBuffer, mimeType, filename, quality = 0.92) {
  const blob = new Blob([pngArrayBuffer], { type: 'image/png' });
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d');
  if (mimeType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const outBlob = await new Promise((res) => c.toBlob(res, mimeType, quality));
  downloadBlob(outBlob, filename);
  return outBlob.size;
}
