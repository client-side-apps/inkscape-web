// Shared application state, sample SVG documents, and Inkscape color palette

export const SAMPLES = {
  showcase: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="800" height="540" viewBox="0 0 800 540">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    <linearGradient id="heroGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
    <radialGradient id="orbGrad" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="55%" stop-color="#f97316"/>
      <stop offset="100%" stop-color="#dc2626"/>
    </radialGradient>
    <filter id="glow" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="8" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>
  <g inkscape:groupmode="layer" inkscape:label="Showcase" id="layer1">
    <rect id="backdrop" x="24" y="24" width="752" height="492" rx="22" style="fill:url(#bgGrad);stroke:#334155;stroke-width:2"/>
    <circle id="glow-orb" cx="615" cy="155" r="78" style="fill:url(#orbGrad);filter:url(#glow);opacity:0.95"/>
    <path id="mountain-logo"
          d="M 110,360 L 235,155 C 245,138 265,138 275,155 L 330,245 L 372,185 C 382,170 400,170 410,185 L 515,360 Z"
          style="fill:url(#heroGrad);stroke:#f8fafc;stroke-width:3;stroke-linejoin:round"/>
    <rect id="bool-rect" x="505" y="255" width="145" height="125" rx="16"
          style="fill:#22c55e;fill-opacity:0.84;stroke:#ecfdf5;stroke-width:2.5"/>
    <circle id="bool-circle" cx="645" cy="318" r="68"
            style="fill:#a855f7;fill-opacity:0.84;stroke:#faf5ff;stroke-width:2.5"/>
    <text id="title-text" x="62" y="96"
          style="font-size:38px;font-family:'Noto Sans',sans-serif;fill:#f8fafc;stroke:none">Inkscape in WebAssembly</text>
    <text id="subtitle-text" x="64" y="130"
          style="font-size:17px;font-family:'Noto Sans',sans-serif;fill:#94a3b8;stroke:none">Real SPDocument + Cairo + Pango + HarfBuzz + 2Geom + Livarot</text>
    <text id="hint-text" x="64" y="458"
          style="font-size:14.5px;font-family:'Adwaita Mono',monospace;fill:#38bdf8;stroke:none">Try Node Tool (N) on the mountain, or Shift+Click shapes -> Path -> Union</text>
  </g>
</svg>`,

  booleans: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="800" height="540" viewBox="0 0 800 540">
  <g inkscape:groupmode="layer" inkscape:label="Boolean Playground" id="layer1">
    <circle id="circle-a" cx="310" cy="270" r="120" style="fill:#3b82f6;fill-opacity:0.75;stroke:#1e3a8a;stroke-width:3"/>
    <circle id="circle-b" cx="450" cy="270" r="120" style="fill:#f43f5e;fill-opacity:0.75;stroke:#881337;stroke-width:3"/>
    <rect id="rect-c" x="308" y="120" width="144" height="300" rx="18" style="fill:#10b981;fill-opacity:0.65;stroke:#064e3b;stroke-width:3"/>
    <text id="bool-label" x="175" y="70" style="font-size:24px;font-family:'Noto Sans',sans-serif;fill:#0f172a">Shift+Click two shapes -> Path -> Union / Difference / Exclusion</text>
  </g>
</svg>`,

  icon: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="640" height="640" viewBox="0 0 640 640">
  <defs>
    <linearGradient id="cardGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1d4ed8"/>
      <stop offset="100%" stop-color="#7c3aed"/>
    </linearGradient>
    <linearGradient id="nibGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#cbd5e1"/>
    </linearGradient>
  </defs>
  <g inkscape:groupmode="layer" inkscape:label="Background" id="layer-bg">
    <rect id="app-tile" x="70" y="70" width="500" height="500" rx="110" style="fill:url(#cardGrad);stroke:#93c5fd;stroke-width:4"/>
  </g>
  <g inkscape:groupmode="layer" inkscape:label="Vector Nib" id="layer-fg">
    <path id="pen-nib" d="M 320,145 L 445,335 L 385,485 L 255,485 L 195,335 Z"
          style="fill:url(#nibGrad);stroke:#0f172a;stroke-width:5;stroke-linejoin:round"/>
    <circle id="nib-hole" cx="320" cy="340" r="28" style="fill:#1e293b;stroke:#38bdf8;stroke-width:4"/>
    <path id="nib-slit" d="M 320,145 L 320,312" style="fill:none;stroke:#1e293b;stroke-width:7;stroke-linecap:round"/>
  </g>
</svg>`
};

// Classic Inkscape curated color palette strip
export const PALETTE = [
  '#000000', '#1a1a1a', '#333333', '#4d4d4d', '#666666', '#808080', '#999999', '#b3b3b3', '#cccccc', '#e6e6e6', '#ffffff',
  '#7f1d1d', '#b91c1c', '#dc2626', '#ef4444', '#f87171', '#fca5a5',
  '#7c2d12', '#c2410c', '#ea580c', '#f97316', '#fb923c', '#fdba74',
  '#713f12', '#a16207', '#ca8a04', '#eab308', '#facc15', '#fef08a',
  '#14532d', '#15803d', '#16a34a', '#22c55e', '#4ade80', '#86efac',
  '#134e4a', '#0f766e', '#0d9488', '#14b8a6', '#2dd4bf', '#5eead4',
  '#0c4a6e', '#0369a1', '#0284c7', '#0ea5e9', '#38bdf8', '#7dd3fc',
  '#1e3a8a', '#1d4ed8', '#2563eb', '#3b82f6', '#60a5fa', '#93c5fd',
  '#312e81', '#4338ca', '#4f46e5', '#6366f1', '#818cf8', '#a5b4fc',
  '#581c87', '#7e22ce', '#9333ea', '#a855f7', '#c084fc', '#d8b4fe',
  '#831843', '#be185d', '#db2777', '#ec4899', '#f472b6', '#f9a8d4'
];

export const state = {
  session: null,
  tool: 'select',          // select | node | rect | ellipse | star | pen | pencil | text | dropper | zoom | pan
  prevTool: 'select',
  selectMode: 'scale',     // scale | rotate (toggled by clicking already-selected object like Inkscape!)
  zoom: 1.0,
  panX: 40,
  panY: 30,
  checkerboard: false,
  grayscale: false,
  showGrid: false,
  snapGrid: false,
  gridStep: 20,
  showRulers: true,
  selectedIds: [],
  objects: [],
  activeDialog: 'fill',
  fsTab: 'fill',           // fill | stroke | style
  paintMode: 'flat',       // none | flat | linear | radial
  // Current drawing style defaults
  defaultFill: '#3584e4',
  defaultStroke: '#0f172a',
  defaultStrokeW: 2.5,
  // Per-tool parameters
  rectRx: 0,
  starPoints: 5,
  starRatio: 0.45,
  pencilSmooth: 0.004,
  textFont: 'Noto Sans',
  textSize: 32,
  textBold: false,
  textItalic: false,
  // Node editing state
  nodeEditId: null,
  nodeSubpaths: [],        // [{ closed, nodes: [{x,y,inX,inY,outX,outY}] }]
  selectedNode: null,      // { subIdx, nodeIdx }
  showNodeHandles: true,
  // Pen tool draft state
  penPoints: [],           // [{ x, y, inX, inY, outX, outY }]
  penCursor: null,
  // Cached rendered RGBA buffer for eyedropper
  lastFrameRgba: null,
  lastFrameW: 0,
  lastFrameH: 0,
  // Callbacks wired by modules
  render: () => {},
  refreshUI: () => {},
  fitPage: () => {},
  setStatus: () => {},
  setTool: () => {},
  openDialog: () => {},
};

export function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
  if (!m) return { h: 212, s: 76, l: 55 };
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function subpathsToSvgD(subpaths) {
  const parts = [];
  for (const sub of subpaths) {
    const ns = sub.nodes;
    if (!ns || ns.length < 2) continue;
    parts.push(`M ${ns[0].x.toFixed(2)},${ns[0].y.toFixed(2)}`);
    for (let i = 0; i < ns.length - 1; i++) {
      const a = ns[i], b = ns[i + 1];
      parts.push(`C ${a.outX.toFixed(2)},${a.outY.toFixed(2)} ${b.inX.toFixed(2)},${b.inY.toFixed(2)} ${b.x.toFixed(2)},${b.y.toFixed(2)}`);
    }
    if (sub.closed) {
      const a = ns[ns.length - 1], b = ns[0];
      parts.push(`C ${a.outX.toFixed(2)},${a.outY.toFixed(2)} ${b.inX.toFixed(2)},${b.inY.toFixed(2)} ${b.x.toFixed(2)},${b.y.toFixed(2)} Z`);
    }
  }
  return parts.join(' ');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
