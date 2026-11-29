// SPDX-License-Identifier: GPL-2.0-or-later
// Headless WebAssembly implementations of Inkscape::Application, CanvasPage,
// and minimal non-GTK helpers needed by Inkscape core.

#include "inkscape.h"
#include "document.h"
#include "display/control/canvas-page.h"
#include "object/sp-object.h"
#include "preferences.h"
#include "ui/util.h"

#include <algorithm>
#include <glib.h>

namespace Inkscape {

class CanvasItem
{
public:
    void unlink() {}
};

class Application::ConstructibleApplication : public Application
{
public:
    explicit ConstructibleApplication(bool use_gui) : Application(use_gui) {}
};

std::optional<Application::ConstructibleApplication> &Application::_get()
{
    static std::optional<ConstructibleApplication> app;
    return app;
}

Application &Application::instance()
{
    auto &app = _get();
    if (!app) {
        app.emplace(false);
    }
    return *app;
}

bool Application::exists()
{
    return _get().has_value();
}

void Application::create(bool use_gui)
{
    auto &app = _get();
    if (!app) {
        app.emplace(use_gui);
    }
}

Application::Application(bool use_gui)
    : _use_gui(use_gui)
{}

Application::~Application() = default;

SPDocument *Application::active_document()
{
    if (!_document_set.empty()) {
        return *_document_set.begin();
    }
    return nullptr;
}

SPDesktop *Application::active_desktop()
{
    return nullptr;
}

void Application::add_desktop(SPDesktop *) {}
void Application::remove_desktop(SPDesktop *) {}
void Application::activate_desktop(SPDesktop *) {}
void Application::switch_desktops_next() {}
void Application::switch_desktops_prev() {}
SPDesktop *Application::find_desktop_by_dkey(unsigned int) { return nullptr; }
unsigned int Application::maximum_dkey() { return 0; }
SPDesktop *Application::next_desktop() { return nullptr; }
SPDesktop *Application::prev_desktop() { return nullptr; }

void Application::add_document(SPDocument *document)
{
    if (document) {
        _document_set.insert(document);
    }
}

void Application::remove_document(SPDocument *document)
{
    _document_set.erase(document);
}

void Application::crash_handler(int) {}

// Headless CanvasPage stubs (visual canvas overlays are unused in headless mode).
Colors::Color const CanvasPage::DEFAULT_BACKGROUND_COLOR{0xffffffff};
Colors::Color const CanvasPage::DEFAULT_BORDER_COLOR{0x666666ff};
Colors::Color const CanvasPage::DEFAULT_CANVAS_COLOR{0xd1d1d1ff};
Colors::Color const CanvasPage::DEFAULT_MARGIN_COLOR{0x0086e5ff};
Colors::Color const CanvasPage::DEFAULT_BLEED_COLOR{0xe50086ff};
Colors::Color const CanvasPage::DEFAULT_SHADOW_COLOR{0x00000044};
Colors::Color const CanvasPage::DEFAULT_SHADOW_COLOR_LIGHT{0x00000022};

CanvasPage::CanvasPage()
    : _background_color(DEFAULT_BACKGROUND_COLOR)
    , _border_color(DEFAULT_BORDER_COLOR)
    , _canvas_color(DEFAULT_CANVAS_COLOR)
    , _margin_color(DEFAULT_MARGIN_COLOR)
    , _bleed_color(DEFAULT_BLEED_COLOR)
    , _shadow_color(DEFAULT_SHADOW_COLOR)
{}
CanvasPage::~CanvasPage() = default;
void CanvasPage::update(Geom::Rect, Geom::OptRect, Geom::OptRect, const char *, bool, bool) {}
void CanvasPage::add(Geom::Rect, CanvasItemGroup *, CanvasItemGroup *) {}
void CanvasPage::remove(UI::Widget::Canvas *) {}
void CanvasPage::show() {}
void CanvasPage::hide() {}
void CanvasPage::set_guides_visible(bool) {}
bool CanvasPage::setOnTop(bool on_top) { _border_on_top = on_top; return true; }
bool CanvasPage::setShadow(int shadow_size) { _shadow_size = shadow_size; return true; }
bool CanvasPage::setPageColor(Color const &border, Color const &bg, Color const &canvas,
                              Color const &margin, Color const &bleed, Color const &shadow)
{
    _border_color = border;
    _background_color = bg;
    _canvas_color = canvas;
    _margin_color = margin;
    _bleed_color = bleed;
    _shadow_color = shadow;
    return true;
}
bool CanvasPage::setLabelStyle(const std::string &style) { _label_style = style; return true; }
void CanvasPage::_updateTextItem(CanvasItemText *, Geom::Rect, std::string, bool) {}

} // namespace Inkscape

Glib::ustring get_synthetic_object_name(SPObject const *object)
{
    if (!object) return "";
    if (auto *id = object->getId()) return id;
    if (auto *tag = object->getTagName()) return tag;
    return "object";
}

Glib::ustring ink_ellipsize_text(Glib::ustring const &src, std::size_t maxlen)
{
    if (src.size() > maxlen && maxlen > 1) {
        return src.substr(0, maxlen - 1) + "…";
    }
    return src;
}
