#!/usr/bin/env python3
"""Several bots against the same people, in the same tournaments.

    python training/tools/same_people.py entrenamiento/autojuego-promedio/checkpoint.pt \\
      --other "nueva=$HOME/ejecuciones/nueva/checkpoint.pt" --seed 101

The first bot is the usual one. What is said of the others is how much more or less than it they
win: big blinds of each 100 hands, and parts of an entry of each tournament. The people are the
nine of ``people.py``, the six of ``exam.py`` and the strangers of ``strangers.py``, five at each
table. The cards are the same for all the bots, and so are the people and the luck of whoever
decides. Only the networks play: nothing here works out the river. A bot may have another network
for some places, written as in ``cross_table.py``: ``A@people:B``.

With ``--forget-people`` each bot plays also as if it had never seen whoever is surely like
people, by ``reads.py``. With ``--rival`` it says too what each of those wins alone from five
copies of each bot, in the same tournaments again.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Callable, Collection, Mapping, Sequence
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from absent_players import GROUPS, TABLES, Luck  # noqa: E402
from coin_tricks import NINE, Company, named, with_people  # noqa: E402
from cross_table import seat  # noqa: E402
from pokerlab_training.selfplay.evaluate import ENTRY_FEE, play_out  # noqa: E402
from pokerlab_training.selfplay.exam import EXAM  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
from pokerlab_training.selfplay.people import ODD_SIZES, Look  # noqa: E402
from pokerlab_training.selfplay.reads import bets_small, forgetting_people  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    SEATS,
    TALLY_FIELDS,
    Lineup,
    Simulator,
    Table,
    feature_names,
)
from pokerlab_training.selfplay.strangers import Strangers  # noqa: E402

LEARNED = {"desconocidos flexibles": "flexible", "desconocidos atentos": "atento"}
"""Those that ``train --strangers`` learns from, so they are not in the mean of the others."""
PEOPLE_BY_GROUP = {
    "las nueve": NINE,
    "las seis del examen": tuple(EXAM),
    "desconocidos típicos": "tipico",
    **LEARNED,
}
APART = 1_000_003
"""Between the seeds of two sets of tournaments that have nothing to do with each other."""
BLINDS, ENTRIES = "ciegas por cada 100 manos", "% de una entrada por torneo"
MEASURES = {
    BLINDS: ("gain", "hands", 100.0),
    ENTRIES: ("prize", "tournaments", 100.0 / ENTRY_FEE),
}
"""What is won, of what, and by how much it is multiplied."""

People = tuple[str, ...] | str
"""Some of them, five at each table, or a kind of strangers."""
Answers = Callable[[Tensor, Tensor], Tensor]
"""What the bot answers to what it sees and to how often its small bets have been raised."""
Number = tuple[float, float]
"""With its margin of 95 %."""


def alone(network: Player) -> Answers:
    return lambda features, punished: network(features)


def betting_small(network: Player, without: Collection[str] = ()) -> Answers:
    """The same one with the small bet of ``reads.py``."""
    return lambda features, punished: bets_small(features, network(features), punished, without)


@torch.inference_mode()
def play(
    bot: Answers,
    others: People | Player,
    *,
    tournaments: int,
    threads: int,
    seed: int,
    watch: Callable[[Look], None] | None = None,
) -> np.ndarray:
    """What the bot does in each group of tables, as in ``TALLY_FIELDS``. ``watch`` sees all its
    decisions. If the others are a player, it is what that one does alone among five bots."""
    company = Company([Lineup((LEARNER, *range(1, SEATS)))], odd_sizes=ODD_SIZES)
    if isinstance(others, tuple):
        company = with_people(others)
    elif not isinstance(others, str):
        company = Company([Table().one_among(LEARNER, 1)], {LEARNER: others})
    bot_code = 1 if LEARNER in company.players else LEARNER

    def part(tables: int, seed: int) -> list[list[float]]:
        luck = Luck(tables)
        groups = [*company.lineups] * max(1, min(GROUPS, tables) // len(company.lineups))
        strangers = None
        if isinstance(others, str):
            strangers = Strangers(others, (SEATS - 1) * tables, seed)

        def decide(simulator: Simulator, actions: np.ndarray) -> None:
            asked = np.flatnonzero(simulator.policy != IDLE)
            draws, codes = luck(simulator, asked), simulator.policy[asked].astype(np.int64)
            for code in np.unique(codes).tolist():
                rows = asked[codes == code]
                features = torch.from_numpy(simulator.features[rows])
                with half_precision():
                    if code == bot_code:
                        if watch is not None:
                            watch(Look(features))
                        logits = bot(features, torch.from_numpy(simulator.punished[rows]))
                    elif strangers is not None:
                        who = torch.from_numpy((SEATS - 1) * rows + code - 1)
                        logits = strangers.answer(features, who)
                    else:
                        logits = company.players[code](features)
                actions[rows] = (logits.float() + draws[codes == code]).argmax(dim=-1).numpy()

        options = {"tables": tables, "threads": threads, "odd_sizes": company.odd_sizes}
        with Simulator(groups, quota=1, collect=False, seed=seed, **options) as simulator:
            play_out(simulator, {}, change=decide)
            tallies = simulator.tallies()
            each = [simulator.tally(tallies, group, LEARNER) for group in range(len(groups))]
        return [list(tally.values()) for tally in each]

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
    bots: Mapping[str, Answers], others: People | Player, **options: int
) -> dict[str, dict[str, Number]]:
    """For each measure, what is won with the first one, and how much more or less with the
    rest."""
    first, *_ = bots
    played = {name: play(bot, others, **options) for name, bot in bots.items()}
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
        "--small-bet", action="store_true", help="all of them make the small bet of reads.py"
    )
    parser.add_argument(
        "--forget-people",
        action="store_true",
        help="also each one as if it had never seen whoever is surely like people",
    )
    parser.add_argument(
        "--without",
        action="append",
        default=[],
        metavar="NAME",
        help="leave this one out of those of reads.py",
    )
    parser.add_argument(
        "--group", action="append", choices=PEOPLE_BY_GROUP, help="if not, all of them"
    )
    parser.add_argument("--rivals-only", action="store_true", help="nobody of any group")
    parser.add_argument(
        "--rival",
        type=named,
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="also what this one wins alone from five of each bot",
    )
    parser.add_argument("--tournaments", type=int, default=20_000, help="with each group")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--json", type=Path)
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    names, digests = feature_names(), {}

    def seated(path: Path) -> Player:
        player, digests[str(path)] = seat(str(path), names, options.without)
        return player

    networks: dict[str, Player] = {}
    for name, path in (("la de siempre", options.policy), *options.other):
        if name in networks:
            parser.error(f"two bots have the same name: {name}")
        networks[name] = seated(path)
    rivals = {name: seated(path) for name, path in options.rival}
    if options.forget_people:
        networks |= {
            f"{name}, sin recordar a la gente": forgetting_people(network, options.without)
            for name, network in networks.items()
        }
    bots = {
        name: betting_small(network, options.without) if options.small_bet else alone(network)
        for name, network in networks.items()
    }
    found: dict[str, dict[str, dict[str, Number]]] = {}
    won: dict[str, dict[str, dict[str, Number]]] = {}
    groups = {} if options.rivals_only else PEOPLE_BY_GROUP
    for number, (name, others) in enumerate({**PEOPLE_BY_GROUP, **rivals}.items()):
        if name not in rivals and name not in (options.group or groups):
            continue
        sizes = {"tournaments": options.tournaments, "threads": options.threads}
        numbers = compared(bots, others, seed=options.seed + number * APART, **sizes)
        (won if name in rivals else found)[name] = numbers
        print(f"{name}: {numbers}", file=sys.stderr, flush=True)
    unseen = [name for name in found if name not in LEARNED]
    for title, those in (("", found), ("lo que gana cada rival, ", won)):
        for measure in MEASURES if those else ():
            rows = {name: row[measure] for name, row in those.items()}
            if those is found and len(unseen) > 1:
                rows[f"la media de los {len(unseen)} primeros"] = {
                    bot: together([found[name][measure][bot] for name in unseen]) for bot in bots
                }
            print(table(title + measure, rows))
    if options.json:
        about = {"options": json.loads(json.dumps(vars(options), default=str)), "sha256": digests}
        about |= {"against": found, "rivals": won}
        text = json.dumps(about, indent=2, ensure_ascii=False)
        options.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
