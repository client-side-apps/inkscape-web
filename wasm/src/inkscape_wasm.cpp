// SPDX-License-Identifier: GPL-2.0-or-later
// Embind WebAssembly entry point wrapping Inkscape's real C++ core:
//   SPDocument + Inkscape::Drawing + Cairo + Pango + HarfBuzz + 2Geom + Livarot + Potrace + DocumentUndo

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_set>
#include <vector>

#include <cairo.h>
#include <cairo-pdf.h>
#include <cairo-ps.h>
#include <pango/pango.h>
#include <2geom/affine.h>
#include <2geom/bezier-curve.h>
#include <2geom/elliptical-arc.h>
#include <2geom/path.h>
#include <2geom/pathvector.h>
#include <2geom/rect.h>
#include <2geom/transforms.h>
#include <glibmm/i18n.h>
#include <glibmm/init.h>
#include <giomm/init.h>

#include "colors/color.h"
#include "display/cairo-utils.h"
#include "display/drawing-context.h"
#include "display/drawing-group.h"
#include "display/drawing-item.h"
#include "display/drawing.h"
#include "document-undo.h"
#include "document.h"
#include "inkgc/gc-core.h"
#include "inkscape.h"
#include "inkscape-version.h"
#include "libnrtype/font-factory.h"
#include "object/sp-defs.h"
#include "object/sp-gradient.h"
#include "object/sp-guide.h"
#include "object/sp-item-group.h"
#include "object/sp-item.h"
#include "object/sp-linear-gradient.h"
#include "object/sp-namedview.h"
#include "object/sp-object.h"
#include "object/sp-page.h"
#include "object/sp-path.h"
#include "object/sp-radial-gradient.h"
#include "object/sp-root.h"
#include "object/sp-shape.h"
#include "object/sp-stop.h"
#include "object/sp-string.h"
#include "object/sp-text.h"
#include "object/sp-tspan.h"
#include "object/sp-use.h"
#include "page-manager.h"
#include "path/path-boolop.h"
#include "path/path-outline.h"
#include "path/path-simplify.h"
#include "style.h"
#include "svg/svg.h"
#include "util/units.h"
#include "xml/node.h"
#include "xml/repr.h"
#include "xml/sp-css-attr.h"

#include "wasm_lpe.h"
#include "wasm_snap_trace.h"
#include "wasm_pro.h"

extern "C" void glib_init(void);

// Run glib_init() at priority 101 so quark_ht is initialized before libinkscape_core static ctors.
__attribute__((constructor(101)))
static void wasm_early_glib_init()
{
    glib_init();
}

namespace {

std::string json_escape(std::string const &s)
{
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

std::vector<std::string> split_csv(std::string const &csv)
{
    std::vector<std::string> out;
    std::string cur;
    for (char c : csv) {
        if (c == ',' || c == '\n' || c == ';') {
            if (!cur.empty()) {
                out.push_back(cur);
                cur.clear();
            }
        } else if (c != ' ' && c != '\r' && c != '\t') {
            cur.push_back(c);
        }
    }
    if (!cur.empty()) out.push_back(cur);
    return out;
}

struct GradStopInput {
    double offset;
    std::string color;
};

// Parse simple stops JSON: [{"offset":0,"color":"#38bdf8"},{"offset":1,"color":"#ec4899"}]
std::vector<GradStopInput> parse_stops_json(std::string const &json)
{
    std::vector<GradStopInput> stops;
    size_t pos = 0;
    while ((pos = json.find('{', pos)) != std::string::npos) {
        size_t end = json.find('}', pos);
        if (end == std::string::npos) break;
        std::string obj = json.substr(pos, end - pos + 1);
        double off = 0.0;
        std::string col = "#ffffff";
        auto oPos = obj.find("\"offset\"");
        if (oPos != std::string::npos) {
            auto colon = obj.find(':', oPos);
            if (colon != std::string::npos) off = std::atof(obj.c_str() + colon + 1);
        }
        auto cPos = obj.find("\"color\"");
        if (cPos != std::string::npos) {
            auto q1 = obj.find('"', obj.find(':', cPos));
            if (q1 != std::string::npos) {
                auto q2 = obj.find('"', q1 + 1);
                if (q2 != std::string::npos) col = obj.substr(q1 + 1, q2 - q1 - 1);
            }
        }
        stops.push_back({std::clamp(off, 0.0, 1.0), col});
        pos = end + 1;
    }
    return stops;
}

void cairo_argb32_to_rgba(uint8_t const *src, int stride, int w, int h, std::vector<uint8_t> &dst)
{
    dst.resize(static_cast<size_t>(w) * static_cast<size_t>(h) * 4);
    for (int y = 0; y < h; ++y) {
        uint8_t const *srow = src + y * stride;
        uint8_t *drow = dst.data() + static_cast<size_t>(y) * static_cast<size_t>(w) * 4;
        for (int x = 0; x < w; ++x) {
            uint8_t b = srow[x * 4 + 0];
            uint8_t g = srow[x * 4 + 1];
            uint8_t r = srow[x * 4 + 2];
            uint8_t a = srow[x * 4 + 3];
            if (a == 255) {
                drow[x * 4 + 0] = r;
                drow[x * 4 + 1] = g;
                drow[x * 4 + 2] = b;
                drow[x * 4 + 3] = 255;
            } else if (a == 0) {
                drow[x * 4 + 0] = 0;
                drow[x * 4 + 1] = 0;
                drow[x * 4 + 2] = 0;
                drow[x * 4 + 3] = 0;
            } else {
                drow[x * 4 + 0] = static_cast<uint8_t>(std::min<int>(255, (r * 255 + a / 2) / a));
                drow[x * 4 + 1] = static_cast<uint8_t>(std::min<int>(255, (g * 255 + a / 2) / a));
                drow[x * 4 + 2] = static_cast<uint8_t>(std::min<int>(255, (b * 255 + a / 2) / a));
                drow[x * 4 + 3] = a;
            }
        }
    }
}

bool g_initialized = false;

void ensure_initialized()
{
    if (g_initialized) return;
    setenv("FONTCONFIG_FILE", "/fonts/fonts.conf", 0);
    setenv("INKSCAPE_FONTCONFIG", "/fonts/fonts.conf", 0);
    setenv("INKSCAPE_DATADIR", "/share", 0);
    setenv("HOME", "/tmp", 0);
    setenv("XDG_CONFIG_HOME", "/tmp/.config", 0);
    setenv("XDG_CACHE_HOME", "/tmp/.cache", 0);

    Inkscape::GC::init();
    Glib::init();
    Gio::init();
    Inkscape::Application::create(false);
    g_initialized = true;
}

cairo_status_t vec_write_cb(void *closure, unsigned char const *data, unsigned int length)
{
    auto *vec = static_cast<std::vector<uint8_t> *>(closure);
    vec->insert(vec->end(), data, data + length);
    return CAIRO_STATUS_SUCCESS;
}

Geom::PathVector item_to_doc_pathvector(SPItem *item)
{
    if (!item) return {};
    if (auto *shape = cast<SPShape>(item)) {
        shape->set_shape();
        if (auto *curve = shape->curve()) {
            return (*curve) * item->i2doc_affine();
        }
    }
    return {};
}

std::string collect_text_recursive(SPObject const *obj)
{
    if (!obj) return "";
    if (auto const *str = cast<SPString>(obj)) {
        return str->string.raw();
    }
    std::string res;
    bool first_tspan = true;
    for (auto const &child : obj->children) {
        if (is<SPTSpan>(&child)) {
            if (!first_tspan) res += "\n";
            first_tspan = false;
        }
        res += collect_text_recursive(&child);
    }
    return res;
}

struct CubicSeg {
    Geom::Point p0, c1, c2, p3;
};

void curve_to_cubics(Geom::Curve const &c, std::vector<CubicSeg> &out)
{
    if (auto const *cb = dynamic_cast<Geom::CubicBezier const *>(&c)) {
        out.push_back({(*cb)[0], (*cb)[1], (*cb)[2], (*cb)[3]});
    } else if (auto const *qb = dynamic_cast<Geom::QuadraticBezier const *>(&c)) {
        Geom::Point p0 = (*qb)[0], q1 = (*qb)[1], p2 = (*qb)[2];
        Geom::Point c1 = p0 + (q1 - p0) * (2.0 / 3.0);
        Geom::Point c2 = p2 + (q1 - p2) * (2.0 / 3.0);
        out.push_back({p0, c1, c2, p2});
    } else if (auto const *ea = dynamic_cast<Geom::EllipticalArc const *>(&c)) {
        double sweep = std::abs(ea->sweepAngle());
        int n = std::max(1, static_cast<int>(std::ceil(sweep / (M_PI / 2.0))));
        double dt = 1.0 / n;
        for (int i = 0; i < n; ++i) {
            double t0 = i * dt;
            double t1 = (i + 1) * dt;
            Geom::Point p0 = ea->pointAt(t0);
            Geom::Point p3 = ea->pointAt(t1);
            Geom::Point d0 = ea->unitTangentAt(t0);
            Geom::Point d1 = ea->unitTangentAt(t1);
            double a = (sweep / n);
            Geom::Point chord = p3 - p0;
            double k = (4.0 / 3.0) * std::tan(a / 4.0);
            double scale = Geom::L2(chord) / (2.0 * std::sin(a / 2.0) + 1e-9);
            out.push_back({p0, p0 + d0 * (k * scale), p3 - d1 * (k * scale), p3});
        }
    } else {
        Geom::Point p0 = c.initialPoint();
        Geom::Point p3 = c.finalPoint();
        out.push_back({p0, p0, p3, p3});
    }
}

void write_multiline_text_children(Inkscape::XML::Document *xml_doc, Inkscape::XML::Node *text_repr,
                                   std::string const &content, double x)
{
    while (auto *ch = text_repr->firstChild()) {
        text_repr->removeChild(ch);
    }
    // Split on '\n'
    std::vector<std::string> lines;
    std::string cur;
    for (char c : content) {
        if (c == '\r') continue;
        if (c == '\n') {
            lines.push_back(cur);
            cur.clear();
        } else {
            cur.push_back(c);
        }
    }
    lines.push_back(cur);

    if (lines.size() == 1) {
        auto *t = xml_doc->createTextNode(lines[0].c_str());
        text_repr->appendChild(t);
        Inkscape::GC::release(t);
        return;
    }

    for (size_t i = 0; i < lines.size(); ++i) {
        auto *ts = xml_doc->createElement("svg:tspan");
        ts->setAttributeSvgDouble("x", x);
        if (i > 0) ts->setAttribute("dy", "1.25em");
        auto *t = xml_doc->createTextNode(lines[i].c_str());
        ts->appendChild(t);
        text_repr->appendChild(ts);
        Inkscape::GC::release(t);
        Inkscape::GC::release(ts);
    }
}

} // namespace

class InkscapeSession
{
public:
    InkscapeSession()
    {
        ensure_initialized();
    }

    ~InkscapeSession()
    {
        if (_vp_surface) {
            cairo_surface_destroy(_vp_surface);
            _vp_surface = nullptr;
        }
        _detach_drawing();
        _doc.reset();
    }

    std::string version() const
    {
        return Inkscape::version_string;
    }

    bool loadSvg(std::string const &svgText)
    {
        _detach_drawing();
        _active_layer_id.clear();
        _active_container_id.clear();
        _doc = SPDocument::createNewDocFromMem({svgText.data(), svgText.size()});
        if (!_doc || !_doc->getRoot()) {
            _doc.reset();
            return false;
        }
        Inkscape::DocumentUndo::setUndoSensitive(_doc.get(), true);
        _attach_drawing();
        return true;
    }

