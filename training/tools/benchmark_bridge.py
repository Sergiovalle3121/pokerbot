"""Mide el rendimiento real del puente motor<->entrenamiento.

Aisla el costo del protocolo JSON sincronico sobre stdin/stdout que usa
`pokerlab_training.engine_bridge`, sin PyTorch ni red neuronal de por medio.
El numero que produce es el techo absoluto del entrenamiento actual: ninguna
configuracion de PPO puede superarlo, porque cada decision exige un
round-trip contra el subproceso.

Uso:
    python training/tools/benchmark_bridge.py [--seconds 10] [--driver RUTA]
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

STYLES = ["random", "nit", "tag", "lag", "calling_station", "shove"]


def resolve_driver(explicit: str | None) -> Path:
    if explicit:
        candidate = Path(explicit)
        if candidate.is_file():
            return candidate
        raise SystemExit(f"driver no encontrado: {candidate}")
    name = "poker_training_driver.exe" if os.name == "nt" else "poker_training_driver"
    root = Path(__file__).resolve().parents[2]
    for profile in ("release", "debug"):
        candidate = root / "target" / profile / name
        if candidate.is_file():
            return candidate
    raise SystemExit("compila primero: cargo build --release --bins")


class Bridge:
    def __init__(self, driver: Path) -> None:
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        self.process = subprocess.Popen(
            [str(driver)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            creationflags=flags,
        )

    def send(self, payload: dict) -> dict:
        assert self.process.stdin and self.process.stdout
        self.process.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("el driver cerro la salida")
        return json.loads(line)

    def close(self) -> None:
        try:
            self.send({"op": "close"})
        except Exception:
            pass
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=float, default=10.0)
    parser.add_argument("--driver", default=None)
    args = parser.parse_args()

    driver = resolve_driver(args.driver)
    bridge = Bridge(driver)

    decisions = 0
    tournaments = 0
    latencies: list[float] = []
    seed = 20260819

    try:
        deadline = time.perf_counter() + args.seconds
        state = bridge.send({"op": "reset", "seed": seed, "baseline_styles": STYLES})
        tournaments += 1

        while time.perf_counter() < deadline:
            if state.get("done"):
                seed += 1_000_003
                state = bridge.send({"op": "reset", "seed": seed, "baseline_styles": STYLES})
                tournaments += 1
                continue
            start = time.perf_counter()
            state = bridge.send({"op": "baseline_step"})
            latencies.append(time.perf_counter() - start)
            decisions += 1
            if not state.get("ok", True):
                raise RuntimeError(f"driver reporto error: {state.get('error')}")
    finally:
        bridge.close()

    elapsed = sum(latencies)
    if not latencies:
        print("sin muestras")
        return 1

    ordered = sorted(latencies)
    per_second = decisions / elapsed
    report = {
        "driver": str(driver),
        "decisions": decisions,
        "tournaments": tournaments,
        "wall_seconds": round(elapsed, 3),
        "decisions_per_second": round(per_second, 1),
        "latency_ms": {
            "mean": round(statistics.fmean(latencies) * 1000, 4),
            "p50": round(ordered[len(ordered) // 2] * 1000, 4),
            "p99": round(ordered[min(len(ordered) - 1, int(len(ordered) * 0.99))] * 1000, 4),
        },
    }

    # La liga PFSP pide 10M de decisiones por snapshot y 8 snapshots minimos.
    league_decisions = 80_000_000
    report["league_minimum_decisions"] = league_decisions
    report["league_hours_at_this_rate"] = round(league_decisions / per_second / 3600, 1)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
