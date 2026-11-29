// SPDX-License-Identifier: GPL-2.0-or-later
#include "wasm_snap_trace.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#include <vector>

#include <potracelib.h>
#include <2geom/pathvector.h>
#include <2geom/rect.h>

#include "document.h"
#include "util/units.h"
#include "object/sp-guide.h"
#include "object/sp-item-group.h"
#include "object/sp-item.h"
#include "object/sp-namedview.h"
#include "object/sp-root.h"
#include "object/sp-shape.h"

namespace InkscapeWasm {

namespace {

inline void bm_set_bit(potrace_bitmap_t *bm, int x, int y)
{
    constexpr int BITS = static_cast<int>(sizeof(potrace_word) * 8);
    potrace_word *row = bm->map + static_cast<size_t>(y) * static_cast<size_t>(bm->dy);
    row[x / BITS] |= (static_cast<potrace_word>(1) << (BITS - 1 - (x % BITS)));
}

void collect_snap_candidates(SPObject *parent, unsigned dkey,
                             std::unordered_set<std::string> const &excludeIds,
                             bool snapNodes, bool snapBBox,
                             double docX, double docY, double thresh,
                             double &bestDist, double &bestX, double &bestY,
                             std::string &bestKind, std::string &bestLabel)
{
    if (!parent) return;
    for (auto &child : parent->children) {
        auto *item = cast<SPItem>(&child);
        if (!item || item->isHidden()) continue;
        std::string id = item->getId() ? item->getId() : "";
        if (!id.empty() && excludeIds.count(id)) continue;

        if (auto *grp = cast<SPGroup>(item)) {
            if (grp->effectiveLayerMode(dkey) == SPGroup::LAYER) {
                collect_snap_candidates(grp, dkey, excludeIds, snapNodes, snapBBox,
                                        docX, docY, thresh, bestDist, bestX, bestY, bestKind, bestLabel);
                continue;
            }
        }

        auto tryPt = [&](double px, double py, char const *kind, char const *label) {
            double d = std::hypot(px - docX, py - docY);
            if (d <= thresh && d < bestDist) {
                bestDist = d;
                bestX = px;
                bestY = py;
                bestKind = kind;
                bestLabel = label;
            }
        };

        auto box = item->documentVisualBounds();
        if (!box) box = item->documentGeometricBounds();
        if (box) {
            // Quick AABB reject with margin
            if (docX < box->left() - thresh - 4 || docX > box->right() + thresh + 4 ||
                docY < box->top() - thresh - 4 || docY > box->bottom() + thresh + 4) {
                continue;
            }
            if (snapBBox) {
                tryPt(box->left(), box->top(), "bbox", "BBox corner");
                tryPt(box->right(), box->top(), "bbox", "BBox corner");
                tryPt(box->left(), box->bottom(), "bbox", "BBox corner");
                tryPt(box->right(), box->bottom(), "bbox", "BBox corner");
                auto mid = box->midpoint();
                tryPt(mid.x(), mid.y(), "center", "BBox center");
                tryPt(mid.x(), box->top(), "bbox", "BBox midpoint");
                tryPt(mid.x(), box->bottom(), "bbox", "BBox midpoint");
                tryPt(box->left(), mid.y(), "bbox", "BBox midpoint");
                tryPt(box->right(), mid.y(), "bbox", "BBox midpoint");
            }
        }

        if (snapNodes) {
            if (auto *shape = cast<SPShape>(item)) {
                shape->set_shape();
                if (auto *curve = shape->curve()) {
                    Geom::Affine aff = item->i2doc_affine();
                    for (auto const &sub : *curve) {
                        for (auto const &c : sub) {
                            Geom::Point p0 = c.initialPoint() * aff;
                            Geom::Point p1 = c.finalPoint() * aff;
                            Geom::Point pm = c.pointAt(0.5) * aff;
                            tryPt(p0.x(), p0.y(), "node", "Cusp node");
                            tryPt(p1.x(), p1.y(), "node", "Cusp node");
                            tryPt(pm.x(), pm.y(), "midpoint", "Segment midpoint");
                        }
                    }
                }
            }
        }
    }
}

} // namespace

std::string potrace_rgba_to_svg_d(uint8_t const *rgba, int w, int h,
                                  int threshold, bool invert, int turdsize, double alphamax)
{
    if (!rgba || w <= 0 || h <= 0) return "";
    constexpr int BITS = static_cast<int>(sizeof(potrace_word) * 8);
    int dy = (w + BITS - 1) / BITS;
    std::vector<potrace_word> words(static_cast<size_t>(dy) * static_cast<size_t>(h), 0);

    potrace_bitmap_t bm{};
    bm.w = w;
    bm.h = h;
    bm.dy = dy;
    bm.map = words.data();

    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            size_t idx = (static_cast<size_t>(y) * static_cast<size_t>(w) + static_cast<size_t>(x)) * 4;
            uint8_t r = rgba[idx + 0];
            uint8_t g = rgba[idx + 1];
            uint8_t b = rgba[idx + 2];
            uint8_t a = rgba[idx + 3];
            // Composite over white for transparent pixels
            double lum = (0.299 * r + 0.587 * g + 0.114 * b) * (a / 255.0) + 255.0 * (1.0 - a / 255.0);
            bool dark = (lum < static_cast<double>(threshold));
            if (invert) dark = !dark;
            if (dark) bm_set_bit(&bm, x, y);
        }
    }

    potrace_param_t *param = potrace_param_default();
    param->turdsize = std::max(0, turdsize);
    param->alphamax = std::clamp(alphamax, 0.0, 1.334);
    param->opticurve = 1;
    param->opttolerance = 0.2;

    potrace_state_t *st = potrace_trace(param, &bm);
    potrace_param_free(param);
    if (!st || st->status != POTRACE_STATUS_OK) {
        if (st) potrace_state_free(st);
        return "";
    }

    std::ostringstream d;
    d.setf(std::ios::fixed);
    d.precision(2);
    for (potrace_path_t *p = st->plist; p; p = p->next) {
        int n = p->curve.n;
        if (n <= 0) continue;
        auto const &last = p->curve.c[n - 1][2];
        d << "M " << last.x << "," << last.y << " ";
        for (int i = 0; i < n; ++i) {
            if (p->curve.tag[i] == POTRACE_CORNER) {
                auto const &p1 = p->curve.c[i][1];
                auto const &p2 = p->curve.c[i][2];
                d << "L " << p1.x << "," << p1.y << " L " << p2.x << "," << p2.y << " ";
            } else {
                auto const &c0 = p->curve.c[i][0];
                auto const &c1 = p->curve.c[i][1];
                auto const &p2 = p->curve.c[i][2];
                d << "C " << c0.x << "," << c0.y << " "
                  << c1.x << "," << c1.y << " "
                  << p2.x << "," << p2.y << " ";
            }
        }
        d << "Z ";
    }
    potrace_state_free(st);
    return d.str();
}

