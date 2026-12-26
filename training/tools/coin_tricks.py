#!/usr/bin/env python3
"""What some simple tricks win from a policy before the river, or anywhere: a coin decides.

Five copies of a policy play with a sixth one that has tricks. In each hand it has one of them,
at random. The first time that it could use it and its network wants to do something else, it
tosses a coin. Heads, it does the trick, and again whenever it can in that hand. Tails, its
network plays the rest of the hand. So what the hands with heads win on average, less what
those with tails do, is what the trick wins each time that somebody uses it:

    python training/tools/coin_tricks.py entrenamiento/bot/checkpoint.pt --json tricks.json

The first one is not a trick: on the river, whatever the network would do if it was asked
again. It has to win nothing.

With ``--absent`` the trick is to take the blinds of the players who are not there, as in
``absent_rule.py``. So many of the others leave after 25 hands; with 0, nobody does, and it tells
what that rule does to a table where everybody is there. The others can also be five copies of a
saved rival, or of a made-up person:

    python training/tools/coin_tricks.py entrenamiento/bot/checkpoint.pt --absent 0 \\
        --rival entrenamiento/rival-1/snapshots/000144.pt

With ``--small-bet`` it is that of ``reads.py``, against those who seem to be like people. It
also says how many of the others do. The coin only makes half of the bets, so here it is over for
a tournament when one of them has been raised, and not two:

    python training/tools/coin_tricks.py entrenamiento/autojuego-promedio/checkpoint.pt \\
        --small-bet --strangers flexible
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
import torch
from torch import Tensor

sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent)]
from absent_players import LEAVES_AFTER, STAYS, leaves, seatings  # noqa: E402
from absent_players import LEAVES as GONE  # noqa: E402
from pokerlab_training.selfplay.absent_rule import NO_RAISE  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy, shape  # noqa: E402
from pokerlab_training.selfplay.exam import EXAM  # noqa: E402
from pokerlab_training.selfplay.hands import blind_value  # noqa: E402
from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    FOLD,
    half_precision,
)
from pokerlab_training.selfplay.people import (  # noqa: E402
    CALL,
    FLOP,
    HALF,
    MOST_OF_IT,
    ODD_SIZES,
    OPPONENTS,
    PEOPLE,
    RIVER,
    SMALLEST,
    Look,
    person,
)
from pokerlab_training.selfplay.reads import (  # noqa: E402
    OTHERS,
    STRONG,
    like_people,
    worth_a_small_bet,
)
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    RANDOM_STYLE,
    Lineup,
    Rows,
    Simulator,
)
from pokerlab_training.selfplay.strangers import (  # noqa: E402
    KINDS,
    Strangers,
    raises_small_bets,
)

NINE = tuple(name for name in PEOPLE if name != "normal 2")
"""The other one only says how much one of the numbers of the normal one matters."""


class Turn(NamedTuple):
    """Some decisions of the one that has tricks."""

    look: Look
    wanted: Tensor
    """What its network wants to do."""
    again: Tensor
    """What it would want if it was asked again."""
    blinds: Tensor
    """The raise of ``absent_rule.py``."""
    punished: Tensor
    """How many times somebody has raised its smallest bet in this tournament."""


Trick = Callable[[Turn], tuple[Tensor, Tensor]]
"""Where it can be used, and what it does there."""


def _raise(look: Look, where: Tensor, size: int) -> tuple[Tensor, Tensor]:
    """To the nearest smaller size that is legal, where there is one."""
    plays = look.size(size)
    return where & (plays >= SMALLEST), plays


def _another_draw(turn: Turn) -> tuple[Tensor, Tensor]:
    return turn.look.street == RIVER, turn.again


def _steals_from_the_button(turn: Turn) -> tuple[Tensor, Tensor]:
    look = turn.look
    three = look.count("dealt_in", 5) == 1
    first = (look.street == 0) & look.flag("position_from_button") & (look.raises == 0)
    return _raise(look, three & first & (turn.wanted == FOLD), SMALLEST)


def _never_stops_betting(turn: Turn) -> tuple[Tensor, Tensor]:
    look = turn.look
    leads = look.flag("hero_raised", 0, 0) & look.leads
    return _raise(look, (look.street >= FLOP) & leads & look.free, MOST_OF_IT)


def _raises_the_first_bet(turn: Turn) -> tuple[Tensor, Tensor]:
    look = turn.look
    cheap = look.seen("call_share_of_stack") <= 0.25 * 255
    bet = (look.street == FLOP) & (look.raises == 1) & ~look.free
    return _raise(look, bet & cheap, HALF)


def _takes_the_blinds(turn: Turn) -> tuple[Tensor, Tensor]:
    return turn.blinds != NO_RAISE, turn.blinds


def _bets_little(turn: Turn, cut: int, without: Collection[str]) -> tuple[Tensor, Tensor]:
    where = (turn.wanted == CALL) & worth_a_small_bet(turn.look, without)
    if cut:
        where &= turn.punished < cut
    return where, torch.full_like(turn.wanted, SMALLEST)


def of_the_small_bet(cut: int = 1, without: Collection[str] = ()) -> dict[str, Trick]:
    """It stops for a tournament when so many of its bets have been raised, or never with none.
    ``without`` leaves out some of those that everybody is compared with."""
    trick = partial(_bets_little, cut=cut, without=without)
    return {"apuesta lo mínimo en vez de pasar, contra quien parece gente": trick}


OF_THE_ABSENT: dict[str, Trick] = {
    "sube al mínimo cuando solo quedan ausentes por hablar": _takes_the_blinds
}
TRICKS: dict[str, Trick] = {
    "0. control: la red, otra vez": _another_draw,
    "1. con tres, sube al mínimo desde el botón en vez de retirarse": _steals_from_the_button,
    "2. subió y sigue apostando 75 % en cada ronda": _never_stops_betting,
    "3. sube a medio bote la primera apuesta del flop": _raises_the_first_bet,
}
FIELDS = ("trick", "heads", "players", "gain", "money")
"""Of each coin: which trick, how it fell, how many were dealt in, and what the hand won,
plus what was in the pot already, in big blinds and in entries."""


@dataclass(frozen=True)
class Company:
    """Who sits with the one that has tricks."""

    lineups: Sequence[Lineup] = field(default_factory=partial(seatings, 0))
    players: Mapping[int, Player] = field(default_factory=dict)
    """The code of each one. The others with a network are copies of the same policy."""
    strangers: Strangers | None = None
    """If there are some, all the others are, and nobody sits at two tables."""
    odd_sizes: float = 0.0


def with_absent(
    policy: Player, absent: int, other: Player | None = None, after: int = LEAVES_AFTER
) -> Company:
    """Copies of ``other``, if it is not the same policy. So many of them, wherever they sit,
    are not there after some hands."""
    others = {STAYS: other} if other is not None else {}
    if absent:
        others[GONE] = leaves(other or policy, after)
    return Company(seatings(absent), others)


def with_people(names: Sequence[str]) -> Company:
    """Five of them at each table, the next ones of the list, and as many tables as names."""
    count = len(names)
    tables = [[(first + seat) % count + 1 for seat in range(5)] for first in range(count)]
    return Company(
        [Lineup((LEARNER, *codes)) for codes in tables],
        {code: person(name) for code, name in enumerate(names, 1)},
        odd_sizes=ODD_SIZES,
    )


class Played(NamedTuple):
    coins: np.ndarray
    """The columns of ``FIELDS`` for each one."""
    hands: float
    """Those that the one with tricks was dealt."""
    opponents: int
    """How many it had, all its hands together, when it first spoke in each one."""
    like_people: int
    """And how many of them seemed to be, by ``reads.py``."""


def draw(logits: Tensor, noise: torch.Generator) -> Tensor:
    return (logits - torch.empty_like(logits).exponential_(generator=noise).log_()).argmax(dim=-1)


def coins(rows: Rows) -> np.ndarray:
    """A line for each one that was tossed in some hands that have ended."""
    there = np.flatnonzero(rows.log_probability)
    ends = np.flatnonzero(rows.last)
    first = np.concatenate(([0], ends + 1))[np.searchsorted(ends, there)]
    look = Look(torch.from_numpy(rows.features[there]))
    mark = rows.log_probability[there]
    # What it had put in does not depend on the coin, and most of the luck is in it.
    gain = rows.result[there] + look.put.numpy()
    return np.column_stack(
        (
            np.abs(mark) - 1,
            mark > 0,
            look.count("dealt_in", 5).numpy() + 2,
            gain,
            gain * blind_value(Look(torch.from_numpy(rows.features[first]))),
        )
    )


@torch.inference_mode()
def play(
    policy: Player,
    tricks: Mapping[str, Trick] = TRICKS,
    company: Company | None = None,
    *,
    tournaments: int,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
    without: Collection[str] = (),
) -> Played:
    """All the coins that are tossed in some tournaments. ``without`` is for telling how many
    of the others seem to be like people."""
    company = company or Company()
    tables, each = shape(tournaments, tables)
    noise, random = torch.Generator().manual_seed(seed), np.random.default_rng(seed)
    hand, trick, coin = (np.zeros(tables, dtype=np.int64) for _ in range(3))
    # Four times the hand and the street of the last smallest bet of the one with tricks.
    small = np.zeros(tables, dtype=np.int64)
    actions = np.empty(tables, dtype=np.uint8)
    found: list[np.ndarray] = []
    opponents = alike = 0

    def answers(asked: np.ndarray, features: Tensor, codes: np.ndarray) -> Tensor:
        """What each of them wants to do."""
        logits = torch.empty(len(asked), ACTION_COUNT)
        theirs = codes != LEARNER if company.strangers else np.isin(codes, [*company.players])
        own = torch.from_numpy(~theirs)
        with half_precision():
            logits[own] = policy(features if own.all() else features[own]).float()
            for code, player in company.players.items():
                if (rows := torch.from_numpy(codes == code)).any():
                    logits[rows] = player(features[rows]).float()
        if company.strangers and theirs.any():
            rows, seat = torch.from_numpy(theirs), asked[theirs]
            now = 4 * simulator.hands()[seat] + Look(features[rows]).street.numpy()
            logits[rows] = company.strangers.answer(
                features[rows],
                torch.from_numpy(5 * seat + codes[theirs] - 1),
                torch.from_numpy(small[seat] == now),
            )
        return logits

    with Simulator(
        company.lineups,
        tables=tables,
        threads=threads,
        seed=seed,
        odd_sizes=company.odd_sizes,
        quota=each,
    ) as simulator:
        while np.any(simulator.policy != IDLE):
            marks = np.zeros(tables, dtype=np.float32)
            asked = np.flatnonzero(simulator.policy != IDLE)
            features = torch.from_numpy(simulator.features[asked])
            logits = answers(asked, features, simulator.policy[asked])
            wanted = draw(logits, noise)
            mine = np.flatnonzero(simulator.policy[asked] == LEARNER)
            table = asked[mine]
            dealt = simulator.hands()[table]
            first = hand[table] != dealt
            new = table[first]
            hand[table] = dealt
            trick[new], coin[new] = random.integers(len(tricks), size=len(new)), 0
            look = Look(features[mine])
            instead = wanted[mine].clone()
            if len(new):
                seen = Look(look.features[torch.from_numpy(first)])
                there = [seen.flag("rival_dealt", 0, slot) for slot in range(OPPONENTS)]
                there = torch.stack(there, dim=-1)
                opponents += int(there.sum())
                alike += int((there & like_people(seen, without)).sum())
            turn = Turn(
                look,
                wanted[mine],
                draw(logits[mine], noise),
                torch.from_numpy(simulator.blinds[table].astype(np.int64)),
                torch.from_numpy(simulator.punished[table].astype(np.int64)),
            )
            for number, answer in enumerate(tricks.values()):
                where, plays = answer(turn)
                where = where & torch.from_numpy((trick[table] == number) & (coin[table] >= 0))
                instead = torch.where(where, plays, instead)
            tossed = table[(instead != wanted[mine]).numpy() & (coin[table] == 0)]
            coin[tossed] = random.choice((-1, 1), size=len(tossed))
            marks[tossed] = coin[tossed] * (trick[tossed] + 1)
            wanted[mine] = torch.where(torch.from_numpy(coin[table] > 0), instead, wanted[mine])
            bets = ((wanted[mine] == SMALLEST) & (look.raises == 0)).numpy()
            small[table[bets]] = (4 * dealt + look.street.numpy())[bets]
            actions[asked] = wanted.numpy()
            if simulator.step(actions, marks):
                found.append(coins(simulator.take_rows()))
        if simulator.illegal_actions:
            raise RuntimeError("a trick chose an illegal action")
        hands = simulator.everywhere(LEARNER)["hands"]
    return Played(np.concatenate(found), hands, opponents, alike)


def difference(rows: np.ndarray, field: str) -> tuple[float, float]:
    """What heads win more than tails, and its margin of 95 %."""
    heads, values = rows[:, 1] == 1, rows[:, FIELDS.index(field)]
    one, other = values[heads], values[~heads]
    if min(len(one), len(other)) < 2:
        return 0.0, math.inf
    error = math.sqrt(one.var() / len(one) + other.var() / len(other))
    return float(one.mean() - other.mean()), 1.96 * error


def report(played: Played, names: Sequence[str], tournaments: int) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    text, output = [], {}
    for number, name in enumerate(names):
        some = played.coins[played.coins[:, 0] == number]
        money, margin = difference(some, "money")
        gain, gain_margin = difference(some, "gain")
        times = len(names) * len(some)
        often, each = 100 * times / played.hands, times / tournaments
        players = {}
        for count in range(2, 7):
            part = some[some[:, 2] == count]
            if len(part) >= 100:
                value, error = difference(part, "money")
                players[str(count)] = {
                    "coins": len(part),
                    "percent_of_entry": 100 * value,
                    "ci95": 100 * error,
                }
        output[name] = {
            "coins": len(some),
            "times_per_100_hands": often,
            "percent_of_entry": 100 * money,
            "percent_of_entry_ci95": 100 * margin,
            "times_per_tournament": each,
            "big_blinds": gain,
            "big_blinds_ci95": gain_margin,
            "bb_per_100": often * gain,
            "ci95": often * gain_margin,
            "by_players": players,
        }
        text.append(
            f"{name}: {100 * money:+.2f} ±{100 * margin:.2f} % de una entrada cada vez "
            f"({gain:+.2f} ±{gain_margin:.2f} ciegas), {often:.2f} veces por cada 100 manos: "
            f"{100 * each * money:+.2f} ±{100 * each * margin:.2f} % por torneo y "
            f"{often * gain:+.2f} ±{often * gain_margin:.2f} ciegas por cada 100 manos; "
            f"{len(some):,} monedas"
        )
        if players:
            text.append(
                "    por jugadores vivos: "
                + "; ".join(
                    f"{count} {value['percent_of_entry']:+.2f} ±{value['ci95']:.2f}"
                    for count, value in players.items()
                )
            )
    return "\n".join(text), output


def named(text: str) -> tuple[str, Path]:
    """NAME=PATH, or only a path."""
    name, _, path = text.rpartition("=")
    return name or path, Path(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument("--tournaments", type=int, default=20_000)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--absent", type=int, choices=range(6), help="only their blinds")
    parser.add_argument(
        "--after", type=int, default=LEAVES_AFTER, help="hands before the absent ones leave"
    )
    parser.add_argument("--small-bet", action="store_true", help="only that one, of reads.py")
    parser.add_argument(
        "--cut",
        type=int,
        help="it stops for a tournament when so many of its bets have been raised; 1 if not, and "
        "with 0 it never stops",
    )
    parser.add_argument(
        "--without",
        action="append",
        choices=(*STRONG, *OTHERS),
        default=[],
        help="nobody is compared with this one of reads.py",
    )
    others = parser.add_mutually_exclusive_group()
    others.add_argument("--person", choices=PEOPLE, help="who the others are; if not, copies")
    others.add_argument(
        "--people", action="store_true", help="five of those, not the same ones at each table"
    )
    others.add_argument(
        "--exam", action="store_true", help="the same with those of exam.py, that nobody has seen"
    )
    others.add_argument(
        "--strangers", choices=KINDS, help="those of strangers.py, and nobody sits at two tables"
    )
    others.add_argument(
        "--rival", type=named, metavar="[NAME=]PATH", help="five copies of another network"
    )
    others.add_argument(
        "--raisers", action="store_true", help="copies that raise a pot to every small bet"
    )
    others.add_argument(
        "--styles", action="store_true", help="those of the simulator, drawn at random"
    )
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    if arguments.small_bet and arguments.absent is not None:
        parser.error("--small-bet and --absent are two different tricks")
    if not arguments.small_bet and (arguments.cut is not None or arguments.without):
        parser.error("--cut and --without are about --small-bet")
    if arguments.absent and not (arguments.person or arguments.rival):
        for name in ("people", "exam", "strangers", "raisers", "styles"):
            if getattr(arguments, name):
                parser.error(f"nobody leaves with --{name}")
    torch.set_num_threads(arguments.threads)
    policy, digest = load_policy(arguments.policy)
    digests = {str(arguments.policy): digest}
    if arguments.people or arguments.exam:
        company = with_people(tuple(EXAM) if arguments.exam else NINE)
    elif arguments.strangers:
        count = 5 * shape(arguments.tournaments)[0]
        strangers = Strangers(arguments.strangers, count, arguments.seed)
        table = Lineup((LEARNER, 1, 2, 3, 4, 5))
        company = Company([table], strangers=strangers, odd_sizes=ODD_SIZES)
    elif arguments.styles:
        company = Company([Lineup((LEARNER, *(RANDOM_STYLE,) * 5))])
    elif arguments.raisers:
        company = Company(players={STAYS: raises_small_bets(policy)})
    else:
        other = person(arguments.person) if arguments.person else None
        if arguments.rival:
            _, path = arguments.rival
            other, digests[str(path)] = load_policy(path)
        company = with_absent(policy, arguments.absent or 0, other, arguments.after)
    tricks = TRICKS if arguments.absent is None else OF_THE_ABSENT
    if arguments.small_bet:
        cut = 1 if arguments.cut is None else arguments.cut
        tricks = of_the_small_bet(cut, arguments.without)
    played = play(
        policy,
        tricks,
        company,
        tournaments=arguments.tournaments,
        threads=arguments.threads,
        seed=arguments.seed,
        without=arguments.without,
    )
    text, output = report(played, list(tricks), math.prod(shape(arguments.tournaments)))
    print(text)
    alike = played.like_people / max(played.opponents, 1)
    if arguments.small_bet:
        print(
            f"    al empezar cada mano le parece gente el {100 * alike:.1f} % de los rivales que "
            f"tiene; {played.hands:,.0f} manos"
        )
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        measured = {
            "options": json.loads(json.dumps(vars(arguments), default=str)),
            "sha256": digests,
            "hands": played.hands,
            "like_people": alike,
            "tricks": output,
        }
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
