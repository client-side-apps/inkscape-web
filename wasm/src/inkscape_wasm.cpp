// SPDX-License-Identifier: GPL-2.0-or-later
// Embind WebAssembly entry point wrapping Inkscape's real C++ core:
//   SPDocument + Inkscape::Drawing + Cairo + Pango + HarfBuzz + 2Geom + Livarot + DocumentUndo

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
#include <vector>

#include <cairo.h>
#include <cairo-pdf.h>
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
#include "object/sp-item-group.h"
#include "object/sp-item.h"
#include "object/sp-object.h"
#include "object/sp-path.h"
#include "object/sp-root.h"
#include "object/sp-shape.h"
#include "object/sp-string.h"
#include "object/sp-text.h"
#include "object/sp-tspan.h"
#include "path/path-boolop.h"
#include "path/path-simplify.h"
#include "style.h"
#include "svg/svg.h"
#include "util/units.h"
#include "xml/node.h"
#include "xml/repr.h"
#include "xml/sp-css-attr.h"

extern "C" void glib_init(void);

// In static WASM builds, libinkscape_core.a static C++ constructors may call
// g_quark_from_string() before libglib-2.0.a's default-priority constructor
// runs. Run glib_init() at priority 101 so quark_ht is always initialized first.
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

// Convert Cairo premultiplied ARGB32 (little-endian B, G, R, A) to straight RGBA8888 for HTML Canvas ImageData.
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

