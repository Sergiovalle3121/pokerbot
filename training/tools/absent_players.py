#!/usr/bin/env python3
"""Whether a bot takes the blinds of the players who are not there.

Whoever leaves a table goes on losing blinds: the table checks or folds for it. A person sees
that soon, and from then on raises whenever only that seat is left to speak. This counts what
the bot does then, before the flop: nobody has entered, and everybody who is left to speak has
been dealt a dozen hands or more and has not entered in any of them.

    python training/tools/absent_players.py entrenamiento/bot/checkpoint.pt

First it sits with five who are not there, and then with one and four copies of itself.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import load_policy, never_bets, play  # noqa: E402
from pokerlab_training.selfplay.hands import blind_value  # noqa: E402
from pokerlab_training.selfplay.network import FOLD  # noqa: E402
from pokerlab_training.selfplay.people import CALL, OPPONENTS, Look  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import LEARNER, Lineup, Rows  # noqa: E402

ABSENT, COPY = 1, 2
TABLES = {
    "con cinco ausentes": (LEARNER, *(ABSENT,) * 5),
    "con un ausente y cuatro como él": (LEARNER, ABSENT, *(COPY,) * 4),
}
KNOWN = 12
"""Hands that somebody has to be dealt before it is said to be absent."""


def looks_absent(look: Look, slot: int) -> Tensor:
    """From what the network remembers of an opponent: enough hands, and none that it entered.
    The formulas are those of ``crates/poker-policy/src/memory.rs``."""
    share = look.seen("rival_read", 7, slot) / 255
    hands = 15 * share / (1 - share)
    entered = look.seen("rival_read", 0, slot) / 255 * (hands + 6) - 0.30 * 6
    return (hands > KNOWN - 0.5) & (entered < 0.5)


def only_absent_left(look: Look) -> Tensor:
    """Nobody has entered, and those who are left to speak are not there."""
    left = torch.stack([look.flag("rival_to_act", 0, slot) for slot in range(OPPONENTS)])
    live = torch.stack([look.flag("rival_live", 0, slot) for slot in range(OPPONENTS)])
    away = torch.stack([looks_absent(look, slot) for slot in range(OPPONENTS)])
    start = (look.street == 0) & (look.raises == 0) & left.any(dim=0)
    return start & (live == left).all(dim=0) & (away | ~left).all(dim=0)


def note(rows: Rows) -> np.ndarray:
    """What the bot did each time, how many were left, and what a big blind was worth."""
    look = Look(torch.from_numpy(rows.features))
    there = np.flatnonzero(only_absent_left(look).numpy())
    here = Look(look.features[there])
    return np.column_stack((rows.action[there], here.count("still_to_act", 6), blind_value(here)))


@torch.inference_mode()
def count(bot: Player, *, tournaments: int, threads: int, seed: int) -> dict[str, np.ndarray]:
    found = {}
    players = {LEARNER: bot, ABSENT: never_bets, COPY: bot}
    for name, codes in TABLES.items():
        noted: list[np.ndarray] = []
        play(
            players,
            {name: Lineup(codes)},
            tournaments=tournaments,
            threads=threads,
            seed=seed,
            rows=lambda rows, noted=noted: noted.append(note(rows)),
        )
        found[name] = np.concatenate(noted)
    return found


def report(found: Mapping[str, np.ndarray]) -> str:
    lines = []
    for name, rows in found.items():
        for title, some in (
            ("en total", rows),
            ("si queda uno", rows[rows[:, 1] == 1]),
            ("si quedan más", rows[rows[:, 1] > 1]),
        ):
            if not len(some):
                continue
            raises = (some[:, 0] > CALL).mean()
            error = 1.96 * np.sqrt(raises * (1 - raises) / len(some))
            lines.append(
                f"{name}, {title}: sube el {100 * raises:.1f} % (±{100 * error:.1f}) de "
                f"{len(some):,} veces; paga el {100 * (some[:, 0] == CALL).mean():.1f} % y se "
                f"retira el {100 * (some[:, 0] == FOLD).mean():.1f} %"
            )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument("--tournaments", type=int, default=2000, help="at each table")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    bot, _ = load_policy(options.policy)
    print(
        report(
            count(bot, tournaments=options.tournaments, threads=options.threads, seed=options.seed)
        )
    )


if __name__ == "__main__":
    main()
