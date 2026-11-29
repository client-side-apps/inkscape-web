// Shared application state, sample SVG documents, and Inkscape color palette
import { saveAutosave } from './persistence.js';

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
          style="font-size:38px;font-family:'Noto Sans',sans-serif;fill:#f8fafc;stroke:none">Inkweb</text>
    <text id="subtitle-text" x="64" y="130"
          style="font-size:17px;font-family:'Noto Sans',sans-serif;fill:#94a3b8;stroke:none">WebAssembly Vector Editor · Cairo + Pango + 2Geom + Livarot + Potrace</text>
    <text id="hint-text" x="64" y="458"
          style="font-size:14px;font-family:'Adwaita Mono',monospace;fill:#38bdf8;stroke:none">Try Gradient (G), Path FX, Trace Bitmap, Guides from rulers, or Smart Snap (%)</text>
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
    <text id="bool-label" x="145" y="70" style="font-size:22px;font-family:'Noto Sans',sans-serif;fill:#0f172a">Shift+Click two shapes -> Path -> Union / Difference / Clip / Mask</text>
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

export const PALETTES = {
  'Inkscape Default': [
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
    '#831843', '#be185d', '#db2777', '#ec4899', '#f472b6', '#f9a8d4',
  ],
  'Tango Icons': [
    '#2e3436', '#555753', '#888a85', '#babdb6', '#d3d7cf', '#eeeeec', '#ffffff',
    '#fce94f', '#edd400', '#c4a000', '#fcaf3e', '#f57900', '#ce5c00',
    '#e9b96e', '#c17d11', '#8f5902', '#8ae234', '#73d216', '#4e9a06',
    '#729fcf', '#3465a4', '#204a87', '#ad7fa8', '#75507b', '#5c3566',
    '#ef2929', '#cc0000', '#a40000',
  ],
  'Material Design': [
    '#000000', '#212121', '#616161', '#9e9e9e', '#e0e0e0', '#ffffff',
    '#f44336', '#e91e63', '#9c27b0', '#673ab7', '#3f51b5', '#2196f3',
    '#03a9f4', '#00bcd4', '#009688', '#4caf50', '#8bc34a', '#cddc39',
    '#ffeb3b', '#ffc107', '#ff9800', '#ff5722', '#795548', '#607d8b',
  ],
  'GNOME / Adwaita': [
    '#000000', '#241f31', '#3d3846', '#5e5c64', '#77767b', '#9a9996', '#c0bfbc', '#deddda', '#f6f5f4', '#ffffff',
    '#99c1f1', '#62a0ea', '#3584e4', '#1c71d8', '#1a5fb4',
    '#8ff0a4', '#57e389', '#33d17a', '#2ec27e', '#26a269',
    '#f9f06b', '#f8e45c', '#f6d32d', '#f5c211', '#e5a50a',
    '#ffbe6f', '#ffa348', '#ff7800', '#e66100', '#c64600',
    '#f66151', '#ed333b', '#e01b24', '#c01c28', '#a51d2d',
    '#dc8add', '#c061cb', '#9141ac', '#813d9c', '#613583',
  ],
  'Pastels & Earth': [
    '#1f2937', '#4b5563', '#9ca3af', '#f3f4f6', '#ffffff',
    '#fecaca', '#fed7aa', '#fef08a', '#bbf7d0', '#a5f3fc', '#bfdbfe', '#ddd6fe', '#fbcfe8',
    '#d6ccc2', '#e3d5ca', '#f5ebe0', '#d5bdaf', '#b08968', '#7f5539', '#582f0e',
    '#606c38', '#283618', '#dda15e', '#bc6c25',
  ],
};

export const PALETTE = PALETTES['Inkscape Default'];

export const UNIT_FACTORS = {
  px: 1,
  mm: 25.4 / 96,
  cm: 2.54 / 96,
  in: 1 / 96,
  pt: 72 / 96,
};

export function pxToUnit(px, unit = state.displayUnit) {
  return px * (UNIT_FACTORS[unit] || 1);
}

export function unitToPx(val, unit = state.displayUnit) {
  return val / (UNIT_FACTORS[unit] || 1);
}

