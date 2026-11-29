// SPDX-License-Identifier: GPL-2.0-or-later
#include "wasm_pro.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#include <unordered_set>
#include <vector>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

#include <lcms2.h>
#include <2geom/affine.h>
#include <2geom/pathvector.h>
#include <2geom/rect.h>
#include <2geom/transforms.h>

#include "document-undo.h"
#include "document.h"
#include "inkgc/gc-core.h"
#include "object/sp-defs.h"
#include "object/sp-item.h"
#include "object/sp-path.h"
#include "object/sp-root.h"
#include "object/sp-shape.h"
#include "object/sp-text.h"
#include "path/path-boolop.h"
#include "style.h"
#include "svg/svg.h"
#include "xml/attribute-record.h"
#include "xml/node.h"
#include "xml/repr.h"
#include "xml/sp-css-attr.h"

namespace InkscapeWasm {

namespace {

std::string json_esc(std::string const &s)
{
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else out += static_cast<char>(c);
    }
    return out;
}

Geom::PathVector item_to_pv(SPItem *item)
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

double pv_bbox_area(Geom::PathVector const &pv)
{
    auto b = pv.boundsFast();
    return b ? (b->width() * b->height()) : 0.0;
}

struct SBRegion {
    Geom::PathVector pv;
    std::string style;
    std::string fillHex;
};

std::string extract_fill_hex(SPItem *item)
{
    if (!item || !item->style) return "#38bdf8";
    std::string f = item->style->fill.write();
    auto pos = f.find('#');
    if (pos != std::string::npos && pos + 7 <= f.size()) {
        return f.substr(pos, 7);
    }
    return "#38bdf8";
}

// Compute elementary disjoint planar regions for 2..8 overlapping shapes
std::vector<SBRegion> build_planar_regions(SPDocument *doc, std::vector<std::string> const &ids)
{
    std::vector<SBRegion> regions;
    if (!doc) return regions;
    doc->ensureUpToDate();

    for (auto const &id : ids) {
        auto *item = cast<SPItem>(doc->getObjectById(id));
        if (!item) continue;
        Geom::PathVector pv = item_to_pv(item);
        if (pv.empty() || pv_bbox_area(pv) < 2.0) continue;

        char const *st = item->getRepr() ? item->getRepr()->attribute("style") : nullptr;
        std::string style = st ? st : "fill:#38bdf8;stroke:#0f172a;stroke-width:2";
        std::string fhex = extract_fill_hex(item);

        std::vector<SBRegion> nextRegions;
        Geom::PathVector remainder = pv;

        for (auto const &ex : regions) {
            auto eb = ex.pv.boundsFast();
            auto nb = pv.boundsFast();
            if (!eb || !nb || !eb->intersects(*nb)) {
                nextRegions.push_back(ex);
                continue;
            }
            Geom::PathVector inter = sp_pathvector_boolop(ex.pv, pv, bool_op_inters, fill_oddEven, fill_oddEven);
            if (inter.empty() || pv_bbox_area(inter) < 2.0) {
                nextRegions.push_back(ex);
                continue;
            }
            Geom::PathVector exOnly = sp_pathvector_boolop(pv, ex.pv, bool_op_diff, fill_oddEven, fill_oddEven);
            if (!exOnly.empty() && pv_bbox_area(exOnly) >= 2.0) {
                nextRegions.push_back({std::move(exOnly), ex.style, ex.fillHex});
            }
            // Overlap inherits top shape's style
            nextRegions.push_back({std::move(inter), style, fhex});
            if (!remainder.empty()) {
                remainder = sp_pathvector_boolop(ex.pv, remainder, bool_op_diff, fill_oddEven, fill_oddEven);
            }
        }
        if (!remainder.empty() && pv_bbox_area(remainder) >= 2.0) {
            nextRegions.push_back({std::move(remainder), style, fhex});
        }
        regions = std::move(nextRegions);
        if (regions.size() > 64) break;
    }

    // Break multi-subpath disconnected islands into separate selectable regions if needed
    return regions;
}

// Parse [[0,1],[2]] into vector<vector<int>>
std::vector<std::vector<int>> parse_int_groups(std::string const &s)
{
    std::vector<std::vector<int>> out;
    bool inSub = false;
    std::vector<int> cur;
    std::string num;
    for (char c : s) {
        if (c == '[' && !inSub) {
            inSub = true;
            cur.clear();
        } else if (c == ']' && inSub) {
            if (!num.empty()) { cur.push_back(std::atoi(num.c_str())); num.clear(); }
            if (!cur.empty()) out.push_back(cur);
            cur.clear();
            inSub = false;
        } else if (inSub) {
            if ((c >= '0' && c <= '9') || c == '-') num += c;
            else if (!num.empty()) { cur.push_back(std::atoi(num.c_str())); num.clear(); }
        }
    }
    return out;
}

std::unordered_set<int> parse_int_list(std::string const &s)
{
    std::unordered_set<int> out;
    std::string num;
    for (char c : s) {
        if ((c >= '0' && c <= '9') || c == '-') num += c;
        else if (!num.empty()) { out.insert(std::atoi(num.c_str())); num.clear(); }
    }
    if (!num.empty()) out.insert(std::atoi(num.c_str()));
    return out;
}

// Lazy lcms2 sRGB -> Lab -> muted CMYK gamut soft-proof LUT/transform
struct CmykProofer {
    cmsHPROFILE srgb = nullptr;
    cmsHPROFILE lab = nullptr;
    cmsHTRANSFORM toLab = nullptr;
    cmsHTRANSFORM toRgb = nullptr;

