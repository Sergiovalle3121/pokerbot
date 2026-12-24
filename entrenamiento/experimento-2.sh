#!/usr/bin/env bash
# Uso: bash entrenamiento/experimento-2.sh <carpeta de partida> <carpeta nueva>
# Sigue el autojuego desde ese checkpoint.pt con más freno, de dos maneras: "azar" juega
# siempre con más variedad, e "iman" además se queda cerca de su propio promedio. Cada una
# hace 200 M de decisiones y luego se mide con un rival nuevo: unas cinco horas en total. Si
# se corta, repite el mismo comando y sigue donde se quedó.
set -euo pipefail
[ $# -eq 2 ] || { sed -n '2,6s/^# //p' "$0" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd) start=$(realpath -e "$1") out=$(realpath -m "$2")

arm() {
    local run=$out/$1
    shift
    if [ ! -e "$run/run.json" ]; then
        mkdir -p "$run/snapshots"
        cp "$here"/bot/snapshots/*.pt "$run/snapshots/"
        cp "$start/checkpoint.pt" "$start/run.json" "$run/"
    fi
    python -m pokerlab_training.selfplay.train --run-directory "$run" --resume \
        --until-rows 7.03e8 --learning-rate 2e-4 --final-learning-rate 2e-4 \
        --entropy 0.02 --final-entropy 0.02 "$@"
    bash "$here/rival.sh" "$run/checkpoint.pt" "$run-rival"
}

arm azar
arm iman --magnet 0.1
python "$here/medida.py" "$out"/*-rival
