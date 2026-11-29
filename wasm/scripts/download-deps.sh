#!/usr/bin/env bash
# Download all upstream dependency source tarballs into wasm/downloads/.
# Kept separate from compilation so builds run offline/sandboxed.
set -euo pipefail

WASM_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOWNLOADS_DIR="$WASM_ROOT/downloads"
mkdir -p "$DOWNLOADS_DIR"

fetch() {
    local filename="$1"
    local url="$2"
    local dest="$DOWNLOADS_DIR/$filename"
    if [[ -f "$dest" && -s "$dest" ]]; then
        echo "[skip] $filename"
        return 0
    fi
    echo "[fetch] $filename <- $url"
    curl -fSL --retry 3 --retry-delay 2 -o "${dest}.tmp" "$url"
    mv "${dest}.tmp" "$dest"
}

fetch "zlib-1.3.1.tar.gz"             "https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz"
fetch "libpng-1.6.44.tar.gz"          "https://github.com/pnggroup/libpng/archive/refs/tags/v1.6.44.tar.gz"
fetch "libjpeg-turbo-3.0.4.tar.gz"    "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.0.4/libjpeg-turbo-3.0.4.tar.gz"
fetch "expat-2.6.4.tar.xz"            "https://github.com/libexpat/libexpat/releases/download/R_2_6_4/expat-2.6.4.tar.xz"
fetch "pcre2-10.44.tar.gz"            "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-10.44/pcre2-10.44.tar.gz"
fetch "libffi-3.4.6.tar.gz"           "https://github.com/libffi/libffi/releases/download/v3.4.6/libffi-3.4.6.tar.gz"
fetch "gperf-3.1.tar.gz"              "https://ftp.gnu.org/gnu/gperf/gperf-3.1.tar.gz"
fetch "freetype-2.13.3.tar.xz"        "https://download.savannah.gnu.org/releases/freetype/freetype-2.13.3.tar.xz"
fetch "pixman-0.44.2.tar.gz"          "https://cairographics.org/releases/pixman-0.44.2.tar.gz"
fetch "fribidi-1.0.16.tar.xz"         "https://github.com/fribidi/fribidi/releases/download/v1.0.16/fribidi-1.0.16.tar.xz"
fetch "harfbuzz-10.2.0.tar.xz"        "https://github.com/harfbuzz/harfbuzz/releases/download/10.2.0/harfbuzz-10.2.0.tar.xz"
fetch "fontconfig-2.15.0.tar.xz"      "https://www.freedesktop.org/software/fontconfig/release/fontconfig-2.15.0.tar.xz"
fetch "glib-2.80.5.tar.xz"            "https://download.gnome.org/sources/glib/2.80/glib-2.80.5.tar.xz"
fetch "cairo-1.18.6.tar.xz"           "https://cairographics.org/releases/cairo-1.18.6.tar.xz"
fetch "pango-1.54.0.tar.xz"           "https://download.gnome.org/sources/pango/1.54/pango-1.54.0.tar.xz"
fetch "gdk-pixbuf-2.42.12.tar.xz"     "https://download.gnome.org/sources/gdk-pixbuf/2.42/gdk-pixbuf-2.42.12.tar.xz"
fetch "libsigc++-3.6.0.tar.xz"        "https://download.gnome.org/sources/libsigc++/3.6/libsigc++-3.6.0.tar.xz"
fetch "glibmm-2.78.1.tar.xz"          "https://download.gnome.org/sources/glibmm/2.78/glibmm-2.78.1.tar.xz"
fetch "cairomm-1.18.0.tar.xz"         "https://cairographics.org/releases/cairomm-1.18.0.tar.xz"
fetch "pangomm-2.54.0.tar.xz"         "https://download.gnome.org/sources/pangomm/2.54/pangomm-2.54.0.tar.xz"
fetch "libxml2-2.12.9.tar.xz"         "https://download.gnome.org/sources/libxml2/2.12/libxml2-2.12.9.tar.xz"
fetch "libxslt-1.1.42.tar.xz"         "https://download.gnome.org/sources/libxslt/1.1/libxslt-1.1.42.tar.xz"
fetch "lcms2-2.16.tar.gz"             "https://github.com/mm2/Little-CMS/releases/download/lcms2.16/lcms2-2.16.tar.gz"
fetch "double-conversion-3.3.0.tar.gz" "https://github.com/google/double-conversion/archive/refs/tags/v3.3.0.tar.gz"
fetch "potrace-1.16.tar.gz"           "https://potrace.sourceforge.net/download/1.16/potrace-1.16.tar.gz"
fetch "gsl-2.8.tar.gz"                "https://ftp.gnu.org/gnu/gsl/gsl-2.8.tar.gz"

echo "All dependency tarballs downloaded to $DOWNLOADS_DIR"