// Convert a single 2geom curve into 1 or more cubic Bezier segments (p0, c1, c2, p3).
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
        // Subdivide elliptical arc into smooth cubic segments (<= 90 deg each)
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
            // Hermite tangent length for circular/elliptical arc segment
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
        auto *root = _doc->getRoot();
        auto *repr = root->getRepr();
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

    // Render document viewport into RGBA8888 buffer; returns typed_memory_view(Uint8ClampedArray).
    emscripten::val renderViewport(int width, int height, double panX, double panY, double zoom, bool checkerboard)
    {
        if (width <= 0 || height <= 0) {
            _rgba_buf.clear();
            return emscripten::val(emscripten::typed_memory_view(_rgba_buf.size(), _rgba_buf.data()));
        }

        cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, width, height);
        cairo_t *cr = cairo_create(surface);

        // Desk background (Inkscape dark theme desk)
        cairo_set_source_rgb(cr, 0.145, 0.153, 0.173);
        cairo_paint(cr);

        if (_doc && _drawing) {
            _doc->ensureUpToDate();
            double docW = _doc->getWidth().value("px");
            double docH = _doc->getHeight().value("px");

            double px0 = panX;
            double py0 = panY;
            double pw = docW * zoom;
            double ph = docH * zoom;

            cairo_save(cr);
            cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.42);
            cairo_rectangle(cr, px0 + 5, py0 + 6, pw, ph);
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

            Geom::Affine affine = Geom::Scale(zoom, zoom) * Geom::Translate(panX, panY);
            _drawing->root()->setTransform(affine);
            Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, width, height);
            _drawing->update(area);

            Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
            _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);

            cairo_set_source_rgba(cr, 0.35, 0.45, 0.65, 0.55);
            cairo_set_line_width(cr, 1.0);
            cairo_rectangle(cr, px0 + 0.5, py0 + 0.5, pw, ph);
            cairo_stroke(cr);
        }

        cairo_destroy(cr);
        cairo_surface_flush(surface);

        cairo_argb32_to_rgba(
            cairo_image_surface_get_data(surface),
            cairo_image_surface_get_stride(surface),
            width, height, _rgba_buf);

        cairo_surface_destroy(surface);
        return emscripten::val(emscripten::typed_memory_view(_rgba_buf.size(), _rgba_buf.data()));
    }

    // Hit-test topmost unlocked visible item at canvas screen coordinates.
    std::string pickAt(double screenX, double screenY, double panX, double panY, double zoom)
    {
        if (!_doc || !_drawing || !_doc->getRoot()) return "";
        _doc->ensureUpToDate();
        Geom::Affine affine = Geom::Scale(zoom, zoom) * Geom::Translate(panX, panY);
        _drawing->root()->setTransform(affine);
        _drawing->update();

        Geom::Point pt(screenX, screenY);
        if (auto *hit = _pick_topmost(_doc->getRoot(), pt)) {
            if (auto const *id = hit->getId()) {
                return id;
            }
        }
        return "";
    }

    // Marquee selection in document coordinates: returns JSON array of intersecting item IDs.
    std::string pickInRect(double x, double y, double w, double h)
    {
        if (!_doc || !_doc->getRoot()) return "[]";
        _doc->ensureUpToDate();
        Geom::Rect query(Geom::Point(x, y), Geom::Point(x + w, y + h));
        std::vector<std::string> hits;
        _collect_in_rect(_doc->getRoot(), query, hits);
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
        auto *xml_doc = _doc->getReprDoc();
        auto *repr = xml_doc->createElement("svg:g");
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

    void setActiveLayer(std::string const &id)
    {
        _active_layer_id = id;
    }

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

    // Transforms
    bool translateObject(std::string const &id, double dx, double dy)
    {
        return _translate_impl(id, dx, dy, true);
    }

    bool translateObjectLive(std::string const &id, double dx, double dy)
    {
        return _translate_impl(id, dx, dy, false);
    }

    bool rotateObject(std::string const &id, double degrees)
    {
        return _rotate_impl(id, degrees, true);
    }

    bool rotateObjectLive(std::string const &id, double degrees)
    {
        return _rotate_impl(id, degrees, false);
    }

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
        // p2doc = item->transform * parent_i2doc; scale in doc space around anchor
        Geom::Affine parent_i2doc = item->transform.inverse() * p2doc;
        Geom::Affine doc_scale = Geom::Translate(-anchorDocX, -anchorDocY)
                               * Geom::Scale(sx, sy)
                               * Geom::Translate(anchorDocX, anchorDocY);
        Geom::Affine new_i2doc = p2doc * doc_scale;
        Geom::Affine new_transform = new_i2doc * parent_i2doc.inverse();
        item->doWriteTransform(new_transform);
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
        Geom::Affine new_i2doc = p2doc * doc_xf;
        item->doWriteTransform(new_i2doc * parent_i2doc.inverse());
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Set geometry"), "");
        _doc->ensureUpToDate();
        return true;
    }

    bool flipObject(std::string const &id, bool horizontal)
    {
        return scaleObject(id, horizontal ? -1.0 : 1.0, horizontal ? 1.0 : -1.0);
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

        auto *xml_doc = _doc->getReprDoc();
        auto *g_repr = xml_doc->createElement("svg:g");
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
        auto *xml_doc = _doc->getReprDoc();
        auto *dup = obj->getRepr()->duplicate(xml_doc);
        dup->removeAttribute("id");
        obj->getRepr()->parent()->addChild(dup, obj->getRepr());
        auto *new_obj = _doc->getObjectByRepr(dup);
        if (auto *item = cast<SPItem>(new_obj)) {
            item->doWriteTransform(item->transform * Geom::Translate(18, 18));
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

    // Gradients & Filters in <defs>
    bool setLinearGradient(std::string const &id, std::string const &prop,
                           std::string const &color1, std::string const &color2, double angleDeg)
    {
        auto *obj = _find_obj(id);
        if (!obj || !_doc || !_doc->getDefs()) return false;
        auto *xml_doc = _doc->getReprDoc();
        auto *defs = _doc->getDefs()->getRepr();

        double rad = angleDeg * M_PI / 180.0;
        double dx = std::cos(rad) * 0.5;
        double dy = std::sin(rad) * 0.5;

        auto *lg = xml_doc->createElement("svg:linearGradient");
        lg->setAttributeSvgDouble("x1", 0.5 - dx);
        lg->setAttributeSvgDouble("y1", 0.5 - dy);
        lg->setAttributeSvgDouble("x2", 0.5 + dx);
        lg->setAttributeSvgDouble("y2", 0.5 + dy);

        auto *s1 = xml_doc->createElement("svg:stop");
        s1->setAttribute("offset", "0%");
        s1->setAttribute("stop-color", color1);
        lg->appendChild(s1);
        Inkscape::GC::release(s1);

        auto *s2 = xml_doc->createElement("svg:stop");
        s2->setAttribute("offset", "100%");
        s2->setAttribute("stop-color", color2);
        lg->appendChild(s2);
        Inkscape::GC::release(s2);

        defs->appendChild(lg);
        auto *lg_obj = _doc->getObjectByRepr(lg);
        std::string gid = (lg_obj && lg_obj->getId()) ? lg_obj->getId() : "";
        Inkscape::GC::release(lg);
        if (gid.empty()) return false;

        return _set_style_impl(id, prop, "url(#" + gid + ")", true);
    }

    bool setRadialGradient(std::string const &id, std::string const &prop,
                           std::string const &color1, std::string const &color2)
    {
        auto *obj = _find_obj(id);
        if (!obj || !_doc || !_doc->getDefs()) return false;
        auto *xml_doc = _doc->getReprDoc();
        auto *defs = _doc->getDefs()->getRepr();

        auto *rg = xml_doc->createElement("svg:radialGradient");
        rg->setAttribute("cx", "40%");
        rg->setAttribute("cy", "38%");
        rg->setAttribute("r", "62%");

        auto *s1 = xml_doc->createElement("svg:stop");
        s1->setAttribute("offset", "0%");
        s1->setAttribute("stop-color", color1);
        rg->appendChild(s1);
        Inkscape::GC::release(s1);

        auto *s2 = xml_doc->createElement("svg:stop");
        s2->setAttribute("offset", "100%");
        s2->setAttribute("stop-color", color2);
        rg->appendChild(s2);
        Inkscape::GC::release(s2);

        defs->appendChild(rg);
        auto *rg_obj = _doc->getObjectByRepr(rg);
        std::string gid = (rg_obj && rg_obj->getId()) ? rg_obj->getId() : "";
        Inkscape::GC::release(rg);
        if (gid.empty()) return false;

        return _set_style_impl(id, prop, "url(#" + gid + ")", true);
    }

    bool setBlur(std::string const &id, double stdDev)
    {
        auto *obj = _find_obj(id);
        if (!obj || !_doc || !_doc->getDefs()) return false;
        if (stdDev <= 0.05) {
            return _set_style_impl(id, "filter", "", true);
        }
        auto *xml_doc = _doc->getReprDoc();
        auto *defs = _doc->getDefs()->getRepr();

        auto *flt = xml_doc->createElement("svg:filter");
        flt->setAttribute("x", "-30%");
        flt->setAttribute("y", "-30%");
        flt->setAttribute("width", "160%");
        flt->setAttribute("height", "160%");

        auto *gb = xml_doc->createElement("svg:feGaussianBlur");
        gb->setAttributeSvgDouble("stdDeviation", stdDev);
        flt->appendChild(gb);
        Inkscape::GC::release(gb);

        defs->appendChild(flt);
        auto *flt_obj = _doc->getObjectByRepr(flt);
        std::string fid = (flt_obj && flt_obj->getId()) ? flt_obj->getId() : "";
        Inkscape::GC::release(flt);
        if (fid.empty()) return false;

        return _set_style_impl(id, "filter", "url(#" + fid + ")", true);
    }

    // Text helpers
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
        // Remove existing children
        while (auto *ch = repr->firstChild()) {
            repr->removeChild(ch);
        }
        auto *t = _doc->getReprDoc()->createTextNode(content.c_str());
        repr->appendChild(t);
        Inkscape::GC::release(t);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit text"), "");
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
        auto *parent = _target_layer_repr();
        if (!parent || points < 3) return "";
        std::ostringstream d;
        for (int i = 0; i < points * 2; ++i) {
            double r = (i % 2 == 0) ? rOuter : rInner;
            double a = (i * M_PI / points) - M_PI / 2.0;
            double px = cx + r * std::cos(a);
            double py = cy + r * std::sin(a);
            d << (i == 0 ? "M " : " L ") << px << "," << py;
        }
        d << " Z";
        return addPath(d.str(), fill, stroke, 2.0);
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
        auto *txt = xml_doc->createTextNode(content.c_str());
        repr->appendChild(txt);
        parent->appendChild(repr);
        auto *obj = _doc->getObjectByRepr(repr);
        std::string id = (obj && obj->getId()) ? obj->getId() : "";
        Inkscape::GC::release(txt);
        Inkscape::GC::release(repr);
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Create text"), "");
        _doc->ensureUpToDate();
        return id;
    }

    // 2Geom Node Editing API
    // Returns JSON: [{"closed":bool,"nodes":[{"x":..,"y":..,"inX":..,"inY":..,"outX":..,"outY":..},...]}]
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
            // If closed, last segment closes back to first node
            struct NodePt {
                Geom::Point p, inH, outH;
            };
            std::vector<NodePt> nodes;
            if (closed) {
                size_t n = segs.size();
                // Check if final point matches initial point; if not, keep explicit closing segment
                bool wrap = Geom::are_near(segs.back().p3, segs.front().p0, 1e-3);
                if (wrap) {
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
                    if (i + 1 == segs.size()) {
                        nodes[i + 1].outH = segs[i].p3;
                    }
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

    // Write edited path (in document coords) back to item (converting shape to svg:path if needed).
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
        item->getRepr()->setAttribute("d", sp_svg_write_path(local_pv));
        if (doUndo) {
            Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Edit path"), "");
        }
        _doc->ensureUpToDate();
        return target_id;
    }

    // Real Inkscape Livarot/2Geom path boolean operations on two SVG objects!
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
        auto *xml_doc = _doc->getReprDoc();
        auto *new_repr = xml_doc->createElement("svg:path");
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
        if (!is<SPPath>(item)) {
            std::string pid = objectToPath(id);
            item = _find_item(pid);
            if (!item) return false;
        }
        Geom::PathVector local_pv = pv * item->i2doc_affine().inverse();
        item->getRepr()->setAttribute("d", sp_svg_write_path(local_pv));
        Inkscape::DocumentUndo::done(_doc.get(), Inkscape::Util::Internal::ContextString("Reverse path"), "");
        _doc->ensureUpToDate();
        return true;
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
        // PDF points = 72 dpi, SVG px = 96 dpi
        double scale = 72.0 / 96.0;
        double pw = std::max(1.0, _doc->getWidth().value("px") * scale);
        double ph = std::max(1.0, _doc->getHeight().value("px") * scale);

        cairo_surface_t *surface = cairo_pdf_surface_create_for_stream(vec_write_cb, &_pdf_buf, pw, ph);
        _drawing->root()->setTransform(Geom::Scale(scale, scale));
        Geom::IntRect area = Geom::IntRect::from_xywh(0, 0, static_cast<int>(std::ceil(pw)), static_cast<int>(std::ceil(ph)));
        _drawing->update(area);

        Inkscape::DrawingContext dc(surface, Geom::Point(0, 0));
        _drawing->render(dc, area, Inkscape::DrawingItem::RENDER_BYPASS_CACHE);
        cairo_surface_show_page(surface);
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
        Geom::Affine new_i2doc = p2doc * Geom::Translate(dx, dy);
        item->doWriteTransform(new_i2doc * parent_i2doc.inverse());
    }

    bool _translate_impl(std::string const &id, double dx, double dy, bool doUndo)
    {
        auto *item = _find_item(id);
        if (!item) return false;
        _translate_item_doc(item, dx, dy);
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
        Geom::Affine new_i2doc = p2doc * doc_rot;
        item->doWriteTransform(new_i2doc * parent_i2doc.inverse());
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
        _drawing->setRenderMode(_render_mode);
        _drawing->setColorMode(_color_mode);
        auto *root = _doc->getRoot()->invoke_show(*_drawing, _dkey, SP_ITEM_SHOW_DISPLAY);
        if (auto *root_group = cast<Inkscape::DrawingGroup>(root)) {
            root_group->setPickChildren(true);
        }
        _drawing->setRoot(root);
    }

    void _detach_drawing()
    {
        if (_doc && _doc->getRoot() && _dkey) {
            _doc->getRoot()->invoke_hide(_dkey);
        }
        _drawing.reset();
        _dkey = 0;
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
        for (auto &child : parent->children) {
            kids.push_back(&child);
        }
        for (auto it = kids.rbegin(); it != kids.rend(); ++it) {
            auto *item = cast<SPItem>(*it);
            if (!item || item->isHidden() || item->isLocked()) continue;
            if (auto *grp = cast<SPGroup>(item)) {
                if (grp->effectiveLayerMode(_dkey) == SPGroup::LAYER) {
                    if (auto *found = _pick_topmost(grp, pt)) {
                        return found;
                    }
                    continue;
                }
            }
            if (auto *ai = item->get_arenaitem(_dkey)) {
                if (ai->pick(pt, 3.0, {}, 0)) {
                    return item;
                }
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
            if (b && query.intersects(*b) && item->getId()) {
                hits.emplace_back(item->getId());
            }
        }
    }

    Inkscape::XML::Node *_target_layer_repr()
    {
        if (!_doc || !_doc->getRoot()) return nullptr;
        if (!_active_layer_id.empty()) {
            if (auto *obj = _find_obj(_active_layer_id)) {
                if (obj->getRepr()) return obj->getRepr();
            }
        }
        for (auto &child : _doc->getRoot()->children) {
            if (auto *g = cast<SPGroup>(&child)) {
                if (g->effectiveLayerMode(_dkey) == SPGroup::LAYER) {
                    return g->getRepr();
                }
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
               << ",\"visible\":" << (visible ? "true" : "false")
               << ",\"locked\":" << (locked ? "true" : "false")
               << ",\"fill\":\"" << json_escape(fill_str) << "\""
               << ",\"stroke\":\"" << json_escape(stroke_str) << "\""
               << ",\"strokeWidth\":" << stroke_w
               << ",\"opacity\":" << opacity
               << "}";

            if (is_group) {
                _collect_objects(&child, depth + 1, id, ss, first);
            }
        }
    }

    std::unique_ptr<SPDocument> _doc;
    std::unique_ptr<Inkscape::Drawing> _drawing;
    unsigned _dkey = 0;
    std::string _active_layer_id;
    Inkscape::RenderMode _render_mode = Inkscape::RenderMode::NORMAL;
    Inkscape::ColorMode _color_mode = Inkscape::ColorMode::NORMAL;
    std::vector<uint8_t> _rgba_buf;
    std::vector<uint8_t> _png_buf;
    std::vector<uint8_t> _pdf_buf;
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
        .function("renderViewport", &InkscapeSession::renderViewport)
        .function("pickAt", &InkscapeSession::pickAt)
        .function("pickInRect", &InkscapeSession::pickInRect)
        .function("listObjects", &InkscapeSession::listObjects)
        .function("getObjectBBox", &InkscapeSession::getObjectBBox)
        .function("setStyleProperty", &InkscapeSession::setStyleProperty)
        .function("setStylePropertyLive", &InkscapeSession::setStylePropertyLive)
        .function("setAttribute", &InkscapeSession::setAttribute)
        .function("commitUndo", &InkscapeSession::commitUndo)
        .function("setObjectVisible", &InkscapeSession::setObjectVisible)
        .function("setObjectLocked", &InkscapeSession::setObjectLocked)
        .function("setObjectLabel", &InkscapeSession::setObjectLabel)
        .function("addLayer", &InkscapeSession::addLayer)
        .function("setActiveLayer", &InkscapeSession::setActiveLayer)
        .function("getActiveLayer", &InkscapeSession::getActiveLayer)
        .function("translateObject", &InkscapeSession::translateObject)
        .function("translateObjectLive", &InkscapeSession::translateObjectLive)
        .function("rotateObject", &InkscapeSession::rotateObject)
        .function("rotateObjectLive", &InkscapeSession::rotateObjectLive)
        .function("scaleObject", &InkscapeSession::scaleObject)
        .function("scaleObjectAbout", &InkscapeSession::scaleObjectAbout)
        .function("setObjectBBox", &InkscapeSession::setObjectBBox)
        .function("flipObject", &InkscapeSession::flipObject)
        .function("raiseObject", &InkscapeSession::raiseObject)
        .function("lowerObject", &InkscapeSession::lowerObject)
        .function("raiseToTop", &InkscapeSession::raiseToTop)
        .function("lowerToBottom", &InkscapeSession::lowerToBottom)
        .function("groupObjects", &InkscapeSession::groupObjects)
        .function("ungroupObject", &InkscapeSession::ungroupObject)
        .function("duplicateObject", &InkscapeSession::duplicateObject)
        .function("deleteObject", &InkscapeSession::deleteObject)
        .function("setLinearGradient", &InkscapeSession::setLinearGradient)
        .function("setRadialGradient", &InkscapeSession::setRadialGradient)
        .function("setBlur", &InkscapeSession::setBlur)
        .function("getTextContent", &InkscapeSession::getTextContent)
        .function("setTextContent", &InkscapeSession::setTextContent)
        .function("addRect", &InkscapeSession::addRect)
        .function("addEllipse", &InkscapeSession::addEllipse)
        .function("addStar", &InkscapeSession::addStar)
        .function("addPath", &InkscapeSession::addPath)
        .function("addText", &InkscapeSession::addText)
        .function("getPathNodes", &InkscapeSession::getPathNodes)
        .function("setPathD", &InkscapeSession::setPathD)
        .function("booleanOp", &InkscapeSession::booleanOp)
        .function("combinePaths", &InkscapeSession::combinePaths)
        .function("breakApartPath", &InkscapeSession::breakApartPath)
        .function("reversePath", &InkscapeSession::reversePath)
        .function("simplifyPath", &InkscapeSession::simplifyPath)
        .function("objectToPath", &InkscapeSession::objectToPath)
        .function("alignObjects", &InkscapeSession::alignObjects)
        .function("distributeObjects", &InkscapeSession::distributeObjects)
        .function("undo", &InkscapeSession::undo)
        .function("redo", &InkscapeSession::redo)
        .function("exportSvg", &InkscapeSession::exportSvg)
        .function("exportPng", &InkscapeSession::exportPng)
        .function("exportPdf", &InkscapeSession::exportPdf)
        .function("addFont", &InkscapeSession::addFont);
}