    bool createBlankDocument(double width, double height)
    {
        std::ostringstream ss;
        ss << R"(<?xml version="1.0" encoding="UTF-8"?>)"
           << "\n"
           << R"(<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" )"
           << R"(xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" )"
           << R"(width=")" << width << R"(" height=")" << height
           << R"(" viewBox="0 0 )" << width << " " << height << R"(">)"
           << "\n  <defs/>\n  <g inkscape:groupmode=\"layer\" inkscape:label=\"Layer 1\" id=\"layer1\"/>\n</svg>\n";
        return loadSvg(ss.str());
    }

    double getWidth() const
    {
        if (!_doc) return 0;
        return _doc->getWidth().value("px");
    }

    double getHeight() const
    {
        if (!_doc) return 0;
        return _doc->getHeight().value("px");
    }

    bool setDocumentSize(double width, double height)
    {
        if (!_doc || !_doc->getRoot() || width < 1 || height < 1) return false;
        auto *repr = _doc->getRoot()->getRepr();
        if (!repr) return false;
        std::ostringstream vb;
        vb << "0 0 " << width << " " << height;
        repr->setAttributeSvgDouble("width", width);
        repr->setAttributeSvgDouble("height", height);
        repr->setAttribute("viewBox", vb.str());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Resize document"), "");
        _doc->ensureUpToDate();
        return true;
    }

    void setRenderMode(int mode)
    {
        _render_mode = static_cast<Inkscape::RenderMode>(mode);
        if (_drawing) {
            _drawing->setRenderMode(_render_mode);
        }
    }

    void setColorMode(int mode)
    {
        _color_mode = static_cast<Inkscape::ColorMode>(mode);
        if (_drawing) {
            _drawing->setColorMode(_color_mode);
        }
    }

    void setCmykProofing(bool enabled)
    {
        _cmyk_proofing = enabled;
    }

    void setActiveContainer(std::string const &groupId)
    {
        _active_container_id = groupId;
    }

    std::string getActiveContainer() const
    {
        return _active_container_id;
    }

    // Persistent Cairo surface + Inkscape DrawingCache + SIMD RGBA + Dirty-Rect + Half-Res Interactive Rendering
    emscripten::val renderViewport(int width, int height, double panX, double panY, double zoom, bool checkerboard)
    {
        return renderViewportScaled(width, height, panX, panY, zoom, checkerboard, 0, 0, width, height, 1.0);
    }

    emscripten::val renderViewportDirty(int width, int height, double panX, double panY, double zoom, bool checkerboard,
                                        int dirtyX, int dirtyY, int dirtyW, int dirtyH)
    {
        return renderViewportScaled(width, height, panX, panY, zoom, checkerboard, dirtyX, dirtyY, dirtyW, dirtyH, 1.0);
    }

    emscripten::val renderViewportScaled(int width, int height, double panX, double panY, double zoom, bool checkerboard,
                                         int dirtyX, int dirtyY, int dirtyW, int dirtyH, double renderScale)
    {
        if (width <= 0 || height <= 0) {
            _rgba_buf.clear();
            return emscripten::val(emscripten::typed_memory_view(_rgba_buf.size(), _rgba_buf.data()));
        }

        double sc = std::clamp(renderScale, 0.25, 1.0);
        int surfW = std::max(1, static_cast<int>(std::round(width * sc)));
        int surfH = std::max(1, static_cast<int>(std::round(height * sc)));
        double effPanX = panX * sc;
        double effPanY = panY * sc;
        double effZoom = zoom * sc;

        bool fullReset = (!_vp_surface || _vp_w != surfW || _vp_h != surfH);
        if (fullReset) {
            if (_vp_surface) cairo_surface_destroy(_vp_surface);
            _vp_surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, surfW, surfH);
            _vp_w = surfW;
            _vp_h = surfH;
            dirtyX = 0; dirtyY = 0; dirtyW = width; dirtyH = height;
            _last_cam_valid = false;
        }

        int rx = std::clamp(static_cast<int>(std::floor(dirtyX * sc)), 0, surfW - 1);
        int ry = std::clamp(static_cast<int>(std::floor(dirtyY * sc)), 0, surfH - 1);
        int rw = std::clamp(static_cast<int>(std::ceil(dirtyW * sc)), 1, surfW - rx);
        int rh = std::clamp(static_cast<int>(std::ceil(dirtyH * sc)), 1, surfH - ry);
        if (fullReset) { rx = 0; ry = 0; rw = surfW; rh = surfH; }

        cairo_t *cr = cairo_create(_vp_surface);
        cairo_rectangle(cr, rx, ry, rw, rh);
        cairo_clip(cr);

        // Desk background
        cairo_set_source_rgb(cr, 0.145, 0.153, 0.173);
        cairo_paint(cr);

        if (_doc && _drawing) {
            _doc->ensureUpToDate();

            std::vector<Geom::Rect> pageRects;
            auto &pm = _doc->getPageManager();
            if (pm.hasPages()) {
                for (auto *pg : pm.getPages()) {
                    if (pg) pageRects.push_back(pg->getDocumentRect());
                }
            }
            if (pageRects.empty()) {
                pageRects.emplace_back(0.0, 0.0, _doc->getWidth().value("px"), _doc->getHeight().value("px"));
            }

            for (auto const &pr : pageRects) {
                double px0 = effPanX + pr.left() * effZoom;
                double py0 = effPanY + pr.top() * effZoom;
                double pw  = pr.width() * effZoom;
                double ph  = pr.height() * effZoom;

                cairo_save(cr);
                cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.42);
                cairo_rectangle(cr, px0 + 5 * sc, py0 + 6 * sc, pw, ph);
                cairo_fill(cr);

                cairo_rectangle(cr, px0, py0, pw, ph);
                cairo_clip(cr);
                if (checkerboard) {
                    auto pat = ink_cairo_pattern_create_checkerboard(0xffffffff);
                    cairo_set_source(cr, pat->cobj());
                    cairo_paint(cr);
                } else {
                    cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
                    cairo_paint(cr);
                }
                cairo_restore(cr);
            }

            // CRITICAL PERF: Only call setTransform() when camera actually changed so Inkscape DrawingCache stays HOT!
            bool camChanged = !_last_cam_valid ||
                std::abs(_last_pan_x - effPanX) > 1e-4 ||
                std::abs(_last_pan_y - effPanY) > 1e-4 ||
                std::abs(_last_zoom - effZoom) > 1e-6;
            if (camChanged) {
                Geom::Affine affine = Geom::Scale(effZoom, effZoom) * Geom::Translate(effPanX, effPanY);
                _drawing->root()->setTransform(affine);
                _drawing->setCacheLimit(Geom::IntRect::from_xywh(-64, -64, surfW + 128, surfH + 128));
                _last_pan_x = effPanX;
                _last_pan_y = effPanY;
                _last_zoom = effZoom;
                _last_cam_valid = true;
            }

            Geom::IntRect area = Geom::IntRect::from_xywh(rx, ry, rw, rh);
            _drawing->update(area);

            Inkscape::DrawingContext dc(_vp_surface, Geom::Point(0, 0));
            _drawing->render(dc, area, 0);

            for (auto const &pr : pageRects) {
                double px0 = effPanX + pr.left() * effZoom;
                double py0 = effPanY + pr.top() * effZoom;
                double pw  = pr.width() * effZoom;
                double ph  = pr.height() * effZoom;
                cairo_set_source_rgba(cr, 0.35, 0.45, 0.65, 0.6);
                cairo_set_line_width(cr, 1.0);
                cairo_rectangle(cr, px0 + 0.5, py0 + 0.5, pw, ph);
                cairo_stroke(cr);
            }
        }

        cairo_destroy(cr);
        cairo_surface_flush(_vp_surface);

        InkscapeWasm::argb32_to_rgba_region(
            cairo_image_surface_get_data(_vp_surface),
            cairo_image_surface_get_stride(_vp_surface),
            rx, ry, rw, rh, _rgba_buf, _cmyk_proofing);

        return emscripten::val(emscripten::typed_memory_view(_rgba_buf.size(), _rgba_buf.data()));
    }

    std::string pickAt(double screenX, double screenY, double panX, double panY, double zoom)
    {
        if (!_doc || !_drawing || !_doc->getRoot()) return "";
        _doc->ensureUpToDate();
        // Keep root transform untouched if already matching (preserves DrawingCache!)
        bool camChanged = !_last_cam_valid ||
            std::abs(_last_pan_x - panX) > 1e-4 ||
            std::abs(_last_pan_y - panY) > 1e-4 ||
            std::abs(_last_zoom - zoom) > 1e-6;
        if (camChanged) {
            Geom::Affine affine = Geom::Scale(zoom, zoom) * Geom::Translate(panX, panY);
            _drawing->root()->setTransform(affine);
            _last_pan_x = panX;
            _last_pan_y = panY;
            _last_zoom = zoom;
            _last_cam_valid = true;
            _drawing->update();
        }

        SPObject *scope = _doc->getRoot();
        if (!_active_container_id.empty()) {
            if (auto *c = _find_obj(_active_container_id)) scope = c;
        }
        Geom::Point pt(screenX, screenY);
        if (auto *hit = _pick_topmost(scope, pt)) {
            if (auto const *id = hit->getId()) {
                return id;
            }
        }
        return "";
    }

    std::string pickInRect(double x, double y, double w, double h)
    {
        if (!_doc || !_doc->getRoot()) return "[]";
        _doc->ensureUpToDate();
        SPObject *scope = _doc->getRoot();
        if (!_active_container_id.empty()) {
            if (auto *c = _find_obj(_active_container_id)) scope = c;
        }
        Geom::Rect query(Geom::Point(x, y), Geom::Point(x + w, y + h));
        std::vector<std::string> hits;
        _collect_in_rect(scope, query, hits);
        std::ostringstream ss;
        ss << "[";
        for (size_t i = 0; i < hits.size(); ++i) {
            if (i) ss << ",";
            ss << "\"" << json_escape(hits[i]) << "\"";
        }
        ss << "]";
        return ss.str();
    }

    std::string listObjects()
    {
        if (!_doc || !_doc->getRoot()) return "[]";
        _doc->ensureUpToDate();
        std::ostringstream ss;
        ss << "[";
        bool first = true;
        _collect_objects(_doc->getRoot(), 0, "", ss, first);
        ss << "]";
        return ss.str();
    }

    std::string getObjectBBox(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return "null";
        _doc->ensureUpToDate();
        auto box = item->documentVisualBounds();
        if (!box) box = item->documentGeometricBounds();
        if (!box) return "null";
        std::ostringstream ss;
        ss << "{\"x\":" << box->left()
           << ",\"y\":" << box->top()
           << ",\"width\":" << box->width()
           << ",\"height\":" << box->height() << "}";
        return ss.str();
    }

    bool setStyleProperty(std::string const &id, std::string const &prop, std::string const &val)
    {
        return _set_style_impl(id, prop, val, true);
    }

    bool setStylePropertyLive(std::string const &id, std::string const &prop, std::string const &val)
    {
        return _set_style_impl(id, prop, val, false);
    }

    std::string getObjectStyle(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return "";
        char const *st = obj->getRepr()->attribute("style");
        return st ? st : "";
    }

    bool applyStyleString(std::string const &id, std::string const &styleStr)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return false;
        obj->getRepr()->setAttribute("style", styleStr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Paste style"), "");
        _doc->ensureUpToDate();
        return true;
    }

    std::string getObjectXml(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return "";
        auto *tmpDoc = sp_repr_document_new("svg:svg");
        auto *dup = obj->getRepr()->duplicate(tmpDoc);
        tmpDoc->root()->appendChild(dup);
        std::string xml = sp_repr_save_buf(tmpDoc).raw();
        Inkscape::GC::release(dup);
        Inkscape::GC::release(tmpDoc);
        return xml;
    }

    std::string pasteXml(std::string const &xmlStr, double dx, double dy)
    {
        if (!_doc || xmlStr.empty()) return "";
        auto *parent = _target_layer_repr();
        if (!parent) return "";
        auto *tmpDoc = sp_repr_read_mem(xmlStr.data(), static_cast<int>(xmlStr.size()), nullptr);
        if (!tmpDoc || !tmpDoc->root() || !tmpDoc->root()->firstChild()) {
            if (tmpDoc) Inkscape::GC::release(tmpDoc);
            return "";
        }
        auto *src = tmpDoc->root()->firstChild();
        auto *copy = src->duplicate(_doc->getReprDoc());
        copy->removeAttribute("id");
        parent->appendChild(copy);
        auto *newObj = _doc->getObjectByRepr(copy);
        if (auto *item = cast<SPItem>(newObj)) {
            if (std::abs(dx) > 1e-4 || std::abs(dy) > 1e-4) {
                _translate_item_doc(item, dx, dy);
            }
        }
        std::string newId = (newObj && newObj->getId()) ? newObj->getId() : "";
        Inkscape::GC::release(copy);
        Inkscape::GC::release(tmpDoc);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Paste"), "");
        _doc->ensureUpToDate();
        return newId;
    }

    bool setAttribute(std::string const &id, std::string const &attr, std::string const &val)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return false;
        obj->getRepr()->setAttribute(attr, val.empty() ? nullptr : val.c_str());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set attribute"), "");
        _doc->ensureUpToDate();
        return true;
    }

    void commitUndo(std::string const &label)
    {
        if (!_doc) return;
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString(label.c_str()), "");
        _doc->ensureUpToDate();
    }

    bool setObjectVisible(std::string const &id, bool visible)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->setHidden(!visible);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Toggle visibility"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool setObjectLocked(std::string const &id, bool locked)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->setLocked(locked, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Toggle lock"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool setObjectLabel(std::string const &id, std::string const &label)
    {
        auto *obj = _find_obj(id);
        if (!obj) return false;
        obj->setLabel(label.c_str());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Rename object"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Layers
    std::string addLayer(std::string const &label)
    {
        if (!_doc || !_doc->getRoot()) return "";
        auto *repr = _doc->getReprDoc()->createElement("svg:g");
        repr->setAttribute("inkscape:groupmode", "layer");
        repr->setAttribute("inkscape:label", label);
        _doc->getRoot()->getRepr()->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        _active_layer_id = id;
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Add layer"), "");
        _doc->ensureUpToDate();
        return id;
    }

    void setActiveLayer(std::string const &id) { _active_layer_id = id; }

    std::string getActiveLayer() const
    {
        if (!_active_layer_id.empty()) return _active_layer_id;
        if (_doc && _doc->getRoot()) {
            for (auto &child : _doc->getRoot()->children) {
                if (auto *g = cast<SPGroup>(&child)) {
                    if (g->effectiveLayerMode(_dkey) == SPGroup::LAYER && g->getId()) {
                        return g->getId();
                    }
                }
            }
        }
        return "";
    }

    // Clipping, Masking & Clones
    bool setClip(std::string const &targetId, std::string const &clipId)
    {
        auto *target = _find_item(targetId);
        auto *clipItem = _find_item(clipId);
        if (!target || !clipItem || !_doc || !_doc->getDefs()) return false;
        auto *xml_doc = _doc->getReprDoc();
        auto *cp = xml_doc->createElement("svg:clipPath");
        cp->setAttribute("clipPathUnits", "userSpaceOnUse");
        auto *dup = clipItem->getRepr()->duplicate(xml_doc);
        dup->removeAttribute("id");
        cp->appendChild(dup);
        _doc->getDefs()->getRepr()->appendChild(cp);
        auto *cpObj = _doc->getObjectByRepr(cp);
        std::string cpId = (cpObj && cpObj->getId()) ? cpObj->getId() : "";
        Inkscape::GC::release(dup);
        Inkscape::GC::release(cp);
        if (cpId.empty()) return false;

        target->getRepr()->setAttribute("clip-path", "url(#" + cpId + ")");
        clipItem->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set clip"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool releaseClip(std::string const &targetId)
    {
        auto *target = _find_item(targetId);
        if (!target || !target->getRepr()) return false;
        target->getRepr()->removeAttribute("clip-path");
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Release clip"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool setMask(std::string const &targetId, std::string const &maskId)
    {
        auto *target = _find_item(targetId);
        auto *maskItem = _find_item(maskId);
        if (!target || !maskItem || !_doc || !_doc->getDefs()) return false;
        auto *xml_doc = _doc->getReprDoc();
        auto *mk = xml_doc->createElement("svg:mask");
        mk->setAttribute("maskUnits", "userSpaceOnUse");
        auto *dup = maskItem->getRepr()->duplicate(xml_doc);
        dup->removeAttribute("id");
        mk->appendChild(dup);
        _doc->getDefs()->getRepr()->appendChild(mk);
        auto *mkObj = _doc->getObjectByRepr(mk);
        std::string mkId = (mkObj && mkObj->getId()) ? mkObj->getId() : "";
        Inkscape::GC::release(dup);
        Inkscape::GC::release(mk);
        if (mkId.empty()) return false;

        target->getRepr()->setAttribute("mask", "url(#" + mkId + ")");
        maskItem->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set mask"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool releaseMask(std::string const &targetId)
    {
        auto *target = _find_item(targetId);
        if (!target || !target->getRepr()) return false;
        target->getRepr()->removeAttribute("mask");
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Release mask"), "");
        _doc->ensureUpToDate();
        return true;
    }

    std::string createClone(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item || !item->getRepr() || !item->getRepr()->parent()) return "";
        auto *use = _doc->getReprDoc()->createElement("svg:use");
        use->setAttribute("href", "#" + id);
        use->setAttribute("xlink:href", "#" + id);
        item->getRepr()->parent()->addChild(use, item->getRepr());
        auto *obj = _doc->getObjectByRepr(use);
        if (auto *uItem = cast<SPItem>(obj)) {
            _translate_item_doc(uItem, 24, 24);
        }
        std::string newId = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(use);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create clone"), "");
        _doc->ensureUpToDate();
        return newId;
    }

    std::string unlinkClone(std::string const &id)
    {
        auto *use = cast<SPUse>(_find_item(id));
        if (!use) return "";
        auto *orig = use->get_original();
        if (!orig || !orig->getRepr()) return "";
        auto *parent = use->getRepr()->parent();
        auto *copy = orig->getRepr()->duplicate(_doc->getReprDoc());
        copy->removeAttribute("id");
        parent->addChild(copy, use->getRepr());
        auto *newObj = _doc->getObjectByRepr(copy);
        if (auto *newItem = cast<SPItem>(newObj)) {
            newItem->doWriteTransform(newItem->transform * use->transform);
        }
        std::string newId = (newObj && newObj->getId()) ? newObj->getId() : "";
        Inkscape::GC::release(copy);
        use->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Unlink clone"), "");
        _doc->ensureUpToDate();
        return newId;
    }

    // Embedded Raster Image & Potrace Trace Bitmap
    std::string addImage(std::string const &dataUri, double x, double y, double w, double h)
    {
        auto *parent = _target_layer_repr();
        if (!parent || dataUri.empty()) return "";
        auto *repr = _doc->getReprDoc()->createElement("svg:image");
        repr->setAttributeSvgDouble("x", x);
        repr->setAttributeSvgDouble("y", y);
        repr->setAttributeSvgDouble("width", std::max(1.0, w));
        repr->setAttributeSvgDouble("height", std::max(1.0, h));
        repr->setAttribute("href", dataUri);
        repr->setAttribute("xlink:href", dataUri);
        repr->setAttribute("preserveAspectRatio", "xMidYMid meet");
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Import image"), "");
        _doc->ensureUpToDate();
        return id;
    }

    std::string traceBitmap(emscripten::val rgbaArray, int w, int h,
                            int threshold, bool invert, int turdsize, double alphamax,
                            std::string const &fill, double targetX, double targetY, double targetW, double targetH)
    {
        std::vector<uint8_t> bytes = emscripten::convertJSArrayToNumberVector<uint8_t>(rgbaArray);
        if (static_cast<int>(bytes.size()) < w * h * 4) return "";
        std::string d = InkscapeWasm::potrace_rgba_to_svg_d(bytes.data(), w, h, threshold, invert, turdsize, alphamax);
        if (d.empty()) return "";

        Geom::PathVector pv = sp_svg_read_pathv(d.c_str());
        double sx = (targetW > 0 && w > 0) ? (targetW / w) : 1.0;
        double sy = (targetH > 0 && h > 0) ? (targetH / h) : 1.0;
        pv *= Geom::Scale(sx, sy) * Geom::Translate(targetX, targetY);
        return addPath(sp_svg_write_path(pv), fill, "none", 0.0);
    }

    // Multi-Stop Gradients & On-Canvas Gradient Handle API
    std::string getObjectGradient(std::string const &id, std::string const &prop)
    {
        auto *item = _find_item(id);
        if (!item || !item->style) return "null";
        _doc->ensureUpToDate();

        auto *ps = (prop == "stroke") ? item->style->getStrokePaintServer() : item->style->getFillPaintServer();
        auto *gr = cast<SPGradient>(ps);
        if (!gr) return "null";

        auto box = item->documentGeometricBounds();
        if (!box) box = Geom::Rect(0, 0, 100, 100);

        auto *vec = gr->getVector();
        std::ostringstream ss;
        if (auto *lg = cast<SPLinearGradient>(gr)) {
            double x1 = lg->x1.computed, y1 = lg->y1.computed;
            double x2 = lg->x2.computed, y2 = lg->y2.computed;
            bool objBB = (gr->getUnits() == SP_GRADIENT_UNITS_OBJECTBOUNDINGBOX);
            Geom::Point p1 = objBB ? Geom::Point(box->left() + x1 * box->width(), box->top() + y1 * box->height())
                                   : Geom::Point(x1, y1) * gr->gradientTransform * item->i2doc_affine();
            Geom::Point p2 = objBB ? Geom::Point(box->left() + x2 * box->width(), box->top() + y2 * box->height())
                                   : Geom::Point(x2, y2) * gr->gradientTransform * item->i2doc_affine();
            ss << "{\"type\":\"linear\",\"id\":\"" << json_escape(gr->getId() ? gr->getId() : "") << "\""
               << ",\"x1\":" << p1.x() << ",\"y1\":" << p1.y()
               << ",\"x2\":" << p2.x() << ",\"y2\":" << p2.y();
        } else if (auto *rg = cast<SPRadialGradient>(gr)) {
            double cx = rg->cx.computed, cy = rg->cy.computed, r = rg->r.computed;
            bool objBB = (gr->getUnits() == SP_GRADIENT_UNITS_OBJECTBOUNDINGBOX);
            Geom::Point pc = objBB ? Geom::Point(box->left() + cx * box->width(), box->top() + cy * box->height())
                                   : Geom::Point(cx, cy) * gr->gradientTransform * item->i2doc_affine();
            double rx = objBB ? r * std::max(box->width(), box->height()) : r;
            ss << "{\"type\":\"radial\",\"id\":\"" << json_escape(gr->getId() ? gr->getId() : "") << "\""
               << ",\"cx\":" << pc.x() << ",\"cy\":" << pc.y() << ",\"r\":" << rx;
        } else {
            return "null";
        }

        ss << ",\"stops\":[";
        bool first = true;
        SPGradient *stopHolder = vec ? vec : gr;
        for (auto &ch : stopHolder->children) {
            if (auto *st = cast<SPStop>(&ch)) {
                if (!first) ss << ",";
                first = false;
                auto col = st->getColor();
                std::string hex = col.toString(false);
                ss << "{\"offset\":" << st->offset << ",\"color\":\"" << json_escape(hex) << "\"}";
            }
        }
        ss << "]}";
        return ss.str();
    }

    bool setLinearGradientStops(std::string const &id, std::string const &prop,
                                double x1Doc, double y1Doc, double x2Doc, double y2Doc,
                                std::string const &stopsJson, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item || !_doc || !_doc->getDefs()) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        if (!box || box->width() < 1e-4 || box->height() < 1e-4) return false;

        double nx1 = (x1Doc - box->left()) / box->width();
        double ny1 = (y1Doc - box->top()) / box->height();
        double nx2 = (x2Doc - box->left()) / box->width();
        double ny2 = (y2Doc - box->top()) / box->height();

        auto stops = parse_stops_json(stopsJson);
        if (stops.empty()) stops = {{0.0, "#38bdf8"}, {1.0, "#ec4899"}};

        auto *xml_doc = _doc->getReprDoc();
        auto *lg = xml_doc->createElement("svg:linearGradient");
        lg->setAttributeSvgDouble("x1", nx1);
        lg->setAttributeSvgDouble("y1", ny1);
        lg->setAttributeSvgDouble("x2", nx2);
        lg->setAttributeSvgDouble("y2", ny2);
        for (auto const &st : stops) {
            auto *s = xml_doc->createElement("svg:stop");
            s->setAttributeSvgDouble("offset", st.offset);
            s->setAttribute("stop-color", st.color);
            lg->appendChild(s);
            Inkscape::GC::release(s);
        }
        _doc->getDefs()->getRepr()->appendChild(lg);
        auto *lgObj = _doc->getObjectByRepr(lg);
        std::string gid = (lgObj && lgObj->getId()) ? lgObj->getId() : "";
        Inkscape::GC::release(lg);
        if (gid.empty()) return false;

        return _set_style_impl(id, prop, "url(#" + gid + ")", doUndo);
    }

    bool setRadialGradientStops(std::string const &id, std::string const &prop,
                                double cxDoc, double cyDoc, double rDoc,
                                std::string const &stopsJson, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item || !_doc || !_doc->getDefs()) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        if (!box || box->width() < 1e-4 || box->height() < 1e-4) return false;

        double ncx = (cxDoc - box->left()) / box->width();
        double ncy = (cyDoc - box->top()) / box->height();
        double nr  = std::max(0.05, rDoc / std::max(box->width(), box->height()));

        auto stops = parse_stops_json(stopsJson);
        if (stops.empty()) stops = {{0.0, "#fef08a"}, {1.0, "#dc2626"}};

        auto *xml_doc = _doc->getReprDoc();
        auto *rg = xml_doc->createElement("svg:radialGradient");
        rg->setAttributeSvgDouble("cx", ncx);
        rg->setAttributeSvgDouble("cy", ncy);
        rg->setAttributeSvgDouble("r", nr);
        for (auto const &st : stops) {
            auto *s = xml_doc->createElement("svg:stop");
            s->setAttributeSvgDouble("offset", st.offset);
            s->setAttribute("stop-color", st.color);
            rg->appendChild(s);
            Inkscape::GC::release(s);
        }
        _doc->getDefs()->getRepr()->appendChild(rg);
        auto *rgObj = _doc->getObjectByRepr(rg);
        std::string gid = (rgObj && rgObj->getId()) ? rgObj->getId() : "";
        Inkscape::GC::release(rg);
        if (gid.empty()) return false;

        return _set_style_impl(id, prop, "url(#" + gid + ")", doUndo);
    }

    // Legacy 2-stop wrappers kept for compatibility
    bool setLinearGradient(std::string const &id, std::string const &prop,
                           std::string const &color1, std::string const &color2, double angleDeg)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        if (!box) return false;
        double rad = angleDeg * M_PI / 180.0;
        double dx = std::cos(rad) * box->width() * 0.5;
        double dy = std::sin(rad) * box->height() * 0.5;
        auto m = box->midpoint();
        std::string stops = "[{\"offset\":0,\"color\":\"" + color1 + "\"},{\"offset\":1,\"color\":\"" + color2 + "\"}]";
        return setLinearGradientStops(id, prop, m.x() - dx, m.y() - dy, m.x() + dx, m.y() + dy, stops, true);
    }

    bool setRadialGradient(std::string const &id, std::string const &prop,
                           std::string const &color1, std::string const &color2)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        if (!box) return false;
        auto m = box->midpoint();
        double r = std::max(box->width(), box->height()) * 0.55;
        std::string stops = "[{\"offset\":0,\"color\":\"" + color1 + "\"},{\"offset\":1,\"color\":\"" + color2 + "\"}]";
        return setRadialGradientStops(id, prop, m.x(), m.y(), r, stops, true);
    }

    // Stroke Markers (Arrowheads / Dots / Diamonds)
    bool setMarker(std::string const &id, std::string const &position, std::string const &markerType)
    {
        auto *item = _find_item(id);
        if (!item || !_doc || !_doc->getDefs()) return false;
        std::string prop = "marker-" + position; // start | mid | end
        if (markerType.empty() || markerType == "none") {
            return _set_style_impl(id, prop, "none", true);
        }

        std::string mid = "wasm-marker-" + markerType;
        auto *defs = _doc->getDefs()->getRepr();
        bool exists = false;
        for (auto *ch = defs->firstChild(); ch; ch = ch->next()) {
            char const *cid = ch->attribute("id");
            if (cid && mid == cid) { exists = true; break; }
        }
        if (!exists) {
            auto *xml_doc = _doc->getReprDoc();
            auto *mk = xml_doc->createElement("svg:marker");
            mk->setAttribute("id", mid);
            mk->setAttribute("viewBox", "0 0 10 10");
            mk->setAttribute("refX", "5");
            mk->setAttribute("refY", "5");
            mk->setAttribute("markerWidth", "6");
            mk->setAttribute("markerHeight", "6");
            mk->setAttribute("orient", "auto-start-reverse");

            auto *shape = xml_doc->createElement("svg:path");
            if (markerType == "arrow") {
                shape->setAttribute("d", "M 0,1 L 10,5 L 0,9 L 2.5,5 Z");
            } else if (markerType == "triangle") {
                shape->setAttribute("d", "M 0,1 L 10,5 L 0,9 Z");
            } else if (markerType == "dot") {
                shape->setAttribute("d", "M 5,1 A 4,4 0 1,0 5,9 A 4,4 0 1,0 5,1 Z");
            } else {
                shape->setAttribute("d", "M 5,0.5 L 9.5,5 L 5,9.5 L 0.5,5 Z"); // diamond
            }
            shape->setAttribute("style", "fill:context-stroke;stroke:none");
            mk->appendChild(shape);
            defs->appendChild(mk);
            Inkscape::GC::release(shape);
            Inkscape::GC::release(mk);
        }
        return _set_style_impl(id, prop, "url(#" + mid + ")", true);
    }

    // CSS Blend Modes & SVG Filter Presets (rendered by Inkscape nr-filter-*)
    bool setBlendMode(std::string const &id, std::string const &mode)
    {
        return _set_style_impl(id, "mix-blend-mode", mode.empty() ? "normal" : mode, true);
    }

    bool setBlur(std::string const &id, double stdDev)
    {
        return setFilterPreset(id, stdDev <= 0.05 ? "none" : "blur", stdDev);
    }

    bool setFilterPreset(std::string const &id, std::string const &preset, double amount)
    {
        auto *obj = _find_obj(id);
        if (!obj || !_doc || !_doc->getDefs()) return false;
        if (preset.empty() || preset == "none") {
            return _set_style_impl(id, "filter", "", true);
        }

        auto *xml_doc = _doc->getReprDoc();
        auto *defs = _doc->getDefs()->getRepr();
        auto *flt = xml_doc->createElement("svg:filter");
        flt->setAttribute("x", "-35%");
        flt->setAttribute("y", "-35%");
        flt->setAttribute("width", "170%");
        flt->setAttribute("height", "170%");

        if (preset == "blur") {
            auto *gb = xml_doc->createElement("svg:feGaussianBlur");
            gb->setAttributeSvgDouble("stdDeviation", std::max(0.2, amount));
            flt->appendChild(gb);
            Inkscape::GC::release(gb);
        } else if (preset == "drop-shadow") {
            double rad = std::max(1.0, amount);
            auto *gb = xml_doc->createElement("svg:feGaussianBlur");
            gb->setAttribute("in", "SourceAlpha");
            gb->setAttributeSvgDouble("stdDeviation", rad);
            gb->setAttribute("result", "blur");
            auto *off = xml_doc->createElement("svg:feOffset");
            off->setAttribute("in", "blur");
            off->setAttributeSvgDouble("dx", rad * 0.7);
            off->setAttributeSvgDouble("dy", rad * 0.9);
            off->setAttribute("result", "offsetBlur");
            auto *flood = xml_doc->createElement("svg:feFlood");
            flood->setAttribute("flood-color", "#000000");
            flood->setAttribute("flood-opacity", "0.55");
            flood->setAttribute("result", "shadowColor");
            auto *comp = xml_doc->createElement("svg:feComposite");
            comp->setAttribute("in", "shadowColor");
            comp->setAttribute("in2", "offsetBlur");
            comp->setAttribute("operator", "in");
            comp->setAttribute("result", "shadow");
            auto *mrg = xml_doc->createElement("svg:feMerge");
            auto *mn1 = xml_doc->createElement("svg:feMergeNode");
            mn1->setAttribute("in", "shadow");
            auto *mn2 = xml_doc->createElement("svg:feMergeNode");
            mn2->setAttribute("in", "SourceGraphic");
            mrg->appendChild(mn1); mrg->appendChild(mn2);
            flt->appendChild(gb); flt->appendChild(off); flt->appendChild(flood); flt->appendChild(comp); flt->appendChild(mrg);
            Inkscape::GC::release(mn1); Inkscape::GC::release(mn2); Inkscape::GC::release(mrg);
            Inkscape::GC::release(comp); Inkscape::GC::release(flood); Inkscape::GC::release(off); Inkscape::GC::release(gb);
        } else if (preset == "glow") {
            auto *gb = xml_doc->createElement("svg:feGaussianBlur");
            gb->setAttributeSvgDouble("stdDeviation", std::max(1.0, amount));
            gb->setAttribute("result", "blur");
            auto *mrg = xml_doc->createElement("svg:feMerge");
            auto *mn1 = xml_doc->createElement("svg:feMergeNode");
            mn1->setAttribute("in", "blur");
            auto *mn2 = xml_doc->createElement("svg:feMergeNode");
            mn2->setAttribute("in", "SourceGraphic");
            mrg->appendChild(mn1); mrg->appendChild(mn2);
            flt->appendChild(gb); flt->appendChild(mrg);
            Inkscape::GC::release(mn1); Inkscape::GC::release(mn2); Inkscape::GC::release(mrg); Inkscape::GC::release(gb);
        } else if (preset == "grayscale" || preset == "sepia" || preset == "invert") {
            auto *cm = xml_doc->createElement("svg:feColorMatrix");
            cm->setAttribute("type", "matrix");
            if (preset == "grayscale") {
                cm->setAttribute("values", "0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 1 0");
            } else if (preset == "sepia") {
                cm->setAttribute("values", "0.393 0.769 0.189 0 0  0.349 0.686 0.168 0 0  0.272 0.534 0.131 0 0  0 0 0 1 0");
            } else {
                cm->setAttribute("values", "-1 0 0 0 1  0 -1 0 0 1  0 0 -1 0 1  0 0 0 1 0");
            }
            flt->appendChild(cm);
            Inkscape::GC::release(cm);
        }

        defs->appendChild(flt);
        auto *fltObj = _doc->getObjectByRepr(flt);
        std::string fid = (fltObj && fltObj->getId()) ? fltObj->getId() : "";
        Inkscape::GC::release(flt);
        if (fid.empty()) return false;
        return _set_style_impl(id, "filter", "url(#" + fid + ")", true);
    }

    // Multi-Page (SPPage / PageManager)
    std::string listPages()
    {
        if (!_doc) return "[]";
        _doc->ensureUpToDate();
        auto &pm = _doc->getPageManager();
        std::ostringstream ss;
        ss << "[";
        if (pm.hasPages()) {
            bool first = true;
            for (auto *pg : pm.getPages()) {
                if (!pg) continue;
                if (!first) ss << ",";
                first = false;
                auto r = pg->getDocumentRect();
                std::string id = pg->getId() ? pg->getId() : "";
                char const *lbl = pg->getRepr() ? pg->getRepr()->attribute("inkscape:label") : nullptr;
                ss << "{\"id\":\"" << json_escape(id) << "\""
                   << ",\"label\":\"" << json_escape(lbl ? lbl : id) << "\""
                   << ",\"x\":" << r.left() << ",\"y\":" << r.top()
                   << ",\"width\":" << r.width() << ",\"height\":" << r.height() << "}";
            }
        } else {
            ss << "{\"id\":\"root-page\",\"label\":\"Page 1\",\"x\":0,\"y\":0,\"width\":"
               << getWidth() << ",\"height\":" << getHeight() << "}";
        }
        ss << "]";
        return ss.str();
    }

    std::string addPage(double x, double y, double w, double h, std::string const &label)
    {
        if (!_doc) return "";
        auto &pm = _doc->getPageManager();
        if (!pm.hasPages()) {
            pm.enablePages();
        }
        auto *pg = pm.newDocumentPage(Geom::Rect(Geom::Point(x, y), Geom::Point(x + w, y + h)));
        if (!pg) return "";
        if (!label.empty() && pg->getRepr()) {
            pg->getRepr()->setAttribute("inkscape:label", label);
        }
        std::string id = pg->getId() ? pg->getId() : "";
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Add page"), "");
        _doc->ensureUpToDate();
        return id;
    }

    bool updatePage(std::string const &id, double x, double y, double w, double h)
    {
        if (!_doc || w < 10 || h < 10) return false;
        if (id == "root-page") return setDocumentSize(w, h);
        auto *pg = cast<SPPage>(_find_obj(id));
        if (!pg) return false;
        pg->setDocumentRect(Geom::Rect(Geom::Point(x, y), Geom::Point(x + w, y + h)));
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Resize page"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool deletePage(std::string const &id)
    {
        if (!_doc || id == "root-page") return false;
        auto *pg = cast<SPPage>(_find_obj(id));
        if (!pg) return false;
        _doc->getPageManager().deletePage(pg, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Delete page"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Guides (SPGuide on SPNamedView)
    std::string listGuides()
    {
        if (!_doc) return "[]";
        _doc->ensureUpToDate();
        auto *nv = _doc->getNamedView();
        if (!nv) return "[]";
        std::ostringstream ss;
        ss << "[";
        bool first = true;
        for (auto *g : nv->guides) {
            if (!g) continue;
            if (!first) ss << ",";
            first = false;
            auto pt = g->getPoint();
            auto norm = g->getNormal();
            bool horiz = std::abs(norm.y()) > std::abs(norm.x());
            std::string id = g->getId() ? g->getId() : "";
            ss << "{\"id\":\"" << json_escape(id) << "\""
               << ",\"x\":" << pt.x() << ",\"y\":" << pt.y()
               << ",\"horizontal\":" << (horiz ? "true" : "false") << "}";
        }
        ss << "]";
        return ss.str();
    }

    std::string addGuide(double x, double y, bool horizontal)
    {
        if (!_doc) return "";
        Geom::Point p1(x, y);
        Geom::Point p2 = horizontal ? Geom::Point(x + 100.0, y) : Geom::Point(x, y + 100.0);
        auto *g = SPGuide::createSPGuide(_doc.get(), p1, p2);
        if (!g) return "";
        std::string id = g->getId() ? g->getId() : "";
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create guide"), "");
        _doc->ensureUpToDate();
        return id;
    }

    bool moveGuide(std::string const &id, double x, double y)
    {
        auto *g = cast<SPGuide>(_find_obj(id));
        if (!g) return false;
        g->moveto(Geom::Point(x, y), true);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Move guide"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool deleteGuide(std::string const &id)
    {
        auto *g = cast<SPGuide>(_find_obj(id));
        if (!g) return false;
        g->deleteObject(true, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Delete guide"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool clearGuides()
    {
        if (!_doc || !_doc->getNamedView()) return false;
        auto guidesCopy = _doc->getNamedView()->guides;
        for (auto *g : guidesCopy) {
            if (g) g->deleteObject(false, false);
        }
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Clear guides"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Fontconfig loaded font family list
    std::string listFonts()
    {
        auto fams = FontFactory::get().GetUIFamilies();
        std::ostringstream ss;
        ss << "[";
        bool first = true;
        for (auto const &[name, _] : fams) {
            if (name.empty()) continue;
            if (!first) ss << ",";
            first = false;
            ss << "\"" << json_escape(name) << "\"";
        }
        ss << "]";
        return ss.str();
    }

    // Text helpers (multi-line + Text on Path)
    std::string getTextContent(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj) return "";
        return collect_text_recursive(obj);
    }

    bool setTextContent(std::string const &id, std::string const &content)
    {
        auto *txt = cast<SPText>(_find_obj(id));
        if (!txt || !txt->getRepr()) return false;
        auto *repr = txt->getRepr();
        double x = repr->getAttributeDouble("x", 0.0);
        write_multiline_text_children(_doc->getReprDoc(), repr, content, x);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit text"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool putTextOnPath(std::string const &textId, std::string const &pathId)
    {
        auto *txt = cast<SPText>(_find_obj(textId));
        auto *pathItem = _find_item(pathId);
        if (!txt || !pathItem || !txt->getRepr()) return false;
        std::string targetPathId = pathId;
        if (!is<SPPath>(pathItem)) {
            targetPathId = objectToPath(pathId);
            if (targetPathId.empty()) return false;
        }
        std::string content = collect_text_recursive(txt);
        auto *repr = txt->getRepr();
        repr->removeAttribute("x");
        repr->removeAttribute("y");
        while (auto *ch = repr->firstChild()) repr->removeChild(ch);

        auto *tp = _doc->getReprDoc()->createElement("svg:textPath");
        tp->setAttribute("href", "#" + targetPathId);
        tp->setAttribute("xlink:href", "#" + targetPathId);
        auto *tn = _doc->getReprDoc()->createTextNode(content.c_str());
        tp->appendChild(tn);
        repr->appendChild(tp);
        Inkscape::GC::release(tn);
        Inkscape::GC::release(tp);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Put text on path"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool removeTextFromPath(std::string const &textId)
    {
        auto *txt = cast<SPText>(_find_obj(textId));
        if (!txt || !txt->getRepr()) return false;
        std::string content = collect_text_recursive(txt);
        auto *repr = txt->getRepr();
        repr->setAttributeSvgDouble("x", 100.0);
        repr->setAttributeSvgDouble("y", 100.0);
        write_multiline_text_children(_doc->getReprDoc(), repr, content, 100.0);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Remove from path"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Transforms
    bool translateObject(std::string const &id, double dx, double dy) { return _translate_impl(id, dx, dy, true); }
    bool translateObjectLive(std::string const &id, double dx, double dy) { return _translate_impl(id, dx, dy, false); }
    bool rotateObject(std::string const &id, double degrees) { return _rotate_impl(id, degrees, true); }
    bool rotateObjectLive(std::string const &id, double degrees) { return _rotate_impl(id, degrees, false); }

    bool scaleObject(std::string const &id, double sx, double sy)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        Geom::Point center = box ? box->midpoint() : Geom::Point(0, 0);
        return scaleObjectAbout(id, sx, sy, center.x(), center.y(), true);
    }

    bool scaleObjectAbout(std::string const &id, double sx, double sy, double anchorDocX, double anchorDocY, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item || std::abs(sx) < 1e-4 || std::abs(sy) < 1e-4) return false;
        _doc->ensureUpToDate();
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_scale = Geom::Translate(-anchorDocX, -anchorDocY)
                               * Geom::Scale(sx, sy)
                               * Geom::Translate(anchorDocX, anchorDocY);
        item->doWriteTransform(p2doc * doc_scale * parent_i2doc.inverse());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Scale object"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool setObjectBBox(std::string const &id, double x, double y, double w, double h)
    {
        auto *item = _find_item(id);
        if (!item || w < 0.5 || h < 0.5) return false;
        _doc->ensureUpToDate();
        auto box = item->documentVisualBounds();
        if (!box) box = item->documentGeometricBounds();
        if (!box || box->width() < 1e-4 || box->height() < 1e-4) return false;

        double sx = w / box->width();
        double sy = h / box->height();
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_xf = Geom::Translate(-box->left(), -box->top())
                            * Geom::Scale(sx, sy)
                            * Geom::Translate(x, y);
        item->doWriteTransform(p2doc * doc_xf * parent_i2doc.inverse());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set geometry"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool flipObject(std::string const &id, bool horizontal)
    {
        return scaleObject(id, horizontal ? -1.0 : 1.0, horizontal ? 1.0 : -1.0);
    }

    bool skewObject(std::string const &id, double skewXDeg, double skewYDeg)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        Geom::Point c = box ? box->midpoint() : Geom::Point(0, 0);
        return skewObjectAbout(id, skewXDeg, skewYDeg, c.x(), c.y(), true);
    }

    bool skewObjectAbout(std::string const &id, double skewXDeg, double skewYDeg,
                         double anchorDocX, double anchorDocY, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        double kx = std::tan(std::clamp(skewXDeg, -65.0, 65.0) * M_PI / 180.0);
        double ky = std::tan(std::clamp(skewYDeg, -65.0, 65.0) * M_PI / 180.0);
        Geom::Affine skew(1.0, ky, kx, 1.0, 0.0, 0.0);
        Geom::Point c(anchorDocX, anchorDocY);
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_xf = Geom::Translate(-c) * skew * Geom::Translate(c);
        item->doWriteTransform(p2doc * doc_xf * parent_i2doc.inverse());
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Skew object"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool rotateObjectAbout(std::string const &id, double degrees, double pivotDocX, double pivotDocY, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        Geom::Point pivot(pivotDocX, pivotDocY);
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_rot = Geom::Translate(-pivot)
                             * Geom::Rotate(degrees * M_PI / 180.0)
                             * Geom::Translate(pivot);
        item->doWriteTransform(p2doc * doc_rot * parent_i2doc.inverse());
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Rotate object"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool swapFillStroke(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return false;
        SPCSSAttr *css = sp_repr_css_attr(obj->getRepr(), "style");
        char const *f = sp_repr_css_property(css, "fill", "none");
        char const *s = sp_repr_css_property(css, "stroke", "none");
        std::string fStr = f ? f : "none";
        std::string sStr = s ? s : "none";
        sp_repr_css_set_property(css, "fill", sStr.c_str());
        sp_repr_css_set_property(css, "stroke", fStr.c_str());
        if (fStr != "none" && !sp_repr_css_property(css, "stroke-width", nullptr)) {
            sp_repr_css_set_property(css, "stroke-width", "2");
        }
        sp_repr_css_set(obj->getRepr(), css, "style");
        sp_repr_css_attr_unref(css);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Swap fill and stroke"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Native Parametric Shape Handles (for live <rect> rx corner-radius & <ellipse>/<circle> handles)
    std::string getShapeParams(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item || !item->getRepr()) return "null";
        _doc->ensureUpToDate();
        std::string tag = item->getTagName() ? item->getTagName() : "";
        auto *r = item->getRepr();
        Geom::Affine aff = item->i2doc_affine();
        // Only expose direct parametric handles when transform is pure translation (no rotation/skew)
        if (std::abs(aff[0] - 1.0) > 1e-3 || std::abs(aff[3] - 1.0) > 1e-3 ||
            std::abs(aff[1]) > 1e-3 || std::abs(aff[2]) > 1e-3) {
            return "null";
        }
        double tx = aff[4], ty = aff[5];
        std::ostringstream ss;
        if (tag == "svg:rect" || tag == "rect") {
            double x = r->getAttributeDouble("x", 0.0) + tx;
            double y = r->getAttributeDouble("y", 0.0) + ty;
            double w = r->getAttributeDouble("width", 0.0);
            double h = r->getAttributeDouble("height", 0.0);
            double rx = r->getAttributeDouble("rx", 0.0);
            double ry = r->getAttributeDouble("ry", rx);
            ss << "{\"kind\":\"rect\",\"x\":" << x << ",\"y\":" << y
               << ",\"width\":" << w << ",\"height\":" << h
               << ",\"rx\":" << rx << ",\"ry\":" << ry << "}";
            return ss.str();
        }
        if (tag == "svg:circle" || tag == "circle") {
            double cx = r->getAttributeDouble("cx", 0.0) + tx;
            double cy = r->getAttributeDouble("cy", 0.0) + ty;
            double rad = r->getAttributeDouble("r", 0.0);
            ss << "{\"kind\":\"circle\",\"cx\":" << cx << ",\"cy\":" << cy
               << ",\"rx\":" << rad << ",\"ry\":" << rad << "}";
            return ss.str();
        }
        if (tag == "svg:ellipse" || tag == "ellipse") {
            double cx = r->getAttributeDouble("cx", 0.0) + tx;
            double cy = r->getAttributeDouble("cy", 0.0) + ty;
            double rx = r->getAttributeDouble("rx", 0.0);
            double ry = r->getAttributeDouble("ry", 0.0);
            ss << "{\"kind\":\"ellipse\",\"cx\":" << cx << ",\"cy\":" << cy
               << ",\"rx\":" << rx << ",\"ry\":" << ry << "}";
            return ss.str();
        }
        return "null";
    }

    bool setRectParams(std::string const &id, double xDoc, double yDoc, double w, double h, double rx, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item || !item->getRepr()) return false;
        Geom::Affine aff = item->i2doc_affine();
        double tx = aff[4], ty = aff[5];
        auto *r = item->getRepr();
        double cw = std::max(2.0, w);
        double ch = std::max(2.0, h);
        double crx = std::clamp(rx, 0.0, std::min(cw, ch) * 0.5);
        r->setAttributeSvgDouble("x", xDoc - tx);
        r->setAttributeSvgDouble("y", yDoc - ty);
        r->setAttributeSvgDouble("width", cw);
        r->setAttributeSvgDouble("height", ch);
        if (crx > 0.05) {
            r->setAttributeSvgDouble("rx", crx);
            r->setAttributeSvgDouble("ry", crx);
        } else {
            r->removeAttribute("rx");
            r->removeAttribute("ry");
        }
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit rectangle"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool setEllipseParams(std::string const &id, double cxDoc, double cyDoc, double rx, double ry, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item || !item->getRepr()) return false;
        Geom::Affine aff = item->i2doc_affine();
        double tx = aff[4], ty = aff[5];
        auto *r = item->getRepr();
        std::string tag = item->getTagName() ? item->getTagName() : "";
        r->setAttributeSvgDouble("cx", cxDoc - tx);
        r->setAttributeSvgDouble("cy", cyDoc - ty);
        if (tag == "svg:circle" || tag == "circle") {
            r->setAttributeSvgDouble("r", std::max(1.0, (rx + ry) * 0.5));
        } else {
            r->setAttributeSvgDouble("rx", std::max(1.0, rx));
            r->setAttributeSvgDouble("ry", std::max(1.0, ry));
        }
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit ellipse"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool transformObjectMatrix(std::string const &id, double a, double b, double c, double d, double e, double f)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        Geom::Affine mat(a, b, c, d, e, f);
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        item->doWriteTransform(p2doc * mat * parent_i2doc.inverse());
        InkscapeWasm::update_all_connectors(_doc.get());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Matrix transform"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Track 1 & 2 Pro Engines: Shape Builder, Fracture, Flatten, Patterns, Symbols, Tiled Clones, Connectors, Flowed Text
    std::string shapeBuilderRegions(std::string const &idsCsv)
    {
        return InkscapeWasm::shape_builder_regions(_doc.get(), split_csv(idsCsv));
    }

    std::string shapeBuilderCommit(std::string const &idsCsv, std::string const &groupsJson, std::string const &deletedJson)
    {
        return InkscapeWasm::shape_builder_commit(_doc.get(), split_csv(idsCsv), groupsJson, deletedJson);
    }

    std::string pathFracture(std::string const &idsCsv)
    {
        return InkscapeWasm::path_fracture(_doc.get(), split_csv(idsCsv));
    }

    std::string pathFlatten(std::string const &idsCsv)
    {
        return InkscapeWasm::path_flatten(_doc.get(), split_csv(idsCsv));
    }

    bool setPatternFill(std::string const &id, std::string const &prop,
                        std::string const &patternType, std::string const &fgColor,
                        std::string const &bgColor, double scale)
    {
        return InkscapeWasm::set_pattern_fill(_doc.get(), _find_item(id), prop, patternType, fgColor, bgColor, scale);
    }

    std::string objectToPattern(std::string const &id)
    {
        return InkscapeWasm::object_to_pattern(_doc.get(), _find_item(id));
    }

    std::string addSymbolInstance(std::string const &symId, std::string const &innerSvg,
                                  std::string const &viewBox, double x, double y, double w, double h)
    {
        return InkscapeWasm::add_symbol_instance(_doc.get(), _target_layer_repr(), symId, innerSvg, viewBox, x, y, w, h);
    }

    std::string createTiledClones(std::string const &id, int rows, int cols,
                                  double shiftX, double shiftY, double scaleStepPct,
                                  double rotStepDeg, double opacityStepPct, std::string const &mode)
    {
        return InkscapeWasm::create_tiled_clones(_doc.get(), _find_item(id), rows, cols, shiftX, shiftY,
                                                 scaleStepPct, rotStepDeg, opacityStepPct, mode);
    }

    std::string addConnector(std::string const &fromId, std::string const &toId,
                             std::string const &routing, std::string const &stroke, double strokeW)
    {
        return InkscapeWasm::add_connector(_doc.get(), _target_layer_repr(), fromId, toId, routing, stroke, strokeW);
    }

    int updateConnectors()
    {
        return InkscapeWasm::update_all_connectors(_doc.get());
    }

    std::string addFlowedText(double x, double y, double w, double h, std::string const &content,
                              double fontSize, std::string const &fontFamily, std::string const &fill)
    {
        return InkscapeWasm::add_flowed_text(_doc.get(), _target_layer_repr(), x, y, w, h, content, fontSize, fontFamily, fill);
    }

    bool flowTextIntoShape(std::string const &textId, std::string const &shapeId)
    {
        return InkscapeWasm::flow_text_into_shape(_doc.get(), _find_item(textId), _find_item(shapeId));
    }

    bool raiseObject(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->raiseOne();
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Raise object"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool lowerObject(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->lowerOne();
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Lower object"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool raiseToTop(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->raiseToTop();
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Raise to top"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool lowerToBottom(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        item->lowerToBottom();
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Lower to bottom"), "");
        _doc->ensureUpToDate();
        return true;
    }

    std::string groupObjects(std::string const &idsCsv)
    {
        auto ids = split_csv(idsCsv);
        if (ids.size() < 2 || !_doc) return "";
        std::vector<SPItem *> items;
        for (auto const &id : ids) {
            if (auto *it = _find_item(id)) items.push_back(it);
        }
        if (items.size() < 2) return "";
        auto *parent = items.back()->getRepr()->parent();
        if (!parent) return "";

        auto *g_repr = _doc->getReprDoc()->createElement("svg:g");
        parent->addChild(g_repr, items.back()->getRepr());
        for (auto *it : items) {
            auto *r = it->getRepr();
            if (r && r->parent() == parent) {
                Inkscape::GC::anchor(r);
                parent->removeChild(r);
                g_repr->appendChild(r);
                Inkscape::GC::release(r);
            }
        }
        auto *g_obj = _doc->getObjectByRepr(g_repr);
        std::string gid = (g_obj && g_obj->getId()) ? g_obj->getId() : "";
        Inkscape::GC::release(g_repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Group objects"), "");
        _doc->ensureUpToDate();
        return gid;
    }

    std::string ungroupObject(std::string const &id)
    {
        auto *grp = cast<SPGroup>(_find_item(id));
        if (!grp || grp->effectiveLayerMode(_dkey) == SPGroup::LAYER) return "[]";
        auto *g_repr = grp->getRepr();
        auto *parent = g_repr ? g_repr->parent() : nullptr;
        if (!parent) return "[]";

        Geom::Affine g_xf = grp->transform;
        std::vector<SPItem *> children;
        for (auto &ch : grp->children) {
            if (auto *it = cast<SPItem>(&ch)) children.push_back(it);
        }
        std::vector<std::string> moved_ids;
        Inkscape::XML::Node *ref = g_repr;
        for (auto *it : children) {
            Geom::Affine combined = it->transform * g_xf;
            auto *r = it->getRepr();
            Inkscape::GC::anchor(r);
            g_repr->removeChild(r);
            parent->addChild(r, ref);
            ref = r;
            Inkscape::GC::release(r);
            if (auto *new_it = cast<SPItem>(_doc->getObjectByRepr(r))) {
                new_it->doWriteTransform(combined);
                if (new_it->getId()) moved_ids.push_back(new_it->getId());
            }
        }
        parent->removeChild(g_repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Ungroup"), "");
        _doc->ensureUpToDate();

        std::ostringstream ss;
        ss << "[";
        for (size_t i = 0; i < moved_ids.size(); ++i) {
            if (i) ss << ",";
            ss << "\"" << json_escape(moved_ids[i]) << "\"";
        }
        ss << "]";
        return ss.str();
    }

    std::string duplicateObject(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr() || !obj->getRepr()->parent()) return "";
        auto *dup = obj->getRepr()->duplicate(_doc->getReprDoc());
        dup->removeAttribute("id");
        obj->getRepr()->parent()->addChild(dup, obj->getRepr());
        auto *new_obj = _doc->getObjectByRepr(dup);
        if (auto *item = cast<SPItem>(new_obj)) {
            _translate_item_doc(item, 18, 18);
        }
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Duplicate object"), "");
        _doc->ensureUpToDate();
        std::string new_id = (new_obj && new_obj->getId()) ? new_obj->getId() : "";
        Inkscape::GC::release(dup);
        return new_id;
    }

    bool deleteObject(std::string const &id)
    {
        auto *obj = _find_obj(id);
        if (!obj) return false;
        obj->deleteObject(true, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Delete object"), "");
        _doc->ensureUpToDate();
        return true;
    }

    // Shape & text creation
    std::string addRect(double x, double y, double w, double h, double rx,
                        std::string const &fill, std::string const &stroke)
    {
        auto *parent = _target_layer_repr();
        if (!parent) return "";
        auto *repr = _doc->getReprDoc()->createElement("svg:rect");
        repr->setAttributeSvgDouble("x", x);
        repr->setAttributeSvgDouble("y", y);
        repr->setAttributeSvgDouble("width", std::max(1.0, w));
        repr->setAttributeSvgDouble("height", std::max(1.0, h));
        if (rx > 0) repr->setAttributeSvgDouble("rx", rx);
        repr->setAttribute("style", "fill:" + fill + ";stroke:" + stroke + ";stroke-width:2");
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create rectangle"), "");
        _doc->ensureUpToDate();
        return id;
    }

    std::string addEllipse(double cx, double cy, double rx, double ry,
                           std::string const &fill, std::string const &stroke)
    {
        auto *parent = _target_layer_repr();
        if (!parent) return "";
        auto *repr = _doc->getReprDoc()->createElement("svg:ellipse");
        repr->setAttributeSvgDouble("cx", cx);
        repr->setAttributeSvgDouble("cy", cy);
        repr->setAttributeSvgDouble("rx", std::max(1.0, rx));
        repr->setAttributeSvgDouble("ry", std::max(1.0, ry));
        repr->setAttribute("style", "fill:" + fill + ";stroke:" + stroke + ";stroke-width:2");
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create ellipse"), "");
        _doc->ensureUpToDate();
        return id;
    }

    std::string addStar(double cx, double cy, double rOuter, double rInner, int points,
                        std::string const &fill, std::string const &stroke)
    {
        if (points < 3) return "";
        std::ostringstream d;
        for (int i = 0; i < points * 2; ++i) {
            double r = (i % 2 == 0) ? rOuter : rInner;
            double a = (i * M_PI / points) - M_PI / 2.0;
            d << (i == 0 ? "M " : " L ") << (cx + r * std::cos(a)) << "," << (cy + r * std::sin(a));
        }
        d << " Z";
        return addPath(d.str(), fill, stroke, 2.0);
    }

    std::string addSpiral(double cx, double cy, double radius, double turns, double divergence,
                          std::string const &stroke, double strokeWidth)
    {
        int steps = std::max(24, static_cast<int>(turns * 40));
        double maxAngle = turns * 2.0 * M_PI;
        std::ostringstream d;
        for (int i = 0; i <= steps; ++i) {
            double t = static_cast<double>(i) / steps;
            double ang = t * maxAngle;
            double r = radius * std::pow(t, std::max(0.2, divergence));
            double px = cx + r * std::cos(ang);
            double py = cy + r * std::sin(ang);
            d << (i == 0 ? "M " : " L ") << px << "," << py;
        }
        return addPath(d.str(), "none", stroke, strokeWidth);
    }

    std::string addPath(std::string const &d, std::string const &fill,
                        std::string const &stroke, double strokeWidth)
    {
        auto *parent = _target_layer_repr();
        if (!parent) return "";
        auto *repr = _doc->getReprDoc()->createElement("svg:path");
        repr->setAttribute("d", d);
        std::ostringstream style;
        style << "fill:" << fill << ";stroke:" << stroke << ";stroke-width:" << strokeWidth
              << ";stroke-linecap:round;stroke-linejoin:round";
        repr->setAttribute("style", style.str());
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create path"), "");
        _doc->ensureUpToDate();
        return id;
    }

    std::string addText(double x, double y, std::string const &content, double fontSize,
                        std::string const &fontFamily, std::string const &fill)
    {
        auto *parent = _target_layer_repr();
        if (!parent) return "";
        auto *xml_doc = _doc->getReprDoc();
        auto *repr = xml_doc->createElement("svg:text");
        repr->setAttributeSvgDouble("x", x);
        repr->setAttributeSvgDouble("y", y);
        std::ostringstream style;
        style << "font-size:" << fontSize << "px;font-family:'" << fontFamily
              << "',sans-serif;fill:" << fill << ";stroke:none";
        repr->setAttribute("style", style.str());
        write_multiline_text_children(xml_doc, repr, content, x);
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create text"), "");
        _doc->ensureUpToDate();
        return id;
    }

    // 2Geom Node Editing API
    std::string getPathNodes(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return "[]";
        _doc->ensureUpToDate();
        Geom::PathVector pv = item_to_doc_pathvector(item);
        if (pv.empty()) return "[]";

        std::ostringstream ss;
        ss << "[";
        bool first_sub = true;
        for (auto const &sub : pv) {
            std::vector<CubicSeg> segs;
            for (auto const &c : sub) {
                if (c.isDegenerate() && Geom::are_near(c.initialPoint(), c.finalPoint(), 1e-6)) continue;
                curve_to_cubics(c, segs);
            }
            if (segs.empty()) continue;

            bool closed = sub.closed();
            struct NodePt { Geom::Point p, inH, outH; };
            std::vector<NodePt> nodes;
            if (closed) {
                size_t n = segs.size();
                if (Geom::are_near(segs.back().p3, segs.front().p0, 1e-3)) {
                    nodes.resize(n);
                    for (size_t i = 0; i < n; ++i) {
                        nodes[i].p = segs[i].p0;
                        nodes[i].outH = segs[i].c1;
                        nodes[(i + 1) % n].inH = segs[i].c2;
                    }
                } else {
                    closed = false;
                }
            }
            if (!closed) {
                nodes.resize(segs.size() + 1);
                nodes[0].p = segs[0].p0;
                nodes[0].inH = segs[0].p0;
                nodes[0].outH = segs[0].c1;
                for (size_t i = 0; i < segs.size(); ++i) {
                    nodes[i].outH = segs[i].c1;
                    nodes[i + 1].p = segs[i].p3;
                    nodes[i + 1].inH = segs[i].c2;
                    if (i + 1 == segs.size()) nodes[i + 1].outH = segs[i].p3;
                }
            }

            if (!first_sub) ss << ",";
            first_sub = false;
            ss << "{\"closed\":" << (closed ? "true" : "false") << ",\"nodes\":[";
            for (size_t i = 0; i < nodes.size(); ++i) {
                if (i) ss << ",";
                ss << "{\"x\":" << nodes[i].p.x()
                   << ",\"y\":" << nodes[i].p.y()
                   << ",\"inX\":" << nodes[i].inH.x()
                   << ",\"inY\":" << nodes[i].inH.y()
                   << ",\"outX\":" << nodes[i].outH.x()
                   << ",\"outY\":" << nodes[i].outH.y() << "}";
            }
            ss << "]}";
        }
        ss << "]";
        return ss.str();
    }

    std::string setPathD(std::string const &id, std::string const &docD, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return "";
        _doc->ensureUpToDate();

        std::string target_id = id;
        if (!is<SPPath>(item)) {
            target_id = objectToPath(id);
            item = _find_item(target_id);
            if (!item) return "";
        }

        Geom::PathVector pv = sp_svg_read_pathv(docD.c_str());
        if (pv.empty()) return target_id;
        Geom::PathVector local_pv = pv * item->i2doc_affine().inverse();
        std::string local_d = sp_svg_write_path(local_pv);
        if (item->getRepr()->attribute("inkscape:path-effect")) {
            item->getRepr()->setAttribute("inkscape:original-d", local_d);
            InkscapeWasm::lpe_recompute(_doc.get(), item);
        } else {
            item->getRepr()->setAttribute("d", local_d);
        }
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit path"), "");
        }
        _doc->ensureUpToDate();
        return target_id;
    }

    // Livarot Path Operations (Booleans, Stroke-to-Path, Inset/Outset, Combine, Break Apart, Reverse, Simplify)
    std::string booleanOp(std::string const &idA, std::string const &idB, std::string const &opName)
    {
        auto *itemA = _find_item(idA);
        auto *itemB = _find_item(idB);
        if (!itemA || !itemB) return "";
        _doc->ensureUpToDate();

        Geom::PathVector pvA = item_to_doc_pathvector(itemA);
        Geom::PathVector pvB = item_to_doc_pathvector(itemB);
        if (pvA.empty() || pvB.empty()) return "";

        BooleanOp bop = bool_op_union;
        if (opName == "union")             bop = bool_op_union;
        else if (opName == "difference")   bop = bool_op_diff;
        else if (opName == "intersection") bop = bool_op_inters;
        else if (opName == "exclusion")    bop = bool_op_symdiff;
        else if (opName == "division")     bop = bool_op_cut;
        else return "";

        Geom::PathVector result = sp_pathvector_boolop(pvB, pvA, bop, fill_oddEven, fill_oddEven);

        auto *parent = itemA->getRepr()->parent();
        auto *new_repr = _doc->getReprDoc()->createElement("svg:path");
        new_repr->setAttribute("d", sp_svg_write_path(result));
        if (char const *st = itemA->getRepr()->attribute("style")) {
            new_repr->setAttribute("style", st);
        } else {
            new_repr->setAttribute("style", "fill:#3b82f6;stroke:#0f172a;stroke-width:2");
        }
        parent->addChild(new_repr, itemA->getRepr());
        auto *new_obj = _doc->getObjectByRepr(new_repr);
        std::string new_id = (new_obj && new_obj->getId()) ? new_obj->getId() : "";
        Inkscape::GC::release(new_repr);

        itemA->deleteObject(false, false);
        itemB->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Path boolean"), "");
        _doc->ensureUpToDate();
        return new_id;
    }

    // Erase a stroke path out of all overlapping shapes (for Eraser tool)
    int eraseWithPath(std::string const &eraserD)
    {
        if (!_doc || !_doc->getRoot() || eraserD.empty()) return 0;
        _doc->ensureUpToDate();
        Geom::PathVector eraserPv = sp_svg_read_pathv(eraserD.c_str());
        if (eraserPv.empty()) return 0;
        auto eraserBox = eraserPv.boundsFast();
        if (!eraserBox) return 0;

        std::vector<SPItem *> targets;
        _collect_shapes_in_rect(_doc->getRoot(), *eraserBox, targets);

        int modified = 0;
        for (auto *item : targets) {
            Geom::PathVector pv = item_to_doc_pathvector(item);
            if (pv.empty()) continue;
            Geom::PathVector cut = sp_pathvector_boolop(eraserPv, pv, bool_op_diff, fill_oddEven, fill_oddEven);
            if (cut.empty()) {
                item->deleteObject(false, false);
            } else {
                std::string pid = is<SPPath>(item) ? (item->getId() ? item->getId() : "") : objectToPath(item->getId());
                if (auto *pItem = _find_item(pid)) {
                    Geom::PathVector local = cut * pItem->i2doc_affine().inverse();
                    pItem->getRepr()->setAttribute("d", sp_svg_write_path(local));
                }
            }
            modified++;
        }
        if (modified > 0) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Erase"), "");
            _doc->ensureUpToDate();
        }
        return modified;
    }

    std::string strokeToPath(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return "";
        _doc->ensureUpToDate();
        auto *node = item_to_paths(item, false, nullptr);
        if (!node) return "";
        auto *obj = _doc->getObjectByRepr(node);
        std::string newId = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Stroke to path"), "");
        _doc->ensureUpToDate();
        return newId;
    }

    std::string pathOffset(std::string const &id, double deltaPx)
    {
        auto *item = _find_item(id);
        if (!item) return "";
        _doc->ensureUpToDate();
        Geom::PathVector pv = item_to_doc_pathvector(item);
        if (pv.empty()) return "";
        Geom::PathVector off = InkscapeWasm::livarot_offset_pathvector(pv, deltaPx);
        if (off.empty()) return "";
        return setPathD(id, sp_svg_write_path(off), true);
    }

    std::string combinePaths(std::string const &idsCsv)
    {
        auto ids = split_csv(idsCsv);
        if (ids.size() < 2) return "";
        _doc->ensureUpToDate();
        std::vector<SPItem *> items;
        Geom::PathVector combined;
        for (auto const &id : ids) {
            if (auto *it = _find_item(id)) {
                auto pv = item_to_doc_pathvector(it);
                if (!pv.empty()) {
                    for (auto const &p : pv) combined.push_back(p);
                    items.push_back(it);
                }
            }
        }
        if (items.size() < 2 || combined.empty()) return "";
        auto *parent = items.front()->getRepr()->parent();
        auto *new_repr = _doc->getReprDoc()->createElement("svg:path");
        new_repr->setAttribute("d", sp_svg_write_path(combined));
        if (char const *st = items.front()->getRepr()->attribute("style")) {
            new_repr->setAttribute("style", st);
        }
        parent->addChild(new_repr, items.front()->getRepr());
        auto *new_obj = _doc->getObjectByRepr(new_repr);
        std::string new_id = (new_obj && new_obj->getId()) ? new_obj->getId() : "";
        Inkscape::GC::release(new_repr);
        for (auto *it : items) it->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Combine paths"), "");
        _doc->ensureUpToDate();
        return new_id;
    }

    std::string breakApartPath(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return "[]";
        _doc->ensureUpToDate();
        Geom::PathVector pv = item_to_doc_pathvector(item);
        if (pv.size() < 2) return "[]";

        auto *parent = item->getRepr()->parent();
        char const *st = item->getRepr()->attribute("style");
        std::string style_str = st ? st : "fill:#3b82f6;stroke:#0f172a;stroke-width:2";
        std::vector<std::string> created;
        Inkscape::XML::Node *ref = item->getRepr();
        for (auto const &sub : pv) {
            Geom::PathVector single;
            single.push_back(sub);
            auto *r = _doc->getReprDoc()->createElement("svg:path");
            r->setAttribute("d", sp_svg_write_path(single));
            r->setAttribute("style", style_str);
            parent->addChild(r, ref);
            ref = r;
            auto *obj = _doc->getObjectByRepr(r);
            if (obj && obj->getId()) created.push_back(obj->getId());
            Inkscape::GC::release(r);
        }
        item->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Break apart"), "");
        _doc->ensureUpToDate();

        std::ostringstream ss;
        ss << "[";
        for (size_t i = 0; i < created.size(); ++i) {
            if (i) ss << ",";
            ss << "\"" << json_escape(created[i]) << "\"";
        }
        ss << "]";
        return ss.str();
    }

    bool reversePath(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        Geom::PathVector pv = item_to_doc_pathvector(item);
        if (pv.empty()) return false;
        pv.reverse();
        return !setPathD(id, sp_svg_write_path(pv), true).empty();
    }

    bool simplifyPath(std::string const &id, float threshold)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        double size = box ? std::max(box->width(), box->height()) : 100.0;
        int n = path_simplify(item, threshold, false, size);
        if (n > 0) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Simplify path"), "");
            _doc->ensureUpToDate();
            return true;
        }
        return false;
    }

    std::string objectToPath(std::string const &id)
    {
        auto *item = _find_item(id);
        if (!item) return "";
        _doc->ensureUpToDate();
        Geom::PathVector pv = item_to_doc_pathvector(item);
        if (pv.empty()) return "";
        auto *parent = item->getRepr()->parent();
        auto *new_repr = _doc->getReprDoc()->createElement("svg:path");
        new_repr->setAttribute("d", sp_svg_write_path(pv));
        if (char const *st = item->getRepr()->attribute("style")) {
            new_repr->setAttribute("style", st);
        }
        parent->addChild(new_repr, item->getRepr());
        auto *new_obj = _doc->getObjectByRepr(new_repr);
        std::string new_id = (new_obj && new_obj->getId()) ? new_obj->getId() : "";
        Inkscape::GC::release(new_repr);
        item->deleteObject(false, false);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Object to path"), "");
        _doc->ensureUpToDate();
        return new_id;
    }

    // Live Path Effects (LPE)
    std::string applyLpe(std::string const &id, std::string const &effectType, std::string const &paramsJson)
    {
        return InkscapeWasm::lpe_apply(_doc.get(), _find_item(id), effectType, paramsJson);
    }

    std::string listLpes(std::string const &id)
    {
        return InkscapeWasm::lpe_list(_doc.get(), _find_item(id));
    }

    bool updateLpe(std::string const &id, std::string const &lpeId, std::string const &paramsJson)
    {
        return InkscapeWasm::lpe_update(_doc.get(), _find_item(id), lpeId, paramsJson);
    }

    bool removeLpe(std::string const &id, std::string const &lpeId)
    {
        return InkscapeWasm::lpe_remove(_doc.get(), _find_item(id), lpeId);
    }

    bool flattenLpe(std::string const &id)
    {
        return InkscapeWasm::lpe_flatten(_doc.get(), _find_item(id));
    }

    // Smart Snapping
    std::string snapPoint(double docX, double docY, std::string const &excludeCsv, double thresholdDoc,
                          bool snapNodes, bool snapBBox, bool snapPage, bool snapGuides, bool snapGrid, double gridStep)
    {
        auto vec = split_csv(excludeCsv);
        std::unordered_set<std::string> ex(vec.begin(), vec.end());
        return InkscapeWasm::compute_smart_snap(_doc.get(), _dkey, docX, docY, ex, thresholdDoc,
                                                snapNodes, snapBBox, snapPage, snapGuides, snapGrid, gridStep);
    }

    // Align & Distribute
    bool alignObjects(std::string const &idsCsv, std::string const &mode, std::string const &relativeTo)
    {
        auto ids = split_csv(idsCsv);
        if (ids.empty() || !_doc) return false;
        _doc->ensureUpToDate();

        struct Entry { SPItem *item; Geom::Rect box; };
        std::vector<Entry> entries;
        Geom::OptRect unionBox;
        for (auto const &id : ids) {
            if (auto *it = _find_item(id)) {
                auto b = it->documentVisualBounds();
                if (!b) b = it->documentGeometricBounds();
                if (b) {
                    entries.push_back({it, *b});
                    unionBox.unionWith(*b);
                }
            }
        }
        if (entries.empty()) return false;

        Geom::Rect ref = (relativeTo == "page" || entries.size() == 1)
            ? Geom::Rect(Geom::Point(0, 0), Geom::Point(getWidth(), getHeight()))
            : *unionBox;

        for (auto &e : entries) {
            double dx = 0, dy = 0;
            if (mode == "left")          dx = ref.left() - e.box.left();
            else if (mode == "center-h") dx = ref.midpoint().x() - e.box.midpoint().x();
            else if (mode == "right")    dx = ref.right() - e.box.right();
            else if (mode == "top")      dy = ref.top() - e.box.top();
            else if (mode == "center-v") dy = ref.midpoint().y() - e.box.midpoint().y();
            else if (mode == "bottom")   dy = ref.bottom() - e.box.bottom();
            if (std::abs(dx) > 1e-4 || std::abs(dy) > 1e-4) {
                _translate_item_doc(e.item, dx, dy);
            }
        }
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Align objects"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool distributeObjects(std::string const &idsCsv, std::string const &axis)
    {
        auto ids = split_csv(idsCsv);
        if (ids.size() < 3 || !_doc) return false;
        _doc->ensureUpToDate();

        struct Entry { SPItem *item; Geom::Rect box; };
        std::vector<Entry> entries;
        for (auto const &id : ids) {
            if (auto *it = _find_item(id)) {
                auto b = it->documentVisualBounds();
                if (!b) b = it->documentGeometricBounds();
                if (b) entries.push_back({it, *b});
            }
        }
        if (entries.size() < 3) return false;

        bool horiz = (axis == "h" || axis == "horizontal");
        std::sort(entries.begin(), entries.end(), [horiz](Entry const &a, Entry const &b) {
            return horiz ? (a.box.midpoint().x() < b.box.midpoint().x())
                         : (a.box.midpoint().y() < b.box.midpoint().y());
        });

        double firstC = horiz ? entries.front().box.midpoint().x() : entries.front().box.midpoint().y();
        double lastC  = horiz ? entries.back().box.midpoint().x()  : entries.back().box.midpoint().y();
        double step = (lastC - firstC) / static_cast<double>(entries.size() - 1);

        for (size_t i = 1; i + 1 < entries.size(); ++i) {
            double target = firstC + step * static_cast<double>(i);
            double cur = horiz ? entries[i].box.midpoint().x() : entries[i].box.midpoint().y();
            double delta = target - cur;
            if (std::abs(delta) > 1e-4) {
                _translate_item_doc(entries[i].item, horiz ? delta : 0.0, horiz ? 0.0 : delta);
            }
        }
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Distribute objects"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool undo()
    {
        if (!_doc) return false;
        bool ok = Inkscape::DocumentUndo::undo(_doc.get());
        if (ok) _doc->ensureUpToDate();
        return ok;
    }

    bool redo()
    {
        if (!_doc) return false;
        bool ok = Inkscape::DocumentUndo::redo(_doc.get());
        if (ok) _doc->ensureUpToDate();
        return ok;
    }

    std::string exportSvg()
    {
        if (!_doc || !_doc->getReprDoc()) return "";
        return sp_repr_save_buf(_doc->getReprDoc()).raw();
    }

    std::string exportPlainSvg()
    {
        return InkscapeWasm::export_plain_svg(_doc.get());
    }

    emscripten::val exportSelectionPng(std::string const &idsCsv, double dpi)
    {
        _png_buf.clear();
        if (!_doc || !_drawing) {
            return emscripten::val(emscripten::typed_memory_view(_png_buf.size(), _png_buf.data()));
        }
        _doc->ensureUpToDate();
        Geom::OptRect ubox;
        for (auto const &id : split_csv(idsCsv)) {
            if (auto *it = _find_item(id)) {
                auto b = it->documentVisualBounds();
                if (!b) b = it->documentGeometricBounds();
                if (b) ubox.unionWith(*b);
            }
        }
        if (!ubox || ubox->width() < 1 || ubox->height() < 1) {
            return exportPng(dpi);
        }
        double scale = dpi / 96.0;
        double pad = 4.0;
        int w = std::max(1, static_cast<int>(std::ceil((ubox->width() + pad * 2) * scale)));
        int h = std::max(1, static_cast<int>(std::ceil((ubox->height() + pad * 2) * scale)));
        cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, w, h);
        Geom::Affine aff = Geom::Translate(-(ubox->left() - pad), -(ubox->top() - pad)) * Geom::Scale(scale, scale);
        _drawing->root()->setTransform(aff);
        _last_cam_valid = false;
        Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, w, h);
        _drawing->update(area);
        Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
        _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);
        cairo_surface_write_to_png_stream(surface, vec_write_cb, &_png_buf);
        cairo_surface_destroy(surface);
        return emscripten::val(emscripten::typed_memory_view(_png_buf.size(), _png_buf.data()));
    }

    emscripten::val exportEps()
    {
        _eps_buf.clear();
        if (!_doc || !_drawing) {
            return emscripten::val(emscripten::typed_memory_view(_eps_buf.size(), _eps_buf.data()));
        }
        _doc->ensureUpToDate();
        double scale = 72.0 / 96.0;
        double pw = std::max(1.0, _doc->getWidth().value("px") * scale);
        double ph = std::max(1.0, _doc->getHeight().value("px") * scale);
        cairo_surface_t *surface = cairo_ps_surface_create_for_stream(vec_write_cb, &_eps_buf, pw, ph);
        cairo_ps_surface_set_eps(surface, true);
        _drawing->root()->setTransform(Geom::Scale(scale, scale));
        _last_cam_valid = false;
        Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, static_cast<int>(std::ceil(pw)), static_cast<int>(std::ceil(ph)));
        _drawing->update(area);
        Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
        _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);
        cairo_surface_show_page(surface);
        cairo_surface_finish(surface);
        cairo_surface_destroy(surface);
        return emscripten::val(emscripten::typed_memory_view(_eps_buf.size(), _eps_buf.data()));
    }

    emscripten::val exportPng(double dpi)
    {
        _png_buf.clear();
        if (!_doc || !_drawing) {
            return emscripten::val(emscripten::typed_memory_view(_png_buf.size(), _png_buf.data()));
        }
        _doc->ensureUpToDate();
        double scale = dpi / 96.0;
        int w = std::max(1, static_cast<int>(std::ceil(_doc->getWidth().value("px") * scale)));
        int h = std::max(1, static_cast<int>(std::ceil(_doc->getHeight().value("px") * scale)));

        cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, w, h);
        _drawing->root()->setTransform(Geom::Scale(scale, scale));
        _last_cam_valid = false;
        Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, w, h);
        _drawing->update(area);

        Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
        _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);
        cairo_surface_write_to_png_stream(surface, vec_write_cb, &_png_buf);
        cairo_surface_destroy(surface);

        return emscripten::val(emscripten::typed_memory_view(_png_buf.size(), _png_buf.data()));
    }

    emscripten::val exportPdf()
    {
        _pdf_buf.clear();
        if (!_doc || !_drawing) {
            return emscripten::val(emscripten::typed_memory_view(_pdf_buf.size(), _pdf_buf.data()));
        }
        _doc->ensureUpToDate();
        double scale = 72.0 / 96.0;

        auto &pm = _doc->getPageManager();
        std::vector<Geom::Rect> pages;
        if (pm.hasPages()) {
            for (auto *pg : pm.getPages()) {
                if (pg) pages.push_back(pg->getDocumentRect());
            }
        }
        if (pages.empty()) {
            pages.emplace_back(0.0, 0.0, _doc->getWidth().value("px"), _doc->getHeight().value("px"));
        }

        double pw0 = std::max(1.0, pages[0].width() * scale);
        double ph0 = std::max(1.0, pages[0].height() * scale);
        cairo_surface_t *surface = cairo_pdf_surface_create_for_stream(vec_write_cb, &_pdf_buf, pw0, ph0);

        for (size_t i = 0; i < pages.size(); ++i) {
            double pw = std::max(1.0, pages[i].width() * scale);
            double ph = std::max(1.0, pages[i].height() * scale);
            if (i > 0) cairo_pdf_surface_set_size(surface, pw, ph);
            Geom::Affine aff = Geom::Translate(-pages[i].left(), -pages[i].top()) * Geom::Scale(scale, scale);
            _drawing->root()->setTransform(aff);
            _last_cam_valid = false;
            Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, static_cast<int>(std::ceil(pw)), static_cast<int>(std::ceil(ph)));
            _drawing->update(area);
            Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
            _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);
            cairo_surface_show_page(surface);
        }
        cairo_surface_finish(surface);
        cairo_surface_destroy(surface);

        return emscripten::val(emscripten::typed_memory_view(_pdf_buf.size(), _pdf_buf.data()));
    }

    bool addFont(std::string const &filename, std::string const &binaryData)
    {
        std::string safe = filename;
        for (char &c : safe) {
            if (c == '/' || c == '\\') c = '_';
        }
        std::string path = "/fonts/" + safe;
        std::ofstream ofs(path, std::ios::binary);
        if (!ofs) return false;
        ofs.write(binaryData.data(), static_cast<std::streamsize>(binaryData.size()));
        ofs.close();
        FontFactory::get().refreshConfig();
        return true;
    }

