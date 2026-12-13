#!/usr/bin/env bash
# Compila rust-core a WebAssembly (wasm32-unknown-unknown).
# Requisito unico: el target wasm de Rust:
#   rustup target add wasm32-unknown-unknown
# Usa cargo si esta disponible; si no, llama a rustc directamente
# (este crate no necesita cargo: un solo archivo, cero dependencias).
# Flags verificados: -C strip=debuginfo -C lto deja el modulo en ~1.8 KB.
set -e
cd "$(dirname "$0")"

if command -v cargo >/dev/null 2>&1 && [ -n "$CARGO_BUILD_TARGETS" -o -n "$HOME" ]; then
  if rustup target list --installed 2>/dev/null | grep -q wasm32-unknown-unknown; then
    cargo build --target wasm32-unknown-unknown --release
    cp target/wasm32-unknown-unknown/release/rust_core.wasm rust_core.wasm
    exit 0
  fi
fi

RUSTC="${RUSTC:-rustc}"
"$RUSTC" --crate-type cdylib --crate-name rust_core \
  --target wasm32-unknown-unknown \
  -C opt-level=z -C panic=abort -C strip=debuginfo -C lto \
  -o rust_core.wasm src/lib.rs

echo "OK -> native-wasm/rust-core/rust_core.wasm"
