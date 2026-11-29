#!/usr/bin/env bash
# Configure and build the headless Inkscape WebAssembly core module.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/env.sh"

BUILD_DIR="$WASM_ROOT/build-inkscape"

emcmake cmake -S "$WASM_ROOT" -B "$BUILD_DIR" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DWASM_SYSROOT="$SYSROOT" \
    -DCMAKE_PREFIX_PATH="$SYSROOT" \
    -DCMAKE_FIND_ROOT_PATH="$SYSROOT" \
    -DCMAKE_C_FLAGS="$WASM_CFLAGS" \
    -DCMAKE_CXX_FLAGS="$WASM_CXXFLAGS"

cmake --build "$BUILD_DIR" -j"$NPROC"
ls -lh "$WASM_ROOT/demo/inkscape-core."*
