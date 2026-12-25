"""How a bot does against the people of ``people.py``.

It sits alone with five of the same person, or with one of each kind, and plays whole
tournaments. Then it says what it wins, how much of it at each point of the tournament, how
much more it could win on the river if it knew them, and how much of that its memory of them
is already worth. It also says how many rivers begin with three players or more, because
nothing that works out the river with two can help there.

They are people that nobody has seen: what this says about real ones is only as good as the
public averages behind them.
"""

from __future__ import annotations

import argparse
import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .evaluate import ENTRY_FEE, load_policy, never_bets, play_out, summarise
from .people import PEOPLE, UNKNOWN, Look, forgetful, person
from .river import Found, work_out
from .river_rule import Player
from .simulator import LEARNER, Lineup, Rows, Simulator

MIXED = ("normal", "se rinde", "solo paga", "farolero", "cambia")
"""One of each around the bot: the nearest to a real table."""
MIXED_TABLE = "mesa mezclada"
ODD_SIZES = 0.5
"""How often a person bets a little more or less than one of the sizes of the bot."""
PRIZES = (3.9, 2.1)
"""In entries, for the first two."""
RIVER = 3
SEEN = 25
"""Hands after which somebody of ``people.py`` changes."""


@dataclass(frozen=True)
class Hands:
    """The hands in which the bot decided something, one line for each."""

    dealt: np.ndarray
    seen: np.ndarray
    """Hands of this tournament that it had seen before."""
    gain: np.ndarray
    """In big blinds of its prizes."""
    blind: np.ndarray
    """What a big blind is worth for it, in entries."""
    opponents: np.ndarray
    """How many it had left when it first spoke on the river, or none if it did not."""
    pot: np.ndarray
    """At the beginning of that river, in big blinds."""


def note(rows: Rows) -> Hands:
    """What the bot saw in some hands, from its decisions in them."""
    last = np.flatnonzero(rows.last)
    first = np.concatenate(([0], last[:-1] + 1))
    look = Look(torch.from_numpy(rows.features))
    dealt = look.count("dealt_in", 5).numpy() + 2
    memory = np.stack([look.seen("rival_read", 7, slot).numpy() for slot in range(5)]).max(axis=0)
    share = memory / 255.0
    stack = look.stack + torch.expm1(
        look.seen("total_contribution_log").float() / 255 * math.log(451.0)
    )
    floor = np.where(dealt == 2, PRIZES[1], 0.0)
    prize = look.seen("icm_equity").numpy() / 255.0 * sum(PRIZES)
    # The first decision of each hand on the river, if there is one.
    river = (look.street == RIVER).numpy()
    hand = np.cumsum(np.concatenate(([0], rows.last[:-1] != 0)))
    begins = river & np.concatenate(([True], ~river[:-1] | (hand[1:] != hand[:-1])))
    there = np.flatnonzero(begins)
    opponents, pot = np.zeros(len(first)), np.zeros(len(first))
    opponents[hand[there]] = look.count("live_opponents", 5).numpy()[there] + 1

    def blinds(name: str, which: int = 0) -> np.ndarray:
        return np.expm1(look.seen(name, 0, which).numpy()[there] / 255.0 * math.log(451.0))

    bets = sum(blinds("rival_street_contribution", slot) for slot in range(5))
    pot[hand[there]] = np.maximum(blinds("pot_log") - bets, 1.0)
    return Hands(
        dealt=dealt[first],
        seen=np.rint(15.0 * share / np.maximum(1.0 - share, 1e-3))[first],
        gain=rows.result[first].astype(float),
        blind=(np.maximum(prize - floor, 0.0) / stack.numpy())[first],
        opponents=opponents,
        pot=pot,
    )


def joined(parts: Sequence[Hands]) -> Hands:
    return Hands(
        **{
            name: np.concatenate([getattr(part, name) for part in parts])
            for name in Hands.__dataclass_fields__
        }
    )


def in_part(hands: Hands, where: np.ndarray, tournaments: float) -> dict[str, float]:
    """What the bot wins in some of its hands: big blinds per 100 of them, and in entries for
    each tournament, also of those that did not get there."""
    gain, money = hands.gain[where], hands.gain[where] * hands.blind[where]
    count = max(int(where.sum()), 1)
    return {
        "hands": int(where.sum()),
        "bb_per_100": 100.0 * float(gain.mean()) if where.any() else 0.0,
        "ci95": 196.0 * float(gain.std()) / math.sqrt(count) if where.any() else 0.0,
        "percent_of_entry": 100.0 * float(money.sum()) / tournaments,
        "percent_of_entry_ci95": 196.0 * float(money.std()) * math.sqrt(count) / tournaments
        if where.any()
        else 0.0,
    }


def rivers(hands: Hands) -> dict[str, float]:
    """The share of the rivers that begin with three or more, and of the money in them."""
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
    each = math.ceil(tournaments / tables)
    tables = math.ceil(tournaments / each)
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
            # Those that it leaves out would not be worked out anyway.
            simulator.watch_rivers(min(1.0, 8.0 * count / tournaments), seed=seed)
        play_out(simulator, players, seed=seed, rows=lambda rows: parts.append(note(rows)))
        match = summarise(simulator.tally(simulator.tallies(), 0, LEARNER))
        found = None
        if count:
            forgets = players | {LEARNER: forgetful(bot)}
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
    alive = {f"{count}": in_part(hands, hands.dealt == count, tournaments) for count in range(2, 7)}
    phases = {
        f"manos 1 a {SEEN}": in_part(hands, hands.seen < SEEN, tournaments),
        f"desde la {SEEN + 1}": in_part(hands, hands.seen >= SEEN, tournaments),
    }
    rest = 100 * match["roi"] - sum(part["percent_of_entry"] for part in alive.values())
    output: dict[str, Any] = {
        "match": dict(match),
        "by_players": alive,
        "by_hand": phases,
        "without_deciding": rest,
        "rivers": rivers(hands),
    }

    def shown(parts: Mapping[str, Mapping[str, float]]) -> str:
        return "; ".join(
            f"{name} {part['percent_of_entry']:+.1f} ±{part['percent_of_entry_ci95']:.1f} % "
            f"({part['bb_per_100']:+.0f})"
            for name, part in parts.items()
        )

    text = [
        f"{title}: gana {100 * match['roi']:+.1f} ±{100 * match['roi_ci95']:.1f} % por entrada en "
        f"{tournaments:.0f} torneos ({match['bb_per_100']:+.1f} ±{match['bb_per_100_ci95']:.1f} "
        "ciegas por cada 100 manos)",
        f"    por jugadores vivos, en % de una entrada (y por 100 manos): {shown(alive)}",
        f"    por momento del torneo: {shown(phases)}; y {rest:+.1f} % en manos que le dejan sin que "
        "decida nada",
        f"    de las últimas rondas, el {100 * output['rivers']['with_three_or_more']:.0f} % empieza "
        "con tres o más, y en ellas está el "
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
