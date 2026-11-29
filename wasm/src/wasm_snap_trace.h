// SPDX-License-Identifier: GPL-2.0-or-later
#ifndef INKSCAPE_WASM_SNAP_TRACE_H
#define INKSCAPE_WASM_SNAP_TRACE_H

#include <cstdint>
#include <string>
#include <unordered_set>

class SPDocument;

namespace InkscapeWasm {

// Potrace bitmap-to-vector tracing (uses compiled libpotrace.a)
std::string potrace_rgba_to_svg_d(uint8_t const *rgba, int w, int h,
                                  int threshold, bool invert, int turdsize, double alphamax);

// Smart Snapping in document coordinates (nodes, midpoints, bbox corners/centers,
// page edges/center, guides, and grid). Returns JSON.
std::string compute_smart_snap(SPDocument *doc, unsigned dkey,
                               double docX, double docY,
                               std::unordered_set<std::string> const &excludeIds,
                               double thresholdDoc,
                               bool snapNodes, bool snapBBox, bool snapPage,
                               bool snapGuides, bool snapGrid, double gridStep);

} // namespace InkscapeWasm

#endif // INKSCAPE_WASM_SNAP_TRACE_H
