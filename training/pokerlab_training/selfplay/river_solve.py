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
from collections.abc import Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .evaluate import load_policy, play_out, shape, summarise
from .people import ODD_SIZES, PEOPLE, person
from .river import GROUP, RARE, Drawn, ask, draw, in_parts, lines
from .river_rule import Player
from .simulator import LEARNER, Lineup, Plan, River, Simulator

RIVAL = 1
LIMIT = 0.01
"""If some pair of the other player wins so many pots more than today, the network plays."""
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
MIXTURE = (0.95, 0.0, 0.05)
"""The bot, the known players and any pair at all, in the hands of the mixture."""
APP_PLAN = "river_plan.v1"
"""How the app names what it does with a plan: see ``crates/poker-river/src/play.rs``."""


def shares(plan: Plan, known: int) -> tuple[float, float]:
    """What the bot brings to the mixture of a plan, and each of so many known players."""
    own, others, _ = plan.mixture or MIXTURE
    if others > 0 and not known:
        raise ValueError("a part of the mixture is for known players, and there is nobody")
    return own, others / max(known, 1)


@dataclass(frozen=True)
class Today:
    """One player of one river when it asks its network. Money is in big blinds."""

    exposed: float
    """What the best answer of the other one adds to what that one wins."""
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

    @property
    def over(self) -> bool:
        return float(self.more.max()) > LIMIT


def solve_all(
    river: River,
    plans: Sequence[Plan],
    *,
    players: Sequence[int],
    rival: int,
    ways: int,
    pot: float,
) -> dict[int, tuple[Today, list[Line]]]:
    """What comes out of a river for those of its two players that are the bot. The bot is
    the first of its ways to play and ``rival``, which may be the same one, is the way in
    which the other player does. Of the rest only the hands count."""
    network, other = (0, None), (rival, None)

    def seated(me: int, mine: Any, theirs: Any) -> tuple[Any, Any]:
        return (mine, theirs) if me == 0 else (theirs, mine)

    results: dict[int, tuple[Today, list[Line]]] = {}
    before: dict[int, tuple[Any, ...]] = {}
    for me in players:
        sides = seated(me, network, other)
        best, usual = river.compare(1 - me, *sides)[:2]
        values = river.values(*sides)
        worth, met = river.by_pair(1 - me)
        brought = np.max([river.range(1 - me, way) for way in range(ways)], axis=0)
        before[me] = best, values, worth, met > 0, brought
        results[me] = Today(exposed=best - usual, missing=float(values[3 - me])), []
    for plan in plans:
        seconds, more, mine, safe = {}, {}, {}, {}
        for me in players:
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

        for me in players:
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


