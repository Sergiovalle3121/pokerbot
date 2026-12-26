#!/usr/bin/env python3
"""Whether a bot takes the blinds of the players who are not there, and what it wins with that.

Whoever leaves a table goes on losing blinds: the table checks or folds for it. A person sees
that soon, and from then on raises whenever only that seat is left to speak. This counts what
the bot does in the decisions of ``absent_rule.py``: before the flop, nobody has entered, and
everybody who is left to speak has done nothing but check and fold for a dozen hands.

    python training/tools/absent_players.py entrenamiento/bot/checkpoint.pt --rule

It sits with five copies of itself, or of a made-up person. After 25 hands five of them leave;
at the next table, four, and so on until nobody does. Who leaves is drawn, because it matters
where they sit: of those on the left of the bot there is much more to take.

With ``--rule`` it plays all that again with the rule of that module, and then once more if the
copies that stay have it too, as the bots of the app. The cards are the same, and so is the luck
of whoever decides, so what changes comes from the rule. ``coin_tricks.py --absent 1`` tells
what it wins each time.
"""

from __future__ import annotations

import argparse
import itertools
import math
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.absent_rule import NO_RAISE, takes_the_blinds  # noqa: E402
from pokerlab_training.selfplay.evaluate import (  # noqa: E402
    ENTRY_FEE,
    load_policy,
    never_bets,
    play_out,
    summarise,
)
from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    FOLD,
    half_precision,
)
from pokerlab_training.selfplay.people import CALL, PEOPLE, Look, person  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    TALLY_FIELDS,
    Lineup,
    Simulator,
)

STAYS, LEAVES = 1, 2
LEAVES_AFTER = 25
TABLES, GROUPS = 3072, 200
"""How many play at once, and in how many groups. The margin of a difference comes from what
changes in each group."""

Found = tuple[np.ndarray, np.ndarray]
"""What the network wanted to do each time that the rule has something to say and how many were
left to speak, and what the bot did in each group of tables, as in ``TALLY_FIELDS``."""


def leaves(player: Player, after: int) -> Player:
    """The same player until so many hands have ended. Then it is not there."""
    share = round(255 * after / (after + 15))

    def play(features: Tensor) -> Tensor:
        gone = (Look(features).seen("rival_read", 7) >= share)[:, None]
        return torch.where(gone, never_bets(features), player(features).float())

    return play


def seatings(absent: int) -> list[Lineup]:
    """All the ways in which so many of the other five can leave."""
    return [
        Lineup((LEARNER, *(LEAVES if seat in gone else STAYS for seat in range(5))))
        for gone in itertools.combinations(range(5), absent)
    ]


class Luck:
    """What decides between the actions of a network. It only depends on the tournament, on the
    hand and on how many times somebody has been asked in it, so after somebody has played
    otherwise, the luck of the next hands is still the same."""

    def __init__(self, tables: int) -> None:
        self.hand, self.asked = np.zeros((2, tables), dtype=np.uint64)

    def __call__(self, simulator: Simulator, tables: np.ndarray) -> Tensor:
        hand = simulator.hands()[tables].astype(np.uint64)
        self.asked[tables] = np.where(self.hand[tables] == hand, self.asked[tables] + 1, 0)
        self.hand[tables] = hand
        place = ((hand << 12) + self.asked[tables] << 4)[:, None]
        place = place + np.arange(ACTION_COUNT, dtype=np.uint64)
        # SplitMix64, far from where the engine takes the cards from.
        value = (~simulator.seeds()[tables])[:, None] + place * 0x9E3779B97F4A7C15
        value = (value ^ (value >> 30)) * 0xBF58476D1CE4E5B9
        value = (value ^ (value >> 27)) * 0x94D049BB133111EB
        value = value ^ (value >> 31)
        return torch.from_numpy(-np.log(-np.log(((value >> 11) + 0.5) * 2.0**-53)))


