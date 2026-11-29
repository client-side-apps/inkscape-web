#!/usr/bin/env bash
# Cross-compile Inkscape's C/C++ dependency sysroot for WebAssembly (Emscripten).
# Usage:
#   bash wasm/scripts/build-deps.sh          # build all remaining deps
#   bash wasm/scripts/build-deps.sh glib     # build/rebuild specific dep(s)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/env.sh"

extract() {
    local tarball="$1"
    local dir="$2"
    if [[ ! -d "$SRC_DEPS_DIR/$dir" ]]; then
        echo "[extract] $tarball"
        tar -xf "$DOWNLOADS_DIR/$tarball" -C "$SRC_DEPS_DIR"
    fi
}

run_pkg() {
    local name="$1"
    local force="${2:-0}"
    local stamp="$BUILD_DEPS_DIR/.stamp-$name"
    if [[ "$force" != "1" && -f "$stamp" ]]; then
        echo "[skip] $name (already built)"
        return 0
    fi
    echo "============================================================"
    echo "[build] $name"
    echo "============================================================"
    "build_$name"
    touch "$stamp"
    echo "[done] $name"
}

meson_build() {
    local name="$1"
    local srcdir="$2"
    shift 2
    local bdir="$BUILD_DEPS_DIR/$name"
    rm -rf "$bdir"
    meson setup "$bdir" "$SRC_DEPS_DIR/$srcdir" \
        --cross-file "$MESON_CROSS_FILE" \
        --prefix="$SYSROOT" \
        --libdir=lib \
        --default-library=static \
        --buildtype=release \
        "$@"
    ninja -C "$bdir" -j"$NPROC"
    ninja -C "$bdir" install
}

cmake_build() {
    local name="$1"
    local srcdir="$2"
    shift 2
    local bdir="$BUILD_DEPS_DIR/$name"
    rm -rf "$bdir"
    emcmake cmake -S "$SRC_DEPS_DIR/$srcdir" -B "$bdir" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_INSTALL_PREFIX="$SYSROOT" \
        -DCMAKE_PREFIX_PATH="$SYSROOT" \
        -DCMAKE_FIND_ROOT_PATH="$SYSROOT" \
        -DCMAKE_C_FLAGS="$WASM_CFLAGS" \
        -DCMAKE_CXX_FLAGS="$WASM_CXXFLAGS" \
        -DBUILD_SHARED_LIBS=OFF \
        "$@"
    cmake --build "$bdir" -j"$NPROC"
    cmake --install "$bdir"
}

# 1. Host tool: gperf (needed by fontconfig if regenerating tables)
build_gperf() {
    extract "gperf-3.1.tar.gz" "gperf-3.1"
    local bdir="$BUILD_DEPS_DIR/gperf-host"
    rm -rf "$bdir" && mkdir -p "$bdir"
    (
        cd "$bdir"
        CC=gcc CXX=g++ "$SRC_DEPS_DIR/gperf-3.1/configure" --prefix="$HOST_TOOLS"
        make -j"$NPROC"
        make install
    )
}

build_zlib() {
    extract "zlib-1.3.1.tar.gz" "zlib-1.3.1"
    cmake_build zlib "zlib-1.3.1" -DZLIB_BUILD_EXAMPLES=OFF
    # Remove any accidental shared libs so static is always preferred
    rm -f "$SYSROOT/lib/libz.so"*
}

build_libpng() {
    extract "libpng-1.6.44.tar.gz" "libpng-1.6.44"
    cmake_build libpng "libpng-1.6.44" \
        -DPNG_SHARED=OFF \
        -DPNG_STATIC=ON \
        -DPNG_TESTS=OFF \
        -DPNG_TOOLS=OFF \
        -DPNG_HARDWARE_OPTIMIZATIONS=OFF \
        -DZLIB_INCLUDE_DIR="$SYSROOT/include" \
        -DZLIB_LIBRARY="$SYSROOT/lib/libz.a"
}

build_libjpeg() {
    extract "libjpeg-turbo-3.0.4.tar.gz" "libjpeg-turbo-3.0.4"
    cmake_build libjpeg "libjpeg-turbo-3.0.4" \
        -DENABLE_SHARED=OFF \
        -DENABLE_STATIC=ON \
        -DWITH_SIMD=OFF \
        -DWITH_TURBOJPEG=OFF
}

build_expat() {
    extract "expat-2.6.4.tar.xz" "expat-2.6.4"
    cmake_build expat "expat-2.6.4" \
        -DEXPAT_SHARED_LIBS=OFF \
        -DEXPAT_BUILD_TOOLS=OFF \
        -DEXPAT_BUILD_EXAMPLES=OFF \
        -DEXPAT_BUILD_TESTS=OFF \
        -DEXPAT_BUILD_DOCS=OFF
}

