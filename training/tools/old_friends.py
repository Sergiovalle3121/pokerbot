#!/usr/bin/env python3
"""What it would be worth to remember people from one night to the next.

The bot begins every tournament as if it had never seen anybody. This plays the same ones with
three memories: its own; none at all; and one that knows from the first hand what it usually
remembers of each person at the end of a long tournament. What the last one wins over the first
is what it would be worth to keep it.

    python training/tools/old_friends.py entrenamiento/autojuego-promedio/checkpoint.pt

It sits with five of the same person of ``people.py`` and makes the small bet of ``reads.py``,
which goes by the same memory. The cards are the same in the three, and so is the luck of
whoever decides. The network plays the river too: nothing here works it out.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from absent_players import GROUPS, TABLES, Luck  # noqa: E402
from coin_tricks import NINE  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy, play_out  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
from pokerlab_training.selfplay.people import (  # noqa: E402
    ODD_SIZES,
    PEOPLE,
    UNKNOWN,
    Look,
    person,
    remembering,
)
from pokerlab_training.selfplay.reads import bets_small, seen_of_each  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    TALLY_FIELDS,
    Lineup,
    Simulator,
)

OTHER = 1
LONG = 75
"""A tournament is long after so many hands. The bot plays 55 in a usual one."""
OWN, NONE, KEPT = "la suya", "ninguna", "de otras noches"
APART = 1_000_003
"""Between the seeds of two sets of tournaments that have nothing to do with each other."""

Memory = Callable[[Tensor], Tensor]
"""What the bot sees, from what a network does."""


@torch.inference_mode()
def play(
    bot: Player,
    name: str,
    memory: Memory | None,
    *,
    tournaments: int,
    threads: int,
    seed: int,
    watch: Callable[[Look], None] | None = None,
) -> np.ndarray:
    """What the bot does in each group of tables, as in ``TALLY_FIELDS``, against five of them.
    ``watch`` sees all its decisions as they are."""
    other = person(name)

    def answers(features: Tensor, punished: Tensor) -> Tensor:
        """The bot's own."""
        if watch is not None:
            watch(Look(features))
        if memory is not None:
            features = memory(features)
        return bets_small(features, bot(features), punished)

    def part(tables: int, seed: int) -> list[list[float]]:
        luck = Luck(tables)

        def decide(simulator: Simulator, actions: np.ndarray) -> None:
            asked = np.flatnonzero(simulator.policy != IDLE)
            draws, its = luck(simulator, asked), simulator.policy[asked] == LEARNER
            for where, own in ((its, True), (~its, False)):
                if not where.any():
                    continue
                rows = asked[where]
                features = torch.from_numpy(simulator.features[rows])
                punished = torch.from_numpy(simulator.punished[rows])
                with half_precision():
                    logits = answers(features, punished) if own else other(features)
                actions[rows] = (logits.float() + draws[where]).argmax(dim=-1).numpy()

        lineups = [Lineup((LEARNER, *(OTHER,) * 5))] * min(GROUPS, tables)
        options = {"tables": tables, "threads": threads, "seed": seed, "odd_sizes": ODD_SIZES}
        with Simulator(lineups, quota=1, collect=False, **options) as simulator:
            play_out(simulator, {}, change=decide)
            tallies = simulator.tallies()
            groups = [simulator.tally(tallies, group, LEARNER) for group in range(len(lineups))]
        return [list(group.values()) for group in groups]

    parts = [
        part(min(TABLES, tournaments - begun), seed + begun)
        for begun in range(0, tournaments, TABLES)
    ]
    return np.concatenate(parts)


def usual(bot: Player, name: str, **options: int) -> tuple[int, ...]:
    """The eight numbers that a network remembers of somebody in a long tournament."""
    total, times = np.zeros(len(UNKNOWN)), 0

    def watch(look: Look) -> None:
        nonlocal total, times
        reads = seen_of_each(look)
        late = reads[..., 7] >= round(255 * LONG / (LONG + 15))
        total, times = total + reads[late].sum(dim=0).numpy(), times + int(late.sum())

    play(bot, name, None, watch=watch, **options)
    if not times:
        raise ValueError(f"no tournament against {name} is so long")
    return tuple(round(number) for number in total / times)


def more(after: np.ndarray, before: np.ndarray | None = None) -> tuple[float, float]:
    """What it wins in 100 hands, or how much more than before, and the margin of 95 %. Each
    group has the same tournaments in both."""
    hands, gain = (TALLY_FIELDS.index(name) for name in ("hands", "gain"))
    found, apart = 0.0, np.zeros(len(after))
    for sign, groups in ((1, after), (-1, before)):
        if groups is not None:
            mean = groups[:, gain].sum() / groups[:, hands].sum()
            apart += sign * (groups[:, gain] - mean * groups[:, hands]) / groups[:, hands].sum()
            found += sign * mean
    return 100 * float(found), 196 * math.sqrt((apart**2).sum())


def together(parts: Sequence[tuple[float, float]]) -> tuple[float, float]:
    """The mean of some numbers that have nothing to do with each other, and its margin."""
    means, margins = zip(*parts)
    return sum(means) / len(parts), math.sqrt(sum(part**2 for part in margins)) / len(parts)


def shown(number: tuple[float, float]) -> str:
    return f"{number[0]:+.2f} ±{number[1]:.2f}"


def report(found: Mapping[str, Mapping[str, tuple[float, float]]]) -> str:
    """The table, with a last row for all of them."""
    rows = dict(found)
    if len(found) > 1:
        columns = next(iter(found.values()))
        rows["la media"] = {
            column: together([row[column] for row in found.values()]) for column in columns
        }
    lines = [
        f"{'ciegas por cada 100 manos':>28}  "
        + "  ".join(f"{one:>18}" for one in (OWN, NONE, KEPT))
    ]
    for name, row in rows.items():
        lines.append(f"{name:>28}  " + "  ".join(f"{shown(number):>18}" for number in row.values()))
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument("--person", action="append", choices=PEOPLE, help="if not, the nine")
    parser.add_argument("--tournaments", type=int, default=20_000, help="with each memory")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--json", type=Path)
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    bot, digest = load_policy(options.policy)
    found, kept = {}, {}
    for number, name in enumerate(options.person or NINE):
        seed = options.seed + 2 * number * APART
        sizes = {"tournaments": options.tournaments, "threads": options.threads, "seed": seed}
        few = {"tournaments": min(TABLES, options.tournaments), "seed": seed + APART}
        kept[name] = usual(bot, name, **sizes | few)
        own = play(bot, name, None, **sizes)
        found[name] = {
            OWN: more(own),
            NONE: more(play(bot, name, remembering(UNKNOWN), **sizes), own),
            KEPT: more(play(bot, name, remembering(kept[name]), **sizes), own),
        }
        print(f"{name}: {found[name]}; recuerda {kept[name]}", file=sys.stderr, flush=True)
    print("Lo que gana con su memoria, y cuánto más o menos con las otras dos:")
    print(report(found))
    if options.json:
        about = {"options": json.loads(json.dumps(vars(options), default=str)), "sha256": digest}
        text = json.dumps(about | {"reads": kept, "against": found}, indent=2, ensure_ascii=False)
        options.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