    CmykProofer()
    {
        srgb = cmsCreate_sRGBProfile();
        lab = cmsCreateLab4Profile(nullptr);
        if (srgb && lab) {
            toLab = cmsCreateTransform(srgb, TYPE_RGB_8, lab, TYPE_Lab_DBL, INTENT_PERCEPTUAL, 0);
            toRgb = cmsCreateTransform(lab, TYPE_Lab_DBL, srgb, TYPE_RGB_8, INTENT_PERCEPTUAL, 0);
        }
    }

    void proofRow(uint8_t *rgba, int pixels) const
    {
        if (!toLab || !toRgb) return;
        for (int i = 0; i < pixels; ++i) {
            uint8_t *p = rgba + i * 4;
            uint8_t rgb[3] = {p[0], p[1], p[2]};
            double labVal[3] = {0, 0, 0};
            cmsDoTransform(toLab, rgb, labVal, 1);
            // Simulate coated FOGRA39 CMYK print gamut compression in CIELAB (desaturates neon blues/greens/magentas + subtle paper dot gain)
            double chroma = std::hypot(labVal[1], labVal[2]);
            double maxPrintChroma = (labVal[0] > 70.0) ? 58.0 : 68.0;
            if (chroma > maxPrintChroma && chroma > 1e-3) {
                double factor = (maxPrintChroma + (chroma - maxPrintChroma) * 0.25) / chroma;
                labVal[1] *= factor;
                labVal[2] *= factor;
            }
            // Subtle warm paper white point & black point lift (coated offset paper)
            labVal[0] = 6.0 + labVal[0] * 0.91;
            labVal[2] += 1.5;
            uint8_t outRgb[3] = {0, 0, 0};
            cmsDoTransform(toRgb, labVal, outRgb, 1);
            p[0] = outRgb[0];
            p[1] = outRgb[1];
            p[2] = outRgb[2];
        }
    }
};

CmykProofer const &get_cmyk_proofer()
{
    static CmykProofer instance;
    return instance;
}

void strip_inkscape_attrs_recursive(Inkscape::XML::Node *node)
{
    if (!node) return;
    // Remove inkscape:* and sodipodi:* attributes
    std::vector<std::string> toRemove;
    for (auto const &attr : node->attributeList()) {
        char const *k = g_quark_to_string(attr.key);
        if (!k) continue;
        std::string ks(k);
        if (ks.rfind("inkscape:", 0) == 0 || ks.rfind("sodipodi:", 0) == 0 ||
            ks == "xmlns:inkscape" || ks == "xmlns:sodipodi") {
            toRemove.push_back(ks);
        }
    }
    for (auto const &k : toRemove) {
        node->removeAttribute(k);
    }

    // Collect children to remove or recurse
    std::vector<Inkscape::XML::Node *> killNodes;
    for (auto *ch = node->firstChild(); ch; ch = ch->next()) {
        char const *nm = ch->name();
        if (nm) {
            std::string ns(nm);
            if (ns.rfind("sodipodi:", 0) == 0 || ns.rfind("inkscape:", 0) == 0) {
                killNodes.push_back(ch);
                continue;
            }
        }
        strip_inkscape_attrs_recursive(ch);
    }
    for (auto *k : killNodes) {
        node->removeChild(k);
    }
}

void compute_connector_path(SPDocument *doc, Inkscape::XML::Node *repr)
{
    if (!doc || !repr) return;
    char const *sAttr = repr->attribute("inkscape:connection-start");
    char const *eAttr = repr->attribute("inkscape:connection-end");
    if (!sAttr || !eAttr) return;
    std::string sid = (sAttr[0] == '#') ? (sAttr + 1) : sAttr;
    std::string eid = (eAttr[0] == '#') ? (eAttr + 1) : eAttr;

    auto *a = cast<SPItem>(doc->getObjectById(sid));
    auto *b = cast<SPItem>(doc->getObjectById(eid));
    if (!a || !b) return;

    auto ba = a->documentVisualBounds();
    if (!ba) ba = a->documentGeometricBounds();
    auto bb = b->documentVisualBounds();
    if (!bb) bb = b->documentGeometricBounds();
    if (!ba || !bb) return;

    Geom::Point ca = ba->midpoint();
    Geom::Point cb = bb->midpoint();
    char const *type = repr->attribute("inkscape:connector-type");
    bool ortho = (type && std::string(type) == "orthogonal");

    // Trim endpoints to bounding box borders so arrowheads sit neatly on the edge
    auto borderPt = [](Geom::Rect const &box, Geom::Point const &from, Geom::Point const &to) -> Geom::Point {
        double dx = to.x() - from.x();
        double dy = to.y() - from.y();
        if (std::abs(dx) < 1e-4 && std::abs(dy) < 1e-4) return from;
        double tx = (std::abs(dx) > 1e-4) ? ((box.width() * 0.5 + 3.0) / std::abs(dx)) : 1e9;
        double ty = (std::abs(dy) > 1e-4) ? ((box.height() * 0.5 + 3.0) / std::abs(dy)) : 1e9;
        double t = std::min(1.0, std::min(tx, ty));
        return Geom::Point(from.x() + dx * t, from.y() + dy * t);
    };

    std::ostringstream d;
    d.setf(std::ios::fixed);
    d.precision(1);
    if (ortho) {
        double midX = (ca.x() + cb.x()) * 0.5;
        Geom::Point p0(ca.x() + (cb.x() >= ca.x() ? ba->width() * 0.5 + 3.0 : -(ba->width() * 0.5 + 3.0)), ca.y());
        Geom::Point p1(cb.x() + (cb.x() >= ca.x() ? -(bb->width() * 0.5 + 3.0) : bb->width() * 0.5 + 3.0), cb.y());
        d << "M " << p0.x() << "," << p0.y()
          << " L " << midX << "," << p0.y()
          << " L " << midX << "," << p1.y()
          << " L " << p1.x() << "," << p1.y();
    } else {
        Geom::Point p0 = borderPt(*ba, ca, cb);
        Geom::Point p1 = borderPt(*bb, cb, ca);
        d << "M " << p0.x() << "," << p0.y() << " L " << p1.x() << "," << p1.y();
    }
    repr->setAttribute("d", d.str());
}

void scan_and_update_connectors(SPDocument *doc, Inkscape::XML::Node *node, int &count)
{
    if (!node) return;
    if (node->attribute("inkscape:connection-start") && node->attribute("inkscape:connection-end")) {
        compute_connector_path(doc, node);
        count++;
    }
    for (auto *ch = node->firstChild(); ch; ch = ch->next()) {
        scan_and_update_connectors(doc, ch, count);
    }
}

} // namespace

