"""How a bot does against the people of ``people.py``.

It sits alone with five of the same person, or with one of each kind, and plays whole
tournaments. Then it says what it wins, how much of it at each point of the tournament, how
much more it could win on the river if it knew them, and how much of that its memory of them
is already worth. It also says how often there are three players or more when it speaks on the
river, because nothing that works out the river with two can help there.

They are people that nobody has seen: what this says about real ones is only as good as the
public averages behind them.
"""

from __future__ import annotations

import argparse
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import torch

from .evaluate import load_policy, never_bets, play_out, shape, summarise
from .hands import Hands, by_players, in_part, joined, note, shown
from .people import ODD_SIZES, PEOPLE, RIVER, forgetful, person
from .river import Found, work_out
from .river_rule import Player
from .simulator import LEARNER, Lineup, Simulator

MIXED = ("normal", "se rinde", "solo paga", "farolero", "cambia")
"""One of each around the bot: the nearest to a real table."""
MIXED_TABLE = "mesa mezclada"
SEEN = 25
"""Hands after which somebody of ``people.py`` changes."""
LUCK = 88.0
"""How much the hands in which the bot had nothing to decide change what it wins from one
tournament to another, in % of an entry: a deviation, measured apart."""


def rivers(hands: Hands) -> dict[str, float]:
    """Of the rivers in which the bot speaks, the share of those where three or more are left
    when it does so for the first time, and of the money in them."""
    there, many = hands.opponents > 0, hands.opponents > 1
    money = hands.pot * hands.blind
    return {
        "rivers": int(there.sum()),
        "with_three_or_more": float(many.sum() / max(there.sum(), 1)),
        "money_with_three_or_more": float(money[many].sum() / max(money[there].sum(), 1e-9)),
    }


@torch.inference_mode()
def play_people(
    bot: Player,
    names: Sequence[str],
    *,
    tournaments: int,
    count: int,
    threads: int = 4,
    tables: int = 1024,
    seed: int = 1,
) -> tuple[dict[str, float], Hands, Found | None]:
    """The bot alone with one person of each name, or with five if there is one name: what it
    wins, its hands, and ``count`` rivers with its memory and without it."""
    codes = tuple(range(1, 6)) if len(names) > 1 else (1,) * 5
    players = {LEARNER: bot} | {code: person(name) for code, name in enumerate(names, 1)}
    tables, each = shape(tournaments, tables)
    parts: list[Hands] = []
    with Simulator(
        [Lineup((LEARNER, *codes))],
        tables=tables,
        threads=threads,
        seed=seed,
        odd_sizes=ODD_SIZES,
        quota=each,
    ) as simulator:
        if count:
            simulator.watch_rivers(1.0, seed=seed)
        play_out(simulator, players, seed=seed, rows=lambda rows: parts.append(note(rows)))
        match = summarise(simulator.tally(simulator.tallies(), 0, LEARNER))
        found = None
        if count:
            # Only on the river: the hands that it brings are the same with memory or not.
            forgets = players | {LEARNER: forgetful(bot, RIVER)}
            found = work_out(
                simulator,
                {"con su memoria": players, "sin memoria": forgets},
                least=count,
                most=count,
                margin=0.0,
                seed=seed,
            )
    return match, joined(parts), found


def report(
    title: str, match: Mapping[str, float], hands: Hands, found: Found | None
) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    tournaments = match["tournaments"]
    alive = by_players(hands, tournaments)
    phases = {
        f"manos 1 a {SEEN}": in_part(hands, hands.seen < SEEN, tournaments),
        f"desde la {SEEN + 1}": in_part(hands, hands.seen >= SEEN, tournaments),
    }
    rest = 100 * match["roi"] - sum(part["percent_of_entry"] for part in alive.values())
    luck = 1.96 * LUCK / math.sqrt(tournaments)
    output: dict[str, Any] = {
        "match": dict(match),
        "by_players": alive,
        "by_hand": phases,
        "without_deciding": rest,
        "without_deciding_ci95": luck,
        "rivers": rivers(hands),
    }

    text = [
        f"{title}: gana {100 * match['roi']:+.1f} ±{100 * match['roi_ci95']:.1f} % por entrada en "
        f"{tournaments:.0f} torneos ({match['bb_per_100']:+.1f} ±{match['bb_per_100_ci95']:.1f} "
        "ciegas por cada 100 manos)",
        f"    por jugadores vivos, en % de una entrada (y por 100 manos): {shown(alive)}",
        f"    por momento del torneo: {shown(phases)}; y {rest:+.1f} ±{luck:.1f} % en manos en las "
        "que no decide nada",
        "    en la última ronda, cuando le toca hablar al bot, quedan tres o más el "
        f"{100 * output['rivers']['with_three_or_more']:.0f} % de las veces, y ahí está el "
        f"{100 * output['rivers']['money_with_three_or_more']:.0f} % del dinero",
    ]
    if found is not None:
        output["river"] = {}
        first = next(iter(found.values))
        for name in found.values:
            gains = found.gains(name)
            money = found.money(gains)
            output["river"][name] = value = {
                "bb_per_100": found.total(gains),
                "ci95": found.error(gains),
                "percent_of_entry": found.total(money),
                "percent_of_entry_ci95": found.error(money),
            }
            text.append(
                f"    {name}, deja sin ganar en la última ronda entre dos {value['bb_per_100']:.2f} "
                f"±{value['ci95']:.2f} por cada 100 manos ({value['percent_of_entry']:.2f} "
                f"±{value['percent_of_entry_ci95']:.2f} % de una entrada)"
            )
        at = found.fields.index("usual")
        without = next(name for name in found.values if name != first)
        saved = found.values[first][:, at] - found.values[without][:, at]
        output["memory"] = {"bb_per_100": found.total(saved), "ci95": found.error(saved)}
        text.append(
            f"    su memoria le da ahí {output['memory']['bb_per_100']:+.2f} "
            f"±{output['memory']['ci95']:.2f} por cada 100 manos"
        )
    return "\n".join(text), output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument(
        "--person",
        action="append",
        choices=(*PEOPLE, MIXED_TABLE),
        help="who sits with it. Without any, all of them and then the mixed table",
    )
    parser.add_argument(
        "--floor",
        action="store_true",
        help="somebody who never bets sits there instead of the bot: what anybody wins only "
        "because the table plays badly",
    )
    parser.add_argument("--tournaments", type=int, default=10_000)
    parser.add_argument("--rivers", type=int, default=1500, help="to work out for each one")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()

    torch.set_num_threads(arguments.threads)
    bot, digest = load_policy(arguments.policy)
    measured: dict[str, Any] = {
        "options": json.loads(json.dumps(vars(arguments), default=str)),
        "sha256": {str(arguments.policy): digest},
        "against": {},
    }
    for name in arguments.person or (*PEOPLE, MIXED_TABLE):
        match, hands, found = play_people(
            never_bets if arguments.floor else bot,
            MIXED if name == MIXED_TABLE else (name,),
            tournaments=arguments.tournaments,
            count=0 if arguments.floor else arguments.rivers,
            threads=arguments.threads,
            seed=arguments.seed,
        )
        text, output = report(name, match, hands, found)
        print(text, flush=True)
        measured["against"][name] = output
        if arguments.json:
            arguments.json.parent.mkdir(parents=True, exist_ok=True)
            text = json.dumps(measured, indent=2, ensure_ascii=False)
            arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
