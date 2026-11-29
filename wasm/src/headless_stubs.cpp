// SPDX-License-Identifier: GPL-2.0-or-later
// Headless WASM implementations & stubs for GUI-only or optional subsystems
// not compiled in Phase 1 (interactive snapping, Live Path Effects, print
// backends, legacy 0.91->0.92 upgrade dialogs, desktop Gio::Action wiring).

#include "actions/actions-canvas-snapping.h"
#include "actions/actions-edit-document.h"
#include "actions/actions-effect.h"
#include "actions/actions-pages.h"
#include "actions/actions-svg-processing.h"
#include "actions/actions-undo-document.h"
#include "document-update.h"
#include "document.h"
#include "extension/print.h"
#include "gradient-chemistry.h"
#include "libnrtype/Layout-TNG.h"
#include "live_effects/effect.h"
#include "live_effects/lpeobject-reference.h"
#include "live_effects/lpeobject.h"
#include "live_effects/parameter/hidden.h"
#include "object/sp-flowtext.h"
#include "object/sp-gradient.h"
#include "object/sp-item.h"
#include "object/sp-string.h"
#include "object/sp-text.h"
#include "object/sp-tspan.h"
#include "print.h"
#include "selection.h"
#include "snap.h"
#include "text-editing.h"

// ---------------------------------------------------------------------------
// 1. Text layout helpers (faithful non-GUI subset of text-editing.cpp)
// ---------------------------------------------------------------------------

Inkscape::Text::Layout const *te_get_layout(SPItem const *item)
{
    if (is<SPText>(item)) {
        return &(cast<SPText>(item)->layout);
    }
    if (is<SPFlowtext>(item)) {
        return &(cast<SPFlowtext>(item)->layout);
    }
    return nullptr;
}

unsigned sp_text_get_length_upto(SPObject const *item, SPObject const *upto)
{
    unsigned length = 0;
    if (!item) {
        return 0;
    }
    if (is<SPString>(item)) {
        return cast<SPString>(item)->string.length();
    }
    for (auto const &child : item->children) {
        if (upto && &child == upto) {
            return length;
        }
        if (is<SPString>(&child)) {
            length += cast<SPString>(&child)->string.length();
        } else if (upto && child.isAncestorOf(upto)) {
            length += sp_text_get_length_upto(&child, upto);
            return length;
        } else {
            length += sp_text_get_length_upto(&child, upto);
        }
    }
    return length;
}

// ---------------------------------------------------------------------------
// 2. Document-level Selection & ObjectSet::applyAffine
// ---------------------------------------------------------------------------

namespace Inkscape {

Selection::Selection(SPDocument *document)
    : ObjectSet(document)
{}

Selection::~Selection()
{
    if (_idle) {
        g_source_remove(_idle);
        _idle = 0;
    }
}

void Selection::_connectSignals(SPObject * /*object*/) {}
void Selection::_releaseSignals(SPObject * /*object*/) {}
void Selection::_emitChanged(bool /*persist_selection_context*/)
{
    _changed_signal.emit(this);
}

void ObjectSet::applyAffine(Geom::Affine const &affine, bool /*set_i2d*/, bool /*compensate*/, bool /*adjust_transf_center*/)
{
    for (auto *item : items()) {
        if (item) {
            item->doWriteTransform(item->transform * affine);
        }
    }
}

void ObjectSet::toCurves(bool /*skip_undo*/, bool /*interactive*/) {}

void ObjectSet::deleteItems(bool /*skip_undo*/)
{
    std::vector<SPObject *> to_del(objects().begin(), objects().end());
    clear();
    for (auto *obj : to_del) {
        if (obj) obj->deleteObject(true, false);
    }
}

void copy_object_properties(XML::Node *dest, XML::Node const *src)
{
    if (!dest || !src) return;
    static char const *keys[] = {"style", "transform", "inkscape:label", "clip-path", "mask"};
    for (char const *k : keys) {
        if (char const *v = src->attribute(k)) {
            dest->setAttribute(k, v);
        }
    }
}

} // namespace Inkscape