void argb32_to_rgba_region(uint8_t const *src, int stride,
                           int rx, int ry, int rw, int rh,
                           std::vector<uint8_t> &dst, bool cmykProof)
{
    dst.resize(static_cast<size_t>(rw) * static_cast<size_t>(rh) * 4);
    for (int y = 0; y < rh; ++y) {
        uint8_t const *srow = src + (ry + y) * stride + rx * 4;
        uint8_t *drow = dst.data() + static_cast<size_t>(y) * static_cast<size_t>(rw) * 4;
        int x = 0;

#ifdef __wasm_simd128__
        // Fast SIMD path: process 4 pixels (16 bytes) at a time when all 4 pixels are opaque (alpha == 255)
        const v128_t alphaMask = wasm_u32x4_splat(0xFF000000u);
        for (; x + 4 <= rw; x += 4) {
            v128_t v = wasm_v128_load(srow + x * 4);
            v128_t a = wasm_v128_and(v, alphaMask);
            if (wasm_i32x4_all_true(wasm_i32x4_eq(a, alphaMask))) {
                // BGRA -> RGBA byte shuffle
                v128_t rgba = wasm_i8x16_shuffle(v, v,
                    2, 1, 0, 3,  6, 5, 4, 7,  10, 9, 8, 11,  14, 13, 12, 15);
                wasm_v128_store(drow + x * 4, rgba);
                continue;
            }
            for (int k = 0; k < 4; ++k) {
                int idx = (x + k) * 4;
                uint8_t b = srow[idx + 0], g = srow[idx + 1], r = srow[idx + 2], al = srow[idx + 3];
                if (al == 255) {
                    drow[idx + 0] = r; drow[idx + 1] = g; drow[idx + 2] = b; drow[idx + 3] = 255;
                } else if (al == 0) {
                    drow[idx + 0] = drow[idx + 1] = drow[idx + 2] = drow[idx + 3] = 0;
                } else {
                    drow[idx + 0] = static_cast<uint8_t>(std::min<int>(255, (r * 255 + al / 2) / al));
                    drow[idx + 1] = static_cast<uint8_t>(std::min<int>(255, (g * 255 + al / 2) / al));
                    drow[idx + 2] = static_cast<uint8_t>(std::min<int>(255, (b * 255 + al / 2) / al));
                    drow[idx + 3] = al;
                }
            }
        }
#endif
        for (; x < rw; ++x) {
            int idx = x * 4;
            uint8_t b = srow[idx + 0], g = srow[idx + 1], r = srow[idx + 2], al = srow[idx + 3];
            if (al == 255) {
                drow[idx + 0] = r; drow[idx + 1] = g; drow[idx + 2] = b; drow[idx + 3] = 255;
            } else if (al == 0) {
                drow[idx + 0] = drow[idx + 1] = drow[idx + 2] = drow[idx + 3] = 0;
            } else {
                drow[idx + 0] = static_cast<uint8_t>(std::min<int>(255, (r * 255 + al / 2) / al));
                drow[idx + 1] = static_cast<uint8_t>(std::min<int>(255, (g * 255 + al / 2) / al));
                drow[idx + 2] = static_cast<uint8_t>(std::min<int>(255, (b * 255 + al / 2) / al));
                drow[idx + 3] = al;
            }
        }

        if (cmykProof) {
            get_cmyk_proofer().proofRow(drow, rw);
        }
    }
}

