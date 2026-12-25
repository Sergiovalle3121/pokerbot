#!/usr/bin/env python3
"""Whether a bot takes the blinds of the players who are not there, and what it wins with that.

Whoever leaves a table goes on losing blinds: the table checks or folds for it. A person sees
that soon, and from then on raises whenever only that seat is left to speak. This counts what
the bot does in the decisions of ``absent_rule.py``: before the flop, nobody has entered, and
everybody who is left to speak has done nothing but check and fold for a dozen hands.

    python training/tools/absent_players.py entrenamiento/bot/checkpoint.pt --rule

It sits with five copies of itself, or of a made-up person. After 25 hands five of them leave;
at the next table, four, and so on until nobody does. With ``--rule`` it plays all that again
with the rule. ``coin_tricks.py --absent 1`` tells what the rule wins with much less luck.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.absent_rule import NO_RAISE, takes_the_blinds  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy, never_bets, play  # noqa: E402
from pokerlab_training.selfplay.network import FOLD  # noqa: E402
from pokerlab_training.selfplay.people import CALL, PEOPLE, Look, person  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import LEARNER, Lineup, Simulator  # noqa: E402

STAYS, LEAVES = 1, 2
LEAVES_AFTER = 25


def leaves(player: Player, after: int) -> Player:
    """The same player until so many hands have ended. Then it is not there."""
    share = round(255 * after / (after + 15))

    def play(features: Tensor) -> Tensor:
        gone = (Look(features).seen("rival_read", 7) >= share)[:, None]
        return torch.where(gone, never_bets(features), player(features).float())

    return play


def codes(absent: int) -> tuple[int, ...]:
    """Who sits at a table that so many of the others leave."""
    return (LEARNER, *(LEAVES,) * absent, *(STAYS,) * (5 - absent))


@torch.inference_mode()
def count(
    bot: Player,
    other: Player,
    *,
    tournaments: int,
    threads: int,
    seed: int,
    after: int = LEAVES_AFTER,
    rule: bool = False,
    absent: Sequence[int] = (5, 4, 3, 2, 1, 0),
) -> dict[int, tuple[np.ndarray, dict[str, float]]]:
    """For each number of players who leave: what the network wanted to do each time that the
    rule has something to say and how many were left to speak, and the results of the bot."""
    found = {}
    for number in absent:
        noted: list[np.ndarray] = []

        def change(simulator: Simulator, actions: np.ndarray, noted=noted) -> None:
            there = (simulator.policy == LEARNER) & (simulator.blinds != NO_RAISE)
            left = Look(torch.from_numpy(simulator.features[there])).count("still_to_act", 6)
            noted.append(np.column_stack((actions[there], left)))
            if rule:
                takes_the_blinds(simulator, actions)

        results = play(
            {LEARNER: bot, STAYS: other, LEAVES: leaves(other, after)},
            {"": Lineup(codes(number))},
            tournaments=tournaments,
            threads=threads,
            seed=seed,
            change=change,
        )
        found[number] = np.concatenate(noted), results[""]
    return found


def report(found: Mapping[int, tuple[np.ndarray, Mapping[str, float]]]) -> str:
    lines = []
    for number, (rows, match) in found.items():
        lines.append(
            f"se van {number}: gana {100 * match['roi']:+.1f} % (±{100 * match['roi_ci95']:.1f}) "
            f"de una entrada por torneo; {len(rows) / match['tournaments']:.1f} veces por torneo "
            "solo quedan ausentes por hablar"
        )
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
                f"    la red, {title}: sube el {100 * raises:.1f} % (±{100 * error:.1f}) de "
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
    parser.add_argument("--rule", action="store_true", help="also with absent_rule.py")
    parser.add_argument("--person", choices=PEOPLE, help="who the others are; if not, copies")
    parser.add_argument(
        "--after", type=int, default=LEAVES_AFTER, help="hands before they leave, or 0"
    )
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    bot, _ = load_policy(options.policy)
    other = person(options.person) if options.person else bot
    sizes = {key: getattr(options, key) for key in ("tournaments", "threads", "seed", "after")}
    print(report(count(bot, other, **sizes)), flush=True)
    if options.rule:
        found = count(bot, other, rule=True, **sizes)
        print("Con la regla de los ausentes:", report(found), sep="\n")


if __name__ == "__main__":
    main()
