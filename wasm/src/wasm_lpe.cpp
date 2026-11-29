// SPDX-License-Identifier: GPL-2.0-or-later
#include "wasm_lpe.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

#include <2geom/affine.h>
#include <2geom/bezier-curve.h>
#include <2geom/path.h>
#include <2geom/transforms.h>

#include "document-undo.h"
#include "document.h"
#include "inkgc/gc-core.h"
#include "livarot/Path.h"
#include "livarot/Shape.h"
#include "object/sp-defs.h"
#include "object/sp-item.h"
#include "object/sp-path.h"
#include "object/sp-shape.h"
#include "path/path-boolop.h"
#include "path/path-util.h"
#include "svg/svg.h"
#include "xml/attribute-record.h"
#include "xml/node.h"
#include "xml/repr.h"

namespace InkscapeWasm {

namespace {

std::string json_esc(std::string const &s)
{
    std::string out;
    out.reserve(s.size() + 4);
    for (unsigned char c : s) {
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else out += static_cast<char>(c);
    }
    return out;
}

// Tiny flat JSON object parser for LPE parameters ({"radius":12,"chamfer":0,...}).
std::unordered_map<std::string, std::string> parse_flat_json(std::string const &json)
{
    std::unordered_map<std::string, std::string> m;
    size_t i = 0, n = json.size();
    while (i < n) {
        while (i < n && (json[i] == ' ' || json[i] == '{' || json[i] == ',' || json[i] == '\n' || json[i] == '\r' || json[i] == '\t')) ++i;
        if (i >= n || json[i] == '}') break;
        if (json[i] != '"') { ++i; continue; }
        ++i;
        std::string key;
        while (i < n && json[i] != '"') { key += json[i++]; }
        if (i < n) ++i; // skip closing "
        while (i < n && (json[i] == ' ' || json[i] == ':')) ++i;
        std::string val;
        if (i < n && json[i] == '"') {
            ++i;
            while (i < n && json[i] != '"') {
                if (json[i] == '\\' && i + 1 < n) ++i;
                val += json[i++];
            }
            if (i < n) ++i;
        } else {
            while (i < n && json[i] != ',' && json[i] != '}' && json[i] != ' ' && json[i] != '\n') {
                val += json[i++];
            }
        }
        if (!key.empty()) m[key] = val;
    }
    return m;
}

double attr_double(Inkscape::XML::Node *n, char const *k, double def)
{
    if (!n) return def;
    char const *v = n->attribute(k);
    if (!v || !*v) return def;
    return std::atof(v);
}

std::string attr_str(Inkscape::XML::Node *n, char const *k, std::string const &def)
{
    if (!n) return def;
    char const *v = n->attribute(k);
    return (v && *v) ? std::string(v) : def;
}

std::vector<std::string> split_lpe_refs(char const *attr)
{
    std::vector<std::string> ids;
    if (!attr) return ids;
    std::string s(attr);
    std::string cur;
    for (char c : s) {
        if (c == ';' || c == ',' || c == ' ') {
            if (!cur.empty()) {
                if (cur[0] == '#') cur = cur.substr(1);
                ids.push_back(cur);
                cur.clear();
            }
        } else {
            cur += c;
        }
    }
    if (!cur.empty()) {
        if (cur[0] == '#') cur = cur.substr(1);
        ids.push_back(cur);
    }
    return ids;
}

std::string join_lpe_refs(std::vector<std::string> const &ids)
{
    std::ostringstream ss;
    for (size_t i = 0; i < ids.size(); ++i) {
        if (i) ss << ";";
        ss << "#" << ids[i];
    }
    return ss.str();
}

// Effect 1: Corners / Fillet-Chamfer (rounds or chamfers corners of polygonal/curve subpaths)
Geom::PathVector eval_fillet_chamfer(Geom::PathVector const &in, double radius, bool chamfer)
{
    if (radius <= 0.05) return in;
    Geom::PathVector out;
    for (auto const &sub : in) {
        if (sub.size() < 2) { out.push_back(sub); continue; }
        // Collect vertices (for smooth/straight subpaths, sample corner vertices)
        std::vector<Geom::Point> pts;
        for (auto const &c : sub) {
            pts.push_back(c.initialPoint());
        }
        bool closed = sub.closed();
        if (!closed) {
            pts.push_back(sub.finalPoint());
        }
        size_t n = pts.size();
        if (n < 3) { out.push_back(sub); continue; }

        Geom::Path np;
        bool started = false;
        size_t count = closed ? n : (n - 2);
        if (!closed) {
            np.start(pts[0]);
            started = true;
        }
        for (size_t k = 0; k < count; ++k) {
            size_t i = closed ? k : (k + 1);
            Geom::Point prev = pts[(i + n - 1) % n];
            Geom::Point cur  = pts[i];
            Geom::Point next = pts[(i + 1) % n];

            Geom::Point v1 = prev - cur;
            Geom::Point v2 = next - cur;
            double l1 = Geom::L2(v1);
            double l2 = Geom::L2(v2);
            if (l1 < 1e-4 || l2 < 1e-4) {
                if (!started) { np.start(cur); started = true; }
                else np.appendNew<Geom::LineSegment>(cur);
                continue;
            }
            double r = std::min({radius, l1 * 0.45, l2 * 0.45});
            Geom::Point pA = cur + (v1 / l1) * r;
            Geom::Point pB = cur + (v2 / l2) * r;

            if (!started) {
                np.start(pA);
                started = true;
            } else {
                np.appendNew<Geom::LineSegment>(pA);
            }
            if (chamfer) {
                np.appendNew<Geom::LineSegment>(pB);
            } else {
                // Smooth cubic fillet using kappa ~ 0.5523
                double kfac = 0.5523;
                Geom::Point c1 = pA + (cur - pA) * kfac;
                Geom::Point c2 = pB + (cur - pB) * kfac;
                np.appendNew<Geom::CubicBezier>(c1, c2, pB);
            }
        }
        if (!closed) {
            np.appendNew<Geom::LineSegment>(pts.back());
        } else {
            np.close(true);
        }
        out.push_back(std::move(np));
    }
    return out;
}

// Effect 2: Mirror Symmetry
Geom::PathVector eval_mirror(Geom::PathVector const &in, std::string const &mode, double gap, bool fuse)
{
    auto box = in.boundsFast();
    if (!box) return in;
    Geom::Affine mirror;
    if (mode == "horizontal") {
        double axisY = box->bottom() + gap * 0.5;
        mirror = Geom::Translate(0, -axisY) * Geom::Scale(1.0, -1.0) * Geom::Translate(0, axisY);
    } else {
        double axisX = box->right() + gap * 0.5;
        mirror = Geom::Translate(-axisX, 0) * Geom::Scale(-1.0, 1.0) * Geom::Translate(axisX, 0);
    }
    Geom::PathVector reflected = in * mirror;
    if (fuse && gap <= 1.0) {
        auto fused = sp_pathvector_boolop(in, reflected, bool_op_union, fill_oddEven, fill_oddEven);
        if (!fused.empty()) return fused;
    }
    Geom::PathVector combined = in;
    for (auto const &p : reflected) combined.push_back(p);
    return combined;
}

// Effect 3: Roughen (organic sketch displacement along normals)
Geom::PathVector eval_roughen(Geom::PathVector const &in, double amplitude, int segs)
{
    if (amplitude <= 0.05) return in;
    segs = std::clamp(segs, 2, 24);
    Geom::PathVector out;
    uint32_t seed = 0x517cc1b7u;
    auto next_rand = [&seed]() -> double {
        seed = seed * 1664525u + 1013904223u;
        return (static_cast<double>(seed >> 8) / static_cast<double>(1u << 24)) * 2.0 - 1.0;
    };
    for (auto const &sub : in) {
        Geom::Path np;
        bool started = false;
        for (auto const &c : sub) {
            for (int i = 0; i < segs; ++i) {
                double t = static_cast<double>(i) / segs;
                Geom::Point pt = c.pointAt(t);
                Geom::Point tan = c.unitTangentAt(t);
                Geom::Point norm(-tan.y(), tan.x());
                Geom::Point displaced = pt + norm * (next_rand() * amplitude);
                if (!started) { np.start(displaced); started = true; }
                else np.appendNew<Geom::LineSegment>(displaced);
            }
        }
        if (sub.closed()) {
            np.close(true);
        } else if (started) {
            np.appendNew<Geom::LineSegment>(sub.finalPoint());
        }
        out.push_back(std::move(np));
    }
    return out;
}

// Effect 4: Bend / Wave
Geom::PathVector eval_bend(Geom::PathVector const &in, double amount, double freq)
{
    auto box = in.boundsFast();
    if (!box || box->width() < 1e-3 || std::abs(amount) < 0.05) return in;
    double x0 = box->left();
    double w = box->width();
    auto deform = [&](Geom::Point const &p) -> Geom::Point {
        double u = (p.x() - x0) / w;
        double dy = std::sin(u * M_PI * freq) * amount;
        return Geom::Point(p.x(), p.y() + dy);
    };
    Geom::PathVector out;
    for (auto const &sub : in) {
        Geom::Path np;
        bool started = false;
        for (auto const &c : sub) {
            int samples = 8;
            for (int i = 0; i < samples; ++i) {
                Geom::Point dp = deform(c.pointAt(static_cast<double>(i) / samples));
                if (!started) { np.start(dp); started = true; }
                else np.appendNew<Geom::LineSegment>(dp);
            }
        }
        if (sub.closed()) np.close(true);
        else if (started) np.appendNew<Geom::LineSegment>(deform(sub.finalPoint()));
        out.push_back(std::move(np));
    }
    return out;
}

// Effect 5: Copy Rotate (Radial kaleidoscope / tiled copies)
Geom::PathVector eval_copy_rotate(Geom::PathVector const &in, int copies, double radiusOffset)
{
    copies = std::clamp(copies, 2, 24);
    auto box = in.boundsFast();
    if (!box) return in;
    Geom::Point center = box->midpoint() + Geom::Point(0, radiusOffset);
    Geom::PathVector out;
    for (int i = 0; i < copies; ++i) {
        double angle = (2.0 * M_PI * i) / copies;
        Geom::Affine rot = Geom::Translate(-center) * Geom::Rotate(angle) * Geom::Translate(center);
        Geom::PathVector cp = in * rot;
        for (auto const &p : cp) out.push_back(p);
    }
    return out;
}

// Effect 6: Live Simplify
Geom::PathVector eval_simplify(Geom::PathVector const &in, double threshold)
{
    auto p = Path_for_pathvector(in);
    if (!p) return in;
    p->ConvertEvenLines(std::max(0.05, threshold));
    p->Simplify(std::max(0.05, threshold));
    return sp_svg_read_pathv(p->svg_dump_path().c_str());
}

// Effect 7: Pattern Along Path (repeats geometric motifs tangent-aligned along skeleton)
Geom::PathVector eval_pattern_along_path(Geom::PathVector const &in, int copies, double width, std::string const &motif)
{
    copies = std::clamp(copies, 3, 60);
    width = std::clamp(width, 2.0, 60.0);
    Geom::PathVector out;
    for (auto const &sub : in) {
        size_t nSeg = sub.size();
        if (nSeg == 0) continue;
        for (int i = 0; i < copies; ++i) {
            double u = (static_cast<double>(i) + 0.5) / static_cast<double>(copies);
            double segPos = u * static_cast<double>(nSeg);
            size_t si = std::min(nSeg - 1, static_cast<size_t>(std::floor(segPos)));
            double lt = std::clamp(segPos - static_cast<double>(si), 0.0, 1.0);
            auto const &c = sub[si];
            Geom::Point pt = c.pointAt(lt);
            Geom::Point tan = c.unitTangentAt(lt);
            Geom::Point norm(-tan.y(), tan.x());

            Geom::Path mp;
            if (motif == "triangle") {
                mp.start(pt + tan * (width * 0.7));
                mp.appendNew<Geom::LineSegment>(pt - tan * (width * 0.5) + norm * (width * 0.55));
                mp.appendNew<Geom::LineSegment>(pt - tan * (width * 0.5) - norm * (width * 0.55));
                mp.close(true);
            } else if (motif == "bar") {
                mp.start(pt + tan * (width * 0.25) + norm * (width * 0.65));
                mp.appendNew<Geom::LineSegment>(pt - tan * (width * 0.25) + norm * (width * 0.65));
                mp.appendNew<Geom::LineSegment>(pt - tan * (width * 0.25) - norm * (width * 0.65));
                mp.appendNew<Geom::LineSegment>(pt + tan * (width * 0.25) - norm * (width * 0.65));
                mp.close(true);
            } else { // diamond
                mp.start(pt + tan * (width * 0.65));
                mp.appendNew<Geom::LineSegment>(pt + norm * (width * 0.45));
                mp.appendNew<Geom::LineSegment>(pt - tan * (width * 0.65));
                mp.appendNew<Geom::LineSegment>(pt - norm * (width * 0.45));
                mp.close(true);
            }
            out.push_back(std::move(mp));
        }
    }
    return out.empty() ? in : out;
}

// Effect 8: Perspective / Envelope Deformation (arch + perspective taper)
Geom::PathVector eval_envelope(Geom::PathVector const &in, double topBend, double bottomBend, double taper)
{
    auto box = in.boundsFast();
    if (!box || box->width() < 1e-3 || box->height() < 1e-3) return in;
    double x0 = box->left(), y0 = box->top(), w = box->width(), h = box->height();
    double cx = x0 + w * 0.5;
    auto warp = [&](Geom::Point const &p) -> Geom::Point {
        double u = (p.x() - x0) / w;
        double v = (p.y() - y0) / h;
        double arch = std::sin(u * M_PI);
        double dy = ((1.0 - v) * topBend + v * bottomBend) * arch;
        double scaleX = 1.0 + (0.5 - v) * (taper / 100.0);
        double nx = cx + (p.x() - cx) * scaleX;
        return Geom::Point(nx, p.y() + dy);
    };
    Geom::PathVector out;
    for (auto const &sub : in) {
        Geom::Path np;
        bool started = false;
        for (auto const &c : sub) {
            constexpr int S = 8;
            for (int i = 0; i < S; ++i) {
                Geom::Point dp = warp(c.pointAt(static_cast<double>(i) / S));
                if (!started) { np.start(dp); started = true; }
                else np.appendNew<Geom::LineSegment>(dp);
            }
        }
        if (sub.closed()) np.close(true);
        else if (started) np.appendNew<Geom::LineSegment>(warp(sub.finalPoint()));
        out.push_back(std::move(np));
    }
    return out;
}

Inkscape::XML::Node *find_lpe_node(SPDocument *doc, std::string const &id)
{
    if (!doc || !doc->getDefs()) return nullptr;
    auto *defs = doc->getDefs()->getRepr();
    if (!defs) return nullptr;
    for (auto *ch = defs->firstChild(); ch; ch = ch->next()) {
        char const *cid = ch->attribute("id");
        if (cid && id == cid) return ch;
    }
    return nullptr;
}

} // namespace

Geom::PathVector livarot_offset_pathvector(Geom::PathVector const &pv, double deltaPx)
{
    if (pv.empty() || std::abs(deltaPx) < 0.05) return pv;
    auto orig = Path_for_pathvector(pv);
    if (!orig) return pv;

    auto shapeA = std::make_unique<Shape>();
    auto shapeRes = std::make_unique<Shape>();
    orig->ConvertWithBackData(0.2);
    orig->Fill(shapeA.get(), 0);
    shapeRes->ConvertToShape(shapeA.get(), fill_nonZero);

    shapeA->MakeOffset(shapeRes.get(), deltaPx, join_round, 4.0);
    shapeRes->ConvertToShape(shapeA.get(), fill_positive);

    auto res = std::make_unique<Path>();
    shapeRes->ConvertToForme(res.get());
    res->ConvertEvenLines(0.15);
    res->Simplify(0.15);

    std::string d = res->svg_dump_path();
    if (d.empty()) return pv;
    return sp_svg_read_pathv(d.c_str());
}

bool lpe_recompute(SPDocument *doc, SPItem *item)
{
    if (!doc || !item || !item->getRepr()) return false;
    auto *repr = item->getRepr();
    char const *orig_d = repr->attribute("inkscape:original-d");
    if (!orig_d || !*orig_d) {
        orig_d = repr->attribute("d");
    }
    if (!orig_d || !*orig_d) return false;

    Geom::PathVector pv = sp_svg_read_pathv(orig_d);
    auto refs = split_lpe_refs(repr->attribute("inkscape:path-effect"));
    for (auto const &lpeId : refs) {
        auto *node = find_lpe_node(doc, lpeId);
        if (!node) continue;
        std::string enabled = attr_str(node, "is_visible", "true");
        if (enabled == "false" || enabled == "0") continue;

        std::string effect = attr_str(node, "effect", "");
        if (effect == "fillet_chamfer") {
            double r = attr_double(node, "radius", 14.0);
            bool ch = attr_double(node, "chamfer", 0.0) >= 0.5;
            pv = eval_fillet_chamfer(pv, r, ch);
        } else if (effect == "mirror_symmetry") {
            std::string mode = attr_str(node, "mode", "vertical");
            double gap = attr_double(node, "gap", 0.0);
            bool fuse = attr_double(node, "fuse", 0.0) >= 0.5;
            pv = eval_mirror(pv, mode, gap, fuse);
        } else if (effect == "offset") {
            double off = attr_double(node, "offset", 8.0);
            pv = livarot_offset_pathvector(pv, off);
        } else if (effect == "roughen") {
            double amp = attr_double(node, "amplitude", 5.0);
            int segs = static_cast<int>(attr_double(node, "segments", 6.0));
            pv = eval_roughen(pv, amp, segs);
        } else if (effect == "bend") {
            double amt = attr_double(node, "amount", 24.0);
            double freq = attr_double(node, "frequency", 1.0);
            pv = eval_bend(pv, amt, freq);
        } else if (effect == "copy_rotate") {
            int copies = static_cast<int>(attr_double(node, "copies", 6.0));
            double rad = attr_double(node, "radius_offset", 0.0);
            pv = eval_copy_rotate(pv, copies, rad);
        } else if (effect == "simplify") {
            double thr = attr_double(node, "threshold", 1.5);
            pv = eval_simplify(pv, thr);
        } else if (effect == "pattern_along_path") {
            int copies = static_cast<int>(attr_double(node, "copies", 16.0));
            double width = attr_double(node, "width", 14.0);
            std::string motif = attr_str(node, "motif", "diamond");
            pv = eval_pattern_along_path(pv, copies, width, motif);
        } else if (effect == "envelope") {
            double tb = attr_double(node, "top_bend", -28.0);
            double bb = attr_double(node, "bottom_bend", 28.0);
            double tp = attr_double(node, "taper", 25.0);
            pv = eval_envelope(pv, tb, bb, tp);
        }
    }

    repr->setAttribute("d", sp_svg_write_path(pv));
    doc->ensureUpToDate();
    return true;
}

std::string lpe_apply(SPDocument *doc, SPItem *item, std::string const &effectType, std::string const &paramsJson)
{
    if (!doc || !item || !doc->getDefs()) return "";
    auto *repr = item->getRepr();
    if (!repr) return "";

    // Ensure item is a path with inkscape:original-d preserved
    if (!is<SPPath>(item)) {
        auto *shape = cast<SPShape>(item);
        if (!shape) return "";
        shape->set_shape();
        if (!shape->curve()) return "";
        Geom::PathVector pv = (*shape->curve()) * item->i2doc_affine();
        auto *parent = repr->parent();
        auto *new_repr = doc->getReprDoc()->createElement("svg:path");
        std::string d_str = sp_svg_write_path(pv);
        new_repr->setAttribute("d", d_str);
        new_repr->setAttribute("inkscape:original-d", d_str);
        if (char const *st = repr->attribute("style")) new_repr->setAttribute("style", st);
        parent->addChild(new_repr, repr);
        auto *new_item = cast<SPItem>(doc->getObjectByRepr(new_repr));
        Inkscape::GC::release(new_repr);
        item->deleteObject(false, false);
        item = new_item;
        if (!item) return "";
        repr = item->getRepr();
    } else if (!repr->attribute("inkscape:original-d")) {
        char const *cur_d = repr->attribute("d");
        if (cur_d) repr->setAttribute("inkscape:original-d", cur_d);
    }

    static int lpe_counter = 1;
    std::string lpeId = "path-effect-wasm-" + std::to_string(lpe_counter++);
    while (find_lpe_node(doc, lpeId)) {
        lpeId = "path-effect-wasm-" + std::to_string(lpe_counter++);
    }

    auto *lpe_repr = doc->getReprDoc()->createElement("inkscape:path-effect");
    lpe_repr->setAttribute("id", lpeId);
    lpe_repr->setAttribute("effect", effectType);
    lpe_repr->setAttribute("is_visible", "true");

    // Set sensible defaults per effect
    if (effectType == "fillet_chamfer") {
        lpe_repr->setAttribute("radius", "16");
        lpe_repr->setAttribute("chamfer", "0");
    } else if (effectType == "mirror_symmetry") {
        lpe_repr->setAttribute("mode", "vertical");
        lpe_repr->setAttribute("gap", "0");
        lpe_repr->setAttribute("fuse", "0");
    } else if (effectType == "offset") {
        lpe_repr->setAttribute("offset", "10");
    } else if (effectType == "roughen") {
        lpe_repr->setAttribute("amplitude", "5");
        lpe_repr->setAttribute("segments", "6");
    } else if (effectType == "bend") {
        lpe_repr->setAttribute("amount", "24");
        lpe_repr->setAttribute("frequency", "1");
    } else if (effectType == "copy_rotate") {
        lpe_repr->setAttribute("copies", "6");
        lpe_repr->setAttribute("radius_offset", "0");
    } else if (effectType == "simplify") {
        lpe_repr->setAttribute("threshold", "1.5");
    } else if (effectType == "pattern_along_path") {
        lpe_repr->setAttribute("copies", "16");
        lpe_repr->setAttribute("width", "14");
        lpe_repr->setAttribute("motif", "diamond");
    } else if (effectType == "envelope") {
        lpe_repr->setAttribute("top_bend", "-28");
        lpe_repr->setAttribute("bottom_bend", "28");
        lpe_repr->setAttribute("taper", "25");
    }

    // Apply caller overrides
    for (auto const &[k, v] : parse_flat_json(paramsJson)) {
        lpe_repr->setAttribute(k, v);
    }

    doc->getDefs()->getRepr()->appendChild(lpe_repr);
    Inkscape::GC::release(lpe_repr);

    auto refs = split_lpe_refs(repr->attribute("inkscape:path-effect"));
    refs.push_back(lpeId);
    repr->setAttribute("inkscape:path-effect", join_lpe_refs(refs));

    lpe_recompute(doc, item);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Add path effect"), "");
    doc->ensureUpToDate();

    std::string itemId = item->getId() ? item->getId() : "";
    return "{\"itemId\":\"" + json_esc(itemId) + "\",\"lpeId\":\"" + json_esc(lpeId) + "\"}";
}

std::string lpe_list(SPDocument *doc, SPItem *item)
{
    if (!doc || !item || !item->getRepr()) return "[]";
    auto refs = split_lpe_refs(item->getRepr()->attribute("inkscape:path-effect"));
    std::ostringstream ss;
    ss << "[";
    bool first = true;
    for (auto const &id : refs) {
        auto *node = find_lpe_node(doc, id);
        if (!node) continue;
        if (!first) ss << ",";
        first = false;
        ss << "{\"id\":\"" << json_esc(id) << "\"";
        for (auto const &attr : node->attributeList()) {
            char const *k = g_quark_to_string(attr.key);
            char const *v = attr.value.pointer();
            if (!k || std::string(k) == "id") continue;
            ss << ",\"" << json_esc(k) << "\":\"" << json_esc(v ? v : "") << "\"";
        }
        ss << "}";
    }
    ss << "]";
    return ss.str();
}

bool lpe_update(SPDocument *doc, SPItem *item, std::string const &lpeId, std::string const &paramsJson)
{
    auto *node = find_lpe_node(doc, lpeId);
    if (!node || !item) return false;
    for (auto const &[k, v] : parse_flat_json(paramsJson)) {
        node->setAttribute(k, v);
    }
    lpe_recompute(doc, item);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Update path effect"), "");
    doc->ensureUpToDate();
    return true;
}

bool lpe_remove(SPDocument *doc, SPItem *item, std::string const &lpeId)
{
    if (!doc || !item || !item->getRepr()) return false;
    auto *repr = item->getRepr();
    auto refs = split_lpe_refs(repr->attribute("inkscape:path-effect"));
    refs.erase(std::remove(refs.begin(), refs.end(), lpeId), refs.end());
    if (refs.empty()) {
        repr->removeAttribute("inkscape:path-effect");
        if (char const *orig_d = repr->attribute("inkscape:original-d")) {
            repr->setAttribute("d", orig_d);
            repr->removeAttribute("inkscape:original-d");
        }
    } else {
        repr->setAttribute("inkscape:path-effect", join_lpe_refs(refs));
        lpe_recompute(doc, item);
    }
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Remove path effect"), "");
    doc->ensureUpToDate();
    return true;
}

bool lpe_flatten(SPDocument *doc, SPItem *item)
{
    if (!doc || !item || !item->getRepr()) return false;
    auto *repr = item->getRepr();
    repr->removeAttribute("inkscape:path-effect");
    repr->removeAttribute("inkscape:original-d");
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Flatten path effects"), "");
    doc->ensureUpToDate();
    return true;
}

} // namespace InkscapeWasm
