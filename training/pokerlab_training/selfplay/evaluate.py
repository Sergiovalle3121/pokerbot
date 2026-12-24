"""Quick offline evaluation of a policy against fixed opponents.

This is the development yardstick. Promotion decisions still belong to the
frozen protocol in ``crates/poker-batch-eval``.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import torch

from .network import NetworkSpec, Policy
from .simulator import BASELINES, LEARNER, STYLES, Lineup, Simulator

ENTRY_FEE = 100.0


def load_policy(path: Path, spec: NetworkSpec, *, weights: str = "average") -> Policy:
    """Accepts a training checkpoint or a bare snapshot."""
    state = torch.load(path, map_location="cpu", weights_only=True)
    if "policy" in state and "layout_sha256" in state:
        spec = NetworkSpec(**state["spec"])
        state = state[weights]
    policy = Policy(spec)
    policy.load_state_dict(state)
    return policy.eval()


def frozen_protocol_lineups() -> dict[str, Lineup]:
    """The seven opponent groups of the frozen plan."""
    lineups = {name: Lineup((LEARNER, *([code] * 5))) for name, code in BASELINES.items()}
    mixed = ("nit", "tag", "lag", "calling_station", "shove_push_fold")
    lineups["mixed"] = Lineup((LEARNER, *(BASELINES[name] for name in mixed)))
    return lineups


def style_lineups() -> dict[str, Lineup]:
    lineups = {name: Lineup((LEARNER, *([code] * 5))) for name, code in STYLES.items()}
    mixed = ("solid", "loose_aggressive", "rock", "sticky_caller", "maniac")
    lineups["mixed_styles"] = Lineup((LEARNER, *(STYLES[name] for name in mixed)))
    return lineups


@torch.inference_mode()
def play(
    networks: Mapping[int, Policy],
    lineups: Mapping[str, Lineup],
    *,
    seconds: float,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
    odd_sizes: float = 0.0,
    greedy: bool = False,
) -> dict[str, dict[str, float]]:
    """Results of seat code 0 in every lineup."""
    names = list(lineups)
    noise = torch.Generator().manual_seed(seed)
    with Simulator(
        [lineups[name] for name in names],
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        odd_sizes=odd_sizes,
    ) as simulator:
        features = torch.from_numpy(simulator.features)
        actions = np.empty(tables, dtype=np.uint8)
        ignored = np.zeros(tables, dtype=np.float32)
        started = time.monotonic()
        while time.monotonic() - started < seconds:
            for slot, network in networks.items():
                selected = np.flatnonzero(simulator.policy == slot)
                if len(selected) == 0:
                    continue
                with torch.autocast("cpu", dtype=torch.bfloat16):
                    logits = network(features[torch.from_numpy(selected)])
                if not greedy:
                    logits = logits - torch.empty_like(logits).exponential_(generator=noise).log_()
                actions[selected] = logits.argmax(dim=-1).numpy()
            simulator.step(actions, ignored)
        if simulator.illegal_actions:
            raise RuntimeError("the policy chose an illegal action")
        tallies = simulator.tallies()
        return {
            name: summarise(simulator.tally(tallies, index, LEARNER))
            for index, name in enumerate(names)
        }


def summarise(tally: Mapping[str, float]) -> dict[str, float]:
    """Return on investment and prize equity per hand, with 95 % half-widths."""
    entries, hands = max(tally["tournaments"], 1.0), max(tally["hands"], 1.0)
    prize = tally["prize"] / entries
    prize_variance = max(tally["prize_squared"] / entries - prize**2, 0.0)
    gain = tally["gain"] / hands
    gain_variance = max(tally["gain_squared"] / hands - gain**2, 0.0)
    return {
        "tournaments": tally["tournaments"],
        "roi": prize / ENTRY_FEE - 1.0,
        "roi_ci95": 1.96 * math.sqrt(prize_variance / entries) / ENTRY_FEE,
        "wins": tally["wins"] / entries,
        "cashes": tally["cashes"] / entries,
        "bb_per_100": 100.0 * gain,
        "bb_per_100_ci95": 196.0 * math.sqrt(gain_variance / hands),
        "entered": tally["entered"] / hands,
        "raised": tally["raised"] / hands,
        "jammed": tally["jammed"] / hands,
        "bet_share": tally["later_bets"] / max(tally["later_actions"], 1.0),
        "fold_to_bet": tally["folded_to_bet"] / max(tally["faced_bet"], 1.0),
    }


def report(title: str, results: Mapping[str, Mapping[str, float]]) -> str:
    lines = [f"{title:24s} {'torneos':>8s} {'ROI':>16s} {'1.º':>6s} {'BB/100':>16s} {'juega':>6s} {'sube':>6s}"]
    for name, row in results.items():
        lines.append(
            f"{name:24s} {row['tournaments']:8.0f} "
            f"{100 * row['roi']:+7.1f}% ±{100 * row['roi_ci95']:5.1f} "
            f"{100 * row['wins']:5.1f}% "
            f"{row['bb_per_100']:+8.1f} ±{row['bb_per_100_ci95']:5.1f} "
            f"{100 * row['entered']:5.1f}% {100 * row['raised']:5.1f}%"
        )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot")
    parser.add_argument("--weights", choices=("average", "policy"), default="average")
    parser.add_argument("--seconds", type=float, default=30.0, help="per opponent group")
    parser.add_argument("--rival", type=Path, action="append", default=[], help="policy to face")
    parser.add_argument("--groups", choices=("all", "protocol", "styles", "rivals"), default="all")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--greedy", action="store_true")
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()

    checkpoint = torch.load(arguments.policy, map_location="cpu", weights_only=True)
    run = arguments.policy.parent
    if "spec" in checkpoint:
        spec = NetworkSpec(**checkpoint["spec"])
    else:
        spec = NetworkSpec(**json.loads((run.parent / "run.json").read_text())["spec"])
    policy = load_policy(arguments.policy, spec, weights=arguments.weights)
    output: dict[str, dict[str, dict[str, float]]] = {}
    options = {"seed": arguments.seed, "greedy": arguments.greedy}
    if arguments.groups in ("all", "protocol"):
        lineups = frozen_protocol_lineups()
        output["protocolo"] = play(
            {0: policy}, lineups, seconds=arguments.seconds, **options
        )
    if arguments.groups in ("all", "styles"):
        lineups = style_lineups()
        output["estilos"] = play({0: policy}, lineups, seconds=arguments.seconds, **options)
    for index, path in enumerate(arguments.rival):
        rival = load_policy(path, spec)
        lineups = {f"rival {path.stem}": Lineup((0, 1, 1, 1, 1, 1))}
        output[f"rival_{index}"] = play(
            {0: policy, 1: rival}, lineups, seconds=arguments.seconds, **options
        )
    for title, results in output.items():
        print(report(title, results), flush=True)
    if arguments.json:
        arguments.json.write_text(json.dumps(output, indent=2) + "\n")


if __name__ == "__main__":
    main()