def work_out(
    simulator: Simulator,
    players: Mapping[int, Player],
    known: Mapping[str, Player],
    plans: Mapping[str, Plan],
    *,
    count: int,
    seed: int = 1,
    sizes: int = 2,
    all_in: int = 3,
    rare: float = RARE,
    helpers: int = 3,
    code: int = LEARNER,
) -> Solved:
    """Works out ``count`` rivers of a simulator that has finished, for the player with code
    zero. ``known`` are those whose hands are in the mixture. The mixture of each plan has
    three shares here: see ``MIXTURE``. The totals are for the hands of whoever has ``code``."""
    rivers = simulator.rivers()
    weight, draws = draw(rivers, count, seed)
    left = list(dict.fromkeys(draws.tolist()))
    bot = players[LEARNER]
    playing = list(dict.fromkeys(players.values()))
    ways = list(dict.fromkeys([bot, *playing, *known.values()]))
    parts = {way: in_parts(way) for way in ways}

    def mixed(plan: Plan) -> Plan:
        own, each = shares(plan, len(known))
        parts = (own * (way is bot) + each * (way in known.values()) for way in ways)
        return replace(plan, mixture=tuple(parts))

    ready = [mixed(plan) for plan in plans.values()]
    results: dict[int, dict[int, tuple[Today, list[Line]]]] = {}

    def open_river(index: int) -> River:
        return simulator.river(index, sizes=sizes, all_in=all_in, ways=1)

    def finish(index: int, river: River) -> None:
        codes = [int(rivers[f"code/{me}"][index]) for me in range(2)]
        measured = [me for me in range(2) if codes[me] == LEARNER]
        other = players[codes[1 - measured[0]]]
        with river:
            results[index] = solve_all(
                river,
                ready,
                players=measured,
                rival=ways.index(other),
                ways=len(ways),
                pot=float(rivers["pot"][index]),
            )

    with ThreadPoolExecutor(helpers) as pool:
        finishing: list[Future[None]] = []
        for start in range(0, len(left), GROUP):
            group = left[start : start + GROUP]
            whole: list[River] = []
            for way in ways:
                # Each one answers only what it needs with the hands that it brings. What it
                # would do in the place of the bot only matters if the bot is its own rival.
                opened = list(pool.map(open_river, group))
                answers = dict.fromkeys(players, parts[way])
                if len(players) > 1:
                    answers[LEARNER] = parts[bot]
                ask(pool, opened, [answers], rare, whole=way in playing)
                if way is bot:
                    whole = opened
                    continue
                for river, other in zip(whole, opened):
                    river.take(other)
                    other.close()
            for future in finishing:
                future.result()
            finishing = [pool.submit(finish, *each) for each in zip(group, whole)]
        for future in finishing:
            future.result()
    asked = {index: list(found) for index, found in results.items()}
    drawn, each = lines(simulator, rivers, weight, draws, asked, code)
    return Solved(
        **vars(drawn),
        today=[results[index][me][0] for index, me in each],
        plans={
            name: [results[index][me][1][place] for index, me in each]
            for place, name in enumerate(plans)
        },
    )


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
    network = {
        "best_answer": number(today, theirs=True),
        "missing_sizes": found.mean(np.array([line.missing for line in found.today])),
    }
    text = [
        f"  la red: la mejor respuesta le gana {shown(network['best_answer'], '')} ciegas por "
        f"cada 100 manos ({money(network['best_answer'], '')} por torneo); el otro hace algo "
        f"que el árbol no tiene el {100 * network['missing_sizes']:.2f} % de las veces"
    ]
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.today),
        "hands": int(found.hands.sum()),
        "network": network,
        "plans": {},
    }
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
        }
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
            f"    gana más que la red: {shown(result['gain'])} ({money(result['gain'])}), y el otro "
            f"pierde {shown(result['lost'], '')} ({money(result['lost'], '')})",
            "    con la red donde una pareja pasa del límite: "
            f"{shown(result['exposed_guarded'], '')} y {shown(result['gain_guarded'])}; pasa el "
            f"{100 * result['over']:.1f} % de las veces ({flagged})",
            "    lo que gana de más cada pareja, en % del bote (mediana / 95 % / máximo): la "
            f"peor {worst}; de las probables {likely}; la del percentil 95 {high}",
            f"    segundos en un hilo (mediana / 95 % / máximo): {seconds}",
        ]
        if itself:
            players = "  ".join(
                f"{group} {value:+.2f}" for group, value in result["both"]["by_players"].items()
            )
            text.insert(
                -3,
                f"    si calculan los dos, cada uno gana {shown(result['both'])}; por jugadores "
                f"vivos, {players}",
            )
    return "\n".join(text), output


def read_plan(text: str, default: Plan) -> tuple[str, Plan]:
    """From «name: known=0.1 exit=0 plays=3-5-9 mixture=60/30/10»."""
    name, _, rest = text.partition(":")
    changes: dict[str, Any] = {}
    for part in rest.split():
        key, _, value = part.partition("=")
        if key == "plays":
            changes[key] = tuple(int(play) for play in value.split("-"))
        elif key == "mixture":
            changes[key] = tuple(float(share) / 100 for share in value.split("/"))
        else:
            changes[key] = int(value) if key == "iterations" else float(value)
    plan = replace(default, **changes)
    if plan.mixture and (len(plan.mixture) != 3 or not math.isclose(sum(plan.mixture), 1.0)):
        raise ValueError("a mixture has three shares, and they add up to 100")
    return name.strip(), plan


