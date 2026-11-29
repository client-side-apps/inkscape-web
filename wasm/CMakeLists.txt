# SPDX-License-Identifier: GPL-2.0-or-later
# Standalone Emscripten WebAssembly build for headless Inkscape Core.
cmake_minimum_required(VERSION 3.24)
project(inkscape_wasm LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_C_STANDARD 11)

set(INKSCAPE_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/..")
set(INKSCAPE_SRC  "${INKSCAPE_ROOT}/src")
set(WASM_SYSROOT  "${CMAKE_CURRENT_SOURCE_DIR}/sysroot" CACHE PATH "WASM dependency sysroot")

# Emscripten ports for header-only Boost & ICU + Native WASM Exceptions/SJLJ + SIMD128 + O3
add_compile_options(
    -O3
    -msimd128
    -sUSE_BOOST_HEADERS=1
    -sUSE_ICU=1
    -fwasm-exceptions
    -sSUPPORT_LONGJMP=wasm
    -Wno-unused-command-line-argument
    -Wno-deprecated-declarations
    -Wno-switch
)
add_link_options(
    -sUSE_BOOST_HEADERS=1
    -sUSE_ICU=1
    -fwasm-exceptions
    -sSUPPORT_LONGJMP=wasm
)

find_package(PkgConfig REQUIRED)
pkg_check_modules(WASM_DEPS REQUIRED IMPORTED_TARGET
    glib-2.0
    gobject-2.0
    gio-2.0
    gmodule-2.0
    glibmm-2.68
    giomm-2.68
    sigc++-3.0
    cairo
    cairomm-1.16
    pango
    pangocairo
    pangoft2
    pangomm-2.48
    harfbuzz
    fontconfig
    freetype2
    gdk-pixbuf-2.0
    libxml-2.0
    libxslt
    lcms2
    libpng
    libjpeg
    zlib
    gsl
)

# Generate minimal config.h for WASM
file(MAKE_DIRECTORY "${CMAKE_BINARY_DIR}/include")
file(WRITE "${CMAKE_BINARY_DIR}/include/config.h" "
#pragma once
#define PACKAGE \"inkscape\"
#define PACKAGE_NAME \"inkscape\"
#define GETTEXT_PACKAGE \"inkscape\"
#define PACKAGE_LOCALE_DIR \"/share/locale\"
#define PACKAGE_LOCALE_DIR_ABSOLUTE \"/share/locale\"
#define INKSCAPE_DATADIR \"/share\"
#define HAVE_STDINT_H 1
#define HAVE_JPEG 1
#define PANGO_ENABLE_ENGINE 1
#define WITH_SVG2 1
#define WITH_MESH 1
#define WITH_CSSBLEND 1
")

# Generate inkscape-version.cpp
file(WRITE "${CMAKE_BINARY_DIR}/inkscape-version.cpp" "
#include \"inkscape-version.h\"
namespace Inkscape {
    char const *revision_string = \"wasm\";
    char const *version_string = \"1.5.0-dev (WebAssembly)\";
    char const *version_string_without_revision = \"1.5.0-dev\";
    unsigned short int const build_year = 2026;
    unsigned int const version_major = 1;
    unsigned int const version_minor = 5;
    unsigned int const version_patch = 0;
}
")

# -----------------------------------------------------------------------------
# 1. Internal 3rdparty libraries: 2geom, libcroco, adaptagrams (libavoid)
# -----------------------------------------------------------------------------
set(TWOGEOM_DIR "${INKSCAPE_SRC}/3rdparty/2geom")
file(GLOB TWOGEOM_SRCS
    "${TWOGEOM_DIR}/src/2geom/*.cpp"
    "${TWOGEOM_DIR}/src/2geom/numeric/*.cpp"
)
add_library(2geom_wasm STATIC ${TWOGEOM_SRCS})
target_include_directories(2geom_wasm PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/headless-compat"
    "${TWOGEOM_DIR}/include"
    "${TWOGEOM_DIR}/src/2geom"
    "${WASM_SYSROOT}/include"
)
target_compile_definitions(2geom_wasm PUBLIC HAVE_GSL)
target_link_libraries(2geom_wasm PUBLIC
    PkgConfig::WASM_DEPS
    "${WASM_SYSROOT}/lib/libdouble-conversion.a"
)

set(LIBCROCO_DIR "${INKSCAPE_SRC}/3rdparty/libcroco")
set(LIBCROCO_MAJOR_VERSION 0)
set(LIBCROCO_MINOR_VERSION 6)
set(LIBCROCO_MICRO_VERSION 99)
set(LIBCROCO_VERSION "0.6.99")
set(LIBCROCO_VERSION_NUMBER 699)
set(G_DISABLE_CHECKS 0)
configure_file(
    "${LIBCROCO_DIR}/src/libcroco-config.h.in"
    "${CMAKE_BINARY_DIR}/include/libcroco-config.h"
)
file(GLOB LIBCROCO_SRCS "${LIBCROCO_DIR}/src/*.c")
add_library(croco_wasm STATIC ${LIBCROCO_SRCS})
target_include_directories(croco_wasm PUBLIC
    "${CMAKE_BINARY_DIR}/include"
    "${LIBCROCO_DIR}/src"
)
target_link_libraries(croco_wasm PUBLIC PkgConfig::WASM_DEPS)

file(GLOB LIBAVOID_SRCS "${INKSCAPE_SRC}/3rdparty/adaptagrams/libavoid/*.cpp")
file(GLOB LIBVPSC_SRCS  "${INKSCAPE_SRC}/3rdparty/adaptagrams/libvpsc/*.cpp")
file(GLOB LIBCOLA_SRCS  "${INKSCAPE_SRC}/3rdparty/adaptagrams/libcola/*.cpp")
list(FILTER LIBCOLA_SRCS EXCLUDE REGEX "output_svg\\.cpp$")
add_library(adaptagrams_wasm STATIC ${LIBAVOID_SRCS} ${LIBVPSC_SRCS} ${LIBCOLA_SRCS})
target_include_directories(adaptagrams_wasm PUBLIC "${INKSCAPE_SRC}/3rdparty/adaptagrams")

# -----------------------------------------------------------------------------
# 2. Headless Inkscape Core static library
# -----------------------------------------------------------------------------
file(GLOB XML_SRCS          "${INKSCAPE_SRC}/xml/*.cpp")
file(GLOB SVG_SRCS          "${INKSCAPE_SRC}/svg/*.cpp")
file(GLOB CSS_SRCS          "${INKSCAPE_SRC}/css/*.cpp")
file(GLOB COLORS_SRCS       "${INKSCAPE_SRC}/colors/*.cpp" "${INKSCAPE_SRC}/colors/cms/*.cpp" "${INKSCAPE_SRC}/colors/spaces/*.cpp")
file(GLOB LIVAROT_SRCS      "${INKSCAPE_SRC}/livarot/*.cpp")
file(GLOB DEBUG_SRCS        "${INKSCAPE_SRC}/debug/*.cpp")
file(GLOB UTIL_STR_SRCS     "${INKSCAPE_SRC}/util-string/*.cpp" "${INKSCAPE_SRC}/util-string/*.c")
file(GLOB MANIP_SRCS        "${INKSCAPE_SRC}/manipulation/*.cpp")
file(GLOB DISPLAY_SRCS      "${INKSCAPE_SRC}/display/*.cpp")
list(FILTER DISPLAY_SRCS EXCLUDE REGEX "nr-filter-skeleton\\.cpp$")
file(GLOB OBJECT_SRCS       "${INKSCAPE_SRC}/object/*.cpp" "${INKSCAPE_SRC}/object/algorithms/*.cpp" "${INKSCAPE_SRC}/object/filters/*.cpp")

set(PATH_SRCS
    "${INKSCAPE_SRC}/path/path-boolop.cpp"
    "${INKSCAPE_SRC}/path/path-curve.cpp"
    "${INKSCAPE_SRC}/path/path-outline.cpp"
    "${INKSCAPE_SRC}/path/path-simplify.cpp"
    "${INKSCAPE_SRC}/path/path-util.cpp"
    "${INKSCAPE_SRC}/path/splinefit/bezier-fit.cpp"
    "${INKSCAPE_SRC}/path/splinefit/splinefit.c"
    "${INKSCAPE_SRC}/path/splinefit/splinefont.c"
    "${INKSCAPE_SRC}/path/splinefit/splinerefigure.c"
)

set(LIBNRTYPE_SRCS
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG.cpp"
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG-Compute.cpp"
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG-Input.cpp"
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG-OutIter.cpp"
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG-Output.cpp"
    "${INKSCAPE_SRC}/libnrtype/Layout-TNG-Scanline-Makers.cpp"
    "${INKSCAPE_SRC}/libnrtype/OpenTypeUtil.cpp"
    "${INKSCAPE_SRC}/libnrtype/font-factory.cpp"
    "${INKSCAPE_SRC}/libnrtype/font-instance.cpp"
    "${INKSCAPE_SRC}/libnrtype/font-utils.cpp"
    "${INKSCAPE_SRC}/libnrtype/style-attachments.cpp"
)

set(HELPER_SRCS
    "${INKSCAPE_SRC}/helper/geom.cpp"
    "${INKSCAPE_SRC}/helper/geom-nodesatellite.cpp"
    "${INKSCAPE_SRC}/helper/geom-nodetype.cpp"
    "${INKSCAPE_SRC}/helper/geom-pathstroke.cpp"
    "${INKSCAPE_SRC}/helper/geom-pathvector_nodesatellites.cpp"
    "${INKSCAPE_SRC}/helper/gettext.cpp"
    "${INKSCAPE_SRC}/helper/pixbuf-ops.cpp"
    "${INKSCAPE_SRC}/helper/png-write.cpp"
)

set(IO_SRCS
    "${INKSCAPE_SRC}/io/dir-util.cpp"
    "${INKSCAPE_SRC}/io/query-file-info.cpp"
    "${INKSCAPE_SRC}/io/resource.cpp"
    "${INKSCAPE_SRC}/io/sandbox.cpp"
    "${INKSCAPE_SRC}/io/split-path.cpp"
    "${INKSCAPE_SRC}/io/sys.cpp"
    "${INKSCAPE_SRC}/io/stream/bufferstream.cpp"
    "${INKSCAPE_SRC}/io/stream/gzipstream.cpp"
    "${INKSCAPE_SRC}/io/stream/inkscapestream.cpp"
    "${INKSCAPE_SRC}/io/stream/stringstream.cpp"
    "${INKSCAPE_SRC}/io/stream/uristream.cpp"
    "${INKSCAPE_SRC}/io/stream/xsltstream.cpp"
)

set(UTIL_SRCS
    "${INKSCAPE_SRC}/util/document-fonts.cpp"
    "${INKSCAPE_SRC}/util/expression-evaluator.cpp"
    "${INKSCAPE_SRC}/util/font-tags.cpp"
    "${INKSCAPE_SRC}/util/format_size.cpp"
    "${INKSCAPE_SRC}/util/funclog.cpp"
    "${INKSCAPE_SRC}/util/join.cpp"
    "${INKSCAPE_SRC}/util/object-modified-tags.cpp"
    "${INKSCAPE_SRC}/util/paper.cpp"
    "${INKSCAPE_SRC}/util/parse-int-range.cpp"
    "${INKSCAPE_SRC}/util/pool.cpp"
    "${INKSCAPE_SRC}/util/share.cpp"
    "${INKSCAPE_SRC}/util/source_date_epoch.cpp"
    "${INKSCAPE_SRC}/util/statics.cpp"
    "${INKSCAPE_SRC}/util/svg-path-parser.cpp"
    "${INKSCAPE_SRC}/util/treeify.cpp"
    "${INKSCAPE_SRC}/util/unicode.cpp"
    "${INKSCAPE_SRC}/util/units.cpp"
    "${INKSCAPE_SRC}/util/units-internal.cpp"
    "${INKSCAPE_SRC}/util/uri.cpp"
    "${INKSCAPE_SRC}/util/numeric/precision.cpp"
)

set(CORE_ROOT_SRCS
    "${INKSCAPE_SRC}/attribute-rel-css.cpp"
    "${INKSCAPE_SRC}/attribute-rel-svg.cpp"
    "${INKSCAPE_SRC}/attribute-rel-util.cpp"
    "${INKSCAPE_SRC}/attribute-sort-util.cpp"
    "${INKSCAPE_SRC}/attributes.cpp"
    "${INKSCAPE_SRC}/axis-manip.cpp"
    "${INKSCAPE_SRC}/composite-undo-stack-observer.cpp"
    "${INKSCAPE_SRC}/conditions.cpp"
    "${INKSCAPE_SRC}/conn-avoid-ref.cpp"
    "${INKSCAPE_SRC}/css-chemistry.cpp"
    "${INKSCAPE_SRC}/document-subset.cpp"
    "${INKSCAPE_SRC}/document-undo.cpp"
    "${INKSCAPE_SRC}/document.cpp"
    "${INKSCAPE_SRC}/filter-chemistry.cpp"
    "${INKSCAPE_SRC}/filter-enums.cpp"
    "${INKSCAPE_SRC}/gc-anchored.cpp"
    "${INKSCAPE_SRC}/id-clash.cpp"
    "${INKSCAPE_SRC}/inkgc/gc.cpp"
    "${INKSCAPE_SRC}/line-geometry.cpp"
    "${INKSCAPE_SRC}/media.cpp"
    "${INKSCAPE_SRC}/message-context.cpp"
    "${INKSCAPE_SRC}/message-stack.cpp"
    "${INKSCAPE_SRC}/mod360.cpp"
    "${INKSCAPE_SRC}/object-colors.cpp"
    "${INKSCAPE_SRC}/object-hierarchy.cpp"
    "${INKSCAPE_SRC}/page-manager.cpp"
    "${INKSCAPE_SRC}/path-prefix.cpp"
    "${INKSCAPE_SRC}/pattern-manipulation.cpp"
    "${INKSCAPE_SRC}/perspective-line.cpp"
    "${INKSCAPE_SRC}/preferences.cpp"
    "${INKSCAPE_SRC}/proj_pt.cpp"
    "${INKSCAPE_SRC}/pure-transform.cpp"
    "${INKSCAPE_SRC}/rdf.cpp"
    "${INKSCAPE_SRC}/snap-preferences.cpp"
    "${INKSCAPE_SRC}/snapped-curve.cpp"
    "${INKSCAPE_SRC}/snapped-line.cpp"
    "${INKSCAPE_SRC}/snapped-point.cpp"
    "${INKSCAPE_SRC}/snapper.cpp"
    "${INKSCAPE_SRC}/style-internal.cpp"
    "${INKSCAPE_SRC}/style-text.cpp"
    "${INKSCAPE_SRC}/style.cpp"
    "${INKSCAPE_SRC}/transf_mat_3x4.cpp"
    "${INKSCAPE_SRC}/unicoderange.cpp"
    "${INKSCAPE_SRC}/version.cpp"
    "${CMAKE_BINARY_DIR}/inkscape-version.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/headless_app.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/headless_stubs.cpp"
)

add_library(inkscape_core STATIC
    ${XML_SRCS}
    ${SVG_SRCS}
    ${CSS_SRCS}
    ${COLORS_SRCS}
    ${LIVAROT_SRCS}
    ${PATH_SRCS}
    ${DEBUG_SRCS}
    ${UTIL_STR_SRCS}
    ${MANIP_SRCS}
    ${LIBNRTYPE_SRCS}
    ${DISPLAY_SRCS}
    ${OBJECT_SRCS}
    ${HELPER_SRCS}
    ${IO_SRCS}
    ${UTIL_SRCS}
    ${CORE_ROOT_SRCS}
)

# Headless compat headers take precedence over GTK ui/ headers
target_include_directories(inkscape_core PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/headless-compat"
    "${CMAKE_BINARY_DIR}/include"
    "${INKSCAPE_SRC}"
    "${INKSCAPE_SRC}/3rdparty/2geom/include"
    "${INKSCAPE_SRC}/3rdparty/adaptagrams"
    "${WASM_SYSROOT}/include"
)

target_compile_definitions(inkscape_core PUBLIC
    INKSCAPE_NO_BOEHM_GC
    INKSCAPE_HEADLESS_WASM
    WITH_SVG2
    WITH_MESH
    WITH_CSSBLEND
    HAVE_CONFIG_H
)

target_link_libraries(inkscape_core PUBLIC
    2geom_wasm
    croco_wasm
    adaptagrams_wasm
    PkgConfig::WASM_DEPS
    "${WASM_SYSROOT}/lib/libdouble-conversion.a"
    "${WASM_SYSROOT}/lib/libpotrace.a"
)

# -----------------------------------------------------------------------------
# 3. WebAssembly Embind Executable (inkscape-core.js + inkscape-core.wasm)
# -----------------------------------------------------------------------------
add_executable(inkscape-core
    "${CMAKE_CURRENT_SOURCE_DIR}/src/inkscape_wasm.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/wasm_lpe.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/wasm_snap_trace.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/wasm_pro.cpp"
)

target_compile_options(inkscape-core PRIVATE -msimd128)
target_link_libraries(inkscape-core PRIVATE inkscape_core)

set_target_properties(inkscape-core PROPERTIES
    SUFFIX ".js"
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/demo"
)

target_link_options(inkscape-core PRIVATE
    -O3
    --bind
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createInkscapeModule
    -sALLOW_MEMORY_GROWTH=1
    -sEMULATE_FUNCTION_POINTER_CASTS=1
    -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
    -sINITIAL_MEMORY=67108864
    -sSTACK_SIZE=4194304
    -sFORCE_FILESYSTEM=1
    -sENVIRONMENT=web,worker,node
    -sERROR_ON_UNDEFINED_SYMBOLS=1
    "SHELL:--preload-file ${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts@/fonts"
    "SHELL:--preload-file ${INKSCAPE_ROOT}/share/ui/units.xml@/share/inkscape/ui/units.xml"
)