std::string shape_builder_regions(SPDocument *doc, std::vector<std::string> const &ids)
{
    auto regions = build_planar_regions(doc, ids);
    std::ostringstream ss;
    ss << "[";
    for (size_t i = 0; i < regions.size(); ++i) {
        if (i) ss << ",";
        auto b = regions[i].pv.boundsFast();
        Geom::Point c = b ? b->midpoint() : Geom::Point(0, 0);
        ss << "{\"idx\":" << i
           << ",\"d\":\"" << json_esc(sp_svg_write_path(regions[i].pv)) << "\""
           << ",\"cx\":" << c.x()
           << ",\"cy\":" << c.y()
           << ",\"fill\":\"" << json_esc(regions[i].fillHex) << "\"}";
    }
    ss << "]";
    return ss.str();
}

std::string shape_builder_commit(SPDocument *doc, std::vector<std::string> const &ids,
                                 std::string const &groupsJson, std::string const &deletedJson)
{
    if (!doc || ids.empty()) return "[]";
    auto regions = build_planar_regions(doc, ids);
    if (regions.empty()) return "[]";

    auto groups = parse_int_groups(groupsJson);
    auto deleted = parse_int_list(deletedJson);
    std::unordered_set<int> consumed;

    // Find insertion parent from first valid item
    Inkscape::XML::Node *parent = nullptr;
    Inkscape::XML::Node *ref = nullptr;
    std::vector<SPItem *> origItems;
    for (auto const &id : ids) {
        if (auto *it = cast<SPItem>(doc->getObjectById(id))) {
            origItems.push_back(it);
            if (!parent && it->getRepr() && it->getRepr()->parent()) {
                parent = it->getRepr()->parent();
                ref = it->getRepr();
            }
        }
    }
    if (!parent) return "[]";

    std::vector<std::string> createdIds;
    auto emitPath = [&](Geom::PathVector const &pv, std::string const &style) {
        if (pv.empty()) return;
        auto *r = doc->getReprDoc()->createElement("svg:path");
        r->setAttribute("d", sp_svg_write_path(pv));
        r->setAttribute("style", style);
        parent->addChild(r, ref);
        ref = r;
        if (auto *obj = doc->getObjectByRepr(r)) {
            if (obj->getId()) createdIds.emplace_back(obj->getId());
        }
        Inkscape::GC::release(r);
    };

    // 1. Emit merged groups
    for (auto const &grp : groups) {
        Geom::PathVector merged;
        std::string style;
        for (int idx : grp) {
            if (idx < 0 || idx >= static_cast<int>(regions.size()) || deleted.count(idx) || consumed.count(idx)) continue;
            consumed.insert(idx);
            if (merged.empty()) {
                merged = regions[idx].pv;
                style = regions[idx].style;
            } else {
                merged = sp_pathvector_boolop(merged, regions[idx].pv, bool_op_union, fill_oddEven, fill_oddEven);
            }
        }
        emitPath(merged, style.empty() ? "fill:#38bdf8;stroke:#0f172a;stroke-width:2" : style);
    }

    // 2. Emit remaining untouched non-deleted regions
    for (int i = 0; i < static_cast<int>(regions.size()); ++i) {
        if (deleted.count(i) || consumed.count(i)) continue;
        emitPath(regions[i].pv, regions[i].style);
    }

    for (auto *it : origItems) it->deleteObject(false, false);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Shape Builder"), "");
    doc->ensureUpToDate();

    std::ostringstream ss;
    ss << "[";
    for (size_t i = 0; i < createdIds.size(); ++i) {
        if (i) ss << ",";
        ss << "\"" << json_esc(createdIds[i]) << "\"";
    }
    ss << "]";
    return ss.str();
}

std::string path_fracture(SPDocument *doc, std::vector<std::string> const &ids)
{
    return shape_builder_commit(doc, ids, "[]", "[]");
}