def for_the_app(plan: Plan) -> dict[str, Any]:
    """A plan as the manifest of a bot asks for it. The app knows nobody but its network."""
    own, others, _ = plan.mixture or MIXTURE
    if others:
        raise ValueError("the app does not know the other players of that mixture")
    return {
        "version": APP_PLAN,
        "iterations": plan.iterations,
        "plays": list(plan.plays),
        "own_hands": own,
        "known": plan.known,
        "any": plan.any,
        "least": plan.least,
        "exit": plan.exit,
    }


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
        "--person",
        action="append",
        choices=tuple(PEOPLE),
        default=[],
        help="a rival that is made up. It bets any amount until the river, but there only the "
        "sizes of the bot",
    )
    parser.add_argument(
        "--known", **several, help="its hands are in the mixture. It may be a rival too"
    )
    parser.add_argument(
        "--plan",
        action="append",
        metavar="TEXT",
        help="«name: key=value ...» with the fields of a Plan: iterations, known, any, least, "
        "exit, plays=2-5-9 and mixture=60/30/10. Without any, "
        + "; ".join(PLANS).replace("%", "%%"),
    )
    parser.add_argument("--iterations", type=int, default=200, help="of plans that do not say")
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
    parser.add_argument("--sizes", type=int, default=2, help="see river.py")
    parser.add_argument("--all-in", type=int, default=3)
    parser.add_argument("--rare", type=float, default=RARE)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    default = Plan(iterations=arguments.iterations)
    plans = dict(read_plan(text, default) for text in arguments.plan or PLANS)

    torch.set_num_threads(arguments.threads)
    digests: dict[str, str] = {}
    loaded: dict[Path, Player] = {}

    def load(path: Path) -> Player:
        if path.resolve() not in loaded:
            loaded[path.resolve()], digests[str(path)] = load_policy(path)
        return loaded[path.resolve()]

    bot = load(arguments.policy)
    rivals = {name: load(path) for name, path in arguments.rival}
    rivals |= {name: person(name) for name in arguments.person}
    known = {name: load(path) for name, path in arguments.known}
    options = json.loads(json.dumps(vars(arguments), default=str))
    measured: dict[str, Any] = {
        "options": options,
        "plans": {name: asdict(plan) for name, plan in plans.items()},
        "sha256": digests,
        "against": {},
    }
    tables, each = shape(arguments.tournaments)
    for name, rival in (("él mismo", None), *rivals.items()):
        count = arguments.rival_rivers if rival else arguments.rivers
        if count == 0:
            continue
        players = {LEARNER: bot} if rival is None else {LEARNER: bot, RIVAL: rival}
        alone = arguments.alone and rival is not None
        who, others = (RIVAL, LEARNER) if alone else (LEARNER, RIVAL)
        lineup = Lineup((LEARNER,) * 6 if rival is None else (who, *(others,) * 5))
        with Simulator(
            [lineup],
            tables=tables,
            threads=arguments.threads,
            seed=arguments.seed,
            collect=False,
            odd_sizes=ODD_SIZES if name in arguments.person else 0.0,
            quota=each,
        ) as simulator:
            simulator.watch_rivers(1.0, seed=arguments.seed, code=who)
            play_out(simulator, players, seed=arguments.seed)
            match = summarise(simulator.tally(simulator.tallies(), 0, who))
            with torch.inference_mode():
                found = work_out(
                    simulator,
                    players,
                    known,
                    plans,
                    count=count,
                    seed=arguments.seed,
                    sizes=arguments.sizes,
                    all_in=arguments.all_in,
                    rare=arguments.rare,
                    helpers=arguments.threads,
                    code=who,
                )
        text, output = report(found, itself=rival is None)
        print(
            f"contra {name}: {output['drawn']} finales sorteados de {tables * each} "
            f"torneos, en los que {'él, solo contra cinco bots,' if alone else 'el bot'} gana "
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
