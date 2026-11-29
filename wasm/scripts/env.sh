#!/usr/bin/env bash
# Shared environment for Inkscape WebAssembly cross-compilation.
set -euo pipefail

WASM_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$WASM_ROOT/.." && pwd)"

export WASM_ROOT REPO_ROOT
export DOWNLOADS_DIR="$WASM_ROOT/downloads"
export SRC_DEPS_DIR="$WASM_ROOT/src-deps"
export BUILD_DEPS_DIR="$WASM_ROOT/build-deps"
export SYSROOT="$WASM_ROOT/sysroot"
export HOST_TOOLS="$WASM_ROOT/.host-tools"

mkdir -p "$DOWNLOADS_DIR" "$SRC_DEPS_DIR" "$BUILD_DEPS_DIR" "$SYSROOT/lib/pkgconfig" "$HOST_TOOLS/bin"

# Activate Emscripten SDK
source "$WASM_ROOT/.emsdk/emsdk_env.sh" >/dev/null 2>&1

export PATH="$WASM_ROOT/.venv/bin:$HOST_TOOLS/bin:$PATH"
export PKG_CONFIG_LIBDIR="$SYSROOT/lib/pkgconfig:$SYSROOT/share/pkgconfig"
export PKG_CONFIG_PATH="$PKG_CONFIG_LIBDIR"
export PKG_CONFIG_SYSROOT_DIR=""

export NPROC="$(nproc)"
export CCACHE_DISABLE=1
export MESON_EMSCRIPTEN_NO_THREADS=1

# Common Emscripten C/C++ flags for static libraries in sysroot
# Native -fwasm-exceptions + -sSUPPORT_LONGJMP=wasm + -msimd128 + -O3 for high performance & tiny JS glue.
export WASM_CFLAGS="-O3 -msimd128 -sSUPPORT_LONGJMP=wasm -I$SYSROOT/include -Wno-counter-extension"
export WASM_CXXFLAGS="-O3 -msimd128 -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -I$SYSROOT/include"
export WASM_LDFLAGS="-L$SYSROOT/lib"

# Generate Meson cross-file for Emscripten wasm32
export MESON_CROSS_FILE="$BUILD_DEPS_DIR/emscripten-cross.ini"
cat > "$MESON_CROSS_FILE" <<EOF
[binaries]
c = '$(which emcc)'
cpp = '$(which em++)'
ar = '$(which emar)'
ranlib = '$(which emranlib)'
strip = 'true'
pkg-config = '$(which pkg-config)'
cmake = '$(which cmake)'

[built-in options]
c_args = ['-O3', '-msimd128', '-sSUPPORT_LONGJMP=wasm', '-I$SYSROOT/include', '-Wno-unused-command-line-argument', '-Wno-counter-extension']
cpp_args = ['-O3', '-msimd128', '-fwasm-exceptions', '-sSUPPORT_LONGJMP=wasm', '-I$SYSROOT/include', '-Wno-unused-command-line-argument']
c_link_args = ['-L$SYSROOT/lib', '-sSUPPORT_LONGJMP=wasm', '-Wno-unused-command-line-argument']
cpp_link_args = ['-L$SYSROOT/lib', '-fwasm-exceptions', '-sSUPPORT_LONGJMP=wasm', '-Wno-unused-command-line-argument']
default_library = 'static'
buildtype = 'release'

[properties]
needs_exe_wrapper = true
pkg_config_libdir = '$SYSROOT/lib/pkgconfig:$SYSROOT/share/pkgconfig'
growing_stack = false
have_c99_vsnprintf = true
have_c99_snprintf = true
have_unix98_printf = true
va_val_copy = true
have_proc_self_cmdline = false
have_strlcpy = true

[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
EOF
