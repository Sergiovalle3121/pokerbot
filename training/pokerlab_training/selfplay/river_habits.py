"""What somebody wins from a bot on the river with habits that anyone can remember.

The best answer of ``river.py`` says how much there is to win there, but nobody knows it by
heart. This takes the same rivers and works out, just as exactly, what is gained by who plays
like the bot but for one simple habit. And also by who has a whole table of them: one play for
each kind of decision and each tenth of the hands. The table is chosen with half of the
tournaments and measured in the other half, so it owes nothing to luck.

With ``--plan`` the bot works out its rivers as in ``river_solve.py``, and everything is tried
against that instead of its network.
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor

from .evaluate import load_policy, play_out, shape
from .network import ACTION_COUNT, FOLD, ILLEGAL_LOGIT
from .people import (
    ALL_IN,
    CALL,
    HALF_MORE,
    MOST_OF_IT,
    POT,
    SMALLEST,
    TWICE,
    Look,
    crowd,
    person,
    somebody,
)
from .reads import looks_in_front, small_bet
from .recognise import NEAREST, READ, Company, Named, Usual, complete, exact_and_rough
from .river import LINES, PLAYS, RARE, Drawn, ask, draw, in_parts, lines
from .river_rule import Player
from .river_solve import named, read_plan
from .simulator import LEARNER, Lineup, Plan, River, Simulator

GRADES = 10
DEEP = 25.0
"""Big blinds from which the last habits are meant to work."""
ACE = 12
RIVER = 3

Habit = Callable[[Look], Sequence[tuple[Tensor, int]]]
"""Where somebody leaves what the bot would do, and for which play."""


def _bluff(action: int) -> Habit:
    return lambda look: [(look.free & (look.beats <= 0.40), action)]


def _bet_the_best(action: int) -> Habit:
    return lambda look: [(look.free & (look.beats >= 0.90), action)]


def _folds_a_lot(look: Look) -> Sequence[tuple[Tensor, int]]:
    return [(~look.free & (look.bet >= 0.47) & (look.beats < 0.80), FOLD)]


def _only_calls_with_a_pair(look: Look) -> Sequence[tuple[Tensor, int]]:
    return [(~look.free & look.own, CALL)]


def _raises_as_a_bluff(look: Look) -> Sequence[tuple[Tensor, int]]:
    return [((look.raises == 1) & ~look.free & (look.beats <= 0.40), SMALLEST)]


def _two_pots_after_a_check(look: Look) -> Sequence[tuple[Tensor, int]]:
    nothing = (look.made == 0) & ~look.flag("hole_high", ACE)
    last = look.free & look.flag("still_to_act", 0)
    return [(last & (nothing | (look.made >= 4)), TWICE)]


def _raises_small_bets(look: Look) -> Sequence[tuple[Tensor, int]]:
    last = ~look.free & (look.made == 0) & ~look.flag("hero_checked", 0, RIVER)
    small = (look.raises == 1) & (look.bet <= 0.53)
    # A bet, its raise and another one: with two it could be its own bet that is raised.
    return [(last & small, MOST_OF_IT), (last & (look.raises > 2) & look.raised, FOLD)]


def _all_in_after_a_quiet_turn(look: Look) -> Sequence[tuple[Tensor, int]]:
    first = look.free & look.flag("still_to_act", 1) & look.flag("raises_turn", 0)
    fits = (look.behind >= 2.5) & (look.behind <= 5.0)
    return [(first & fits & (look.made == 0), ALL_IN)]


HABITS: Mapping[str, Habit] = {
    "1. farolea un bote con lo peor": _bluff(POT),
    "2. farolea dos botes": _bluff(TWICE),
    "3. farolea con todo": _bluff(ALL_IN),
    "4. ante medio bote o más se retira sin algo bueno": _folds_a_lot,
    "5. con una pareja o más siempre paga, y nunca sube": _only_calls_with_a_pair,
    "6. sube al mínimo de farol": _raises_as_a_bluff,
    "7. apuesta 150 % con lo mejor": _bet_the_best(HALF_MORE),
    "7. apuesta 200 % con lo mejor": _bet_the_best(TWICE),
    "8. dos botes con nada o con escalera o mejor, si le pasan": _two_pots_after_a_check,
    "9. sube 75 % con nada las apuestas pequeñas": _raises_small_bets,
    "10. todo con nada si nadie apostó en el turn": _all_in_after_a_quiet_turn,
}
"""The hands are told apart by the share of all the others that they beat. When a size is not
legal it is the nearest smaller one, and when there is no raise the bot decides."""
FOR_DEEP = ("8.", "9.", "10.")
TABLES = {"la mejor casilla": 1, "las 3 mejores": 3, "las 10 mejores": 10, "todas": None}


def remembered(answer: Callable[[Tensor], Any]) -> Callable[[Tensor], Any]:
    """The same answers, but the last one is kept: all the habits ask about the same decisions."""
    last: list[Any] = [None, None]

    def again(features: Tensor) -> Any:
        if last[0] is not features:
            last[:] = features, answer(features)
        return last[1]

    return again


def with_habit(bot: Player, habit: Habit, look: Callable[[Tensor], Look] = Look) -> Player:
    """Somebody who plays like the bot but for one habit on the river, against one opponent."""

    def play(features: Tensor) -> Tensor:
        logits = bot(features).clone()
        seen = look(features)
        for where, action in habit(seen):
            where = where & (seen.street == RIVER) & seen.alone
            if action >= SMALLEST:
                plays = seen.size(action)
                where = where & (plays >= SMALLEST)
            else:
                plays = torch.full((len(features),), action)
            rows = where.nonzero()[:, 0]
            logits[rows] = ILLEGAL_LOGIT
            logits[rows, plays[rows]] = 0.0
        return logits

    return play


class Counted:
    """A player that counts the hands that it begins, by whether it has chips enough."""

    def __init__(self, player: Player) -> None:
        self.player, self.hands, self.deep = player, 0, 0

    def __call__(self, features: Tensor) -> Tensor:
        look = Look(features)
        acted = torch.zeros(len(features), dtype=torch.bool)
        for did in ("hero_checked", "hero_called", "hero_raised"):
            acted |= look.flag(did)
        begins = (look.street == 0) & ~acted
        blind = look.flag("is_big_blind").float() + look.flag("is_small_blind").float() / 2
        self.hands += int(begins.sum())
        self.deep += int((begins & (look.stack + blind >= DEEP)).sum())
        return self.player(features)


@dataclass(frozen=True)
class Tried(Drawn):
    """What somebody gains in some rivers, with a line for each time that it plays one."""

    best: np.ndarray
    """With the best answer."""
    habits: dict[str, np.ndarray]
    tables: dict[str, np.ndarray]
    """Nothing in the lines of the first half, with which they were chosen."""
    chosen: np.ndarray
    """For each cell, its best action in the first half, and what it seemed to give."""
    bets: np.ndarray
    """The first bets of the bot in front, as ``River.bets`` tells them."""
    deep: float
    """The share of all the hands that begin with chips enough for the last habits."""

    def half(self) -> Tried:
        """Only the tournaments in which the tables were measured."""
        there = np.arange(len(self.hands)) % 2 == 1
        rows = there[self.about["table"].astype(int)]
        return replace(
            self,
            about={name: column[rows] for name, column in self.about.items()},
            hands=self.hands * there,
            weights=self.weights * there,
            draws=self.draws * there,
            entries=self.entries * float(there.mean()),
            best=self.best[rows],
            habits={name: gains[rows] for name, gains in self.habits.items()},
            tables={name: gains[rows] for name, gains in self.tables.items()},
            bets=self.bets[rows],
        )


def choose(worth: np.ndarray) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """From what each action gives in each cell to the tables that are tried: only the cells
    that give the most, each one with its best action."""
    actions = worth.argmax(axis=1)
    gains = worth.max(axis=1)
    order = np.argsort(-gains, kind="stable")
    order = order[gains[order] > 0]
    tables = {}
    for name, count in TABLES.items():
        table = np.full(len(worth), -1, dtype=np.int8)
        table[order[:count]] = actions[order[:count]]
        tables[name] = table
    return np.stack((actions, gains), axis=1), tables


@dataclass(frozen=True)
class Line:
    best: float
    habits: list[float]
    cells: np.ndarray
    tables: list[float]
    bets: np.ndarray


def try_all(
    river: River, plans: Sequence[Plan | None], tables: Sequence[np.ndarray]
) -> dict[int, Line]:
    """Everything that each of the two players of a river can try against the other one, which
    may have a plan. The first way to play is the bot, and then come the habits."""
    results = {}
    for me, plan in enumerate(reversed(plans)):
        bot = 0, None if plan is None else river.solve(1 - me, plan)

        def sides(mine: tuple[int, int | None]) -> list[tuple[int, int | None]]:
            return [mine, bot] if me == 0 else [bot, mine]

        network = sides((0, None))
        best, usual = river.compare(me, *network)[:2]
        now = river.values(*network)[me]

        def gain(way: int = 0, table: int | None = None) -> float:
            return float(river.values(*sides((way, table)))[me] - now)

        results[me] = Line(
            best=best - usual,
            habits=[gain(way) for way in range(1, len(HABITS) + 1)],
            cells=river.cells(me, *network),
            tables=[gain(table=river.follow(me, table)) for table in tables],
            bets=river.bets(1 - me, *network),
        )
    return results


def work_out(
    simulator: Simulator,
    bot: Player,
    *,
    count: int,
    plan: Named | None = None,
    known: Mapping[str, Player] | None = None,
    crowd: Mapping[str, Player] | None = None,
    usual: Usual | None = None,
    nearest: int = NEAREST,
    deep: float = 1.0,
    seed: int = 1,
    sizes: int = 2,
    all_in: int = 3,
    helpers: int = 3,
) -> Tried:
    """Works out ``count`` rivers of a simulator that has finished, in which everybody is the
    bot. The plan may know the ``known`` players and the ``nearest`` of the ``crowd``, of whom
    ``usual`` says what ``recognise.py`` does, as in ``river_solve.py``."""
    rivers = simulator.rivers()
    weight, draws = draw(rivers, count, seed)
    drawn = list(dict.fromkeys(draws.tolist()))
    asked, look = remembered(in_parts(bot)), remembered(Look)
    ways = [asked, *(with_habit(asked, habit, look) for habit in HABITS.values())]
    plans, crowd = [plan] if plan else [], crowd or {}
    known, rough = exact_and_rough(plans, known or {})
    several = [*known.values(), *rough.values()]
    company = Company(
        rivers,
        plans,
        {name: place for place, name in enumerate(known, len(ways))},
        len(ways) + len(several),
        rough={name: place for place, name in enumerate(rough, len(ways) + len(known))},
        crowd=list(crowd),
        usual=usual,
        nearest=nearest,
    )
    strong: dict[int, dict[int, dict[str, float]]] = defaultdict(dict)
    results: dict[int, dict[int, Line]] = {}

    def finish(index: int, river: River, tables: Sequence[np.ndarray]) -> None:
        with river:
            each = [
                company.shares(index, me, strong[index].get(me))[0] if plan else None
                for me in range(2)
            ]
            results[index] = try_all(river, each, tables)

    def go_through(indexes: Sequence[int], tables: Sequence[np.ndarray] = ()) -> None:
        with ThreadPoolExecutor(helpers) as pool:
            before: Future[None] | None = None
            for index in indexes:

                def opened(ways: int) -> River:
                    return simulator.river(index, sizes=sizes, all_in=all_in, ways=ways)

                # One at a time: each habit has to answer for every hand. A table may do what
                # the bot never does with some of them, and then it has to go on.
                river = opened(len(ways))
                first = ways[0]
                if plan and plan.strong == READ:
                    first = looks_in_front(first, strong[index], lists=(plan.compared,))
                ask(pool, [river], [{LEARNER: way} for way in (first, *ways[1:])], -1.0)
                more = [*several, *(crowd[name] for name in company.nearest_ones(index))]
                if plan and more:
                    with opened(len(more)) as other:
                        answers = [{LEARNER: in_parts(player)} for player in more]
                        ask(pool, [other], answers, RARE, whole=bool(plan.plan.copied))
                        river.take(other)
                if before is not None:
                    before.result()
                before = pool.submit(finish, index, river, tables)
            if before is not None:
                before.result()

    second = rivers["table"].astype(int) % 2 == 1
    go_through([index for index in drawn if not second[index]])
    worth = np.zeros((simulator_cells(results), ACTION_COUNT))
    for index in draws.tolist():
        if not second[index]:
            for line in results[index].values():
                worth += line.cells / weight[index]
    chosen, tables = choose(worth)
    go_through([index for index in drawn if second[index]], list(tables.values()))

    rows, each = lines(simulator, rivers, weight, draws, dict.fromkeys(drawn, (0, 1)))
    found = [results[index][me] for index, me in each]
    first = replace(
        rows,
        hands=rows.hands * (np.arange(len(rows.hands)) % 2 == 0),
        weights=rows.weights * (np.arange(len(rows.hands)) % 2 == 0),
        draws=rows.draws * (np.arange(len(rows.hands)) % 2 == 0),
    )
    chosen[:, 1] *= first.factor()
    return Tried(
        **vars(rows),
        best=np.array([line.best for line in found]),
        habits={
            name: np.array([line.habits[place] for line in found])
            for place, name in enumerate(HABITS)
        },
        tables={
            name: np.array([line.tables[place] if line.tables else 0.0 for line in found])
            for place, name in enumerate(tables)
        },
        chosen=chosen,
        bets=np.array([line.bets for line in found]),
        deep=deep,
    )


def simulator_cells(results: Mapping[int, Mapping[int, Line]]) -> int:
    """How many cells a table has."""
    first = next(iter(results.values()), None)
    if first is None:
        raise ValueError("no river was drawn from the first half of the tables; draw more")
    return len(next(iter(first.values())).cells)


def report(found: Tried) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    alive, names = found.groups()["jugadores"]
    whole = found.total(found.best)

    def number(rows: Drawn, gains: np.ndarray, most: float) -> dict[str, float]:
        money = rows.money(gains)
        return {
            "bb_per_100": rows.total(gains),
            "ci95": rows.error(gains),
            "percent_of_entry": rows.total(money),
            "percent_of_entry_ci95": rows.error(money),
            "share_of_the_best": rows.total(gains) / most,
        }

    def shown(value: Mapping[str, float]) -> str:
        return (
            f"{value['bb_per_100']:+6.2f} ±{value['ci95']:.2f}   "
            f"{value['percent_of_entry']:+6.2f} ±{value['percent_of_entry_ci95']:.2f} %   "
            f"{100 * value['share_of_the_best']:4.0f} %"
        )

    best = number(found, found.best, whole)
    money = found.money(found.best)
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.best),
        "hands": int(found.hands.sum()),
        "best": best
        | {
            "by_players": found.in_groups(found.best, alive, names),
            "percent_of_entry_by_players": found.in_groups(money, alive, names),
        },
        "habits": {},
        "deep_hands": found.deep,
        "for_deep": {},
        "tables": {},
        "chosen": [],
        "bets": {},
    }
    width = max(len(name) for name in HABITS)
    text = [
        f"{'':{width}}   por 100 manos   % de una entrada   de lo que hay",
        f"{'la mejor respuesta':{width}}  {shown(best)}",
        "    por jugadores vivos, en % de una entrada: "
        + "  ".join(
            f"{players} {value:.2f}"
            for players, value in output["best"]["percent_of_entry_by_players"].items()
        ),
    ]
    for name, gains in found.habits.items():
        output["habits"][name] = number(found, gains, whole)
        text.append(f"{name:{width}}  {shown(output['habits'][name])}")
    deep = found.about["stack"] >= DEEP
    for name in found.habits:
        if name.startswith(FOR_DEEP):
            gains = found.habits[name] * deep / max(found.deep, 1e-9)
            value = {"bb_per_100": found.total(gains), "ci95": found.error(gains)}
            output["for_deep"][name] = value
            text.append(
                f"    {name.split('.')[0]}, por 100 manos que empieza con {DEEP:.0f} ciegas o más "
                f"(el {100 * found.deep:.0f} %): {value['bb_per_100']:+.2f} ±{value['ci95']:.2f}"
            )
    second = found.half()
    most = second.total(second.best)
    text.append(
        "La tabla, elegida con la mitad de los torneos y medida en la otra mitad, donde la mejor "
        f"respuesta gana {most:.2f} ±{second.error(second.best):.2f}:"
    )
    for name, gains in second.tables.items():
        output["tables"][name] = number(second, gains, most)
        text.append(f"{name:{width}}  {shown(output['tables'][name])}")
    kinds = list(LINES.values())
    order = np.argsort(-found.chosen[:, 1], kind="stable")
    text.append("Sus casillas, con lo que parecían dar si después se juega lo mejor posible:")
    for cell in order[: TABLES["las 10 mejores"]]:
        action, gain = int(found.chosen[cell, 0]), float(found.chosen[cell, 1])
        kind, grade = kinds[cell // GRADES], cell % GRADES
        text.append(
            f"    {kind}, manos del {10 * grade} al {10 * grade + 10} %: {PLAYS[action]} "
            f"({gain:+.2f})"
        )
    for cell in order:
        action, gain = int(found.chosen[cell, 0]), float(found.chosen[cell, 1])
        output["chosen"].append(
            {
                "line": kinds[cell // GRADES],
                "tenth": int(cell % GRADES),
                "play": PLAYS[action],
                "gain": gain,
            }
        )
    text.append("La primera apuesta del bot, por tamaño (faroles: con menos de media mano ganada):")
    for action in range(SMALLEST, ACTION_COUNT):
        often, bluffs = (found.mean(found.bets[:, action, place]) for place in (0, 1))
        if often < 1e-4:
            continue
        # Of all its bets, each one as often as it is made.
        size, needed = (
            found.mean(found.bets[:, action, 0] * found.bets[:, action, place]) / often
            for place in (2, 3)
        )
        output["bets"][PLAYS[action]] = {
            "often": often,
            "bluffs": bluffs / often,
            "needed": needed,
            "size": size,
        }
        text.append(
            f"    {PLAYS[action]}: el {100 * often:.1f} % de las veces, de {size:.2f} botes; "
            f"{100 * bluffs / often:.0f} % de faroles, y harían falta {100 * needed:.0f} %"
        )
    return "\n".join(text), output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument(
        "--plan", metavar="TEXT", help="the bot works out its rivers: see river_solve.py"
    )
    parser.add_argument(
        "--known",
        type=named,
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="the plan may bring its hands and copy it",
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
        "--usual", type=Path, metavar="FILE", help="what recognise.py says of all of them"
    )
    parser.add_argument(
        "--iterations", type=int, default=Plan.iterations, help="if the plan does not say"
    )
    parser.add_argument(
        "--small-bet",
        action="store_true",
        help="the bot makes that of reads.py: see river_solve.py",
    )
    parser.add_argument("--tournaments", type=int, default=3072)
    parser.add_argument("--rivers", type=int, default=3000)
    parser.add_argument("--sizes", type=int, default=2, help="see river.py")
    parser.add_argument("--all-in", type=int, default=3)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    drawn = crowd(arguments.crowd)
    names = [*(name for name, _ in arguments.known), *arguments.known_person]
    plan = None
    usual = json.loads(arguments.usual.read_text("utf-8")) if arguments.usual else None
    if arguments.plan:
        try:
            plan = read_plan(arguments.plan, Plan(iterations=arguments.iterations))
            (plan,) = complete([plan], names, drawn, usual)
        except ValueError as error:
            parser.error(str(error))
    elif names or drawn:
        parser.error("whoever is known, is for a --plan")

    torch.set_num_threads(arguments.threads)
    bot, digest = load_policy(arguments.policy)
    if arguments.small_bet:
        bot = small_bet(bot)
    loaded = {name: load_policy(path) for name, path in arguments.known}
    people = {name: person(name) for name in (*arguments.known_person, *drawn)}
    known = {name: player for name, (player, _) in loaded.items()}
    known |= {name: people[name] for name in arguments.known_person}
    tables, each = shape(arguments.tournaments)
    with Simulator(
        [Lineup((LEARNER,) * 6)],
        tables=tables,
        threads=arguments.threads,
        seed=arguments.seed,
        collect=False,
        quota=each,
    ) as simulator:
        simulator.watch_rivers(1.0, seed=arguments.seed)
        counted = Counted(bot)
        play_out(simulator, {LEARNER: counted}, seed=arguments.seed)
        with torch.inference_mode():
            found = work_out(
                simulator,
                bot,
                count=arguments.rivers,
                plan=plan,
                known=known,
                crowd={name: people[name] for name in drawn},
                usual=usual,
                nearest=arguments.nearest,
                deep=counted.deep / max(counted.hands, 1),
                seed=arguments.seed,
                sizes=arguments.sizes,
                all_in=arguments.all_in,
                helpers=arguments.threads,
            )
    text, output = report(found)
    against = f"cuando calcula la última ronda ({plan.name})" if plan else "con su red"
    print(
        f"{output['drawn']} finales sorteados de {tables * each} torneos. Lo que gana "
        f"alguien al bot {against}:"
    )
    print(text)
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        measured = {
            "options": json.loads(json.dumps(vars(arguments), default=str)),
            "plan": {
                **asdict(plan.plan),
                **{key: value for key, value in plan._asdict().items() if key != "plan"},
            }
            if plan
            else None,
            "sha256": {
                str(arguments.policy): digest,
                **{str(path): loaded[name][1] for name, path in arguments.known},
            },
            **output,
        }
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
