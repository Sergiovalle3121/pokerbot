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
import sys
from collections.abc import Callable
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from absent_players import TABLES  # noqa: E402
from coin_tricks import NINE  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy  # noqa: E402
from pokerlab_training.selfplay.people import (  # noqa: E402
    PEOPLE,
    UNKNOWN,
    Look,
    remembering,
)
from pokerlab_training.selfplay.reads import seen_of_each  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from same_people import (  # noqa: E402
    APART,
    MEASURES,
    Number,
    betting_small,
    more,
    table,
    together,
)
from same_people import play as play_with  # noqa: E402

LONG = 75
"""A tournament is long after so many hands. The bot plays 55 in a usual one."""
OWN, NONE, KEPT = "la suya", "ninguna", "de otras noches"

Memory = Callable[[Tensor], Tensor]
"""What the bot sees, from what a network does."""


def play(
    bot: Player,
    name: str,
    memory: Memory | None,
    *,
    watch: Callable[[Look], None] | None = None,
    **options: int,
) -> np.ndarray:
    """What the bot does in each group of tables, as in ``TALLY_FIELDS``, against five of them.
    ``watch`` sees all its decisions as they are."""
    answers = betting_small(bot)

    def with_memory(features: Tensor, punished: Tensor) -> Tensor:
        return answers(memory(features) if memory is not None else features, punished)

    return play_with(with_memory, (name,), watch=watch, **options)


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
    found: dict[str, dict[str, dict[str, Number]]] = {}
    kept = {}
    for number, name in enumerate(options.person or NINE):
        seed = options.seed + 2 * number * APART
        sizes = {"tournaments": options.tournaments, "threads": options.threads, "seed": seed}
        few = {"tournaments": min(TABLES, options.tournaments), "seed": seed + APART}
        kept[name] = usual(bot, name, **sizes | few)
        own = play(bot, name, None, **sizes)
        others = {
            column: play(bot, name, remembering(reads), **sizes)
            for column, reads in ((NONE, UNKNOWN), (KEPT, kept[name]))
        }
        found[name] = {
            measure: {OWN: more(own, None, measure)}
            | {column: more(groups, own, measure) for column, groups in others.items()}
            for measure in MEASURES
        }
        print(f"{name}: {found[name]}; recuerda {kept[name]}", file=sys.stderr, flush=True)
    print("Lo que gana con su memoria, y cuánto más o menos con las otras dos:")
    for measure in MEASURES:
        rows = {name: row[measure] for name, row in found.items()}
        if len(rows) > 1:
            rows["la media"] = {
                column: together([row[measure][column] for row in found.values()])
                for column in (OWN, NONE, KEPT)
            }
        print(table(measure, rows))
    if options.json:
        about = {"options": json.loads(json.dumps(vars(options), default=str)), "sha256": digest}
        text = json.dumps(about | {"reads": kept, "against": found}, indent=2, ensure_ascii=False)
        options.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
