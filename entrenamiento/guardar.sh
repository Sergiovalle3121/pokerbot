#!/usr/bin/env bash
# Uso: bash entrenamiento/guardar.sh <carpeta de la ejecución> <nombre> "<mensaje>" [opción]
# Copia una ejecución a entrenamiento/<nombre> y la sube en tu rama con ese mensaje de
# commit. Sirve también con el entrenamiento en marcha: guarda su último punto de control.
# Sin opción guarda lo necesario para seguir entrenándola (23 MB; un rival, 37). Opciones:
#   --ligero     solo la red que juega (3 MB): basta para medirla o tenerla de rival
#   --versiones  además, sus versiones anteriores (3 MB cada una)
set -euo pipefail
stop() { echo "$1" >&2; exit 2; }
[ $# -ge 3 ] || stop "$(sed -n '2,8s/^# //p' "$0")"
run=$(realpath -e "$1") name=$2 message=$3 option=${4:-}
[[ $name =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || stop "Nombre no válido: $name"
[[ $option =~ ^(|--ligero|--versiones)$ ]] || stop "Opción desconocida: $option"
[ -e "$run/checkpoint.pt" ] || stop "Esa ejecución todavía no tiene checkpoint.pt: espera a que guarde el primero."
cd "$(dirname "$0")"
branch=$(git symbolic-ref --short HEAD) || stop "Ponte antes en tu rama."
[ "$branch" != master ] || stop "Estás en master. Cambia antes a tu rama."

mkdir -p "$name"
cp "$run/run.json" "$name/"
[ ! -e "$run/metrics.jsonl" ] || cp "$run/metrics.jsonl" "$name/"
if [ "$option" = --ligero ]; then
    python - "$run/checkpoint.pt" "$name/snapshots" <<'PY'
import sys
from pathlib import Path
import torch
state = torch.load(sys.argv[1], map_location="cpu", weights_only=True)
folder = Path(sys.argv[2])
folder.mkdir(exist_ok=True)
torch.save(state["average"], folder / f"{state['progress']['iteration']:06d}.pt")
PY
else
    # El entrenador cambia este archivo de una sola vez, así que nunca se copia a medias.
    cp "$run/checkpoint.pt" "$name/"
    # Un rival no puede seguir sin la red, o las dos, contra las que juega.
    for target in "$run"/target*.pt; do [ ! -e "$target" ] || cp "$target" "$name/"; done
fi
if [ "$option" = --versiones ]; then
    mkdir -p "$name/snapshots"
    cp --update=none "$run"/snapshots/*.pt "$name/snapshots/"
fi

git add -- "$name" README.md
git diff --cached --quiet -- "$name" README.md || git commit --quiet -m "$message" -- "$name" README.md
for wait in 0 5 15 45; do
    sleep "$wait"
    if git push --quiet -u origin "$branch"; then
        echo "Guardado en entrenamiento/$name ($(du -sh "$name" | cut -f1)) y subido a $branch: $(git log -1 --format='%h %s')"
        exit 0
    fi
done
stop "Quedó en un commit de este equipo, pero no se pudo subir. Repite: git push -u origin $branch"