build_pcre2() {
    extract "pcre2-10.44.tar.gz" "pcre2-10.44"
    cmake_build pcre2 "pcre2-10.44" \
        -DPCRE2_BUILD_PCRE2_8=ON \
        -DPCRE2_BUILD_PCRE2GREP=OFF \
        -DPCRE2_BUILD_TESTS=OFF \
        -DPCRE2_SUPPORT_JIT=OFF \
        -DPCRE2_SUPPORT_UNICODE=ON
}

build_libffi() {
    extract "libffi-3.4.6.tar.gz" "libffi-3.4.6"
    local bdir="$BUILD_DEPS_DIR/libffi"
    rm -rf "$bdir" && mkdir -p "$bdir"
    (
        cd "$bdir"
        CFLAGS="$WASM_CFLAGS -DWASM_BIGINT=1" LDFLAGS="$WASM_LDFLAGS" \
            emconfigure "$SRC_DEPS_DIR/libffi-3.4.6/configure" \
            --host=wasm32-unknown-emscripten \
            --prefix="$SYSROOT" \
            --disable-shared \
            --enable-static \
            --disable-docs \
            --disable-multi-os-directory \
            --disable-raw-api
        emmake make -j"$NPROC"
        emmake make install
    )
}

build_freetype() {
    extract "freetype-2.13.3.tar.xz" "freetype-2.13.3"
    meson_build freetype "freetype-2.13.3" \
        -Dharfbuzz=disabled \
        -Dzlib=enabled \
        -Dpng=enabled \
        -Dbrotli=disabled \
        -Dbzip2=disabled \
        -Dtests=disabled
}

build_pixman() {
    extract "pixman-0.44.2.tar.gz" "pixman-0.44.2"
    meson_build pixman "pixman-0.44.2" \
        -Dtests=disabled \
        -Ddemos=disabled \
        -Dlibpng=disabled \
        -Dgtk=disabled \
        -Dopenmp=disabled \
        -Dmmx=disabled \
        -Dsse2=disabled \
        -Dssse3=disabled \
        -Dgnu-inline-asm=disabled
}

build_fribidi() {
    extract "fribidi-1.0.16.tar.xz" "fribidi-1.0.16"
    meson_build fribidi "fribidi-1.0.16" \
        -Ddocs=false \
        -Dbin=false \
        -Dtests=false
}

build_glib() {
    extract "glib-2.80.5.tar.xz" "glib-2.80.5"
    # Patch GLib for Emscripten (size_t typedef detection & no native DNS res_query())
    python3 - "$SRC_DEPS_DIR/glib-2.80.5" <<'PYEOF'
import pathlib, sys
root = pathlib.Path(sys.argv[1])

top_meson = root / "meson.build"
txt = top_meson.read_text()
old = "if cc.get_id() == 'gcc' or cc.get_id() == 'clang'"
new = "if cc.get_id() == 'gcc' or cc.get_id() == 'clang' or cc.get_id() == 'emscripten'"
if old in txt:
    txt = txt.replace(old, new)
old_thr = "thread_dep = dependency('threads')"
new_thr = "thread_dep = host_system == 'emscripten' ? [] : dependency('threads')"
if old_thr in txt:
    txt = txt.replace(old_thr, new_thr, 1)
txt = txt.replace("thread_dep = [] if host_system == 'emscripten' else dependency('threads')", new_thr)
txt = txt.replace("if cc.has_header_symbol('pthread.h', 'pthread_getaffinity_np', prefix : pthread_prefix)", "if host_system != 'emscripten' and cc.has_header_symbol('pthread.h', 'pthread_getaffinity_np', prefix : pthread_prefix)")
top_meson.write_text(txt)

meson_f = root / "gio/meson.build"
txt = meson_f.read_text()
old = "if host_system != 'windows'\n  # res_query()"
new = "if host_system != 'windows' and host_system != 'emscripten'\n  # res_query()"
if old in txt:
    meson_f.write_text(txt.replace(old, new, 1))

res_f = root / "gio/gthreadedresolver.c"
txt = res_f.read_text()
old = "#if defined(HAVE_RES_NQUERY)\n      len = res_nquery (&res, rrname, C_IN, rrtype, answer->data, answer->len);\n#else\n      len = res_query (rrname, C_IN, rrtype, answer->data, answer->len);\n#endif"
new = "#if defined(HAVE_RES_NQUERY)\n      len = res_nquery (&res, rrname, C_IN, rrtype, answer->data, answer->len);\n#elif defined(__EMSCRIPTEN__)\n      len = -1;\n#else\n      len = res_query (rrname, C_IN, rrtype, answer->data, answer->len);\n#endif"
if old in txt:
    res_f.write_text(txt.replace(old, new, 1))

gt_f = root / "glib/gthread.c"
txt = gt_f.read_text()
marker = "/* emscripten lacks pthread_getaffinity_np */"
if marker not in txt:
    old = "#ifdef HAVE_PTHREAD_GETAFFINITY_NP"
    new = marker + "\n#ifdef __EMSCRIPTEN__\n#undef HAVE_PTHREAD_GETAFFINITY_NP\n#endif\n#ifdef HAVE_PTHREAD_GETAFFINITY_NP"
    if old in txt:
        gt_f.write_text(txt.replace(old, new, 1))
PYEOF
    meson_build glib "glib-2.80.5" \
        -Dtests=false \
        -Dinstalled_tests=false \
        -Dglib_debug=disabled \
        -Dlibmount=disabled \
        -Dselinux=disabled \
        -Dxattr=false \
        -Dnls=disabled \
        -Dintrospection=disabled \
        -Ddocumentation=false \
        -Dman-pages=disabled \
        -Dsysprof=disabled \
        -Ddtrace=false \
        -Dsystemtap=false \
        -Dlibelf=disabled \
        -Dglib_assert=false \
        -Dglib_checks=false
}

