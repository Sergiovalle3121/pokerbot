"""Quick offline evaluation of a policy against fixed opponents.

This is the development yardstick. Promotion decisions still belong to the
frozen protocol in ``crates/poker-batch-eval``.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor

from .network import ILLEGAL_LOGIT, NetworkSpec, Policy, legal_mask
from .simulator import BASELINES, IDLE, LEARNER, STYLES, Lineup, Simulator, layout_sha256

ENTRY_FEE = 100.0
NEVER_BETS = "never-bets"
Player = Callable[[Tensor], Tensor]


def never_bets(features: Tensor) -> Tensor:
    """Checks for free and folds to any bet.

    Reckless opponents knock each other out while it waits, so it makes money
    without playing. Any other result has to be read against this one.
    """
    legal = legal_mask(features)
    logits = torch.full(legal.shape, ILLEGAL_LOGIT)
    logits[:, 1] = 0.0
    logits[legal[:, 0], 0] = -ILLEGAL_LOGIT
    return logits


def load_policy(path: Path, *, weights: str = "average") -> Policy:
    """Accepts a training checkpoint, or a snapshot, which holds nothing but
    weights and leaves the rest to its run."""
    state = torch.load(path, map_location="cpu", weights_only=True)
    if "spec" in state:
        about, state = state, state[weights]
    else:
        about = json.loads((path.parent.parent / "run.json").read_text())
    if about["layout_sha256"] != layout_sha256():
        raise RuntimeError(f"{path} was trained on a different feature layout")
    policy = Policy(NetworkSpec(**about["spec"]))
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
    networks: Mapping[int, Player],
    lineups: Mapping[str, Lineup],
    *,
    tournaments: int,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
    odd_sizes: float = 0.0,
    greedy: bool = False,
    minimum_probability: float = 0.0,
) -> dict[str, dict[str, float]]:
    """Results of seat code 0 in about ``tournaments`` per lineup.

    Every table plays the same number of tournaments to the end, so long ones
    are not left out. ``minimum_probability`` applies to seat code 0, as in the
    manifest of an exported model.
    """
    names = list(lineups)
    total = tournaments * len(names)
    each = math.ceil(total / tables)
    tables = math.ceil(total / each)
    noise = torch.Generator().manual_seed(seed)
    with Simulator(
        [lineups[name] for name in names],
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        odd_sizes=odd_sizes,
        quota=each,
    ) as simulator:
        features = torch.from_numpy(simulator.features)
        actions = np.empty(tables, dtype=np.uint8)
        ignored = np.zeros(tables, dtype=np.float32)
        while np.any(simulator.policy != IDLE):
            for slot, network in networks.items():
                selected = np.flatnonzero(simulator.policy == slot)
                if len(selected) == 0:
                    continue
                with torch.autocast("cpu", dtype=torch.bfloat16):
                    logits = network(features[torch.from_numpy(selected)])
                if slot == LEARNER and minimum_probability > 0.0:
                    rare = logits.softmax(dim=-1) < minimum_probability
                    logits = logits.masked_fill(rare, -math.inf)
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


def describe(path: Path, weights: str, greedy: bool, minimum_probability: float) -> dict[str, Any]:
    """Says exactly who was measured; ``publish`` compares it with the model."""
    if path == Path(NEVER_BETS):
        return {"name": NEVER_BETS}
    return {
        "checkpoint_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "weights": weights,
        "greedy": greedy,
        "minimum_probability": minimum_probability,
    }


def named_path(text: str) -> tuple[str, Path]:
    """``NAME=PATH``, or a path that is named after its run and its file."""
    name, separator, path = text.rpartition("=")
    if separator:
        return name, Path(path)
    file = Path(path).resolve()
    run = file.parent.parent if file.parent.name == "snapshots" else file.parent
    return f"{run.name}/{file.stem}", Path(path)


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
    parser.add_argument(
        "policy", type=Path, help=f"checkpoint or snapshot, or the word {NEVER_BETS}"
    )
    parser.add_argument("--weights", choices=("average", "policy"), default="average")
    parser.add_argument("--tournaments", type=int, default=3000, help="per lineup")
    parser.add_argument(
        "--rival",
        type=named_path,
        action="append",
        default=[],
        metavar="[NAME=]PATH",
        help="policy to face, five copies of it",
    )
    parser.add_argument("--groups", choices=("all", "protocol", "styles", "rivals"), default="all")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--greedy", action="store_true")
    parser.add_argument("--minimum-probability", type=float, default=0.0)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    rivals = dict(arguments.rival)
    if len(rivals) < len(arguments.rival):
        parser.error("two rivals have the same name; write them as NAME=PATH")

    policy: Player = never_bets
    if arguments.policy != Path(NEVER_BETS):
        policy = load_policy(arguments.policy, weights=arguments.weights)
    output: dict[str, dict[str, dict[str, float]]] = {}
    options = {
        "tournaments": arguments.tournaments,
        "seed": arguments.seed,
        "greedy": arguments.greedy,
        "minimum_probability": arguments.minimum_probability,
    }
    if arguments.groups in ("all", "protocol"):
        output["protocolo"] = play({0: policy}, frozen_protocol_lineups(), **options)
    if arguments.groups in ("all", "styles"):
        output["estilos"] = play({0: policy}, style_lineups(), **options)
    for name, path in rivals.items():
        lineups = {name: Lineup((0, 1, 1, 1, 1, 1))}
        rows = play({0: policy, 1: load_policy(path)}, lineups, **options)
        output.setdefault("rivales", {}).update(rows)
    for title, results in output.items():
        print(report(title, results), flush=True)
    if arguments.json:
        player = describe(
            arguments.policy, arguments.weights, arguments.greedy, arguments.minimum_probability
        )
        measured = {"player": player, "seed": arguments.seed, "results": output}
        arguments.json.write_text(json.dumps(measured, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
