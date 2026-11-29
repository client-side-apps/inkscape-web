// SPDX-License-Identifier: GPL-2.0-or-later
// Headless WASM stub for src/ui/interface.h
#ifndef SEEN_SP_INTERFACE_H
#define SEEN_SP_INTERFACE_H

#include <glib.h>
#include <string>

inline bool sp_ui_overwrite_file(std::string const & /*filename*/) { return true; }
inline void sp_ui_error_dialog(char const *message) { g_warning("%s", message ? message : ""); }

#endif // SEEN_SP_INTERFACE_H