std::string path_flatten(SPDocument *doc, std::vector<std::string> const &ids)
{
    if (!doc || ids.size() < 2) return "[]";
    doc->ensureUpToDate();
    std::vector<SPItem *> items;
    for (auto const &id : ids) {
        if (auto *it = cast<SPItem>(doc->getObjectById(id))) items.push_back(it);
    }
    if (items.size() < 2) return "[]";

    // Subtract every higher item from each lower item (z-order flatten)
    Geom::PathVector occluder;
    std::vector<std::string> kept;
    for (int i = static_cast<int>(items.size()) - 1; i >= 0; --i) {
        auto *it = items[i];
        Geom::PathVector pv = item_to_pv(it);
        if (pv.empty()) continue;
        if (occluder.empty()) {
            occluder = pv;
            if (it->getId()) kept.emplace_back(it->getId());
            continue;
        }
        Geom::PathVector clipped = sp_pathvector_boolop(occluder, pv, bool_op_diff, fill_oddEven, fill_oddEven);
        occluder = sp_pathvector_boolop(occluder, pv, bool_op_union, fill_oddEven, fill_oddEven);
        if (clipped.empty() || pv_bbox_area(clipped) < 2.0) {
            it->deleteObject(false, false);
        } else {
            auto *parent = it->getRepr()->parent();
            auto *r = doc->getReprDoc()->createElement("svg:path");
            r->setAttribute("d", sp_svg_write_path(clipped));
            if (char const *st = it->getRepr()->attribute("style")) r->setAttribute("style", st);
            parent->addChild(r, it->getRepr());
            if (auto *obj = doc->getObjectByRepr(r)) {
                if (obj->getId()) kept.emplace_back(obj->getId());
            }
            Inkscape::GC::release(r);
            it->deleteObject(false, false);
        }
    }
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Flatten paths"), "");
    doc->ensureUpToDate();

    std::ostringstream ss;
    ss << "[";
    for (size_t i = 0; i < kept.size(); ++i) {
        if (i) ss << ",";
        ss << "\"" << json_esc(kept[i]) << "\"";
    }
    ss << "]";
    return ss.str();
}

bool set_pattern_fill(SPDocument *doc, SPItem *item, std::string const &prop,
                      std::string const &patternType, std::string const &fgColor,
                      std::string const &bgColor, double scale)
{
    if (!doc || !item || !doc->getDefs()) return false;
    scale = std::clamp(scale, 4.0, 120.0);
    auto *xml_doc = doc->getReprDoc();
    auto *pat = xml_doc->createElement("svg:pattern");
    pat->setAttribute("patternUnits", "userSpaceOnUse");
    pat->setAttributeSvgDouble("width", scale);
    pat->setAttributeSvgDouble("height", scale);

    if (!bgColor.empty() && bgColor != "none") {
        auto *bg = xml_doc->createElement("svg:rect");
        bg->setAttributeSvgDouble("x", 0);
        bg->setAttributeSvgDouble("y", 0);
        bg->setAttributeSvgDouble("width", scale);
        bg->setAttributeSvgDouble("height", scale);
        bg->setAttribute("style", "fill:" + bgColor + ";stroke:none");
        pat->appendChild(bg);
        Inkscape::GC::release(bg);
    }

    if (patternType == "stripes") {
        auto *r = xml_doc->createElement("svg:rect");
        r->setAttributeSvgDouble("width", scale * 0.45);
        r->setAttributeSvgDouble("height", scale);
        r->setAttribute("style", "fill:" + fgColor + ";stroke:none");
        pat->appendChild(r);
        Inkscape::GC::release(r);
    } else if (patternType == "dots") {
        auto *c = xml_doc->createElement("svg:circle");
        c->setAttributeSvgDouble("cx", scale * 0.5);
        c->setAttributeSvgDouble("cy", scale * 0.5);
        c->setAttributeSvgDouble("r", scale * 0.24);
        c->setAttribute("style", "fill:" + fgColor + ";stroke:none");
        pat->appendChild(c);
        Inkscape::GC::release(c);
    } else if (patternType == "checker") {
        double h = scale * 0.5;
        for (int k = 0; k < 2; ++k) {
            auto *r = xml_doc->createElement("svg:rect");
            r->setAttributeSvgDouble("x", k * h);
            r->setAttributeSvgDouble("y", k * h);
            r->setAttributeSvgDouble("width", h);
            r->setAttributeSvgDouble("height", h);
            r->setAttribute("style", "fill:" + fgColor + ";stroke:none");
            pat->appendChild(r);
            Inkscape::GC::release(r);
        }
    } else if (patternType == "grid") {
        auto *p = xml_doc->createElement("svg:path");
        std::ostringstream d;
        d << "M " << scale << ",0 L 0,0 L 0," << scale;
        p->setAttribute("d", d.str());
        p->setAttribute("style", "fill:none;stroke:" + fgColor + ";stroke-width:" + std::to_string(std::max(1.0, scale * 0.08)));
        pat->appendChild(p);
        Inkscape::GC::release(p);
    } else if (patternType == "crosshatch") {
        auto *p = xml_doc->createElement("svg:path");
        std::ostringstream d;
        d << "M 0,0 L " << scale << "," << scale << " M " << scale << ",0 L 0," << scale;
        p->setAttribute("d", d.str());
        p->setAttribute("style", "fill:none;stroke:" + fgColor + ";stroke-width:" + std::to_string(std::max(1.0, scale * 0.1)));
        pat->appendChild(p);
        Inkscape::GC::release(p);
    } else { // diagonal
        auto *p = xml_doc->createElement("svg:path");
        std::ostringstream d;
        d << "M -2," << (scale * 0.5) << " L " << (scale * 0.5) << ",-2 M 0," << scale << " L " << scale << ",0 M " << (scale * 0.5) << "," << (scale + 2) << " L " << (scale + 2) << "," << (scale * 0.5);
        p->setAttribute("d", d.str());
        p->setAttribute("style", "fill:none;stroke:" + fgColor + ";stroke-width:" + std::to_string(std::max(1.5, scale * 0.18)));
        pat->appendChild(p);
        Inkscape::GC::release(p);
    }

    doc->getDefs()->getRepr()->appendChild(pat);
    auto *patObj = doc->getObjectByRepr(pat);
    std::string pid = (patObj && patObj->getId()) ? patObj->getId() : "";
    Inkscape::GC::release(pat);
    if (pid.empty()) return false;

    SPCSSAttr *css = sp_repr_css_attr(item->getRepr(), "style");
    sp_repr_css_set_property(css, prop.c_str(), ("url(#" + pid + ")").c_str());
    sp_repr_css_set(item->getRepr(), css, "style");
    sp_repr_css_attr_unref(css);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Apply pattern"), "");
    doc->ensureUpToDate();
    return true;
}

