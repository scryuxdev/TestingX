#!/usr/bin/env bash
# Compila cpp-math a WebAssembly (wasm32-unknown-unknown, freestanding).
# Requiere clang con target wasm (o el clang de wasi-sdk):
#   WASI_CLANG=/ruta/wasi-sdk-25.0/bin/clang bash build.sh
set -e
cd "$(dirname "$0")"

CLANG="${WASI_CLANG:-clang}"

"$CLANG" --target=wasm32-unknown-unknown -O2 -nostdlib \
  -fno-exceptions -fno-rtti -fno-threadsafe-statics \
  -Wl,--no-entry -Wl,--export-all -Wl,--initial-memory=262144 \
  mathcore.cpp -o cpp_math.wasm

echo "OK -> native-wasm/cpp-math/cpp_math.wasm"
