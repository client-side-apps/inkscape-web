// SPDX-License-Identifier: GPL-2.0-or-later
#ifndef SEEN_UI_ERROR_HANDLER_H
#define SEEN_UI_ERROR_HANDLER_H

#include <glib.h>
#include <glibmm/ustring.h>

namespace Inkscape {

class ErrorReporter {
public:
    explicit ErrorReporter(bool with_gui) : _with_gui(with_gui) {}

    void handleError(Glib::ustring const &primary, Glib::ustring const &secondary) const
    {
        g_message("%s", primary.data());
        g_message("%s", secondary.data());
    }

private:
    bool _with_gui;
};

} // namespace Inkscape

#endif // SEEN_UI_ERROR_HANDLER_H
