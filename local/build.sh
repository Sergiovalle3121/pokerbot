#!/usr/bin/env bash
# Construye local/bot.wasm: el bot entero, con la última ronda calculada, para Node.
# Uso: bash local/build.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

[ -d "$(rustc --print target-libdir --target wasm32-unknown-unknown)" ] || rustup target add wasm32-unknown-unknown
target=${CARGO_TARGET_DIR:-target}
# Sin las rutas de este equipo, el mismo código da los mismos bytes en cualquier carpeta.
export CARGO_ENCODED_RUSTFLAGS="-Ctarget-feature=+simd128"$'\x1f'"--remap-path-prefix=$PWD=pokerbot"$'\x1f'"--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo"
cargo build --release --locked --package poker-local --lib --target wasm32-unknown-unknown
install -m 644 "$target/wasm32-unknown-unknown/release/poker_local.wasm" local/bot.wasm
ls -l local/bot.wasm