// ---------------------------------------------------------------------------
// 3. Gradient transform helpers (minimal safe stubs when transforming items)
// ---------------------------------------------------------------------------

SPGradient *sp_gradient_ensure_vector_normalized(SPGradient *gradient)
{
    return gradient;
}

SPGradient *sp_gradient_convert_to_userspace(SPGradient *gr, SPItem * /*item*/, char const * /*property*/)
{
    return gr;
}

void sp_gradient_transform_multiply(SPGradient *gradient, Geom::Affine postmul, bool set)
{
    if (!gradient) {
        return;
    }
    if (set) {
        gradient->gradientTransform = postmul;
    } else {
        gradient->gradientTransform *= postmul;
    }
    gradient->gradientTransform_set = true;
}

// ---------------------------------------------------------------------------
// 4. Document Gio::Action registration (headless no-ops)
// ---------------------------------------------------------------------------

void add_actions_edit_document(SPDocument * /*doc*/) {}
void add_actions_pages(SPDocument * /*doc*/) {}
void add_actions_processing(SPDocument * /*doc*/) {}
void add_actions_undo_document(SPDocument * /*doc*/) {}
void add_document_actions_effect(SPDocument * /*doc*/) {}

// ---------------------------------------------------------------------------
// 5. Legacy SVG upgrade helpers (document-update.h)
// ---------------------------------------------------------------------------

int sp_file_convert_dpi_method_commandline = FILE_DPI_UNCHANGED;
void sp_file_convert_dpi(SPDocument * /*doc*/) {}
void sp_file_convert_font_name(SPDocument * /*doc*/) {}
void sp_file_convert_text_baseline_spacing(SPDocument * /*doc*/) {}
void sp_file_fix_empty_lines(SPDocument * /*doc*/) {}
void sp_file_fix_feComposite(SPObject * /*doc*/) {}
void sp_file_fix_hotspot(SPRoot * /*o*/) {}
void sp_file_fix_osb(SPObject * /*doc*/) {}
void sp_file_fix_page_elements(SPDocument * /*doc*/) {}

// ---------------------------------------------------------------------------
// 6. Print context & Extension::Print stubs
// ---------------------------------------------------------------------------

unsigned int SPPrintContext::bind(Geom::Affine const & /*transform*/, float /*opacity*/) { return 0; }
unsigned int SPPrintContext::release() { return 0; }
unsigned int SPPrintContext::fill(Geom::PathVector const & /*pathv*/, Geom::Affine const & /*ctm*/,
                                  SPStyle const * /*style*/, Geom::OptRect const & /*pbox*/,
                                  Geom::OptRect const & /*dbox*/, Geom::OptRect const & /*bbox*/)
{
    return 0;
}
unsigned int SPPrintContext::stroke(Geom::PathVector const & /*pathv*/, Geom::Affine const & /*ctm*/,
                                    SPStyle const * /*style*/, Geom::OptRect const & /*pbox*/,
                                    Geom::OptRect const & /*dbox*/, Geom::OptRect const & /*bbox*/)
{
    return 0;
}
unsigned int SPPrintContext::image_R8G8B8A8_N(unsigned char * /*px*/, unsigned int /*w*/, unsigned int /*h*/,
                                              unsigned int /*rs*/, Geom::Affine const & /*transform*/,
                                              SPStyle const * /*style*/)
{
    return 0;
}
unsigned int SPPrintContext::text(char const * /*text*/, Geom::Point /*p*/, SPStyle const * /*style*/) { return 0; }

namespace Inkscape::Extension {
bool Print::textToPath() { return false; }
} // namespace Inkscape::Extension

// ---------------------------------------------------------------------------
// 7. Interactive snapping stubs (SPNamedView owns a SnapManager member)
// ---------------------------------------------------------------------------

Inkscape::SnapPreferences &get_snapping_preferences()
{
    static Inkscape::SnapPreferences prefs;
    return prefs;
}