build_harfbuzz() {
    extract "harfbuzz-10.2.0.tar.xz" "harfbuzz-10.2.0"
    meson_build harfbuzz "harfbuzz-10.2.0" \
        -Dcpp_eh=none \
        "-Dcpp_args=['-O2','-fno-exceptions','-I$SYSROOT/include','-Wno-unused-command-line-argument']" \
        -Dtests=disabled \
        -Ddocs=disabled \
        -Dbenchmark=disabled \
        -Dutilities=disabled \
        -Dintrospection=disabled \
        -Dfreetype=enabled \
        -Dglib=enabled \
        -Dgobject=enabled \
        -Dcairo=disabled \
        -Dicu=disabled
}

build_fontconfig() {
    extract "fontconfig-2.15.0.tar.xz" "fontconfig-2.15.0"
    meson_build fontconfig "fontconfig-2.15.0" \
        -Ddoc=disabled \
        -Dtests=disabled \
        -Dtools=disabled \
        -Dnls=disabled \
        -Dcache-build=disabled
}

build_cairo() {
    extract "cairo-1.18.6.tar.xz" "cairo-1.18.6"
    meson_build cairo "cairo-1.18.6" \
        -Dtests=disabled \
        -Dgtk_doc=false \
        -Dglib=enabled \
        -Dfontconfig=enabled \
        -Dfreetype=enabled \
        -Dpng=enabled \
        -Dzlib=enabled \
        -Dxlib=disabled \
        -Dxcb=disabled \
        -Dquartz=disabled \
        -Dtee=disabled \
        -Dspectre=disabled \
        -Dsymbol-lookup=disabled
}