@torch.inference_mode()
def count(
    bot: Player,
    other: Player,
    *,
    tournaments: int,
    threads: int,
    seed: int,
    after: int = LEAVES_AFTER,
    rule: Sequence[int] = (),
    absent: Sequence[int] = (5, 4, 3, 2, 1, 0),
) -> dict[int, Found]:
    """What there is for each number of players who leave, if those with these codes play with
    the ``rule``."""
    networks = {LEARNER: bot, STAYS: other, LEAVES: leaves(other, after)}

    def play(tables: int, seed: int, number: int) -> Found:
        noted, luck = [], Luck(tables)

        def decide(simulator: Simulator, actions: np.ndarray) -> None:
            asked = np.flatnonzero(simulator.policy != IDLE)
            draws = luck(simulator, asked)
            for code, network in networks.items():
                its = np.flatnonzero(simulator.policy[asked] == code)
                if len(its):
                    with half_precision():
                        logits = network(torch.from_numpy(simulator.features[asked[its]]))
                    actions[asked[its]] = (logits.float() + draws[its]).argmax(dim=-1).numpy()
            there = (simulator.policy == LEARNER) & (simulator.blinds != NO_RAISE)
            left = Look(torch.from_numpy(simulator.features[there])).count("still_to_act", 6)
            noted.append(np.column_stack((actions[there], left)))
            for code in rule:
                takes_the_blinds(simulator, actions, code)

        ways = seatings(number)
        lineups = ways * math.ceil(GROUPS / len(ways))
        # A table goes on after its first tournament with a luck that depends on how it went.
        options = {"tables": tables, "threads": threads, "seed": seed, "collect": False}
        with Simulator(lineups, quota=1, **options) as simulator:
            play_out(simulator, {}, change=decide)
            tallies = simulator.tallies()
            groups = [simulator.tally(tallies, group, LEARNER) for group in range(len(lineups))]
        return np.concatenate(noted), np.array([list(group.values()) for group in groups])

    first = range(0, tournaments, TABLES)
    parts = [(min(TABLES, tournaments - begun), seed + begun) for begun in first]
    found = {}
    for number in absent:
        noted, groups = zip(*(play(*part, number) for part in parts))
        found[number] = np.concatenate(noted), np.concatenate(groups)
    return found


def more(after: np.ndarray, before: np.ndarray) -> tuple[float, float]:
    """The entries that it wins more in each tournament, and the margin of 95 %. Each group has
    the same tournaments in both."""
    played, prize = (TALLY_FIELDS.index(name) for name in ("tournaments", "prize"))
    each, extra = before[:, played], (after[:, prize] - before[:, prize]) / ENTRY_FEE
    mean = extra.sum() / each.sum()
    error = math.sqrt(((extra - mean * each) ** 2).sum()) / each.sum()
    return float(mean), 1.96 * error


def report(found: Mapping[int, Found], before: Mapping[int, Found] | None = None) -> str:
    lines = []
    for number, (rows, groups) in found.items():
        match = summarise(dict(zip(TALLY_FIELDS, groups.sum(axis=0))))
        lines.append(
            f"se van {number}: gana {100 * match['roi']:+.1f} % (±{100 * match['roi_ci95']:.1f}) "
            f"de una entrada por torneo; {len(rows) / match['tournaments']:.1f} veces por torneo "
            "solo quedan ausentes por hablar"
        )
        if before:
            mean, margin = more(groups, before[number][1])
            lines.append(f"    {100 * mean:+.1f} puntos (±{100 * margin:.1f}) más que sin ella")
            continue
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
    parser.add_argument("--tournaments", type=int, default=2000, help="of each kind of table")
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
    alone = count(bot, other, **sizes)
    print(report(alone), flush=True)
    if not options.rule:
        return
    print("Si él lleva la regla de los ausentes:")
    print(report(count(bot, other, rule=(LEARNER,), **sizes), alone), flush=True)
    if not options.person:
        print("Si la llevan él y las copias que se quedan:")
        print(report(count(bot, other, rule=(LEARNER, STAYS), **sizes), alone))


if __name__ == "__main__":
    main()
