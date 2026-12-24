#!/usr/bin/env bash
# Construye la versión del navegador en browser/site.
# Uso: bash browser/build.sh [modelo de models/, sin extensión]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
root=$(cd .. && pwd)

python3 prepare.py "${1:-sng6_selfplay_v1}"

# Rust solo trae de serie la biblioteca para el propio equipo.
[ -d "$(rustc --print target-libdir --target wasm32-unknown-unknown)" ] || rustup target add wasm32-unknown-unknown
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-target}
# Sin las rutas de este equipo, el mismo código da los mismos bytes en cualquier carpeta.
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$root=pokerbot"$'\x1f'"--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo"
cargo build --release --locked --target wasm32-unknown-unknown

"$root/node_modules/.bin/tsc" --project page
"$root/node_modules/.bin/vite" build page
install -m 644 "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/poker_web.wasm" site/engine.wasm

# El motor rechaza un bot que no es para él. Mejor saberlo aquí que en la página.
node --input-type=module --eval '
    import { readFileSync } from "node:fs";
    import { open } from "./page/wasm.js";
    await open(readFileSync("site/engine.wasm"));'
ls -l site
