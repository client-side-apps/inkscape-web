// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <cstdint>
#include <string>
#include <vector>

class SPDocument;
class SPItem;
namespace Inkscape::XML { class Node; }

namespace InkscapeWasm {

// SIMD-accelerated Cairo ARGB32 -> RGBA conversion (optional sub-region & lcms2 CMYK soft-proofing)
void argb32_to_rgba_region(uint8_t const *src, int stride,
                           int rx, int ry, int rw, int rh,
                           std::vector<uint8_t> &dst, bool cmykProof);

// Shape Builder (Inkscape 1.3+ planar region subdivision & commit)
std::string shape_builder_regions(SPDocument *doc, std::vector<std::string> const &ids);
std::string shape_builder_commit(SPDocument *doc, std::vector<std::string> const &ids,
                                 std::string const &groupsJson, std::string const &deletedJson);

// Path Fracture & Path Flatten (Livarot)
std::string path_fracture(SPDocument *doc, std::vector<std::string> const &ids);
std::string path_flatten(SPDocument *doc, std::vector<std::string> const &ids);

// SVG Patterns & Object-to-Pattern
bool set_pattern_fill(SPDocument *doc, SPItem *item, std::string const &prop,
                      std::string const &patternType, std::string const &fgColor,
                      std::string const &bgColor, double scale);
std::string object_to_pattern(SPDocument *doc, SPItem *item);

// Symbols Library (<symbol> + <use>)
std::string add_symbol_instance(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                                std::string const &symId, std::string const &innerSvg,
                                std::string const &viewBox, double x, double y, double w, double h);

// Create Tiled Clones (Grid / Radial Mandala / Wallpaper P2/PM/P4/P6)
std::string create_tiled_clones(SPDocument *doc, SPItem *item,
                                int rows, int cols, double shiftX, double shiftY,
                                double scaleStepPct, double rotStepDeg, double opacityStepPct,
                                std::string const &mode);

// Live Connectors (O)
std::string add_connector(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                          std::string const &fromId, std::string const &toId,
                          std::string const &routing, std::string const &stroke, double strokeW);
int update_all_connectors(SPDocument *doc);

// Flowed Text (SVG2 shape-inside)
std::string add_flowed_text(SPDocument *doc, Inkscape::XML::Node *parentRepr,
                            double x, double y, double w, double h,
                            std::string const &content, double fontSize,
                            std::string const &fontFamily, std::string const &fill);
bool flow_text_into_shape(SPDocument *doc, SPItem *textItem, SPItem *shapeItem);

// Plain SVG Export (strips inkscape:* / sodipodi:*)
std::string export_plain_svg(SPDocument *doc);

} // namespace InkscapeWasm
