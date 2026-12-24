#!/usr/bin/env python3
"""Uso: python entrenamiento/medida.py <carpeta de un rival>...

Lo que gana cada rival entre cinco copias de su objetivo, en ciegas grandes por cada 100
manos: la media entre sus 30 y 34.2 millones de decisiones, para que todos se comparen con
la misma práctica, y el último dato.
"""

import json
import sys
from pathlib import Path

for run in sys.argv[1:] or sys.exit(__doc__):
    rows = map(json.loads, (Path(run) / "metrics.jsonl").read_text().splitlines())
    gains = [(row["rows"] / 1e6, 100 * row["gain_target"]) for row in rows if "gain_target" in row]
    window = [gain for millions, gain in gains if 30 <= millions < 34.2]
    mean = f"{sum(window) / len(window):.1f}" if window else "todavía no se sabe"
    last = f" (último: {gains[-1][1]:.1f} con {gains[-1][0]:.1f} M)" if gains else ""
    print(f"{run}: {mean}{last}")
