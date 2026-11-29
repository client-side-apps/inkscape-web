// SPDX-License-Identifier: GPL-2.0-or-later
#ifndef INKSCAPE_WASM_LPE_H
#define INKSCAPE_WASM_LPE_H

#include <2geom/pathvector.h>
#include <string>

class SPDocument;
class SPItem;

namespace InkscapeWasm {

// Exact Livarot path offset (positive = Outset, negative = Inset).
Geom::PathVector livarot_offset_pathvector(Geom::PathVector const &pv, double deltaPx);

// Non-destructive Live Path Effects stored using Inkscape's SVG schema
// (inkscape:original-d + <inkscape:path-effect> in <defs>).
std::string lpe_apply(SPDocument *doc, SPItem *item, std::string const &effectType, std::string const &paramsJson);
std::string lpe_list(SPDocument *doc, SPItem *item);
bool lpe_update(SPDocument *doc, SPItem *item, std::string const &lpeId, std::string const &paramsJson);
bool lpe_remove(SPDocument *doc, SPItem *item, std::string const &lpeId);
bool lpe_flatten(SPDocument *doc, SPItem *item);
bool lpe_recompute(SPDocument *doc, SPItem *item);

} // namespace InkscapeWasm

#endif // INKSCAPE_WASM_LPE_H