std::string object_to_pattern(SPDocument *doc, SPItem *item)
{
    if (!doc || !item || !item->getRepr() || !doc->getDefs()) return "";
    doc->ensureUpToDate();
    auto box = item->documentVisualBounds();
    if (!box) box = item->documentGeometricBounds();
    if (!box || box->width() < 1 || box->height() < 1) return "";

    auto *xml_doc = doc->getReprDoc();
    auto *pat = xml_doc->createElement("svg:pattern");
    pat->setAttribute("patternUnits", "userSpaceOnUse");
    pat->setAttributeSvgDouble("width", box->width() + 4.0);
    pat->setAttributeSvgDouble("height", box->height() + 4.0);

    auto *g = xml_doc->createElement("svg:g");
    std::ostringstream tr;
    tr << "translate(" << (-box->left() + 2.0) << "," << (-box->top() + 2.0) << ")";
    g->setAttribute("transform", tr.str());

    auto *dup = item->getRepr()->duplicate(xml_doc);
    dup->removeAttribute("id");
    g->appendChild(dup);
    pat->appendChild(g);
    doc->getDefs()->getRepr()->appendChild(pat);

    auto *patObj = doc->getObjectByRepr(pat);
    std::string pid = (patObj && patObj->getId()) ? patObj->getId() : "";
    Inkscape::GC::release(dup);
    Inkscape::GC::release(g);
    Inkscape::GC::release(pat);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Object to pattern"), "");
    doc->ensureUpToDate();
    return pid;
}

std::string add_symbol_instance(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                                std::string const &symId, std::string const &innerSvg,
                                std::string const &viewBox, double x, double y, double w, double h)
{
    if (!doc || !parentRepr || !doc->getDefs() || symId.empty()) return "";
    auto *defs = doc->getDefs()->getRepr();
    bool exists = false;
    for (auto *ch = defs->firstChild(); ch; ch = ch->next()) {
        char const *cid = ch->attribute("id");
        if (cid && symId == cid) { exists = true; break; }
    }
    if (!exists) {
        std::string wrapped = "<svg xmlns=\"http://www.w3.org/2000/svg\"><symbol id=\"" + symId + "\" viewBox=\"" + viewBox + "\">" + innerSvg + "</symbol></svg>";
        auto *tmp = sp_repr_read_mem(wrapped.data(), static_cast<int>(wrapped.size()), nullptr);
        if (tmp && tmp->root() && tmp->root()->firstChild()) {
            auto *symDup = tmp->root()->firstChild()->duplicate(doc->getReprDoc());
            defs->appendChild(symDup);
            Inkscape::GC::release(symDup);
        }
        if (tmp) Inkscape::GC::release(tmp);
    }

    auto *use = doc->getReprDoc()->createElement("svg:use");
    use->setAttribute("href", "#" + symId);
    use->setAttribute("xlink:href", "#" + symId);
    use->setAttributeSvgDouble("x", x);
    use->setAttributeSvgDouble("y", y);
    use->setAttributeSvgDouble("width", w);
    use->setAttributeSvgDouble("height", h);
    parentRepr->appendChild(use);
    auto *obj = doc->getObjectByRepr(use);
    std::string id = (obj && obj->getId()) ? obj->getId() : "";
    Inkscape::GC::release(use);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Insert symbol"), "");
    doc->ensureUpToDate();
    return id;
}

