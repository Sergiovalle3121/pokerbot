"""What a bot gains if it works out the river instead of asking its network.

It takes the same rivers as ``river.py``: those that two networks begin alone, drawn by
chance. In each one it works out how the bot should play it, in every way of a list of plans.
Then it asks four things. How much the best answer would win from it. What it wins, compared
with its network, from the player that it has in front. What each pair of cards of that
player can win now, compared with what it could win from the network. And how long it takes.

First the bot plays against itself, and then alone against five copies of each rival, or
against five times the same person of ``people.py``.
``crates/poker-river/src/solve.rs`` explains the plans.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections import defaultdict, deque
from collections.abc import Callable, Collection, Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .absent_rule import RULE, takes_the_blinds
from .evaluate import load_policy, play_out, shape, summarise
from .people import (
    ALL_IN,
    CROWD,
    ODD_SIZES,
    SMALLEST,
    crowd,
    drawn,
    more_tables,
    number,
    person,
    somebody,
)
from .reads import (
    LEAST,
    LISTS,
    MOST,
    OTHERS,
    REAL,
    STRONG,
    WITH_REAL,
    SeenPlayers,
    looks_in_front,
    small_bet,
)
from .recognise import (
    BOT,
    HIMSELF,
    MIXTURE,
    NEAREST,
    READ,
    Company,
    Named,
    Usual,
    complete,
    exact_and_rough,
)
from .river import RARE, Drawn, ask, draw, in_parts, lines
from .river_rule import Player
from .simulator import DEEDS, LEARNER, Plan, River, Simulator, Table
from .strangers import KINDS, Strangers

RIVAL = 1
STRANGERS = 30
"""How many of them the bot plays against, five at each table."""
LIMIT = 0.01
"""If some pair of the other player wins so many pots more than today, the network plays."""
LIMIT_OF_READING = 0.2
"""The same for a plan of the app that reads who is in front: it trusts in what it copies less,
and this is only there in case something goes very wrong."""
LIKELY = 0.01
"""A pair is likely if somebody brings it so often, where one is as often as all the others."""
PLANS = (
    "margen máximo: known=0",
    "10 %: known=0.1",
    "20 %: known=0.2",
    "10 % con salida: known=0.1 exit=0",
    "20 % con salida: known=0.2 exit=0",
    "solo la mezcla: known=1",
)
APP_PLAN, APP_PLAN_THAT_COPIES, APP_PLAN_THAT_READS = (
    f"river_plan.v{version}" for version in (1, 2, 3)
)
"""How the app names what it does with a plan: see ``crates/poker-river/src/play.rs``."""
DONE = ("se retira", "pasa", "paga", "apuesta hasta medio bote", "apuesta más", "sube")
"""What can be done on the river, as ``River.changes`` tells it apart."""
STRENGTHS = (0, 2, 4, 6, 8, 9)
"""Where each part of the hands begins there, in tenths from the worst: four parts of a fifth
and the two best tenths."""


@dataclass(frozen=True)
class Today:
    """One player of one river when it asks its network. Money is in big blinds."""

    exposed: float
    """What the best answer of the other one adds to what that one wins."""
    there: float
    """What the best answer of this one would add, if it knew how the other one plays."""
    missing: float
    """How often the other one does something that is not in the tree."""


@dataclass(frozen=True)
class Line:
    """The same player when it works out the river with one plan."""

    seconds: float
    exposed: float
    """What the best answer of the other one adds. If that one is the bot, it works out the
    river too."""
    best: float
    """What that best answer wins now, compared with today."""
    gain: float
    """What this one gains while the other one plays as always."""
    both: float
    """What this one gains if the other one works out the river too, when it is the bot."""
    lost: float
    """What the other one loses while it plays as always. In prizes it is not what this one
    gains."""
    guarded: tuple[float, float, float, float]
    """``exposed``, ``gain``, ``both`` and ``lost`` if the network plays wherever some pair
    wins more than it should."""
    more: np.ndarray
    """For each pair that the other one may have, how many pots more it can win."""
    likely: np.ndarray
    """Which of those pairs somebody brings now and then: see ``LIKELY``."""
    changes: np.ndarray | None = None
    """What it does instead of what its network would do: see ``River.changes``."""

    @property
    def over(self) -> bool:
        return float(self.more.max()) > LIMIT


def solve_all(
    river: River,
    plans: Mapping[int, Sequence[Plan]],
    *,
    rival: int,
    ways: int,
    pot: float,
    changes: bool = False,
) -> dict[int, tuple[Today, list[Line]]]:
    """What comes out of a river for those of its two players that are the bot, which are the
    ones with plans. The bot is the first of its ways to play and ``rival``, which may be the
    same one, is the way in which the other player does."""
    network, other = (0, None), (rival, None)

    def seated(me: int, mine: Any, theirs: Any) -> tuple[Any, Any]:
        return (mine, theirs) if me == 0 else (theirs, mine)

    results: dict[int, tuple[Today, list[Line]]] = {}
    before: dict[int, tuple[Any, ...]] = {}
    for me in plans:
        sides = seated(me, network, other)
        best, usual = river.compare(1 - me, *sides)[:2]
        most, mine = river.compare(me, *sides)[:2]
        values = river.values(*sides)
        worth, met = river.by_pair(1 - me)
        brought = np.max([river.range(1 - me, way) for way in range(ways)], axis=0)
        before[me] = best, values, worth, met > 0, brought
        today = Today(exposed=best - usual, there=most - mine, missing=float(values[3 - me]))
        results[me] = today, []
    for each in zip(*plans.values()):
        seconds, more, mine, safe = {}, {}, {}, {}
        for me, plan in zip(plans, each):
            began = time.thread_time()
            mine[me] = 0, river.solve(me, plan)
            seconds[me] = time.thread_time() - began
            _, _, worth, there, _ = before[me]
            more[me] = ((river.by_pair(1 - me, *mine[me])[0] - worth) / pot)[there]
            safe[me] = network if more[me].max() > LIMIT else mine[me]

        def play(me: int, sides: Mapping[int, Any]) -> tuple[float, float, float, float]:
            """What the best answer of the other one adds, what this one gains from it as it
            is, and if it works out the river too, and what the other one loses as it is."""
            _, now, *_ = before[me]
            change = river.values(*seated(me, sides[me], other)) - now
            both = change[me]
            pair = seated(me, sides[me], sides.get(1 - me, other))
            best, usual = river.compare(1 - me, *pair)[:2]
            if 1 - me in sides:
                both = river.values(*pair)[me] - now[me]
            return best - usual, change[me], both, -change[1 - me]

        for me in plans:
            best, _, _, there, brought = before[me]
            exposed, gain, both, lost = play(me, mine)
            results[me][1].append(
                Line(
                    seconds=seconds[me],
                    exposed=exposed,
                    best=river.compare(1 - me, *seated(me, mine[me], other))[0] - best,
                    gain=gain,
                    both=both,
                    lost=lost,
                    guarded=(exposed, gain, both, lost) if safe == mine else play(me, safe),
                    more=more[me].astype(np.float32),
                    likely=(brought * len(brought) >= LIKELY)[there],
                    changes=river.changes(me, *seated(me, mine[me], other)) if changes else None,
                )
            )
    return results


@dataclass(frozen=True)
class Solved(Drawn):
    """What came out of some rivers, with a line for each time that the bot played one."""

    today: list[Today]
    plans: dict[str, list[Line]]

    def percentiles(self, values: np.ndarray, places: Sequence[float]) -> list[float]:
        """Over all the rivers, each one counted once."""
        order = np.argsort(values)
        sums = np.cumsum(1 / self.about["weight"][order])
        at = np.searchsorted(sums, np.array(places) / 100 * sums[-1])
        return values[order][np.minimum(at, len(values) - 1)].tolist()


@dataclass(frozen=True)
class Asked[Found]:
    """Some rivers whose networks were asked about everything, and what was found in each."""

    rivers: dict[str, np.ndarray]
    weight: np.ndarray
    draws: np.ndarray
    plans: Sequence[Named]
    found: dict[int, Found]


def seem_strong(rivers: Mapping[str, np.ndarray], over: float) -> np.ndarray:
    """In which rivers whoever is in front of the bot has seemed a strong player, by more than
    that. It is what ``reads.py`` says as soon as the river begins."""
    bot = [rivers[f"code/{player}"] == LEARNER for player in range(2)]
    if np.any(bot[0] == bot[1]):
        raise ValueError("only of somebody else than the bot is it asked how strong it seems")
    return np.where(bot[0], rivers["strong/1"], rivers["strong/0"]) > over


def ask_all[Found](
    simulator: Simulator,
    players: Mapping[int, Player],
    known: Mapping[str, Player],
    plans: Sequence[Named],
    then: Callable[[int, River, Mapping[int, Sequence[Plan]], int, int], Found],
    *,
    count: int,
    crowd: Mapping[str, Player] | None = None,
    usual: Usual | None = None,
    nearest: int = NEAREST,
    seed: int = 1,
    sizes: int = 2,
    all_in: int = 3,
    rare: float = RARE,
    helpers: int = 3,
    without: Collection[str] = (),
    over: float | None = None,
    taken_for: SeenPlayers | None = None,
) -> Asked[Found]:
    """Draws ``count`` rivers of a simulator that has finished and asks the networks of each one
    all that they may have to decide. ``then`` gets the number of the river, the river, the plans
    of those of the two that are the bot, which of its ways to play is the other one, and how
    many it has. Several threads call it at once. With ``taken_for`` the other one is read as if
    it was one of those players. For the rest, see ``work_out``."""
    rivers = simulator.rivers()
    among = None if over is None else seem_strong(rivers, over)
    weight, draws = draw(rivers, count, seed, among)
    left = list(dict.fromkeys(draws.tolist()))
    bot, crowd = players[LEARNER], crowd or {}
    plans = complete(plans, known, crowd, usual)
    reading = dict.fromkeys(named.compared for named in plans if named.strong == READ)
    playing: list[Player | None] = [*dict.fromkeys(players.values())]
    if len(players) > 2:
        # Several others are one way to play, in which each of them does what it does.
        playing = [bot, None]
    if any(HIMSELF in named.among for named in plans):
        if len(players) != 2:
            raise ValueError(f"only one player can be «{HIMSELF}»")
        known = {**known, HIMSELF: players[max(players)]}
    exact, rough = exact_and_rough(plans, known)
    others = dict.fromkeys(way for way in (*exact.values(), *rough.values()) if way not in playing)
    ways = [*playing, *others]
    parts = {way: in_parts(way) for way in (*players.values(), *others, *crowd.values())}
    copying = any(named.plan.copied for named in plans)
    company = Company(
        rivers,
        plans,
        {name: ways.index(way) for name, way in exact.items()},
        len(ways),
        rough={name: ways.index(way) for name, way in rough.items()},
        crowd=list(crowd),
        usual=usual,
        nearest=nearest,
    )
    strong: dict[int, dict[int, dict[str, float]]] = defaultdict(dict)
    found: dict[int, Found] = {}

    def asked(
        pool: ThreadPoolExecutor, index: int, some: Sequence[Player | None], whole: bool
    ) -> River:
        """A river with the ways to play of some of them. Each one answers for everybody, but
        what it would do in the place of the bot only matters if the bot is its own rival."""
        here = parts[bot]
        if reading:
            instead = taken_for.of(index) if taken_for else None
            here = looks_in_front(here, strong[index], without, reading, instead)
        river = simulator.river(index, sizes=sizes, all_in=all_in, ways=len(some))
        answers = [
            {code: parts[player if way is None else way] for code, player in players.items()}
            for way in some
        ]
        for way, each in zip(some, answers):
            if len(players) > 1 or way is bot:
                each[LEARNER] = here
        ask(pool, [river], answers, rare, whole=whole)
        return river

    def finish(index: int, river: River, count: int) -> None:
        codes = [int(rivers[f"code/{me}"][index]) for me in range(2)]
        measured = [me for me in range(2) if codes[me] == LEARNER]
        rival = None if len(players) > 2 else players[codes[1 - measured[0]]]
        shares = {me: company.shares(index, me, strong[index].get(me)) for me in measured}
        with river:
            found[index] = then(index, river, shares, ways.index(rival), count)

    with ThreadPoolExecutor(helpers) as pool:
        finishing: deque[Future[None]] = deque()
        for index in left:
            more = [*others, *(crowd[name] for name in company.nearest_ones(index))]
            river = asked(pool, index, [*playing, *more] if copying else playing, True)
            if more and not copying:
                # Of those that nobody copies only the hands count.
                with asked(pool, index, more, False) as other:
                    river.take(other)
            if len(finishing) == 2 * helpers:
                finishing.popleft().result()
            finishing.append(pool.submit(finish, index, river, len(playing) + len(more)))
        for future in finishing:
            future.result()
    return Asked(rivers, weight, draws, plans, found)


def work_out(
    simulator: Simulator,
    players: Mapping[int, Player],
    known: Mapping[str, Player],
    plans: Sequence[Named],
    *,
    changes: bool = False,
    code: int = LEARNER,
    **how: Any,
) -> Solved:
    """Works out some rivers of a simulator that has finished, for the player with code zero.
    ``known`` are those that a plan may know, and it may know too the ``nearest`` of the
    ``crowd`` to the one in front. ``usual`` is what ``recognise.py`` says of all of them. With
    ``changes`` each line says what is done instead of what the network would do. The totals
    are for the hands of whoever has ``code``. ``without`` leaves out some of those that
    ``reads.py`` compares everybody with. With ``over`` only the rivers against somebody who
    seems stronger than that are drawn, and the totals are as if all of them were like those.
    The rest of ``how`` is of ``ask_all``."""
    pots = simulator.rivers()["pot"]

    def solve(
        index: int, river: River, shares: Mapping[int, Sequence[Plan]], rival: int, ways: int
    ) -> dict[int, tuple[Today, list[Line]]]:
        pot = float(pots[index])
        return solve_all(river, shares, rival=rival, ways=ways, pot=pot, changes=changes)

    asked = ask_all(simulator, players, known, plans, solve, **how)
    results = asked.found
    solved = {index: list(found) for index, found in results.items()}
    drawn, each = lines(simulator, asked.rivers, asked.weight, asked.draws, solved, code)
    return Solved(
        **vars(drawn),
        today=[results[index][me][0] for index, me in each],
        plans={
            named.name: [results[index][me][1][place] for index, me in each]
            for place, named in enumerate(asked.plans)
        },
    )


def why(found: Solved, rows: Sequence[Line]) -> tuple[list[str], dict[str, Any]]:
    """What the bot does instead of what its network would do, and what that gives, for each
    of ``STRENGTHS``."""
    table = np.array([line.changes for line in rows])
    # Of each line: how often and what it adds, by what was done, what is done now and strength.
    table = np.add.reduceat(table, STRENGTHS, axis=-1)
    often, gain = table[:, 0], table[:, 1]

    def each(values: np.ndarray) -> list[float]:
        return [found.total(part) for part in values.T]

    changes = []
    for before in range(DEEDS):
        for now in range(DEEDS):
            times, values = often[:, before, now], gain[:, before, now]
            if times.any():
                changes.append(
                    {
                        "before": DONE[before],
                        "now": DONE[now],
                        "times_per_100_hands": found.total(times.sum(axis=1)),
                        "bb_per_100": found.total(values.sum(axis=1)),
                        "ci95": found.error(values.sum(axis=1)),
                        "by_strength": each(values),
                        "ci95_by_strength": [found.error(part) for part in values.T],
                        "times_by_strength": each(times),
                    }
                )
    changes.sort(key=lambda change: -abs(change["bb_per_100"]))
    text = [
        "    lo que hacía la red → lo que hace ahora, de las peores manos a las mejores (cuatro "
        "quintas partes y las dos mejores décimas):"
    ]
    for change in changes:
        if abs(change["bb_per_100"]) >= 0.1:
            parts = " ".join(f"{value:+.1f}" for value in change["by_strength"])
            text.append(
                f"      {change['before']} → {change['now']}: {change['bb_per_100']:+.2f} "
                f"±{change['ci95']:.2f} ({change['times_per_100_hands']:.1f} veces): {parts}"
            )
    habits = {}
    for title, deeds, possible in (
        ("apuesta cuando nadie ha apostado", (3, 4), (1, 3, 4)),
        ("se retira cuando le apuestan", (0,), (0, 2, 5)),
    ):
        there = often[:, possible][:, :, possible].sum(axis=(1, 2))
        whole = np.maximum(each(there), 1e-9)
        old = 100 * np.array(each(often[:, deeds].sum(axis=(1, 2)))) / whole
        new = 100 * np.array(each(often[:, :, deeds].sum(axis=(1, 2)))) / whole
        habits[title] = {"before": old.tolist(), "now": new.tolist()}
        text.append(
            f"      {title}: antes el {' '.join(f'{value:.0f}' for value in old)} % y ahora el "
            f"{' '.join(f'{value:.0f}' for value in new)} %"
        )
    return text, {"changes": changes, "habits": habits}


def report(found: Solved, *, itself: bool) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    alive, names = found.groups()["jugadores"]

    def number(gains: np.ndarray, *, theirs: bool = False) -> dict[str, Any]:
        money = found.money(gains, theirs=theirs)
        return {
            "bb_per_100": found.total(gains),
            "ci95": found.error(gains),
            "percent_of_entry": found.total(money),
            "percent_of_entry_ci95": found.error(money),
            "by_players": found.in_groups(gains, alive, names),
            "percent_of_entry_by_players": found.in_groups(money, alive, names),
        }

    def shown(value: Mapping[str, Any], sign: str = "+") -> str:
        return f"{value['bb_per_100']:{sign}.2f} ±{value['ci95']:.2f}"

    def money(value: Mapping[str, Any], sign: str = "+") -> str:
        return (
            f"{value['percent_of_entry']:{sign}.2f} ±{value['percent_of_entry_ci95']:.2f} % de "
            "una entrada"
        )

    today = np.array([line.exposed for line in found.today])
    there = np.array([line.there for line in found.today])
    network = {
        "best_answer": number(today, theirs=True),
        "to_win": number(there),
        "missing_sizes": found.mean(np.array([line.missing for line in found.today])),
    }
    text = [
        f"  la red: la mejor respuesta le gana {shown(network['best_answer'], '')} ciegas por "
        f"cada 100 manos ({money(network['best_answer'], '')} por torneo); el otro hace algo "
        f"que el árbol no tiene el {100 * network['missing_sizes']:.2f} % de las veces",
        "  si supiera cómo juega el otro, el bot podría ganarle "
        f"{shown(network['to_win'])} más ({money(network['to_win'])})",
    ]
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.today),
        "hands": int(found.hands.sum()),
        "network": network,
        "plans": {},
    }
    first: np.ndarray | None = None
    for name, rows in found.plans.items():
        columns = {
            field: np.array([getattr(line, field) for line in rows])
            for field in ("seconds", "exposed", "best", "gain", "both", "lost", "guarded", "over")
        }
        over = columns["over"].astype(float)
        pairs = {
            "worst": [line.more.max() for line in rows],
            "worst of the likely": [
                line.more[line.likely].max() if line.likely.any() else -1.0 for line in rows
            ],
            "95 of each 100": [np.percentile(line.more, 95) for line in rows],
        }
        # The first two are what the other one wins, and the others what the bot does.
        result = {
            field: number(columns[field], theirs=field in ("exposed", "best", "lost"))
            for field in ("exposed", "best", "gain", "both", "lost")
        }
        for place, field in enumerate(("exposed", "gain", "both", "lost")):
            guarded = columns["guarded"][:, place]
            result[f"{field}_guarded"] = number(guarded, theirs=field in ("exposed", "lost"))
        result |= {
            "over": found.mean(over),
            "over_by_players": {
                players: [int(over[alive == group].sum()), int((alive == group).sum())]
                for group, players in enumerate(names)
            },
            "pairs_in_pots_50_95_100": {
                title: found.percentiles(np.array(values), (50, 95, 100))
                for title, values in pairs.items()
            },
            "seconds_50_95_100": found.percentiles(columns["seconds"], (50, 95, 100)),
            "part_of_what_there_is": result["gain"]["bb_per_100"]
            / max(network["to_win"]["bb_per_100"], 1e-9),
        }
        if first is None:
            first = columns["gain"]
        else:
            result["gain_over_the_first"] = number(columns["gain"] - first)
        output["plans"][name] = result
        worst, likely, high = (
            " / ".join(f"{100 * value:+.2f}" for value in values)
            for values in result["pairs_in_pots_50_95_100"].values()
        )
        seconds = " / ".join(f"{value:.2f}" for value in result["seconds_50_95_100"])
        flagged = ", ".join(
            f"{many} de {total} con {players}"
            for players, (many, total) in result["over_by_players"].items()
        )
        text += [
            f"  {name}: la mejor respuesta le gana {shown(result['exposed'], '')} "
            f"({money(result['exposed'], '')}) y cambia {shown(result['best'])}",
            f"    gana más que la red: {shown(result['gain'])} ({money(result['gain'])}), el "
            f"{100 * result['part_of_what_there_is']:.0f} % de lo que podría, y el otro pierde "
            f"{shown(result['lost'], '')} ({money(result['lost'], '')})",
            "    con la red donde una pareja pasa del límite: "
            f"{shown(result['exposed_guarded'], '')} y {shown(result['gain_guarded'])}; pasa el "
            f"{100 * result['over']:.1f} % de las veces ({flagged})",
            "    lo que gana de más cada pareja, en % del bote (mediana / 95 % / máximo): la "
            f"peor {worst}; de las probables {likely}; la del percentil 95 {high}",
            f"    segundos en un hilo (mediana / 95 % / máximo): {seconds}",
        ]
        if "gain_over_the_first" in result:
            text.insert(
                -3,
                f"    más que el primer plan: {shown(result['gain_over_the_first'])} "
                f"({money(result['gain_over_the_first'])})",
            )
        if itself:
            players = "  ".join(
                f"{group} {value:+.2f}" for group, value in result["both"]["by_players"].items()
            )
            text.insert(
                -3,
                f"    si calculan los dos, cada uno gana {shown(result['both'])}; por jugadores "
                f"vivos, {players}",
            )
        if rows[0].changes is not None:
            more, result["why"] = why(found, rows)
            text += more
    return "\n".join(text), output


def read_plan(text: str, default: Plan) -> Named:
    """From «name: known=0.1 exit=0 plays=3-5-9 mixture=60/30/10 copied=5/15 recognised=1
    among=v1+se_rinde remembers=1», or «name: known=0.6 copied=0/60 strong=read most=0.9
    list=real.v1 roughly=1 among=normal+loca+loca»."""
    name, _, rest = text.partition(":")
    changes: dict[str, Any] = {}
    about: dict[str, Any] = {}
    for part in rest.split():
        key, _, value = part.partition("=")
        if key == "among":
            about[key] = tuple(other.replace("_", " ") for other in value.split("+"))
        elif key in ("remembers", "roughly"):
            about[key] = value == "1"
        elif key == "strong":
            about[key] = value if value == READ else float(value)
        elif key == "most":
            about[key] = float(value)
        elif key == "list":
            about["compared"] = value
        elif key == "plays":
            changes[key] = tuple(int(play) for play in value.split("-"))
        elif key in ("mixture", "copied"):
            changes[key] = tuple(float(share) / 100 for share in value.split("/"))
        else:
            whole = key in ("iterations", "recognised")
            changes[key] = int(value) if whole else float(value)
    plan = replace(default, **changes)
    if plan.mixture and (len(plan.mixture) != 3 or not math.isclose(sum(plan.mixture), 1.0)):
        raise ValueError("a mixture has three shares, and they add up to 100")
    strong, copied = about.get("strong"), sum(plan.copied)
    # Whoever is strong for sure is not copied, and the other way round.
    most = plan.known + copied if strong is None else max(plan.known, copied)
    if plan.copied and (len(plan.copied) != 2 or most > 1.0 + 1e-9):
        raise ValueError("two shares are copied, and with the known one they are at most 100")
    if isinstance(strong, float) and not 0.0 <= strong <= 1.0:
        raise ValueError("somebody is strong between 0 and 1")
    if "most" in about and (strong != READ or not LEAST <= about["most"] <= MOST):
        raise ValueError(f"nobody that is read is taken for more than {LEAST} to {MOST}")
    if "compared" in about and (strong != READ or about["compared"] not in LISTS):
        raise ValueError(f"whoever is read is compared with {WITH_REAL} or, without it, as always")
    return Named(name.strip(), plan, **about)


def for_the_app(
    named: Named, usual: Usual | None = None, *, nearest: int = NEAREST
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """A plan as the manifest of a bot asks for it, and the people that it copies, if it does,
    for a file that goes with the bot. ``usual`` is what ``recognise.py`` says of all of them:
    those of whom it speaks that were drawn at random are the crowd."""
    plan = named.plan
    own, others, _ = plan.mixture or MIXTURE
    reads = named.strong == READ
    if named.strong is not None and not reads:
        raise ValueError("the app reads how strong somebody seems, and nobody tells it")
    if reads != named.roughly:
        raise ValueError("in the app whoever reads who is in front copies roughly, and nobody else")
    if others:
        raise ValueError("the app brings no hands but those of its own network")
    # As RiverPlan::is_valid says, or the bot would not even be loaded.
    shares = (own, plan.known, plan.any, plan.near, *plan.copied)
    # Whoever is strong for sure is not copied, and the other way round.
    parts = (plan.known, sum(plan.copied)) if reads else (sum((plan.known, *plan.copied)),)
    if not (
        1 <= plan.iterations <= 2_000
        and plan.plays
        and all(SMALLEST <= play <= ALL_IN for play in plan.plays)
        and all(0.0 <= share <= 1.0 for share in shares)
        and max(parts) <= 1.0
        and (not plan.copied or plan.copied[1] > 0.0)
        and plan.least >= 0.0
        and (plan.exit is None or math.isfinite(plan.exit))
        and LEAST <= named.most <= MOST
        and named.compared in LISTS
        and nearest > 0
    ):
        raise ValueError(f"the app refuses a plan like that: {plan}")
    version = APP_PLAN_THAT_COPIES if plan.copied else APP_PLAN
    asked: dict[str, Any] = {
        "version": APP_PLAN_THAT_READS if reads else version,
        "iterations": plan.iterations,
        "plays": list(plan.plays),
        "own_hands": own,
        "known": plan.known,
        "any": plan.any,
        "least": plan.least,
        "exit": plan.exit,
    }
    if reads and not (plan.copied and named.among):
        raise ValueError("a plan that reads who is in front has to copy somebody")
    if not plan.copied:
        if plan.near:
            raise ValueError("in the app only a plan that copies pays for leaving its network")
        return asked, None
    if reads:
        if plan.copied[0] or named.remembers or plan.recognised or CROWD in named.among:
            raise ValueError("in the app whoever reads who is in front copies some people")
        for name in named.among:
            person(name)
        asked["reads"] = {
            "others": plan.copied[1],
            "people": list(named.among),
            "near": plan.near,
            "limit": LIMIT_OF_READING,
        }
        if named.most != MOST:
            asked["reads"]["most"] = named.most
        if named.compared:
            asked["reads"]["list"] = named.compared
        return asked, None
    if not (usual and named.remembers and plan.recognised):
        raise ValueError(
            "whoever copies in the app believes more in those who have done the same as the other "
            "one, in the tournament and in the hand, so it has to know what everybody usually does"
        )
    several = [name for name in usual if number(name) is not None]
    (named,) = complete([named], {*named.among} - {CROWD}, several, usual)
    own, others = plan.copied
    asked["copies"] = {"own": own, "others": others, "nearest": nearest, "near": plan.near}
    people = {
        "bot": usual[BOT],
        "known": [{"name": name, "usual": usual[name]} for name in named.among if name != CROWD],
        "crowd": [
            {"numbers": [float(value) for value in drawn(number(name))], "usual": usual[name]}
            for name in (several if CROWD in named.among else ())
        ],
    }
    return asked, people


def named(text: str) -> tuple[str, Path]:
    name, _, path = text.partition("=")
    if not path:
        raise argparse.ArgumentTypeError(f"{text!r} is not NAME=PATH")
    return name, Path(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    several: dict[str, Any] = {
        "type": named,
        "action": "append",
        "default": [],
        "metavar": "NAME=PATH",
    }
    parser.add_argument(
        "--rival", **several, help="the bot also plays alone against five copies of it"
    )
    parser.add_argument(
        "--tables",
        type=more_tables,
        metavar="FILE",
        help="tables like those of crates/poker-river/src/people, of how somebody plays the river: "
        "each of them is one more person, that the bot never copies. It has to come before the "
        "names",
    )
    parser.add_argument(
        "--person",
        action="append",
        type=somebody,
        default=[],
        metavar="NAME",
        help="a rival that is made up. It bets any amount until the river, but there only the "
        "sizes of the bot",
    )
    parser.add_argument(
        "--strangers",
        choices=KINDS,
        help=f"{STRANGERS} rivals of strangers.py, five at each table, as if they were one",
    )
    parser.add_argument(
        "--known", **several, help="plans may bring its hands and copy it. It may be a rival too"
    )
    parser.add_argument(
        "--known-person",
        action="append",
        type=somebody,
        default=[],
        metavar="NAME",
        help="the same for one that is made up",
    )
    parser.add_argument(
        "--crowd",
        type=int,
        default=0,
        help="and for those of so many drawn at random that are the most like the one in front",
    )
    parser.add_argument("--nearest", type=int, default=NEAREST, help="how many of them")
    parser.add_argument(
        "--plan",
        action="append",
        metavar="TEXT",
        help="«name: key=value ...» with the fields of a Plan: iterations, known, any, least, "
        "exit, near, recognised=1, plays=2-5-9, mixture=60/30/10 (the bot, the known ones and any "
        "pair) and copied=5/15 (the bot and the known ones, in %% of all the time); "
        f"among=v1+se_rinde, the ones that it knows, where «{CROWD}» is all those drawn at random "
        f"and «{HIMSELF}» the one who is there, and whoever is twice counts twice; remembers=1, to "
        "believe more in those who are like the other one so far, by what --usual says; "
        "strong=0.15, or strong=read for what reads.py says, to believe so much in what is known "
        "and the rest in what is copied; most=0.5, never to read more than that; "
        f"list={WITH_REAL}, to compare the other one with real people too; and roughly=1, "
        "not to trust so much what those who are copied did before. Without any, "
        + "; ".join(PLANS).replace("%", "%%"),
    )
    parser.add_argument(
        "--usual", type=Path, metavar="FILE", help="what recognise.py says of all of them"
    )
    parser.add_argument(
        "--why", action="store_true", help="also what each change of play gives, by strength"
    )
    parser.add_argument(
        "--iterations", type=int, default=Plan.iterations, help="of plans that do not say"
    )
    parser.add_argument("--tournaments", type=int, default=3072, help="against each one")
    parser.add_argument(
        "--rivers", type=int, default=400, help="against itself; 0, not to play against it"
    )
    parser.add_argument("--rival-rivers", type=int, default=400, help="against each rival")
    parser.add_argument(
        "--alone",
        action="store_true",
        help="each rival plays alone against five copies of the bot, as when it was trained: "
        "how much less it wins. Then everything is for 100 hands of the rival",
    )
    parser.add_argument(
        "--absent-rule", choices=(RULE,), help="the bot plays with this rule, as with evaluate.py"
    )
    parser.add_argument(
        "--small-bet",
        action="store_true",
        help="the bot makes that of reads.py, also after somebody has raised it",
    )
    parser.add_argument(
        "--without",
        action="append",
        choices=(*STRONG, *OTHERS, *REAL),
        default=[],
        help="reads.py compares nobody with that one: to play against it as if it were new",
    )
    parser.add_argument(
        "--taken-for",
        type=Path,
        metavar="FILE",
        help="when the bot reads its rivals it does not see what they have done, but the eight "
        "numbers of somebody of this file, drawn among those who had been seen for about as long: "
        "real people, out of training/real_hands",
    )
    parser.add_argument(
        "--strong-over",
        type=float,
        metavar="P",
        help="only the rivers in which the other one has seemed a strong player by more than that, "
        "from 0 to 1, and as if all of them were like those",
    )
    Table.options(parser)
    parser.add_argument("--sizes", type=int, default=2, help="see river.py")
    parser.add_argument("--all-in", type=int, default=3)
    parser.add_argument("--rare", type=float, default=RARE)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    default = Plan(iterations=arguments.iterations)
    drawn = crowd(arguments.crowd)
    usual = json.loads(arguments.usual.read_text("utf-8")) if arguments.usual else None
    names = [*(name for name, _ in arguments.known), *arguments.known_person]
    if arguments.strangers and (arguments.alone or arguments.seats != 6 or arguments.cash):
        parser.error("the strangers only play as five opponents of the bot in a tournament")
    if arguments.strong_over is not None and (arguments.rivers or arguments.without):
        parser.error("--strong-over is only for rivals, so with --rivers 0, and as the app reads")
    if arguments.taken_for and (arguments.rivers or arguments.strong_over is not None):
        parser.error("--taken-for is only for rivals, so with --rivers 0, and for all of them")
    taken_for = SeenPlayers(arguments.taken_for, arguments.seed) if arguments.taken_for else None
    try:
        plans = [read_plan(text, default) for text in arguments.plan or PLANS]
        plans = complete(plans, names, drawn, usual)
    except ValueError as error:
        parser.error(str(error))

    torch.set_num_threads(arguments.threads)
    digests: dict[str, str] = {}
    loaded: dict[Path, Player] = {}

    def load(path: Path) -> Player:
        if path.resolve() not in loaded:
            loaded[path.resolve()], digests[str(path)] = load_policy(path)
        return loaded[path.resolve()]

    bot = load(arguments.policy)
    if arguments.small_bet:
        bot = small_bet(bot, arguments.without)
    people = {name: person(name) for name in {*arguments.person, *arguments.known_person, *drawn}}
    rivals = {name: {RIVAL: load(path)} for name, path in arguments.rival}
    rivals |= {name: {RIVAL: people[name]} for name in arguments.person}
    if arguments.strangers:
        several = Strangers(arguments.strangers, STRANGERS, arguments.seed)
        codes = range(RIVAL, RIVAL + STRANGERS)
        name = f"{STRANGERS} desconocidos ({arguments.strangers})"
        rivals[name] = {code: several.one(code - RIVAL) for code in codes}
    known = {name: load(path) for name, path in arguments.known}
    known |= {name: people[name] for name in arguments.known_person}
    options = json.loads(json.dumps(vars(arguments), default=str))
    measured: dict[str, Any] = {
        "options": options,
        "plans": {
            named.name: {
                **asdict(named.plan),
                **{key: value for key, value in named._asdict().items() if key != "plan"},
            }
            for named in plans
        },
        "sha256": digests,
        "against": {},
    }
    tables, each = shape(arguments.tournaments)
    change = takes_the_blinds if arguments.absent_rule else None
    kind = Table.of(arguments)
    bots = ("un bot", "dos bots", "tres bots", "cuatro bots", "cinco bots")[kind.seats - 2]
    for name, rival in (("él mismo", {}), *rivals.items()):
        count = arguments.rival_rivers if rival else arguments.rivers
        if count == 0:
            continue
        players = {LEARNER: bot, **rival}
        alone = arguments.alone and bool(rival)
        who, others = (RIVAL, LEARNER) if alone else (LEARNER, max(players))
        lineups = [kind.one_among(who, others)]
        if len(rival) > 1:
            lineups = [
                kind.lineup((LEARNER, *range(first, first + 5))) for first in list(rival)[::5]
            ]
        with Simulator(
            lineups,
            tables=tables,
            threads=arguments.threads,
            seed=arguments.seed,
            collect=False,
            odd_sizes=ODD_SIZES if name in arguments.person or len(rival) > 1 else 0.0,
            quota=each,
        ) as simulator:
            simulator.watch_rivers(
                1.0, seed=arguments.seed, code=who, absent_rule=change is not None
            )
            play_out(simulator, players, seed=arguments.seed, change=change)
            match = summarise(simulator.everywhere(who))
            with torch.inference_mode():
                found = work_out(
                    simulator,
                    players,
                    known,
                    plans,
                    count=count,
                    crowd={name: people[name] for name in drawn},
                    usual=usual,
                    nearest=arguments.nearest,
                    changes=arguments.why,
                    seed=arguments.seed,
                    sizes=arguments.sizes,
                    all_in=arguments.all_in,
                    rare=arguments.rare,
                    helpers=arguments.threads,
                    code=who,
                    without=arguments.without,
                    over=arguments.strong_over,
                    taken_for=taken_for,
                )
                if arguments.strong_over is not None:
                    strong = seem_strong(simulator.rivers(), arguments.strong_over)
                    match |= {"rivers": len(strong), "rivers_like_those": int(strong.sum())}
        text, output = report(found, itself=not rival)
        like = ""
        if arguments.strong_over is not None:
            like = (
                f" de los {match['rivers_like_those']} de {match['rivers']} en que el otro parece "
                f"fuerte, más de {arguments.strong_over:.2f},"
            )
        print(
            f"contra {name}: {output['drawn']} finales sorteados{like} de {tables * each} "
            f"{kind.played()}, en los que {f'él, solo contra {bots},' if alone else 'el bot'} gana "
            f"{match['bb_per_100']:+.1f} "
            f"±{match['bb_per_100_ci95']:.1f} por cada 100 manos y {100 * match['roi']:+.1f} "
            f"±{100 * match['roi_ci95']:.1f} % de una entrada",
        )
        print(text, flush=True)
        measured["against"][name] = {"match": match, **output}
        if arguments.json:
            arguments.json.parent.mkdir(parents=True, exist_ok=True)
            text = json.dumps(measured, indent=2, ensure_ascii=False)
            arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
