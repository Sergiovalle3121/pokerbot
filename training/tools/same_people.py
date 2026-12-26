#!/usr/bin/env python3
"""Several bots against the same people, in the same tournaments.

    python training/tools/same_people.py entrenamiento/autojuego-promedio/checkpoint.pt \\
      --other "nueva=$HOME/ejecuciones/nueva/snapshots/000144.pt" --seed 101

The first bot is the usual one. What is said of the others is how much more or less than it they
win: big blinds of each 100 hands, and parts of an entry of each tournament. The people are the
nine of ``people.py``, the six of ``exam.py`` and the strangers of ``strangers.py``, five at each
table. The cards are the same for all the bots, and so are the people and the luck of whoever
decides. Only the networks play: nothing here works out the river.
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
from coin_tricks import NINE, named, with_people  # noqa: E402
from pokerlab_training.selfplay.evaluate import (  # noqa: E402
    ENTRY_FEE,
    load_policy,
    play_out,
)
from pokerlab_training.selfplay.exam import EXAM  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
from pokerlab_training.selfplay.people import ODD_SIZES, Look  # noqa: E402
from pokerlab_training.selfplay.reads import bets_small  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    SEATS,
    TALLY_FIELDS,
    Lineup,
    Simulator,
)
from pokerlab_training.selfplay.strangers import Strangers  # noqa: E402

LEARNED = "desconocidos flexibles"
"""Those that ``train --strangers`` learns from, so they are not in the mean of the others."""
PEOPLE_BY_GROUP: Mapping[str, tuple[str, ...] | str] = {
    "las nueve": NINE,
    "las seis del examen": tuple(EXAM),
    "desconocidos típicos": "tipico",
    LEARNED: "flexible",
}
"""Some people with a name, or a kind of strangers."""
APART = 1_000_003
"""Between the seeds of two sets of tournaments that have nothing to do with each other."""
BLINDS, ENTRIES = "ciegas por cada 100 manos", "% de una entrada por torneo"
MEASURES = {
    BLINDS: ("gain", "hands", 100.0),
    ENTRIES: ("prize", "tournaments", 100.0 / ENTRY_FEE),
}
"""What is won, of what, and by how much it is multiplied."""

Answers = Callable[[Tensor, Tensor], Tensor]
"""What the bot answers to what it sees and to how often its small bets have been raised."""
Number = tuple[float, float]
"""With its margin of 95 %."""


def alone(network: Player) -> Answers:
    return lambda features, punished: network(features)


def betting_small(network: Player) -> Answers:
    """The same one with the small bet of ``reads.py``."""
    return lambda features, punished: bets_small(features, network(features), punished)


@torch.inference_mode()
def play(
    bot: Answers,
    people: tuple[str, ...] | str,
    *,
    tournaments: int,
    threads: int,
    seed: int,
    watch: Callable[[Look], None] | None = None,
) -> np.ndarray:
    """What the bot does in each group of tables, as in ``TALLY_FIELDS``. ``watch`` sees all its
    decisions."""
    named_ones = with_people(people) if isinstance(people, tuple) else None

    def part(tables: int, seed: int) -> list[list[float]]:
        luck = Luck(tables)
        lineups = named_ones.lineups if named_ones else [Lineup((LEARNER, *range(1, SEATS)))]
        lineups = [*lineups] * max(1, min(GROUPS, tables) // len(lineups))
        strangers = None if named_ones else Strangers(people, (SEATS - 1) * tables, seed)

        def others(features: Tensor, asked: np.ndarray, codes: np.ndarray) -> Tensor:
            if strangers is not None:
                return strangers.answer(features, torch.from_numpy((SEATS - 1) * asked + codes - 1))
            logits = None
            for code, player in named_ones.players.items():
                if (its := torch.from_numpy(codes == code)).any():
                    found = player(features[its]).float()
                    if logits is None:
                        logits = found.new_empty((len(codes), found.shape[1]))
                    logits[its] = found
            return logits

        def decide(simulator: Simulator, actions: np.ndarray) -> None:
            asked = np.flatnonzero(simulator.policy != IDLE)
            draws, codes = luck(simulator, asked), simulator.policy[asked].astype(np.int64)
            for where, own in ((codes == LEARNER, True), (codes != LEARNER, False)):
                if not where.any():
                    continue
                rows = asked[where]
                features = torch.from_numpy(simulator.features[rows])
                with half_precision():
                    if own:
                        if watch is not None:
                            watch(Look(features))
                        logits = bot(features, torch.from_numpy(simulator.punished[rows]))
                    else:
                        logits = others(features, rows, codes[where])
                actions[rows] = (logits.float() + draws[where]).argmax(dim=-1).numpy()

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


def more(after: np.ndarray, before: np.ndarray | None = None, measure: str = BLINDS) -> Number:
    """What it wins, or how much more than before, and the margin of 95 %. Each group has the
    same tournaments in both."""
    won, of_what, times = MEASURES[measure]
    won, of_what = TALLY_FIELDS.index(won), TALLY_FIELDS.index(of_what)
    found, apart = 0.0, np.zeros(len(after))
    for sign, groups in ((1, after), (-1, before)):
        if groups is not None:
            mean = groups[:, won].sum() / groups[:, of_what].sum()
            apart += sign * (groups[:, won] - mean * groups[:, of_what]) / groups[:, of_what].sum()
            found += sign * mean
    if measure == ENTRIES and before is None:
        found -= ENTRY_FEE
    return times * float(found), 1.96 * times * math.sqrt((apart**2).sum())


def together(parts: Sequence[Number]) -> Number:
    """The mean of some numbers that have nothing to do with each other, and its margin."""
    means, margins = zip(*parts)
    return sum(means) / len(parts), math.sqrt(sum(part**2 for part in margins)) / len(parts)


def shown(number: Number) -> str:
    return f"{number[0]:+.2f} ±{number[1]:.2f}"


def table(title: str, rows: Mapping[str, Mapping[str, Number]]) -> str:
    """One line for each row, with the names of the columns above."""
    columns = list(next(iter(rows.values())))
    wide = [max(len(column), 16) for column in columns]
    lines = [f"{title:>28}  " + "  ".join(f"{one:>{size}}" for one, size in zip(columns, wide))]
    for name, row in rows.items():
        cells = (f"{shown(number):>{size}}" for number, size in zip(row.values(), wide))
        lines.append(f"{name:>28}  " + "  ".join(cells))
    return "\n".join(lines)


def compared(
    bots: Mapping[str, Answers], people: tuple[str, ...] | str, **options: int
) -> dict[str, dict[str, Number]]:
    """For each measure, what the first one wins, and how much more or less the others."""
    first, *_ = bots
    played = {name: play(bot, people, **options) for name, bot in bots.items()}
    return {
        measure: {
            name: more(groups, None if name == first else played[first], measure)
            for name, groups in played.items()
        }
        for measure in MEASURES
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the usual bot")
    parser.add_argument(
        "--other", type=named, action="append", default=[], metavar="NAME=PATH", help="another one"
    )
    parser.add_argument(
        "--small-bet", action="store_true", help="also each one with the small bet of reads.py"
    )
    parser.add_argument(
        "--group", action="append", choices=PEOPLE_BY_GROUP, help="if not, all of them"
    )
    parser.add_argument("--tournaments", type=int, default=20_000, help="with each group")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--json", type=Path)
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    networks, digests = {}, {}
    for name, path in (("la de siempre", options.policy), *options.other):
        if name in networks:
            parser.error(f"two bots have the same name: {name}")
        networks[name], digests[str(path)] = load_policy(path)
    bots = {name: alone(network) for name, network in networks.items()}
    if options.small_bet:
        more_of_them = {f"{name}, y apuesta": betting_small(net) for name, net in networks.items()}
        bots |= more_of_them
    found: dict[str, dict[str, dict[str, Number]]] = {}
    for number, (name, people) in enumerate(PEOPLE_BY_GROUP.items()):
        if options.group and name not in options.group:
            continue
        sizes = {"tournaments": options.tournaments, "threads": options.threads}
        found[name] = compared(bots, people, seed=options.seed + number * APART, **sizes)
        print(f"{name}: {found[name]}", file=sys.stderr, flush=True)
    unseen = [name for name in found if name != LEARNED]
    for measure in MEASURES:
        rows = {name: row[measure] for name, row in found.items()}
        if len(unseen) > 1:
            rows[f"la media de los {len(unseen)} primeros"] = {
                bot: together([found[name][measure][bot] for name in unseen]) for bot in bots
            }
        print(table(measure, rows))
    if options.json:
        about = {"options": json.loads(json.dumps(vars(options), default=str)), "sha256": digests}
        text = json.dumps(about | {"against": found}, indent=2, ensure_ascii=False)
        options.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