std::string create_tiled_clones(SPDocument *doc, SPItem *item,
                                int rows, int cols, double shiftX, double shiftY,
                                double scaleStepPct, double rotStepDeg, double opacityStepPct,
                                std::string const &mode)
{
    if (!doc || !item || !item->getId() || !item->getRepr() || !item->getRepr()->parent()) return "";
    doc->ensureUpToDate();
    auto box = item->documentVisualBounds();
    if (!box) box = item->documentGeometricBounds();
    if (!box) return "";

    rows = std::clamp(rows, 1, 12);
    cols = std::clamp(cols, 1, 12);
    std::string srcId = item->getId();
    auto *xml_doc = doc->getReprDoc();
    auto *grp = xml_doc->createElement("svg:g");
    grp->setAttribute("inkscape:label", "Tiled Clones (" + mode + ")");
    item->getRepr()->parent()->addChild(grp, item->getRepr());

    Geom::Point center = box->midpoint();
    double bw = std::max(8.0, box->width());
    double bh = std::max(8.0, box->height());

    if (mode == "radial") {
        int total = std::clamp(cols * rows, 3, 36);
        double orbitR = std::max(bw, bh) * (0.8 + shiftX * 0.01);
        for (int i = 0; i < total; ++i) {
            double angDeg = (360.0 * i) / total + i * rotStepDeg;
            double ang = angDeg * M_PI / 180.0;
            double sc = std::max(0.15, 1.0 + (i * scaleStepPct / 100.0));
            double op = std::clamp(1.0 - (i * opacityStepPct / 100.0), 0.1, 1.0);
            double tx = std::cos(ang) * orbitR;
            double ty = std::sin(ang) * orbitR;
            Geom::Affine aff = Geom::Translate(-center) * Geom::Scale(sc, sc) * Geom::Rotate(ang) * Geom::Translate(center.x() + tx, center.y() + ty);
            auto *use = xml_doc->createElement("svg:use");
            use->setAttribute("href", "#" + srcId);
            use->setAttribute("xlink:href", "#" + srcId);
            use->setAttribute("transform", sp_svg_transform_write(aff));
            if (op < 0.99) use->setAttribute("style", "opacity:" + std::to_string(op));
            grp->appendChild(use);
            Inkscape::GC::release(use);
        }
    } else {
        for (int r = 0; r < rows; ++r) {
            for (int c = 0; c < cols; ++c) {
                if (r == 0 && c == 0) continue;
                int idx = r * cols + c;
                double dx = c * (bw + shiftX);
                double dy = r * (bh + shiftY);
                double sx = std::max(0.15, 1.0 + (idx * scaleStepPct / 100.0));
                double sy = sx;
                double rot = idx * rotStepDeg;
                // Wallpaper symmetry groups
                if (mode == "pm" && (c % 2 == 1)) sx = -sx;
                else if (mode == "p2" && ((r + c) % 2 == 1)) rot += 180.0;
                else if (mode == "p4") rot += ((r + c) % 4) * 90.0;
                else if (mode == "p6") { rot += ((r + c) % 6) * 60.0; if (r % 2 == 1) dx += (bw + shiftX) * 0.5; }

                double op = std::clamp(1.0 - (idx * opacityStepPct / 100.0), 0.1, 1.0);
                Geom::Affine aff = Geom::Translate(-center)
                                 * Geom::Scale(sx, sy)
                                 * Geom::Rotate(rot * M_PI / 180.0)
                                 * Geom::Translate(center.x() + dx, center.y() + dy);
                auto *use = xml_doc->createElement("svg:use");
                use->setAttribute("href", "#" + srcId);
                use->setAttribute("xlink:href", "#" + srcId);
                use->setAttribute("transform", sp_svg_transform_write(aff));
                if (op < 0.99) use->setAttribute("style", "opacity:" + std::to_string(op));
                grp->appendChild(use);
                Inkscape::GC::release(use);
            }
        }
    }

    auto *gObj = doc->getObjectByRepr(grp);
    std::string gid = (gObj && gObj->getId()) ? gObj->getId() : "";
    Inkscape::GC::release(grp);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Create tiled clones"), "");
    doc->ensureUpToDate();
    return gid;
}

std::string add_connector(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                          std::string const &fromId, std::string const &toId,
                          std::string const &routing, std::string const &stroke, double strokeW)
{
    if (!doc || !parentRepr || fromId.empty() || toId.empty() || fromId == toId) return "";
    doc->ensureUpToDate();
    if (!doc->getObjectById(fromId) || !doc->getObjectById(toId)) return "";

    // Ensure connector arrowhead marker exists in defs
    std::string mid = "wasm-marker-arrow";
    if (doc->getDefs()) {
        auto *defs = doc->getDefs()->getRepr();
        bool exists = false;
        for (auto *ch = defs->firstChild(); ch; ch = ch->next()) {
            char const *cid = ch->attribute("id");
            if (cid && mid == cid) { exists = true; break; }
        }
        if (!exists) {
            auto *mk = doc->getReprDoc()->createElement("svg:marker");
            mk->setAttribute("id", mid);
            mk->setAttribute("viewBox", "0 0 10 10");
            mk->setAttribute("refX", "7");
            mk->setAttribute("refY", "5");
            mk->setAttribute("markerWidth", "6");
            mk->setAttribute("markerHeight", "6");
            mk->setAttribute("orient", "auto-start-reverse");
            auto *sh = doc->getReprDoc()->createElement("svg:path");
            sh->setAttribute("d", "M 0,1 L 10,5 L 0,9 L 2.5,5 Z");
            sh->setAttribute("style", "fill:context-stroke;stroke:none");
            mk->appendChild(sh);
            defs->appendChild(mk);
            Inkscape::GC::release(sh);
            Inkscape::GC::release(mk);
        }
    }

    auto *repr = doc->getReprDoc()->createElement("svg:path");
    repr->setAttribute("inkscape:connector-type", routing == "orthogonal" ? "orthogonal" : "polyline");
    repr->setAttribute("inkscape:connection-start", "#" + fromId);
    repr->setAttribute("inkscape:connection-end", "#" + toId);
    std::ostringstream st;
    st << "fill:none;stroke:" << stroke << ";stroke-width:" << std::max(1.0, strokeW)
       << ";stroke-linecap:round;stroke-linejoin:round;marker-end:url(#" << mid << ")";
    repr->setAttribute("style", st.str());
    compute_connector_path(doc, repr);
    parentRepr->appendChild(repr);

    auto *obj = doc->getObjectByRepr(repr);
    std::string id = (obj && obj->getId()) ? obj->getId() : "";
    Inkscape::GC::release(repr);
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Create connector"), "");
    doc->ensureUpToDate();
    return id;
}