build_pango() {
    extract "pango-1.54.0.tar.xz" "pango-1.54.0"
    python3 - <<'PYEOF'
from pathlib import Path
f = Path("wasm/src-deps/pango-1.54.0/pango/pangofc-fontmap.c")
txt = f.read_text()
if "defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)" not in txt:
    txt = txt.replace(
        "  g_async_queue_push (fontmap->priv->queue, thread_data_new (FC_MATCH, pats));\n"
        "  g_async_queue_push (fontmap->priv->queue, thread_data_new (FC_SORT, pats));",
        "#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)\n"
        "  match_in_thread (thread_data_new (FC_MATCH, pats));\n"
        "  sort_in_thread (thread_data_new (FC_SORT, pats));\n"
        "#else\n"
        "  g_async_queue_push (fontmap->priv->queue, thread_data_new (FC_MATCH, pats));\n"
        "  g_async_queue_push (fontmap->priv->queue, thread_data_new (FC_SORT, pats));\n"
        "#endif",
        1,
    )
    txt = txt.replace(
        "  GThread *thread;\n\n  g_mutex_lock (&fc_init_mutex);\n\n"
        "  thread = g_thread_new (\"[pango] fontconfig\", fc_thread_func, g_async_queue_ref (fcfontmap->priv->queue));\n"
        "  g_thread_unref (thread);\n\n"
        "  if (fc_initialized == DEFAULT_CONFIG_NOT_INITIALIZED)\n"
        "    {\n"
        "      fc_initialized = DEFAULT_CONFIG_INITIALIZING;\n\n"
        "      g_async_queue_push (fcfontmap->priv->queue, thread_data_new (FC_INIT, NULL));\n"
        "    }\n\n"
        "  g_mutex_unlock (&fc_init_mutex);",
        "  g_mutex_lock (&fc_init_mutex);\n\n"
        "#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)\n"
        "  if (fc_initialized == DEFAULT_CONFIG_NOT_INITIALIZED)\n"
        "    {\n"
        "      fc_initialized = DEFAULT_CONFIG_INITIALIZING;\n"
        "      g_mutex_unlock (&fc_init_mutex);\n"
        "      init_in_thread (thread_data_new (FC_INIT, NULL));\n"
        "      return;\n"
        "    }\n"
        "  g_mutex_unlock (&fc_init_mutex);\n"
        "#else\n"
        "  GThread *thread;\n"
        "  thread = g_thread_new (\"[pango] fontconfig\", fc_thread_func, g_async_queue_ref (fcfontmap->priv->queue));\n"
        "  g_thread_unref (thread);\n\n"
        "  if (fc_initialized == DEFAULT_CONFIG_NOT_INITIALIZED)\n"
        "    {\n"
        "      fc_initialized = DEFAULT_CONFIG_INITIALIZING;\n\n"
        "      g_async_queue_push (fcfontmap->priv->queue, thread_data_new (FC_INIT, NULL));\n"
        "    }\n\n"
        "  g_mutex_unlock (&fc_init_mutex);\n"
        "#endif",
        1,
    )
    txt = txt.replace(
        "  g_async_queue_push (fcfontmap->priv->queue, thread_data_new (FC_END, NULL));",
        "#if !(defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__))\n"
        "  g_async_queue_push (fcfontmap->priv->queue, thread_data_new (FC_END, NULL));\n"
        "#endif",
        1,
    )
    f.write_text(txt)
PYEOF
    meson_build pango "pango-1.54.0" \
        -Dintrospection=disabled \
        -Ddocumentation=false \
        -Dbuild-testsuite=false \
        -Dbuild-examples=false \
        -Dfontconfig=enabled \
        -Dfreetype=enabled \
        -Dcairo=enabled \
        -Dxft=disabled \
        -Dlibthai=disabled
}

build_gdk_pixbuf() {
    extract "gdk-pixbuf-2.42.12.tar.xz" "gdk-pixbuf-2.42.12"
    meson_build gdk-pixbuf "gdk-pixbuf-2.42.12" \
        "-Dc_link_args=['-L$SYSROOT/lib','-sSUPPORT_LONGJMP=wasm','-lpng16','-ljpeg','-lz','-Wno-unused-command-line-argument']" \
        -Dman=false \
        -Dgtk_doc=false \
        -Dintrospection=disabled \
        -Dtests=false \
        -Dinstalled_tests=false \
        -Dgio_sniffing=false \
        -Dpng=enabled \
        -Djpeg=enabled \
        -Dtiff=disabled \
        -Dgif=disabled \
        -Dbuiltin_loaders=png,jpeg \
        -Dothers=disabled \
        -Drelocatable=false
}

build_libsigcxx() {
    extract "libsigc++-3.6.0.tar.xz" "libsigc++-3.6.0"
    meson_build libsigcxx "libsigc++-3.6.0" \
        -Dbuild-tests=false \
        -Dbuild-examples=false \
        -Dbuild-documentation=false
}

build_glibmm() {
    extract "glibmm-2.78.1.tar.xz" "glibmm-2.78.1"
    # Patch deprecated std::basic_string<guchar> removed in libc++ 19+
    python3 - "$SRC_DEPS_DIR/glibmm-2.78.1" <<'PYEOF'
import pathlib, re, sys
root = pathlib.Path(sys.argv[1])
for rel in ("gio/giomm/contenttype.h", "gio/giomm/contenttype.cc"):
    p = root / rel
    txt = p.read_text()
    txt = re.sub(
        r"(GIOMM_API\s+)?Glib::ustring\s+content_type_guess\s*\(\s*const std::string& filename,\s*const std::basic_string<guchar>& data,\s*bool& result_uncertain\)\s*(\{[^}]*\}|;)",
        "/* removed deprecated std::basic_string<guchar> overload for libc++ 19+ */",
        txt,
        flags=re.S,
    )
    p.write_text(txt)
PYEOF
    meson_build glibmm "glibmm-2.78.1" \
        -Dbuild-examples=false \
        -Dbuild-documentation=false \
        -Dmaintainer-mode=false
}