namespace Inkscape {

LineSnapper::LineSnapper(SnapManager *sm, Geom::Coord const d)
    : Snapper(sm, d)
{}
void LineSnapper::freeSnap(IntermSnapResults & /*isr*/, SnapCandidatePoint const & /*p*/,
                           Geom::OptRect const & /*bbox_to_snap*/, std::vector<SPObject const *> const * /*it*/,
                           std::vector<SnapCandidatePoint> * /*unselected_nodes*/) const
{}
void LineSnapper::constrainedSnap(IntermSnapResults & /*isr*/, SnapCandidatePoint const & /*p*/,
                                  Geom::OptRect const & /*bbox_to_snap*/, SnapConstraint const & /*c*/,
                                  std::vector<SPObject const *> const * /*it*/,
                                  std::vector<SnapCandidatePoint> * /*unselected_nodes*/) const
{}
void LineSnapper::_addSnappedLinesOrigin(IntermSnapResults & /*isr*/, Geom::Point const & /*origin*/,
                                         Geom::Coord const & /*snapped_distance*/, SnapSourceType const & /*source*/,
                                         long /*source_num*/, bool /*constrained_snap*/) const
{}

GuideSnapper::GuideSnapper(SnapManager *sm, Geom::Coord const d)
    : LineSnapper(sm, d)
{}
bool GuideSnapper::ThisSnapperMightSnap() const { return false; }
Geom::Coord GuideSnapper::getSnapperTolerance() const { return 0; }
bool GuideSnapper::getSnapperAlwaysSnap(SnapSourceType const & /*source*/) const { return false; }
LineSnapper::LineList GuideSnapper::_getSnapLines(Geom::Point const & /*p*/) const { return {}; }
void GuideSnapper::_addSnappedLine(IntermSnapResults &, Geom::Point const &, Geom::Coord const &,
                                   SnapSourceType const &, long, Geom::Point const &, Geom::Point const &) const
{}
void GuideSnapper::_addSnappedLinesOrigin(IntermSnapResults &, Geom::Point const &, Geom::Coord const &,
                                          SnapSourceType const &, long, bool) const
{}
void GuideSnapper::_addSnappedLinePerpendicularly(IntermSnapResults &, Geom::Point const &, Geom::Coord const &,
                                                  SnapSourceType const &, long, bool) const
{}
void GuideSnapper::_addSnappedPoint(IntermSnapResults &, Geom::Point const &, Geom::Coord const &,
                                    SnapSourceType const &, long, bool) const
{}

ObjectSnapper::ObjectSnapper(SnapManager *sm, Geom::Coord const d)
    : Snapper(sm, d)
{}
ObjectSnapper::~ObjectSnapper() = default;
bool ObjectSnapper::ThisSnapperMightSnap() const { return false; }
Geom::Coord ObjectSnapper::getSnapperTolerance() const { return 0; }
bool ObjectSnapper::getSnapperAlwaysSnap(SnapSourceType const & /*source*/) const { return false; }
void ObjectSnapper::freeSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                             std::vector<SPObject const *> const *, std::vector<SnapCandidatePoint> *) const
{}
void ObjectSnapper::constrainedSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                                    SnapConstraint const &, std::vector<SPObject const *> const *,
                                    std::vector<SnapCandidatePoint> *) const
{}

AlignmentSnapper::AlignmentSnapper(SnapManager *sm, Geom::Coord const d)
    : Snapper(sm, d)
{}
AlignmentSnapper::~AlignmentSnapper() = default;
bool AlignmentSnapper::ThisSnapperMightSnap() const { return false; }
Geom::Coord AlignmentSnapper::getSnapperTolerance() const { return 0; }
bool AlignmentSnapper::getSnapperAlwaysSnap(SnapSourceType const & /*source*/) const { return false; }
void AlignmentSnapper::freeSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                                std::vector<SPObject const *> const *, std::vector<SnapCandidatePoint> *) const
{}
void AlignmentSnapper::constrainedSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                                       SnapConstraint const &, std::vector<SPObject const *> const *,
                                       std::vector<SnapCandidatePoint> *) const
{}