private:
    bool _set_style_impl(std::string const &id, std::string const &prop, std::string const &val, bool doUndo)
    {
        auto *obj = _find_obj(id);
        if (!obj || !obj->getRepr()) return false;
        SPCSSAttr *css = sp_repr_css_attr(obj->getRepr(), "style");
        if (val.empty()) {
            sp_repr_css_unset_property(css, prop.c_str());
        } else {
            sp_repr_css_set_property(css, prop.c_str(), val.c_str());
        }
        sp_repr_css_set(obj->getRepr(), css, "style");
        sp_repr_css_attr_unref(css);
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set style"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    void _translate_item_doc(SPItem *item, double dx, double dy)
    {
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        item->doWriteTransform(p2doc * Geom::Translate(dx, dy) * parent_i2doc.inverse());
    }

    bool _translate_impl(std::string const &id, double dx, double dy, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _translate_item_doc(item, dx, dy);
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Move object"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    bool _rotate_impl(std::string const &id, double degrees, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _doc->ensureUpToDate();
        auto box = item->documentGeometricBounds();
        Geom::Point center = box ? box->midpoint() : Geom::Point(0, 0);
        Geom::Affine p2doc = item->i2doc_affine();
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_rot = Geom::Translate(-center)
                             * Geom::Rotate(degrees * M_PI / 180.0)
                             * Geom::Translate(center);
        item->doWriteTransform(p2doc * doc_rot * parent_i2doc.inverse());
        InkscapeWasm::update_all_connectors(_doc.get());
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Rotate object"), "");
        }
        _doc->ensureUpToDate();
        return true;
    }

    void _attach_drawing()
    {
        if (!_doc || !_doc->getRoot()) return;
        _doc->ensureUpToDate();
        _dkey = SPItem::display_key_new(1);
        _drawing = std::make_unique<Inkscape::Drawing>();
        _drawing->setCacheBudget(48 * 1024 * 1024);
        _drawing->setRenderMode(_render_mode);
        _drawing->setColorMode(_color_mode);
        auto *root = _doc->getRoot()->invoke_show(*_drawing, _dkey, SP_ITEM_SHOW_DISPLAY);
        if (auto *root_group = cast<Inkscape::DrawingGroup>(root)) {
            root_group->setPickChildren(true);
        }
        _drawing->setRoot(root);
        _last_cam_valid = false;
    }

    void _detach_drawing()
    {
        if (_doc && _doc->getRoot() && _dkey) {
            _doc->getRoot()->invoke_hide(_dkey);
        }
        _drawing.reset();
        _dkey = 0;
        _last_cam_valid = false;
    }

    SPObject *_find_obj(std::string const &id)
    {
        if (!_doc || id.empty()) return nullptr;
        return _doc->getObjectById(id);
    }

    SPItem *_find_item(std::string const &id)
    {
        return cast<SPItem>(_find_obj(id));
    }

    SPItem *_pick_topmost(SPObject *parent, Geom::Point const &pt)
    {
        if (!parent) return nullptr;
        std::vector<SPObject *> kids;
        for (auto &child : parent->children) kids.push_back(&child);
        for (auto it = kids.rbegin(); it != kids.rend(); ++it) {
            auto *item = cast<SPItem>(*it);
            if (!item || item->isHidden() || item->isLocked()) continue;
            if (auto *grp = cast<SPGroup>(item)) {
                if (grp->effectiveLayerMode(_dkey) == SPGroup::LAYER) {
                    if (auto *found = _pick_topmost(grp, pt)) return found;
                    continue;
                }
            }
            if (auto *ai = item->get_arenaitem(_dkey)) {
                if (ai->pick(pt, 3.0, {}, 0)) return item;
            }
        }
        return nullptr;
    }

    void _collect_in_rect(SPObject *parent, Geom::Rect const &query, std::vector<std::string> &hits)
    {
        if (!parent) return;
        for (auto &child : parent->children) {
            auto *item = cast<SPItem>(&child);
            if (!item || item->isHidden() || item->isLocked()) continue;
            if (auto *grp = cast<SPGroup>(item)) {
                if (grp->effectiveLayerMode(_dkey) == SPGroup::LAYER) {
                    _collect_in_rect(grp, query, hits);
                    continue;
                }
            }
            auto b = item->documentVisualBounds();
            if (!b) b = item->documentGeometricBounds();
            if (b && query.intersects(*b) && item->getId()) hits.emplace_back(item->getId());
        }
    }

    void _collect_shapes_in_rect(SPObject *parent, Geom::Rect const &query, std::vector<SPItem *> &out)
    {
        if (!parent) return;
        for (auto &child : parent->children) {
            auto *item = cast<SPItem>(&child);
            if (!item || item->isHidden() || item->isLocked()) continue;
            if (auto *grp = cast<SPGroup>(item)) {
                if (grp->effectiveLayerMode(_dkey) == SPGroup::LAYER) {
                    _collect_shapes_in_rect(grp, query, out);
                    continue;
                }
            }
            if (is<SPShape>(item)) {
                auto b = item->documentVisualBounds();
                if (!b) b = item->documentGeometricBounds();
                if (b && query.intersects(*b)) out.push_back(item);
            }
        }
    }

    Inkscape::XML::Node *_target_layer_repr()
    {
        if (!_doc || !_doc->getRoot()) return nullptr;
        if (!_active_container_id.empty()) {
            if (auto *obj = _find_obj(_active_container_id)) {
                if (obj->getRepr()) return obj->getRepr();
            }
        }
        if (!_active_layer_id.empty()) {
            if (auto *obj = _find_obj(_active_layer_id)) {
                if (obj->getRepr()) return obj->getRepr();
            }
        }
        for (auto &child : _doc->getRoot()->children) {
            if (auto *g = cast<SPGroup>(&child)) {
                if (g->effectiveLayerMode(_dkey) == SPGroup::LAYER) return g->getRepr();
            }
        }
        return _doc->getRoot()->getRepr();
    }

    void _collect_objects(SPObject *obj, int depth, std::string const &parentId, std::ostringstream &ss, bool &first)
    {
        for (auto &child : obj->children) {
            auto *item = cast<SPItem>(&child);
            if (!item) continue;
            if (!first) ss << ",";
            first = false;

            std::string id = item->getId() ? item->getId() : "";
            std::string tag = item->getTagName() ? item->getTagName() : "";
            char const *label_attr = item->getRepr() ? item->getRepr()->attribute("inkscape:label") : nullptr;
            std::string label = label_attr ? label_attr : id;
            auto *grp = cast<SPGroup>(item);
            bool is_group = (grp != nullptr);
            bool is_layer = is_group && (grp->effectiveLayerMode(_dkey) == SPGroup::LAYER);
            bool is_shape = is<SPShape>(item);
            bool is_text = is<SPText>(item);
            bool is_clone = is<SPUse>(item);
            bool has_clip = item->getRepr() && item->getRepr()->attribute("clip-path") != nullptr;
            bool has_mask = item->getRepr() && item->getRepr()->attribute("mask") != nullptr;
            bool has_lpe = item->getRepr() && item->getRepr()->attribute("inkscape:path-effect") != nullptr;
            bool visible = !item->isHidden();
            bool locked = item->isLocked();

            std::string fill_str;
            std::string stroke_str;
            double stroke_w = 0.0;
            double opacity = 1.0;
            if (item->style) {
                fill_str = item->style->fill.write();
                stroke_str = item->style->stroke.write();
                stroke_w = item->style->stroke_width.computed;
                opacity = static_cast<double>(item->style->opacity.value) / static_cast<double>(SP_SCALE24_MAX);
            }

            ss << "{\"id\":\"" << json_escape(id) << "\""
               << ",\"tag\":\"" << json_escape(tag) << "\""
               << ",\"label\":\"" << json_escape(label) << "\""
               << ",\"parentId\":\"" << json_escape(parentId) << "\""
               << ",\"depth\":" << depth
               << ",\"isGroup\":" << (is_group ? "true" : "false")
               << ",\"isLayer\":" << (is_layer ? "true" : "false")
               << ",\"isShape\":" << (is_shape ? "true" : "false")
               << ",\"isText\":" << (is_text ? "true" : "false")
               << ",\"isClone\":" << (is_clone ? "true" : "false")
               << ",\"hasClip\":" << (has_clip ? "true" : "false")
               << ",\"hasMask\":" << (has_mask ? "true" : "false")
               << ",\"hasLpe\":" << (has_lpe ? "true" : "false")
               << ",\"visible\":" << (visible ? "true" : "false")
               << ",\"locked\":" << (locked ? "true" : "false")
               << ",\"fill\":\"" << json_escape(fill_str) << "\""
               << ",\"stroke\":\"" << json_escape(stroke_str) << "\""
               << ",\"strokeWidth\":" << stroke_w
               << ",\"opacity\":" << opacity;
            if (!is_layer) {
                auto box = item->documentVisualBounds();
                if (!box) box = item->documentGeometricBounds();
                if (box) {
                    ss << ",\"bbox\":{\"x\":" << box->left()
                       << ",\"y\":" << box->top()
                       << ",\"width\":" << box->width()
                       << ",\"height\":" << box->height() << "}";
                }
            }
            ss << "}";

            if (is_group) {
                _collect_objects(&child, depth + 1, id, ss, first);
            }
        }
    }

    std::unique_ptr<SPDocument> _doc;
    std::unique_ptr<Inkscape::Drawing> _drawing;
    unsigned _dkey = 0;
    std::string _active_layer_id;
    std::string _active_container_id;
    Inkscape::RenderMode _render_mode = Inkscape::RenderMode::NORMAL;
    Inkscape::ColorMode _color_mode = Inkscape::ColorMode::NORMAL;
    bool _cmyk_proofing = false;
    cairo_surface_t *_vp_surface = nullptr;
    int _vp_w = 0;
    int _vp_h = 0;
    bool _last_cam_valid = false;
    double _last_pan_x = 0.0;
    double _last_pan_y = 0.0;
    double _last_zoom = 1.0;
    std::vector<uint8_t> _rgba_buf;
    std::vector<uint8_t> _png_buf;
    std::vector<uint8_t> _pdf_buf;
    std::vector<uint8_t> _eps_buf;
};

