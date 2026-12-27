#!/usr/bin/env python3
"""Uso: python entrenamiento/medida.py <carpeta de un rival>...

Lo que gana cada rival entre cinco copias de su objetivo, en ciegas grandes por cada 100
manos: la media entre sus 30 y 34.2 millones de decisiones, para que todos se comparen con
la misma práctica, y el último dato. Si siguió hasta 75.6, también la media desde 71.4: es la
que decide, porque con la mitad de práctica dos redes muy distintas pueden parecer iguales.
Si una vuelta se repitió tras un corte, cuenta la última.
Si sus mesas empiezan con menos jugadores (--seats), entre las copias que caben, y por separado; y
si no juega torneos (--cash), en partidas de ciegas fijas donde todos empiezan con 100 ciegas, o con
las que tocan para practicar, de 10 a 300, si entrenó con --random-start 1.

Debajo, de esas mismas vueltas, lo que gana según cuántos juegan la mano y con cuántas ciegas
grandes la empieza él, con su margen de 95 % y qué parte de las manos es. Ahí solo están las
manos en las que decidió algo, así que no suman exactamente lo de arriba.
"""

import json
import sys
from pathlib import Path

GAIN, CASH = "gain_target", ", sin torneo"
WINDOWS = (("", 30e6, 34.2e6), (", con el doble de práctica", 71.4e6, 75.6e6))
GROUPS = {
    "by_players": ("jugadores", {}),
    "by_stack": (
        "ciegas",
        {"up to 10": "hasta 10", "10 to 25": "10 a 25", "25 to 50": "25 a 50", "over 50": "más de 50"},
    ),
}


def joined(parts):
    """Las manos, la ganancia por cada 100 y su margen, de varios trozos de la ejecución."""
    hands = sum(part["hands"] for part in parts)
    gain = sum(part["hands"] * part["gain"] for part in parts) / max(hands, 1)
    margin = sum((part["hands"] * part["ci95"]) ** 2 for part in parts) ** 0.5 / max(hands, 1)
    return hands, 100 * gain, 100 * margin


def main(runs):
    for run in runs:
        lines = (Path(run) / "metrics.jsonl").read_text().splitlines()
        rows = {row["iteration"]: row for row in map(json.loads, lines)}
        gains = sorted({name for row in rows.values() for name in row if name.startswith(GAIN)})
        logged = [row for _, row in sorted(rows.items()) if gains and gains[0] in row]
        for practice, low, high in WINDOWS:
            window = [row for row in logged if low <= row["rows"] < high]
            if window or not practice:
                tell(f"{run}{practice}", gains, logged, window)


def tell(run, gains, logged, window):
    for name in gains or [GAIN]:
        mean = "todavía no se sabe"
        if window:
            mean = f"{100 * sum(row[name] for row in window) / len(window):.1f}"
        last = ""
        if logged:
            gain, millions = 100 * logged[-1][name], logged[-1]["rows"] / 1e6
            last = f" (último: {gain:.1f} con {millions:.1f} M)"
        _, *kind = name.removeprefix(GAIN).split("_")
        about = "".join(CASH if word == "cash" else f", mesas de {word}" for word in kind)
        print(f"{run}{about}: {mean}{last}")
    for group, (title, names) in GROUPS.items():
        known = [row[group] for row in window if group in row]
        if known:
            parts = {name: joined([row[name] for row in known]) for name in known[0]}
            total = max(sum(hands for hands, _, _ in parts.values()), 1)
            cells = [
                f"{names.get(name, name)}: {gain:+.1f} ±{margin:.1f} ({100 * hands / total:.0f} %)"
                for name, (hands, gain, margin) in parts.items()
            ]
            print(f"  {title:10s}" + " · ".join(cells))


if __name__ == "__main__":
    main(sys.argv[1:] or sys.exit(__doc__))