export const GOOGLE_FONT_PRESETS = [
  { name: 'Roboto', file: 'Roboto-Regular.ttf', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/roboto/Roboto%5Bwdth%2Cwght%5D.ttf' },
  { name: 'Playfair Display', file: 'PlayfairDisplay-Regular.ttf', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf' },
  { name: 'Space Grotesk', file: 'SpaceGrotesk-Regular.ttf', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/spacegrotesk/SpaceGrotesk%5Bwght%5D.ttf' },
  { name: 'Pacifico', file: 'Pacifico-Regular.ttf', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/pacifico/Pacifico-Regular.ttf' },
  { name: 'JetBrains Mono', file: 'JetBrainsMono-Regular.ttf', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf' },
];

export const state = {
  engine: null,            // InkscapeEngineClient (Web Worker)
  tool: 'select',          // select | node | rect | ellipse | star | spiral | pen | pencil | calligraphy | text | gradient | dropper | eraser | spray | measure | page | zoom | pan
  prevTool: 'select',
  selectMode: 'scale',     // scale | rotate
  zoom: 1.0,
  panX: 40,
  panY: 30,
  checkerboard: false,
  grayscale: false,
  cmykProofing: false,
  showGrid: false,
  gridStep: 20,
  showRulers: true,

  // Smart Snapping configuration
  snapConfig: {
    enabled: true,
    nodes: true,
    bbox: true,
    page: true,
    guides: true,
    grid: false,
  },
  snapIndicator: null,

  // Cached Worker Document Snapshot
  docWidth: 800,
  docHeight: 540,
  activeLayer: '',
  activeContainer: '',     // Group isolation mode (<g> id)
  selectedIds: [],
  objects: [],
  bboxes: {},
  allBBoxes: {},
  pages: [],
  selectedPageId: null,
  guides: [],
  fonts: ['Noto Sans', 'Noto Serif', 'Adwaita Mono'],
  activeLpes: [],
  activeStyle: '',
  activeShapeParams: null, // { kind:'rect'|'circle'|'ellipse', ... }
  activeGradient: null,
  selectedGradStop: 0,
  rotationPivot: null,     // { x, y } custom doc-space rotation center crosshair
  lockAspect: false,
  displayUnit: 'px',
  activePaletteName: 'Inkscape Default',
  hoverHandle: null,
  hoverNodeKey: null,

  // Pro Tools State (Shape Builder, Paint Bucket, Connector, Flowed Text, Collab)
  shapeBuilderSourceIds: [],
  shapeBuilderRegions: [], // [{ idx, d, cx, cy, fill, path2d? }]
  shapeBuilderHover: -1,
  shapeBuilderGroups: [],  // Array of Arrays of region idx
  shapeBuilderDeleted: new Set(),
  bucketTolerance: 28,
  connectorRouting: 'orthogonal', // orthogonal | polyline
  connectorStartId: null,
  flowTextMode: false,
  collab: null,
  remotePeers: [],

  // Dialog & Paint State
  activeDialog: 'fill',
  fsTab: 'fill',           // fill | stroke | style
  paintMode: 'flat',       // none | flat | linear | radial
  gradStops: [
    { offset: 0, color: '#38bdf8' },
    { offset: 0.5, color: '#6366f1' },
    { offset: 1, color: '#ec4899' },
  ],
  defaultFill: '#3584e4',
  defaultStroke: '#0f172a',
  defaultStrokeW: 2.5,

  // Per-tool parameters
  rectRx: 0,
  starPoints: 5,
  starRatio: 0.45,
  spiralTurns: 3.5,
  spiralDivergence: 1.0,
  pencilSmooth: 0.004,
  calligraphyWidth: 16,
  calligraphyAngle: 35,
  eraserWidth: 18,
  sprayRadius: 48,
  textFont: 'Noto Sans',
  textSize: 32,
  textBold: false,
  textItalic: false,
  textAlign: 'start',

  // Clipboard (Copy / Cut / Paste / Paste Style)
  clipboardXml: [],        // Array of XML strings
  clipboardStyle: '',

  // Undo History & Autosave
  history: [],             // [{ label, time }]
  historyIndex: -1,
  lastAutosaveTs: null,

  // Node editing state
  nodeEditId: null,
  nodeSubpaths: [],        // [{ closed, nodes: [{x,y,inX,inY,outX,outY}] }]
  selectedNode: null,      // primary { subIdx, nodeIdx }
  selectedNodes: new Set(),// Set of "subIdx:nodeIdx"
  showNodeHandles: true,

  // Pen tool draft state
  penPoints: [],
  penCursor: null,

  // Cached rendered ImageData for instant 60fps overlays + eyedropper
  lastFrameImageData: null,
  lastFrameRgba: null,
  lastFrameW: 0,
  lastFrameH: 0,

  // Callbacks wired by modules
  render: () => {},
  redrawOverlays: () => {},
  refreshUI: async () => {},
  fitPage: () => {},
  setStatus: () => {},
  setTool: () => {},
  openDialog: () => {},
  recordHistory: () => {},
  scheduleAutosave: () => {},
  renderHistoryPanel: () => {},
};

let autosaveTimer = null;

state.scheduleAutosave = () => {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(async () => {
    if (!state.engine || !state.engine.ready) return;
    try {
      const svg = await state.engine.call('exportSvg');
      if (svg) {
        await saveAutosave(svg);
        state.lastAutosaveTs = Date.now();
        state.renderHistoryPanel();
      }
    } catch (err) {
      console.warn('Autosave skipped:', err);
    }
  }, 900);
};

state.recordHistory = (label) => {
  const now = new Date();
  const time = now.toTimeString().slice(0, 8);
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push({ label: label || 'Edit', time });
  if (state.history.length > 80) state.history.shift();
  state.historyIndex = state.history.length - 1;
  state.renderHistoryPanel();
  state.scheduleAutosave();
  // Broadcast live SVG sync to collaboration peers if connected
  if (state.collab && state.collab.isConnected && state.engine && state.engine.ready) {
    state.engine.call('exportSvg').then((svg) => {
      if (svg) state.collab.broadcastSvg(svg, label);
    }).catch(() => {});
  }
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

// Convert a polyline (with optional per-point width) into a closed ribbon SVG path (Calligraphy & Eraser)
export function polylineToRibbonD(pts, defaultHalfW, angleRad = null) {
  if (!pts || pts.length < 2) return '';
  const left = [];
  const right = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const hw = p.hw ?? defaultHalfW;
    let nx, ny;
    if (angleRad !== null) {
      nx = Math.cos(angleRad);
      ny = Math.sin(angleRad);
    } else {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const len = Math.hypot(tx, ty) || 1;
      nx = -ty / len;
      ny = tx / len;
    }
    left.push([p.x + nx * hw, p.y + ny * hw]);
    right.push([p.x - nx * hw, p.y - ny * hw]);
  }
  const cmds = [`M ${left[0][0].toFixed(1)},${left[0][1].toFixed(1)}`];
  for (let i = 1; i < left.length; i++) cmds.push(`L ${left[i][0].toFixed(1)},${left[i][1].toFixed(1)}`);
  for (let i = right.length - 1; i >= 0; i--) cmds.push(`L ${right[i][0].toFixed(1)},${right[i][1].toFixed(1)}`);
  cmds.push('Z');
  return cmds.join(' ');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
