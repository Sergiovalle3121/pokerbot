#!/usr/bin/env bash
# Uso: bash entrenamiento/rival.sh <checkpoint.pt> <carpeta nueva> [semilla] [decisiones] [opciones]
# Mide cuánto se le puede ganar a un bot: una copia suya entrena solo contra él, 37.8 M de
# decisiones (20 a 35 minutos), y al final se imprime cuánto le gana. Para decidir, pide 7.56e7:
# con la mitad, dos redes muy distintas pueden parecer iguales. Si se corta, repite el mismo
# comando y sigue donde se quedó. Las opciones son del entrenador y dicen cómo juega el
# bot que se mide: --target-river-rule river_rule.v2 le añade esa regla de la última ronda;
# --target-river-policy <checkpoint.pt>, otra red para la última ronda contra un solo rival;
# --target-small-bet, la apuesta pequeña de reads.py; --target-deep-patch, el remiendo del
# programa del dueño para las manos con muchas fichas, y --target-full-table, sin torneo, la mesa
# llena (con tres a cinco jugadores, como si fueran seis y los primeros se hubieran retirado). Con
# --strangers flexible no entrena contra el bot, que solo es por donde empieza, sino contra gente
# inventada de strangers.py.
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,13s/^# //p' "$0" >&2; exit 2; }
run=$2 start=(--against "$1" --seed "${3:-2}" "${@:5}")
[ ! -e "$run/checkpoint.pt" ] || start=(--resume)
python -m pokerlab_training.selfplay.train --run-directory "$run" "${start[@]}" \
    --until-rows "${4:-3.78e7}"
python "$(dirname "$0")/medida.py" "$run"