EMSCRIPTEN_BINDINGS(inkscape_wasm)
{
    emscripten::class_<InkscapeSession>("InkscapeSession")
        .constructor<>()
        .function("version", &InkscapeSession::version)
        .function("loadSvg", &InkscapeSession::loadSvg)
        .function("createBlankDocument", &InkscapeSession::createBlankDocument)
        .function("getWidth", &InkscapeSession::getWidth)
        .function("getHeight", &InkscapeSession::getHeight)
        .function("setDocumentSize", &InkscapeSession::setDocumentSize)
        .function("setRenderMode", &InkscapeSession::setRenderMode)
        .function("setColorMode", &InkscapeSession::setColorMode)
        .function("setCmykProofing", &InkscapeSession::setCmykProofing)
        .function("setActiveContainer", &InkscapeSession::setActiveContainer)
        .function("getActiveContainer", &InkscapeSession::getActiveContainer)
        .function("renderViewport", &InkscapeSession::renderViewport)
        .function("renderViewportDirty", &InkscapeSession::renderViewportDirty)
        .function("renderViewportScaled", &InkscapeSession::renderViewportScaled)
        .function("pickAt", &InkscapeSession::pickAt)
        .function("pickInRect", &InkscapeSession::pickInRect)
        .function("listObjects", &InkscapeSession::listObjects)
        .function("getObjectBBox", &InkscapeSession::getObjectBBox)
        .function("setStyleProperty", &InkscapeSession::setStyleProperty)
        .function("setStylePropertyLive", &InkscapeSession::setStylePropertyLive)
        .function("getObjectStyle", &InkscapeSession::getObjectStyle)
        .function("applyStyleString", &InkscapeSession::applyStyleString)
        .function("getObjectXml", &InkscapeSession::getObjectXml)
        .function("pasteXml", &InkscapeSession::pasteXml)
        .function("setAttribute", &InkscapeSession::setAttribute)
        .function("commitUndo", &InkscapeSession::commitUndo)
        .function("setObjectVisible", &InkscapeSession::setObjectVisible)
        .function("setObjectLocked", &InkscapeSession::setObjectLocked)
        .function("setObjectLabel", &InkscapeSession::setObjectLabel)
        .function("addLayer", &InkscapeSession::addLayer)
        .function("setActiveLayer", &InkscapeSession::setActiveLayer)
        .function("getActiveLayer", &InkscapeSession::getActiveLayer)
        .function("setClip", &InkscapeSession::setClip)
        .function("releaseClip", &InkscapeSession::releaseClip)
        .function("setMask", &InkscapeSession::setMask)
        .function("releaseMask", &InkscapeSession::releaseMask)
        .function("createClone", &InkscapeSession::createClone)
        .function("unlinkClone", &InkscapeSession::unlinkClone)
        .function("addImage", &InkscapeSession::addImage)
        .function("traceBitmap", &InkscapeSession::traceBitmap)
        .function("getObjectGradient", &InkscapeSession::getObjectGradient)
        .function("setLinearGradientStops", &InkscapeSession::setLinearGradientStops)
        .function("setRadialGradientStops", &InkscapeSession::setRadialGradientStops)
        .function("setLinearGradient", &InkscapeSession::setLinearGradient)
        .function("setRadialGradient", &InkscapeSession::setRadialGradient)
        .function("setMarker", &InkscapeSession::setMarker)
        .function("setBlendMode", &InkscapeSession::setBlendMode)
        .function("setBlur", &InkscapeSession::setBlur)
        .function("setFilterPreset", &InkscapeSession::setFilterPreset)
        .function("listPages", &InkscapeSession::listPages)
        .function("addPage", &InkscapeSession::addPage)
        .function("updatePage", &InkscapeSession::updatePage)
        .function("deletePage", &InkscapeSession::deletePage)
        .function("listGuides", &InkscapeSession::listGuides)
        .function("addGuide", &InkscapeSession::addGuide)
        .function("moveGuide", &InkscapeSession::moveGuide)
        .function("deleteGuide", &InkscapeSession::deleteGuide)
        .function("clearGuides", &InkscapeSession::clearGuides)
        .function("listFonts", &InkscapeSession::listFonts)
        .function("getTextContent", &InkscapeSession::getTextContent)
        .function("setTextContent", &InkscapeSession::setTextContent)
        .function("putTextOnPath", &InkscapeSession::putTextOnPath)
        .function("removeTextFromPath", &InkscapeSession::removeTextFromPath)
        .function("translateObject", &InkscapeSession::translateObject)
        .function("translateObjectLive", &InkscapeSession::translateObjectLive)
        .function("rotateObject", &InkscapeSession::rotateObject)
        .function("rotateObjectLive", &InkscapeSession::rotateObjectLive)
        .function("scaleObject", &InkscapeSession::scaleObject)
        .function("scaleObjectAbout", &InkscapeSession::scaleObjectAbout)
        .function("setObjectBBox", &InkscapeSession::setObjectBBox)
        .function("flipObject", &InkscapeSession::flipObject)
        .function("skewObject", &InkscapeSession::skewObject)
        .function("skewObjectAbout", &InkscapeSession::skewObjectAbout)
        .function("rotateObjectAbout", &InkscapeSession::rotateObjectAbout)
        .function("swapFillStroke", &InkscapeSession::swapFillStroke)
        .function("getShapeParams", &InkscapeSession::getShapeParams)
        .function("setRectParams", &InkscapeSession::setRectParams)
        .function("setEllipseParams", &InkscapeSession::setEllipseParams)
        .function("transformObjectMatrix", &InkscapeSession::transformObjectMatrix)
        .function("shapeBuilderRegions", &InkscapeSession::shapeBuilderRegions)
        .function("shapeBuilderCommit", &InkscapeSession::shapeBuilderCommit)
        .function("pathFracture", &InkscapeSession::pathFracture)
        .function("pathFlatten", &InkscapeSession::pathFlatten)
        .function("setPatternFill", &InkscapeSession::setPatternFill)
        .function("objectToPattern", &InkscapeSession::objectToPattern)
        .function("addSymbolInstance", &InkscapeSession::addSymbolInstance)
        .function("createTiledClones", &InkscapeSession::createTiledClones)
        .function("addConnector", &InkscapeSession::addConnector)
        .function("updateConnectors", &InkscapeSession::updateConnectors)
        .function("addFlowedText", &InkscapeSession::addFlowedText)
        .function("flowTextIntoShape", &InkscapeSession::flowTextIntoShape)
        .function("raiseObject", &InkscapeSession::raiseObject)
        .function("lowerObject", &InkscapeSession::lowerObject)
        .function("raiseToTop", &InkscapeSession::raiseToTop)
        .function("lowerToBottom", &InkscapeSession::lowerToBottom)
        .function("groupObjects", &InkscapeSession::groupObjects)
        .function("ungroupObject", &InkscapeSession::ungroupObject)
        .function("duplicateObject", &InkscapeSession::duplicateObject)
        .function("deleteObject", &InkscapeSession::deleteObject)
        .function("addRect", &InkscapeSession::addRect)
        .function("addEllipse", &InkscapeSession::addEllipse)
        .function("addStar", &InkscapeSession::addStar)
        .function("addSpiral", &InkscapeSession::addSpiral)
        .function("addPath", &InkscapeSession::addPath)
        .function("addText", &InkscapeSession::addText)
        .function("getPathNodes", &InkscapeSession::getPathNodes)
        .function("setPathD", &InkscapeSession::setPathD)
        .function("booleanOp", &InkscapeSession::booleanOp)
        .function("eraseWithPath", &InkscapeSession::eraseWithPath)
        .function("strokeToPath", &InkscapeSession::strokeToPath)
        .function("pathOffset", &InkscapeSession::pathOffset)
        .function("combinePaths", &InkscapeSession::combinePaths)
        .function("breakApartPath", &InkscapeSession::breakApartPath)
        .function("reversePath", &InkscapeSession::reversePath)
        .function("simplifyPath", &InkscapeSession::simplifyPath)
        .function("objectToPath", &InkscapeSession::objectToPath)
        .function("applyLpe", &InkscapeSession::applyLpe)
        .function("listLpes", &InkscapeSession::listLpes)
        .function("updateLpe", &InkscapeSession::updateLpe)
        .function("removeLpe", &InkscapeSession::removeLpe)
        .function("flattenLpe", &InkscapeSession::flattenLpe)
        .function("snapPoint", &InkscapeSession::snapPoint)
        .function("alignObjects", &InkscapeSession::alignObjects)
        .function("distributeObjects", &InkscapeSession::distributeObjects)
        .function("undo", &InkscapeSession::undo)
        .function("redo", &InkscapeSession::redo)
        .function("exportSvg", &InkscapeSession::exportSvg)
        .function("exportPlainSvg", &InkscapeSession::exportPlainSvg)
        .function("exportPng", &InkscapeSession::exportPng)
        .function("exportSelectionPng", &InkscapeSession::exportSelectionPng)
        .function("exportPdf", &InkscapeSession::exportPdf)
        .function("exportEps", &InkscapeSession::exportEps)
        .function("addFont", &InkscapeSession::addFont);
}