DistributionSnapper::DistributionSnapper(SnapManager *sm, Geom::Coord const d)
    : Snapper(sm, d)
{}
DistributionSnapper::~DistributionSnapper() = default;
bool DistributionSnapper::ThisSnapperMightSnap() const { return false; }
Geom::Coord DistributionSnapper::getSnapperTolerance() const { return 0; }
bool DistributionSnapper::getSnapperAlwaysSnap(SnapSourceType const & /*source*/) const { return false; }
void DistributionSnapper::freeSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                                   std::vector<SPObject const *> const *, std::vector<SnapCandidatePoint> *) const
{}
void DistributionSnapper::constrainedSnap(IntermSnapResults &, SnapCandidatePoint const &, Geom::OptRect const &,
                                          SnapConstraint const &, std::vector<SPObject const *> const *,
                                          std::vector<SnapCandidatePoint> *) const
{}

} // namespace Inkscape

SnapManager::SnapManager(SPNamedView const *v, Inkscape::SnapPreferences &preferences)
    : snapprefs(preferences)
    , guide(this, 0)
    , object(this, 0)
    , alignment(this, 0)
    , distribution(this, 0)
    , _named_view(v)
    , _desktop(nullptr)
    , _snapindicator(false)
    , _unselected_nodes(nullptr)
    , _findCandidates_already_called(false)
{}

SnapManager::~SnapManager() = default;

// ---------------------------------------------------------------------------
// 8. Live Path Effect object/effect stubs (allows loading SVGs containing LPEs)
// ---------------------------------------------------------------------------

void LPENodeObserver::notifyAttributeChanged(Inkscape::XML::Node & /*node*/, GQuark /*key*/,
                                             Inkscape::Util::ptr_shared /*oldval*/,
                                             Inkscape::Util::ptr_shared /*newval*/)
{}

LivePathEffectObject::LivePathEffectObject() = default;
LivePathEffectObject::~LivePathEffectObject() = default;
void LivePathEffectObject::build(SPDocument *doc, Inkscape::XML::Node *repr) { SPObject::build(doc, repr); }
void LivePathEffectObject::release() { SPObject::release(); }
void LivePathEffectObject::set(SPAttr key, char const *value) { SPObject::set(key, value); }
Inkscape::XML::Node *LivePathEffectObject::write(Inkscape::XML::Document *doc, Inkscape::XML::Node *repr, unsigned int flags)
{
    return SPObject::write(doc, repr, flags);
}
LivePathEffectObject *LivePathEffectObject::fork_private_if_necessary(unsigned int /*nr_of_allowed_users*/)
{
    return this;
}

namespace Inkscape::LivePathEffect {

LPEObjectReference::LPEObjectReference(SPObject *owner_in)
    : URIReference(owner_in)
    , owner(owner_in)
    , lpeobject_href(nullptr)
    , lpeobject_repr(nullptr)
    , lpeobject(nullptr)
{}
LPEObjectReference::~LPEObjectReference()
{
    unlink();
}
void LPEObjectReference::link(char const * /*to*/) {}
void LPEObjectReference::unlink()
{
    g_free(lpeobject_href);
    lpeobject_href = nullptr;
    lpeobject_repr = nullptr;
    lpeobject = nullptr;
}
bool LPEObjectReference::_acceptObject(SPObject *const obj) const
{
    return is<LivePathEffectObject>(obj);
}

bool can_have_lpe(SPObject const * /*object*/) { return false; }
int Effect::acceptsNumClicks(EffectType /*type*/) { return 0; }
EffectType Effect::effectType() const { return INVALID_LPE; }
Glib::ustring Effect::getName() const { return {}; }
void Effect::doBeforeEffect_impl(SPLPEItem const * /*lpeitem*/) {}
void Effect::doAfterEffect_impl(SPLPEItem const * /*lpeitem*/, Geom::PathVector * /*curve*/) {}
void Effect::doOnRemove_impl(SPLPEItem const * /*lpeitem*/) {}
void Effect::read_from_SVG() {}
void Effect::transform_multiply_impl(Geom::Affine const & /*postmul*/, SPLPEItem * /*lpeitem*/) {}
void Effect::update_satellites() {}

Glib::ustring HiddenParam::param_getSVGValue() const { return {}; }

} // namespace Inkscape::LivePathEffect