build_cairomm() {
    extract "cairomm-1.18.0.tar.xz" "cairomm-1.18.0"
    meson_build cairomm "cairomm-1.18.0" \
        -Dbuild-tests=false \
        -Dbuild-examples=false \
        -Dbuild-documentation=false \
        -Dmaintainer-mode=false
}

build_pangomm() {
    extract "pangomm-2.54.0.tar.xz" "pangomm-2.54.0"
    meson_build pangomm "pangomm-2.54.0" \
        -Dbuild-documentation=false \
        -Dmaintainer-mode=false
}

build_libxml2() {
    extract "libxml2-2.12.9.tar.xz" "libxml2-2.12.9"
    cmake_build libxml2 "libxml2-2.12.9" \
        -DLIBXML2_WITH_PYTHON=OFF \
        -DLIBXML2_WITH_TESTS=OFF \
        -DLIBXML2_WITH_PROGRAMS=OFF \
        -DLIBXML2_WITH_LZMA=OFF \
        -DLIBXML2_WITH_HTTP=OFF \
        -DLIBXML2_WITH_FTP=OFF \
        -DLIBXML2_WITH_THREADS=OFF \
        -DLIBXML2_WITH_ICONV=ON \
        -DLIBXML2_WITH_ZLIB=ON \
        -DZLIB_INCLUDE_DIR="$SYSROOT/include" \
        -DZLIB_LIBRARY="$SYSROOT/lib/libz.a"
}

build_libxslt() {
    extract "libxslt-1.1.42.tar.xz" "libxslt-1.1.42"
    cmake_build libxslt "libxslt-1.1.42" \
        -DLIBXSLT_WITH_PYTHON=OFF \
        -DLIBXSLT_WITH_TESTS=OFF \
        -DLIBXSLT_WITH_PROGRAMS=OFF \
        -DLIBXSLT_WITH_CRYPTO=OFF \
        -DLIBXSLT_WITH_DEBUGGER=OFF \
        -DLIBXSLT_WITH_THREADS=OFF \
        -DLibXml2_DIR="$SYSROOT/lib/cmake/libxml2-2.12.9"
}

build_lcms2() {
    extract "lcms2-2.16.tar.gz" "lcms2-2.16"
    meson_build lcms2 "lcms2-2.16" \
        -Dutils=false \
        -Dfastfloat=false \
        -Dthreaded=false \
        -Djpeg=disabled \
        -Dtiff=disabled
}

build_double_conversion() {
    extract "double-conversion-3.3.0.tar.gz" "double-conversion-3.3.0"
    cmake_build double-conversion "double-conversion-3.3.0" \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
        -DBUILD_TESTING=OFF
}

build_potrace() {
    extract "potrace-1.16.tar.gz" "potrace-1.16"
    local bdir="$BUILD_DEPS_DIR/potrace"
    rm -rf "$bdir" && mkdir -p "$bdir"
    (
        cd "$bdir"
        CFLAGS="$WASM_CFLAGS" LDFLAGS="$WASM_LDFLAGS" \
            emconfigure "$SRC_DEPS_DIR/potrace-1.16/configure" \
            --prefix="$SYSROOT" \
            --with-libpotrace \
            --disable-shared \
            --enable-static
        emmake make -j"$NPROC" -C src libpotrace.la
        emmake make -C src install-libLTLIBRARIES install-includeHEADERS
    )
}

build_gsl() {
    extract "gsl-2.8.tar.gz" "gsl-2.8"
    local bdir="$BUILD_DEPS_DIR/gsl"
    rm -rf "$bdir" && mkdir -p "$bdir"
    (
        cd "$bdir"
        CFLAGS="$WASM_CFLAGS" LDFLAGS="$WASM_LDFLAGS" \
            emconfigure "$SRC_DEPS_DIR/gsl-2.8/configure" \
            --prefix="$SYSROOT" \
            --disable-shared \
            --enable-static
        emmake make -j"$NPROC"
        emmake make install
    )
}

ALL_PKGS=(
    gperf
    zlib
    libpng
    libjpeg
    expat
    pcre2
    libffi
    freetype
    pixman
    fribidi
    glib
    harfbuzz
    fontconfig
    cairo
    pango
    gdk_pixbuf
    libsigcxx
    glibmm
    cairomm
    pangomm
    libxml2
    libxslt
    lcms2
    double_conversion
    potrace
    gsl
)

if [[ $# -gt 0 ]]; then
    for pkg in "$@"; do
        run_pkg "$pkg" 1
    done
else
    for pkg in "${ALL_PKGS[@]}"; do
        run_pkg "$pkg" 0
    done
fi
echo "All requested dependencies built successfully in $SYSROOT"
