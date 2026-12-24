#!/usr/bin/env bash
# Arranca PokerLab en Linux, también dentro de una sesión en la nube. Ctrl+C lo detiene.
# Uso: bash scripts/start-local.sh [modelo de models/, sin extensión]
set -euo pipefail
export POKERLAB_DATA_ROOT=$(realpath -m "${POKERLAB_DATA_ROOT:-$HOME/.local/share/pokerlab}")
cd "$(dirname "${BASH_SOURCE[0]}")/.."

model=${1:-sng6_selfplay_v1}
for file in "models/$model.onnx" "models/$model.manifest.json"; do
    [ -f "$file" ] || { echo "Falta $file." >&2; exit 1; }
done
for port in 3000 3030; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
        echo "El puerto $port ya está ocupado. No se inició ningún proceso." >&2
        exit 1
    fi
done

source scripts/onnxruntime-linux.sh
# npm escribe ese archivo al terminar de instalar. Si falta, la instalación quedó a medias.
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci
# Si la red falló un instante, npm da por buena una instalación sin alguno de los paquetes
# que la página necesita para compilar. Instalar otra vez añade solo lo que falte.
# Con «&&» en vez de «;», `set -e` seguiría adelante aunque esa instalación fallara.
npm run build || { npm install --no-save --no-audit --no-fund; npm run build; }
cargo build --release -p poker-server

mkdir -p "$POKERLAB_DATA_ROOT"
export POKERLAB_DB_PATH=$POKERLAB_DATA_ROOT/pokerlab.sqlite
export POKERLAB_ONNX_MODEL_PATH=models/$model.onnx
export POKERLAB_ONNX_MANIFEST_PATH=models/$model.manifest.json
"${CARGO_TARGET_DIR:-target}/release/pokerlab-server" &
engine=$!
node node_modules/vinext/dist/cli.js start --hostname 127.0.0.1 --port 3000 &
page=$!
trap 'kill "$engine" "$page" 2>/dev/null || true' EXIT

answers() { curl --silent --fail --noproxy '*' --output /dev/null "$1"; }
for _ in $(seq 60); do
    if answers http://127.0.0.1:3030/api/health && answers http://127.0.0.1:3000/; then
        echo "PokerLab está en http://127.0.0.1:3000. Solo se abre en este equipo, y en tu red local mientras tengas abierta una mesa con amigos. Ctrl+C lo detiene."
        wait -n "$engine" "$page" || true
        echo "PokerLab se detuvo." >&2
        exit 1
    fi
    kill -0 "$engine" 2>/dev/null && kill -0 "$page" 2>/dev/null || break
    sleep 0.5
done
echo "PokerLab no pudo iniciar." >&2
exit 1
