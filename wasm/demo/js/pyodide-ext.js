// Track 4: In-Browser Python Extensions Engine via Lazy-Loaded Pyodide (inkex-compatible SVG DOM API)

export const PYTHON_EXTENSIONS = [
  {
    id: 'gear',
    name: 'Parametric Gear Generator',
    desc: 'Generates an involute-style vector gear in Python',
    code: `import math

# Parametric Gear Generator (Python inkex shim)
teeth = 12
r_outer = 115
r_inner = 88
r_bore = 34
cx, cy = 400, 270

pts = []
for i in range(teeth * 4):
    ang = (i * 2 * math.pi) / (teeth * 4)
    r = r_outer if (i % 4 in (1, 2)) else r_inner
    pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))

d = "M " + " L ".join(f"{x:.1f},{y:.1f}" for x, y in pts) + " Z"
inkex.add_path(d, fill="#38bdf8", stroke="#0f172a", stroke_width=2.5)
inkex.add_circle(cx, cy, r_bore, fill="#0f172a", stroke="#e2e8f0", stroke_width=2)
print(f"Generated {teeth}-tooth parametric gear at ({cx}, {cy})")`,
  },
  {
    id: 'spirograph',
    name: 'Spirograph / Hypotrochoid',
    desc: 'Mathematical guilloche rosette curve via Python math',
    code: `import math

R, r, d_off = 120, 35, 78
cx, cy = 400, 270
steps = 720
pts = []
for i in range(steps + 1):
    t = (i / steps) * 14 * math.pi
    x = cx + (R - r) * math.cos(t) + d_off * math.cos(((R - r) / r) * t)
    y = cy + (R - r) * math.sin(t) - d_off * math.sin(((R - r) / r) * t)
    pts.append((x, y))

d = "M " + " L ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
inkex.add_path(d, fill="none", stroke="#ec4899", stroke_width=2.0)
print(f"Drew {steps}-point spirograph curve")`,
  },
  {
    id: 'sierpinski',
    name: 'Sierpinski Fractal',
    desc: 'Recursive fractal triangle subdivision',
    code: `def sierpinski(p1, p2, p3, depth):
    if depth == 0:
        d = f"M {p1[0]:.1f},{p1[1]:.1f} L {p2[0]:.1f},{p2[1]:.1f} L {p3[0]:.1f},{p3[1]:.1f} Z"
        inkex.add_path(d, fill="#6366f1", stroke="#e0e7ff", stroke_width=1.0)
        return
    m12 = ((p1[0]+p2[0])/2, (p1[1]+p2[1])/2)
    m23 = ((p2[0]+p3[0])/2, (p2[1]+p3[1])/2)
    m31 = ((p3[0]+p1[0])/2, (p3[1]+p1[1])/2)
    sierpinski(p1, m12, m31, depth - 1)
    sierpinski(m12, p2, m23, depth - 1)
    sierpinski(m31, m23, p3, depth - 1)

sierpinski((400, 60), (160, 470), (640, 470), 4)
print("Generated depth-4 Sierpinski fractal (81 triangles)")`,
  },
  {
    id: 'isometric',
    name: 'Isometric Cube Grid',
    desc: '3D shaded isometric tiles across the page',
    code: `import math

size = 34
dx = size * math.cos(math.radians(30))
dy = size * math.sin(math.radians(30))

for row in range(5):
    for col in range(7):
        cx = 175 + col * (2 * dx) + (dx if row % 2 else 0)
        cy = 120 + row * (size + dy)
        # Top face
        top = f"M {cx},{cy-size} L {cx+dx},{cy-dy} L {cx},{cy} L {cx-dx},{cy-dy} Z"
        # Left face
        left = f"M {cx-dx},{cy-dy} L {cx},{cy} L {cx},{cy+size} L {cx-dx},{cy+dy} Z"
        # Right face
        right = f"M {cx+dx},{cy-dy} L {cx+dx},{cy+dy} L {cx},{cy+size} L {cx},{cy} Z"
        inkex.add_path(top, fill="#38bdf8", stroke="#0f172a", stroke_width=1)
        inkex.add_path(left, fill="#0284c7", stroke="#0f172a", stroke_width=1)
        inkex.add_path(right, fill="#0369a1", stroke="#0f172a", stroke_width=1)

print("Generated 35 shaded isometric cubes")`,
  },
  {
    id: 'recolor',
    name: 'Harmonic Palette Jitter',
    desc: 'Transforms fills of all existing shapes in SVG XML',
    code: `import random

palette = ["#38bdf8", "#818cf8", "#f472b6", "#34d399", "#fbbf24", "#fb7185"]
count = 0
for elem in inkex.iter_shapes():
    style = elem.attrib.get("style", "")
    if "fill:none" in style or "url(" in style:
        continue
    col = random.choice(palette)
    parts = [p for p in style.split(";") if p and not p.strip().startswith("fill:")]
    parts.append(f"fill:{col}")
    elem.attrib["style"] = ";".join(parts)
    count += 1

print(f"Recolored {count} shapes with harmonic palette")`,
  },
  {
    id: 'barcode',
    name: 'Procedural Wave Bars',
    desc: 'Generates a sine-modulated vector equalizer pattern',
    code: `import math

for i in range(28):
    x = 120 + i * 20
    h = 40 + 130 * abs(math.sin(i * 0.35))
    y = 270 - h / 2
    hue = int((i / 28) * 260)
    col = f"hsl({hue}, 82%, 58%)"
    inkex.add_rect(x, y, 12, h, rx=5, fill=col, stroke="none")

print("Generated 28 procedural sine bars")`,
  },
];

