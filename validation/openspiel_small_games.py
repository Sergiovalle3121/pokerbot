#!/usr/bin/env python3
"""Validate CFR+ convergence on small poker games with OpenSpiel.

This is deliberately separate from SNG6 training: Kuhn and Leduc are small,
two-player, zero-sum diagnostics where exact exploitability is computable.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import platform
import time

import pyspiel
from open_spiel.python.algorithms import cfr, exploitability


def solve(game_name: str, iterations: int, maximum_exploitability: float) -> dict[str, object]:
    game = pyspiel.load_game(game_name)
    solver = cfr.CFRPlusSolver(game)
    started = time.perf_counter()
    for _ in range(iterations):
        solver.evaluate_and_update_policy()
    value = float(exploitability.exploitability(game, solver.average_policy()))
    return {
        "game": game_name,
        "algorithm": "CFR+",
        "iterations": iterations,
        "exploitability": value,
        "maximumExploitability": maximum_exploitability,
        "passed": value <= maximum_exploitability,
        "elapsedSeconds": time.perf_counter() - started,
    }


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--kuhn-iterations", type=int, default=2_000)
    result.add_argument("--leduc-iterations", type=int, default=200)
    result.add_argument("--output", type=Path)
    return result


def main() -> int:
    arguments = parser().parse_args()
    if arguments.kuhn_iterations <= 0 or arguments.leduc_iterations <= 0:
        raise SystemExit("iteration counts must be positive")
    checks = [
        solve("kuhn_poker", arguments.kuhn_iterations, 0.01),
        solve("leduc_poker", arguments.leduc_iterations, 0.10),
    ]
    report = {
        "schemaVersion": 1,
        "scope": "small_two_player_zero_sum_diagnostic_only",
        "openSpielVersion": getattr(pyspiel, "__version__", "2.0.1"),
        "pythonVersion": platform.python_version(),
        "checks": checks,
        "passed": all(bool(check["passed"]) for check in checks),
    }
    encoded = json.dumps(report, indent=2, sort_keys=True)
    print(encoded)
    if arguments.output:
        arguments.output.parent.mkdir(parents=True, exist_ok=True)
        arguments.output.write_text(encoded + "\n", encoding="utf-8")
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
