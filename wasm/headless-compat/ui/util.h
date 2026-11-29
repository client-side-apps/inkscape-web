// SPDX-License-Identifier: GPL-2.0-or-later
// Headless WASM replacement for src/ui/util.h containing only pure
// Cairo/2Geom/string utilities with zero GTK/GDK dependencies.
#ifndef UI_UTIL_SEEN
#define UI_UTIL_SEEN

#include <2geom/affine.h>
#include <2geom/rect.h>
#include <cairomm/matrix.h>
#include <cairomm/region.h>
#include <cairomm/surface.h>
#include <glib.h>
#include <glibmm/ustring.h>
#include <string>

class SPObject;

inline Cairo::RectangleInt geom_to_cairo(const Geom::IntRect &rect)
{
    return Cairo::RectangleInt{rect.left(), rect.top(), rect.width(), rect.height()};
}

inline Geom::IntRect cairo_to_geom(const Cairo::RectangleInt &rect)
{
    return Geom::IntRect::from_xywh(rect.x, rect.y, rect.width, rect.height);
}

inline Cairo::Matrix geom_to_cairo(const Geom::Affine &affine)
{
    return Cairo::Matrix(affine[0], affine[1], affine[2], affine[3], affine[4], affine[5]);
}

inline Geom::IntPoint dimensions(const Cairo::RefPtr<Cairo::ImageSurface> &surface)
{
    return Geom::IntPoint(surface->get_width(), surface->get_height());
}

Glib::ustring get_synthetic_object_name(SPObject const *object);
Glib::ustring ink_ellipsize_text(Glib::ustring const &src, std::size_t maxlen);

namespace Inkscape::UI {
inline void gui_warning(const std::string &msg, void * /*parent_window*/ = nullptr)
{
    g_warning("%s", msg.c_str());
}
} // namespace Inkscape::UI

#endif // UI_UTIL_SEEN