const INKEX_SHIM_PY = `
import xml.etree.ElementTree as ET
import io, contextlib

SVG_NS = "http://www.w3.org/2000/svg"
INK_NS = "http://www.inkscape.org/namespaces/inkscape"
ET.register_namespace("", SVG_NS)
ET.register_namespace("inkscape", INK_NS)
ET.register_namespace("sodipodi", "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd")

class InkexShim:
    def __init__(self, svg_text, selected_ids):
        self.root = ET.fromstring(svg_text)
        self.selected_ids = list(selected_ids)
        self.layer = self._find_layer()
        self._counter = 1

    def _find_layer(self):
        for ch in self.root:
            if ch.attrib.get(f"{{{INK_NS}}}groupmode") == "layer":
                return ch
        g = ET.SubElement(self.root, f"{{{SVG_NS}}}g")
        g.set(f"{{{INK_NS}}}groupmode", "layer")
        g.set(f"{{{INK_NS}}}label", "Python Extension")
        return g

    def _next_id(self, prefix):
        self._counter += 1
        return f"py-{prefix}-{self._counter}"

    def add_path(self, d, fill="#38bdf8", stroke="#0f172a", stroke_width=2.0):
        el = ET.SubElement(self.layer, f"{{{SVG_NS}}}path")
        el.set("id", self._next_id("path"))
        el.set("d", d)
        el.set("style", f"fill:{fill};stroke:{stroke};stroke-width:{stroke_width};stroke-linejoin:round;stroke-linecap:round")
        return el

    def add_rect(self, x, y, w, h, rx=0, fill="#38bdf8", stroke="#0f172a", stroke_width=2.0):
        el = ET.SubElement(self.layer, f"{{{SVG_NS}}}rect")
        el.set("id", self._next_id("rect"))
        el.set("x", str(x)); el.set("y", str(y))
        el.set("width", str(w)); el.set("height", str(h))
        if rx: el.set("rx", str(rx))
        el.set("style", f"fill:{fill};stroke:{stroke};stroke-width:{stroke_width}")
        return el

    def add_circle(self, cx, cy, r, fill="#38bdf8", stroke="#0f172a", stroke_width=2.0):
        el = ET.SubElement(self.layer, f"{{{SVG_NS}}}circle")
        el.set("id", self._next_id("circle"))
        el.set("cx", str(cx)); el.set("cy", str(cy)); el.set("r", str(r))
        el.set("style", f"fill:{fill};stroke:{stroke};stroke-width:{stroke_width}")
        return el

    def add_text(self, x, y, content, font_size=24, fill="#0f172a"):
        el = ET.SubElement(self.layer, f"{{{SVG_NS}}}text")
        el.set("id", self._next_id("text"))
        el.set("x", str(x)); el.set("y", str(y))
        el.set("style", f"font-size:{font_size}px;font-family:'Noto Sans',sans-serif;fill:{fill}")
        el.text = str(content)
        return el

    def iter_shapes(self):
        tags = {f"{{{SVG_NS}}}{t}" for t in ("path", "rect", "circle", "ellipse", "polygon", "polyline")}
        for el in self.root.iter():
            if el.tag in tags:
                yield el

    def to_svg(self):
        return '<?xml version="1.0" encoding="UTF-8"?>\\n' + ET.tostring(self.root, encoding="unicode")

def _run_user_extension(svg_text, selected_ids, user_code):
    inkex = InkexShim(svg_text, selected_ids)
    buf = io.StringIO()
    g = {"inkex": inkex, "svg": inkex.root, "ET": ET}
    with contextlib.redirect_stdout(buf):
        exec(user_code, g)
    return inkex.to_svg(), buf.getvalue()
`;

let pyodidePromise = null;

async function loadPyodideRuntime(onStatus) {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      onStatus?.('Downloading Pyodide CPython WebAssembly runtime (first run only)…');
      if (!window.loadPyodide) {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/pyodide/v0.27.4/full/pyodide.js';
          s.onload = resolve;
          s.onerror = () => reject(new Error('Failed to load Pyodide CDN script'));
          document.head.appendChild(s);
        });
      }
      const py = await window.loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.4/full/' });
      py.runPython(INKEX_SHIM_PY);
      return py;
    })();
  }
  return pyodidePromise;
}

export async function runPythonExtension(svgText, selectedIds, userCode, onStatus) {
  const py = await loadPyodideRuntime(onStatus);
  onStatus?.('Executing Python extension on SVG XML…');
  py.globals.set('_arg_svg', svgText);
  py.globals.set('_arg_sel', selectedIds || []);
  py.globals.set('_arg_code', userCode);
  const res = py.runPython('_run_user_extension(_arg_svg, _arg_sel.to_py(), _arg_code)');
  const [newSvg, stdout] = res.toJs();
  res.destroy();
  return { svg: newSvg, stdout: stdout || '' };
}
