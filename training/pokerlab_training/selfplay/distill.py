"""One network that plays the average of several versions of a run.

Self-play circles: each version closes the last leak and opens another. Here a
version drawn at random plays every seat, and one network learns the probabilities
of whoever is deciding. The positions come from that very play, so a version counts
where it really arrives. That is what averaging strategies means; averaging weights
is something else. If the run did not play tournaments (``--cash``), nor do they here, and as
many tables have an ante (``--ante-share``).

``--river-rule`` teaches the network what the versions never learned: they play with a
rule of ``river_rule.py``, which does not fold good hands to a bet on the river. Among
themselves they hardly ever bet several pots there, as a rival does, so ``--river-bets``
makes them: that bet is not learned, only the answer to it.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections.abc import Iterator, Sequence
from pathlib import Path

import numpy as np
import torch

from .network import ACTION_COUNT, ILLEGAL_LOGIT, NetworkSpec, Policy, half_precision, legal_mask
from .river_rule import FOLD, RULES, forbidden_folds, river_duels
from .simulator import OTHER_INPUTS, SEATS, Lineup, Simulator
from .train import CASH_TABLES

BLOCK = 262_144
"""Positions played, then learned from once, in random order."""
SITTING = 4
"""Blocks before other versions sit down: changing in mid-hand blurs the average."""
BIG_BETS = (0.0,) * 6 + (1.0, 1.0, 1.0, 3.0)
"""How a bet made for practice is drawn: a pot, a pot and a half, two pots or, half of the
times that it can be, all the chips, which is the only way to bet more than two pots."""


def dealt(versions: Sequence[Path], random: np.random.Generator) -> Iterator[Path]:
    """The versions like a deck that is shuffled again when it runs out: all play as much."""
    while True:
        for index in random.permutation(len(versions)):
            yield versions[index]


def distil(
    start: Path,
    versions: list[Path],
    output: Path,
    *,
    decisions: float = 6e7,
    width: int | None = None,
    river_rule: str = "",
    rule_weight: float = 1.0,
    river_bets: float = 0.0,
    learning_rate: float = 5e-4,
    minibatch: int = 8192,
    tables: int = 6144,
    threads: int = 4,
    seed: int = 1,
) -> float:
    """Writes a run directory and returns the last mean distance to the versions.

    With ``river_rule`` the versions play with that rule, and every answer to a bet it is
    about counts ``rule_weight`` times, on both sides of the limit: they are few.
    ``river_bets`` is the share of the chances to bet a pot or more on the river, against a
    single opponent, in which a version is made to.
    """
    if river_bets and not river_rule:
        raise ValueError("bets made for practice teach nothing without the rule")
    torch.set_num_threads(threads)
    torch.manual_seed(seed)
    random = np.random.default_rng(seed)
    state = torch.load(start, map_location="cpu", weights_only=True)
    old = NetworkSpec(**state["spec"])
    spec = NetworkSpec(**{**state["spec"], "policy_width": width or old.policy_width})
    student = Policy(spec)
    if spec == old:
        student.load_state_dict(state["average"])
    optimizer = torch.optim.Adam(student.parameters(), lr=learning_rate, eps=1e-5)
    fresh_optimizer = optimizer.state_dict()
    seats, deck = [Policy(old).eval() for _ in range(SEATS)], dealt(versions, random)
    lineups = [Lineup(tuple(range(SEATS)))]
    if state["config"].get("cash"):
        # Six sit at a time, and each plays as much as the others at the small tables too.
        lineups = [
            Lineup(tuple((first + place) % SEATS for place in range(players)), share / SEATS, True)
            for players, share in CASH_TABLES.items()
            for first in range(SEATS)
        ]
    steps = -(-min(BLOCK, int(decisions)) // tables)
    blocks, began, mean = max(1, round(decisions / (steps * tables))), time.monotonic(), 0.0
    with Simulator(
        lineups,
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        random_start=state["config"]["random_start"],
        ante_share=state["config"].get("ante_share", 0.0),
    ) as simulator:
        if state["layout_sha256"] != simulator.layout_sha256:
            raise SystemExit(f"{start} {OTHER_INPUTS}")
        shown = torch.from_numpy(simulator.features)
        rule = forbidden_folds(simulator.feature_names, river_rule) if river_rule else None
        duels = river_duels(simulator.feature_names)
        sizes = torch.tensor(BIG_BETS)
        actions = np.empty(tables, np.uint8)
        ignored = np.zeros(tables, np.float32)
        for block in range(blocks):
            if block % SITTING == 0:
                for network in seats:
                    network.load_state_dict(torch.load(next(deck), weights_only=True))
            features = torch.empty((steps, *shown.shape), dtype=torch.uint8)
            wanted = torch.empty((steps, tables, ACTION_COUNT))
            asked = torch.zeros((steps, tables), dtype=torch.bool)
            forbidden = torch.zeros((steps, tables), dtype=torch.bool)
            made = torch.zeros((steps, tables), dtype=torch.bool)
            with torch.inference_mode(), half_precision():
                for step in range(steps):
                    features[step] = shown
                    for seat, network in enumerate(seats):
                        here = torch.from_numpy(np.flatnonzero(simulator.policy == seat))
                        if len(here):
                            wanted[step, here] = network(shown[here]).log_softmax(dim=-1)
                    if rule is not None:
                        asked[step], forbidden[step] = rule(shown)
                        answers = wanted[step, forbidden[step]]
                        answers[:, FOLD] = ILLEGAL_LOGIT
                        wanted[step, forbidden[step]] = answers.log_softmax(dim=-1)
                    noise = torch.empty_like(wanted[step]).exponential_().log_()
                    chosen = (wanted[step] - noise).argmax(dim=-1)
                    if river_bets:
                        can = legal_mask(shown) * sizes
                        made[step] = (
                            duels(shown)
                            & ~asked[step]
                            & (can.sum(dim=-1) > 0)
                            & (torch.rand(tables) < river_bets)
                        )
                        if made[step].any():
                            chosen[made[step]] = torch.multinomial(can[made[step]], 1)[:, 0]
                    actions[:] = chosen.numpy()
                    simulator.step(actions, ignored)
            features, wanted = features.flatten(0, 1), wanted.flatten(0, 1)
            forbidden = forbidden.flatten()
            weights = 1.0 + (rule_weight - 1.0) * asked.flatten().float()
            weights[made.flatten()] = 0.0
            pace = 0.02 + 0.98 * math.cos(0.5 * math.pi * block / blocks) ** 2
            for group in optimizer.param_groups:
                group["lr"] = learning_rate * pace
            distances, folds = [], []
            for index in torch.randperm(len(features)).split(minibatch):
                batch, target = features[index], wanted[index]
                with half_precision():
                    played = student(batch).log_softmax(dim=-1)
                distance = (target.exp() * (target - played)).masked_fill(~legal_mask(batch), 0.0)
                distance = distance.sum(dim=-1)
                loss = (distance * weights[index]).mean()
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                optimizer.step()
                distances.append(float(distance.detach().mean()))
                folds.append(played.detach()[forbidden[index], FOLD].exp())
            mean = float(np.mean(distances))
            if block % 10 == 9 or block == blocks - 1:
                line = {"decisions": (block + 1) * steps * tables, "distance": round(mean, 4)}
                if rule is not None:
                    # How many decisions answer a bet of the rule, and how often the network
                    # still folds what the rule never folds.
                    line["answers_to_big_bets"] = round(float(asked.float().mean()), 4)
                    line["folds_against_the_rule"] = round(float(torch.cat(folds).mean()), 4)
                print(json.dumps(line | {"seconds": round(time.monotonic() - began)}), flush=True)
        if simulator.illegal_actions:
            raise RuntimeError("a version chose an illegal action")
    state["spec"] = spec.to_json()
    state["config"]["policy_width"] = spec.policy_width
    state["policy"] = state["average"] = student.state_dict()
    state["policy_optimizer"] = fresh_optimizer
    output.mkdir(parents=True)
    torch.save(state, output / "checkpoint.pt")
    run = {name: state[name] for name in ("config", "spec", "layout_sha256")}
    (output / "run.json").write_text(json.dumps(run, indent=2) + "\n")
    return mean


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("start", type=Path, help="checkpoint with the critic and the first weights")
    parser.add_argument("versions", type=Path, nargs="+", help="snapshots, all counted alike")
    parser.add_argument("--output", type=Path, required=True, help="new run directory")
    parser.add_argument("--decisions", type=float, default=6e7)
    parser.add_argument("--width", type=int, help="of the new network; the old one by default")
    parser.add_argument(
        "--river-rule",
        choices=RULES,
        default="",
        help="the versions do not fold good hands to a bet on the river",
    )
    parser.add_argument(
        "--rule-weight",
        type=float,
        default=1.0,
        help="how many decisions each answer to such a bet counts as",
    )
    parser.add_argument(
        "--river-bets",
        type=float,
        default=0.0,
        help="share of the chances to bet big on the river that a version is made to take",
    )
    parser.add_argument("--threads", type=int, default=4)
    arguments = parser.parse_args()
    if arguments.river_bets and not arguments.river_rule:
        parser.error("--river-bets needs --river-rule")
    distil(**vars(arguments))


if __name__ == "__main__":
    main()