int update_all_connectors(SPDocument *doc)
{
    if (!doc || !doc->getRoot() || !doc->getRoot()->getRepr()) return 0;
    int count = 0;
    scan_and_update_connectors(doc, doc->getRoot()->getRepr(), count);
    if (count > 0) doc->ensureUpToDate();
    return count;
}

std::string add_flowed_text(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                            double x, double y, double w, double h,
                            std::string const &content, double fontSize,
                            std::string const &fontFamily, std::string const &fill)
{
    if (!doc || !parentRepr || !doc->getDefs()) return "";
    auto *xml_doc = doc->getReprDoc();

    // Create wrapping rectangle in <defs> for SVG2 shape-inside (rendered natively by Inkscape Layout-TNG)
    auto *rect = xml_doc->createElement("svg:rect");
    rect->setAttributeSvgDouble("x", x);
    rect->setAttributeSvgDouble("y", y);
    rect->setAttributeSvgDouble("width", std::max(24.0, w));
    rect->setAttributeSvgDouble("height", std::max(24.0, h));
    doc->getDefs()->getRepr()->appendChild(rect);
    auto *rectObj = doc->getObjectByRepr(rect);
    std::string rid = (rectObj && rectObj->getId()) ? rectObj->getId() : "";
    Inkscape::GC::release(rect);
    if (rid.empty()) return "";

    auto *txt = xml_doc->createElement("svg:text");
    std::ostringstream style;
    style << "font-size:" << fontSize << "px;font-family:'" << fontFamily
          << "',sans-serif;fill:" << fill << ";stroke:none;white-space:pre;shape-inside:url(#" << rid << ")";
    txt->setAttribute("style", style.str());
    auto *tn = xml_doc->createTextNode(content.c_str());
    txt->appendChild(tn);
    parentRepr->appendChild(txt);
    auto *txtObj = doc->getObjectByRepr(txt);
    std::string tid = (txtObj && txtObj->getId()) ? txtObj->getId() : "";
    Inkscape::GC::release(tn);
    Inkscape::GC::release(txt);

    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Create flowed text"), "");
    doc->ensureUpToDate();
    return tid;
}

bool flow_text_into_shape(SPDocument *doc, SPItem *textItem, SPItem *shapeItem)
{
    if (!doc || !textItem || !shapeItem || !shapeItem->getId() || !textItem->getRepr()) return false;
    SPCSSAttr *css = sp_repr_css_attr(textItem->getRepr(), "style");
    sp_repr_css_set_property(css, "shape-inside", ("url(#" + std::string(shapeItem->getId()) + ")").c_str());
    sp_repr_css_set_property(css, "white-space", "pre");
    sp_repr_css_set(textItem->getRepr(), css, "style");
    sp_repr_css_attr_unref(css);
    textItem->getRepr()->removeAttribute("x");
    textItem->getRepr()->removeAttribute("y");
    Inkscape::DocumentUndo::done(doc, Inkscape::Util::Internal::ContextString("Flow text in shape"), "");
    doc->ensureUpToDate();
    return true;
}

std::string export_plain_svg(SPDocument *doc)
{
    if (!doc || !doc->getReprDoc() || !doc->getReprDoc()->root()) return "";
    auto *tmpDoc = sp_repr_document_new("svg:svg");
    auto *rootCopy = doc->getReprDoc()->root()->duplicate(tmpDoc);
    strip_inkscape_attrs_recursive(rootCopy);
    // Replace tmpDoc root
    auto *oldRoot = tmpDoc->root();
    // Serialize rootCopy directly by putting it into a fresh document or copying attributes + children
    for (auto const &attr : rootCopy->attributeList()) {
        char const *k = g_quark_to_string(attr.key);
        if (k) oldRoot->setAttribute(k, attr.value.pointer());
    }
    for (auto *ch = rootCopy->firstChild(); ch; ch = ch->next()) {
        auto *d = ch->duplicate(tmpDoc);
        oldRoot->appendChild(d);
        Inkscape::GC::release(d);
    }
    std::string out = sp_repr_save_buf(tmpDoc).raw();
    Inkscape::GC::release(rootCopy);
    Inkscape::GC::release(tmpDoc);
    return out;
}

} // namespace InkscapeWasm