std::string compute_smart_snap(SPDocument *doc, unsigned dkey,
                               double docX, double docY,
                               std::unordered_set<std::string> const &excludeIds,
                               double thresholdDoc,
                               bool snapNodes, bool snapBBox, bool snapPage,
                               bool snapGuides, bool snapGrid, double gridStep)
{
    double bestDist = thresholdDoc + 1e-6;
    double bestX = docX, bestY = docY;
    std::string bestKind, bestLabel;
    bool hasAlignX = false, hasAlignY = false;
    double alignX = 0, alignY = 0;

    if (doc && doc->getRoot()) {
        // 1. Point snaps (nodes, midpoints, bbox corners/centers)
        if (snapNodes || snapBBox) {
            collect_snap_candidates(doc->getRoot(), dkey, excludeIds, snapNodes, snapBBox,
                                    docX, docY, thresholdDoc, bestDist, bestX, bestY, bestKind, bestLabel);
        }

        // 2. Guides (axis snaps)
        if (snapGuides) {
            if (auto *nv = doc->getNamedView()) {
                for (auto *g : nv->guides) {
                    if (!g) continue;
                    Geom::Point pos = g->getPoint();
                    Geom::Point norm = g->getNormal();
                    // Convert desktop y-up to document y-down if needed: SPGuide stores doc coords in 1.5
                    double gx = pos.x();
                    double gy = pos.y();
                    if (std::abs(norm.x()) > 0.9 && std::abs(docX - gx) <= thresholdDoc) {
                        if (bestKind.empty()) { bestX = gx; bestKind = "guide"; bestLabel = "Guide"; }
                        hasAlignX = true; alignX = gx;
                    } else if (std::abs(norm.y()) > 0.9 && std::abs(docY - gy) <= thresholdDoc) {
                        if (bestKind.empty()) { bestY = gy; bestKind = "guide"; bestLabel = "Guide"; }
                        hasAlignY = true; alignY = gy;
                    }
                }
            }
        }

        // 3. Page edges & center
        if (snapPage) {
            double pw = doc->getWidth().value("px");
            double ph = doc->getHeight().value("px");
            double xs[3] = {0.0, pw * 0.5, pw};
            double ys[3] = {0.0, ph * 0.5, ph};
            for (double px : xs) {
                if (std::abs(docX - px) <= thresholdDoc && !hasAlignX) {
                    if (bestKind.empty()) { bestX = px; bestKind = "page"; bestLabel = "Page edge"; }
                    hasAlignX = true; alignX = px;
                }
            }
            for (double py : ys) {
                if (std::abs(docY - py) <= thresholdDoc && !hasAlignY) {
                    if (bestKind.empty()) { bestY = py; bestKind = "page"; bestLabel = "Page edge"; }
                    hasAlignY = true; alignY = py;
                }
            }
        }
    }

    // 4. Grid snap fallback
    if (snapGrid && bestKind.empty() && gridStep >= 1.0) {
        double gx = std::round(docX / gridStep) * gridStep;
        double gy = std::round(docY / gridStep) * gridStep;
        if (std::abs(docX - gx) <= thresholdDoc || std::abs(docY - gy) <= thresholdDoc) {
            bestX = gx;
            bestY = gy;
            bestKind = "grid";
            bestLabel = "Grid";
        }
    }

    bool snapped = !bestKind.empty();
    std::ostringstream ss;
    ss << "{\"x\":" << bestX
       << ",\"y\":" << bestY
       << ",\"snapped\":" << (snapped ? "true" : "false")
       << ",\"kind\":\"" << bestKind << "\""
       << ",\"label\":\"" << bestLabel << "\""
       << ",\"hasAlignX\":" << (hasAlignX ? "true" : "false")
       << ",\"alignX\":" << alignX
       << ",\"hasAlignY\":" << (hasAlignY ? "true" : "false")
       << ",\"alignY\":" << alignY
       << "}";
    return ss.str();
}

} // namespace InkscapeWasm
