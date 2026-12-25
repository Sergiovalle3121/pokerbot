"""What a bot gains if it works out the river instead of asking its network.

It takes the same rivers as ``river.py``: those that two networks begin alone, drawn by
chance. In each one, and for each of the two players, it works out how to play it in every
way of a list of plans. Then it asks four things. How much the best answer would win from it.
What it wins, compared with the network, from players who bring their own hands and play as
they do. What each pair of cards of the other player can win now, compared with what it could
win from the network. And how long it takes.

``crates/poker-sim/src/river/solve.rs`` explains the plans.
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

from .evaluate import load_policy, play_out, summarise
from .network import Policy
from .river import GROUP, RARE, Drawn, ask, draw, lines
from .simulator import LEARNER, Lineup, Plan, River, Simulator

LIMIT = 0.01
"""If some pair of the other player wins so many pots more than today, the network plays."""
ITSELF = "él mismo"
PLANS = (
    "margen máximo: known=0",
    "10 %: known=0.1",
    "20 %: known=0.2",
    "10 % con salida: known=0.1 exit=0",
    "20 % con salida: known=0.2 exit=0",
    "solo la mezcla: known=1",
)
MIXTURE = (0.6, 0.3, 0.1)
"""The bot, the known players and any pair at all, in the hands of the mixture."""


@dataclass(frozen=True)
class Today:
    """One player of one river when both ask their networks. Money is in big blinds."""

    alone: float
    """What the best answer of this one adds, if the other one is the bot."""
    often: tuple[float, ...]
    """How likely each rival is to come here, compared with the bot."""
    missing: tuple[float, ...]
    """How often each rival does something that is not in the tree."""
    best: tuple[float, ...]
    """What the best answer adds to what each rival wins, with the hands of that rival."""


@dataclass(frozen=True)
class Line:
    """The same player when it works out the river with one plan."""

    seconds: float
    alone: float
    """What the best answer of this one adds, if both work it out."""
    both: float
    """What this one gains if both work it out."""
    guarded: float
    guarded_both: float
    """Those two if the network plays wherever some pair wins more than it should."""
    against: tuple[float, ...]
    """What it gains against each rival, that asks its network."""
    best: tuple[float, ...]
    """What the best answer with the hands of each rival gains."""
    more: np.ndarray
    """For each pair that the other one may have, how many pots more it can win."""
    likely: np.ndarray
    """Which of those pairs some player of the list brings now and then."""

    @property
    def over(self) -> bool:
        return float(self.more.max()) > LIMIT


def solve_all(
    river: River, plans: Sequence[Plan], *, ways: int, rivals: int, pot: float
) -> list[tuple[Today, list[Line]]]:
    """What comes out for the two players of a river. The first of its ways to play is the
    bot. That one and the next ones up to ``rivals`` play against it, and of the rest only
    their hands count."""
    network = (0, None)
    seats = []
    usual = river.values(network, network)
    for me in range(2):
        other = 1 - me
        best, now = river.compare(me, network, network)[:2]
        worth, met = river.by_pair(other)
        ranges = np.array([river.range(other, way) for way in range(ways)])
        # How each rival plays with its hands, and how often it brings each one.
        played = [river.values(*_seated(me, network, (way, None))) for way in range(rivals)]
        shares = ranges[:rivals] * met
        shares /= shares.sum(axis=1, keepdims=True)
        today = Today(
            alone=best - now,
            often=tuple(float(found[4] / usual[4]) for found in played),
            missing=tuple(float(found[2 + other]) for found in played),
            best=tuple((shares @ worth - [found[other] for found in played]).tolist()),
        )
        seats.append((today, now, worth, met, ranges.max(axis=0), played, shares))
    lines: list[list[Line]] = [[], []]
    for plan in plans:
        sides, guarded, seconds, more = [], [], [], []
        for me, (_, _, worth, met, _, _, _) in enumerate(seats):
            began = time.thread_time()
            solution = river.solve(me, plan)
            seconds.append(time.thread_time() - began)
            more.append((river.by_pair(1 - me, 0, solution)[0] - worth) / pot)
            sides.append((0, solution))
            guarded.append(network if more[me][met > 0].max() > LIMIT else sides[me])
        for me, (_, before, _, met, most, played, shares) in enumerate(seats):
            best, now = river.compare(me, *sides)[:2]
            safe, safe_now = (best, now) if guarded == sides else river.compare(me, *guarded)[:2]
            found = [river.values(*_seated(me, sides[me], (way, None))) for way in range(rivals)]
            there = met > 0
            lines[me].append(
                Line(
                    seconds=seconds[me],
                    alone=best - now,
                    both=now - before,
                    guarded=safe - safe_now,
                    guarded_both=safe_now - before,
                    against=tuple(float(a[me] - b[me]) for a, b in zip(found, played)),
                    best=tuple((shares @ more[me] * pot).tolist()),
                    more=more[me][there].astype(np.float32),
                    likely=(most * len(most) >= plan.least)[there],
                )
            )
    return [(seat[0], line) for seat, line in zip(seats, lines)]


def _seated(me: int, mine: Any, other: Any) -> tuple[Any, Any]:
    return (mine, other) if me == 0 else (other, mine)


@dataclass(frozen=True)
class Solved(Drawn):
    """What came out of some rivers, with a line for each player of each one."""

    rivals: tuple[str, ...]
    today: list[Today]
    plans: dict[str, list[Line]]

    def often(self, rival: int) -> np.ndarray:
        """A line of a rival counts as often as that one, and not the bot, comes there."""
        return np.array([line.often[rival] for line in self.today])

    def percentiles(self, values: np.ndarray, places: Sequence[float]) -> list[float]:
        """Over all the rivers, each one counted once, and all their values alike."""
        weight = np.broadcast_to(1 / self.about["weight"], values.T.shape).T.ravel()
        values = values.ravel()
        order = np.argsort(values)
        sums = np.cumsum(weight[order])
        at = np.searchsorted(sums, np.array(places) / 100 * sums[-1])
        return values[order][np.minimum(at, len(values) - 1)].tolist()


def work_out(
    simulator: Simulator,
    bot: Policy,
    rivals: Mapping[str, Policy],
    known: Mapping[str, Policy],
    plans: Mapping[str, Plan],
    *,
    count: int,
    seed: int = 1,
    sizes: int = 2,
    all_in: int = 3,
    rare: float = RARE,
    helpers: int = 3,
) -> Solved:
    """Works out ``count`` rivers of a simulator that has finished. ``rivals`` play as they
    do; ``known`` are those whose hands are in the mixture. The mixture of each plan has
    three shares here: see ``MIXTURE``."""
    rivers = simulator.rivers()
    weight, draws = draw(rivers, count, seed)
    left = list(dict.fromkeys(draws.tolist()))
    playing = [bot, *rivals.values()]
    networks = [*playing, *(each for each in known.values() if each not in playing)]

    def shares(plan: Plan) -> tuple[float, ...]:
        own, others, _ = plan.mixture or MIXTURE
        each = others / len(known) if known else 0.0
        return tuple(
            own * (network is bot) + each * (network in known.values()) for network in networks
        )

    ready = [replace(plan, mixture=shares(plan)) for plan in plans.values()]
    results: dict[int, dict[int, tuple[Today, list[Line]]]] = {}

    def open_river(index: int) -> River:
        return simulator.river(index, sizes=sizes, all_in=all_in, ways=1)

    def finish(index: int, river: River) -> None:
        with river:
            pot = float(rivers["pot"][index])
            found = solve_all(river, ready, ways=len(networks), rivals=len(playing), pot=pot)
        results[index] = {
            me: each for me, each in enumerate(found) if rivers[f"code/{me}"][index] == LEARNER
        }

    with ThreadPoolExecutor(helpers) as pool:
        finishing: list[Future[None]] = []
        for start in range(0, len(left), GROUP):
            group = left[start : start + GROUP]
            whole: list[River] = []
            for place, network in enumerate(networks):
                # Each one answers only what it needs with the hands that it brings.
                opened = list(pool.map(open_river, group))
                ask(pool, opened, [{LEARNER: network}], rare, whole=place < len(playing))
                if place == 0:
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
    drawn, each = lines(simulator, rivers, weight, draws, asked)
    return Solved(
        **vars(drawn),
        rivals=(ITSELF, *rivals),
        today=[results[index][me][0] for index, me in each],
        plans={
            name: [results[index][me][1][place] for index, me in each]
            for place, name in enumerate(plans)
        },
    )


def report(found: Solved) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""

    def number(gains: np.ndarray) -> dict[str, float]:
        return {"bb_per_100": found.total(gains), "ci95": found.error(gains)}

    def shown(value: Mapping[str, float], sign: str = "+") -> str:
        return f"{value['bb_per_100']:{sign}.2f} ±{value['ci95']:.2f}"

    alive, names = found.groups()["jugadores"]
    today = np.array([line.alone for line in found.today])
    network: dict[str, Any] = {"best_answer": number(today), "rivals": {}}
    for place, rival in enumerate(found.rivals):
        often = found.often(place)
        rows = [(line.missing[place], line.best[place]) for line in found.today]
        missing, best = np.array(rows).T
        network["rivals"][rival] = {
            "how_often": found.mean(often),
            "missing_sizes": found.mean(missing * often) / found.mean(often),
            "best_answer": number(best * often),
        }
    text = [
        f"la red: la mejor respuesta le gana {shown(network['best_answer'], '')} ciegas por cada "
        "100 manos; con las manos de cada rival, "
        + ", ".join(
            f"{rival} {shown(each['best_answer'], '')}" for rival, each in network["rivals"].items()
        ),
        "  lo que hacen los rivales y el árbol no tiene: "
        + ", ".join(
            f"{rival} {100 * each['missing_sizes']:.2f} %"
            for rival, each in network["rivals"].items()
        ),
    ]
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.today),
        "hands": int(found.hands.sum()),
        "network": network,
        "plans": {},
    }
    for name, rows in found.plans.items():

        def column(field: str, rows: Sequence[Line] = rows) -> np.ndarray:
            return np.array([getattr(line, field) for line in rows])

        over = column("over").astype(float)
        worst = np.array([line.more.max() for line in rows])
        likely = np.array([line.more[line.likely].max() for line in rows])
        high = np.array([np.percentile(line.more, 95) for line in rows])
        seconds = column("seconds")
        against, best = column("against"), column("best")
        result = {
            "best_answer": number(column("alone")),
            "best_answer_guarded": number(column("guarded")),
            "both": number(column("both")),
            "both_by_players": found.in_groups(column("both"), alive, names),
            "both_guarded": number(column("guarded_both")),
            "both_guarded_by_players": found.in_groups(column("guarded_both"), alive, names),
            "against": {},
            "against_guarded": {},
            "best_answer_against": {},
            "guarded_share": found.mean(over),
            "guarded_by_players": {
                players: [int(over[alive == group].sum()), int((alive == group).sum())]
                for group, players in enumerate(names)
            },
            "pairs_in_pots": {
                "worst: 50, 95, 100": found.percentiles(worst, (50, 95, 100)),
                "worst of the likely: 50, 95, 100": found.percentiles(likely, (50, 95, 100)),
                "the 95th: 50, 95, 100": found.percentiles(high, (50, 95, 100)),
                "average": found.mean(np.array([line.more.mean() for line in rows])),
            },
            "seconds: 50, 95, 100": found.percentiles(seconds, (50, 95, 100)),
        }
        for place, rival in enumerate(found.rivals):
            often = found.often(place)
            result["against"][rival] = number(against[:, place] * often)
            result["against_guarded"][rival] = number(against[:, place] * often * (1 - over))
            result["best_answer_against"][rival] = number(best[:, place] * often)
        output["plans"][name] = result
        pairs = {
            title: " / ".join(f"{100 * value:+.2f}" for value in values)
            for title, values in result["pairs_in_pots"].items()
            if title != "average"
        }
        players = [f"{group} {result['both_by_players'][group]:+.2f}" for group in names]
        flagged = ", ".join(
            f"{group}: {many} de {total}"
            for group, (many, total) in result["guarded_by_players"].items()
        )
        text += [
            f"{name}: la mejor respuesta le gana {shown(result['best_answer'], '')}; con la red "
            f"donde alguna pareja pasa del límite, {shown(result['best_answer_guarded'], '')}",
            "  gana más que la red contra "
            + ", ".join(f"{rival} {shown(each)}" for rival, each in result["against"].items()),
            "  la mejor respuesta con las manos de cada uno cambia "
            + ", ".join(
                f"{rival} {shown(each)}" for rival, each in result["best_answer_against"].items()
            ),
            f"  si calculan los dos, cada uno gana {shown(result['both'])}; por jugadores vivos, "
            + "  ".join(players),
            f"  lo que gana de más la peor pareja, en % del bote (mediana / 95 % / máximo): "
            f"{pairs['worst: 50, 95, 100']}; de las probables, "
            f"{pairs['worst of the likely: 50, 95, 100']}; la del percentil 95, "
            f"{pairs['the 95th: 50, 95, 100']}",
            f"  pasan del límite el {100 * result['guarded_share']:.1f} % de las veces; por "
            f"jugadores vivos, {flagged}",
            "  segundos por solución en un hilo (mediana / 95 % / máximo): "
            + " / ".join(f"{value:.2f}" for value in result["seconds: 50, 95, 100"]),
        ]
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
        elif key == "iterations":
            changes[key] = int(value)
        else:
            changes[key] = float(value)
    plan = replace(default, **changes)
    if plan.mixture and (len(plan.mixture) != 3 or not math.isclose(sum(plan.mixture), 1.0)):
        raise ValueError("a mixture has three shares, and they add up to 100")
    return name.strip(), plan


def named(text: str) -> tuple[str, Path]:
    name, _, path = text.partition("=")
    if not path:
        raise argparse.ArgumentTypeError(f"{text!r} is not NAME=PATH")
    return name, Path(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument(
        "--rival",
        type=named,
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="plays against the bot as it does",
    )
    parser.add_argument(
        "--known",
        type=named,
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="its hands are in the mixture. It may be a rival too",
    )
    parser.add_argument(
        "--plan",
        action="append",
        metavar="TEXT",
        help="«name: key=value ...» with the fields of a Plan: iterations, known, any, least, "
        "exit, plays=2-5-9 and mixture=60/30/10. Without any, " + "; ".join(PLANS),
    )
    parser.add_argument("--iterations", type=int, default=200, help="of plans that do not say")
    parser.add_argument("--tournaments", type=int, default=3072)
    parser.add_argument("--rivers", type=int, default=400)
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
    loaded: dict[Path, Policy] = {}

    def load(path: Path) -> Policy:
        if path.resolve() not in loaded:
            loaded[path.resolve()], digests[str(path)] = load_policy(path)
        return loaded[path.resolve()]

    bot = load(arguments.policy)
    rivals = {name: load(path) for name, path in arguments.rival}
    known = {name: load(path) for name, path in arguments.known}
    tables = min(arguments.tournaments, 3072)
    with Simulator(
        [Lineup((LEARNER,) * 6)],
        tables=tables,
        threads=arguments.threads,
        seed=arguments.seed,
        collect=False,
        quota=math.ceil(arguments.tournaments / tables),
    ) as simulator:
        simulator.watch_rivers(1.0, seed=arguments.seed)
        play_out(simulator, {LEARNER: bot}, seed=arguments.seed)
        match = summarise(simulator.tally(simulator.tallies(), 0, LEARNER))
        with torch.inference_mode():
            found = work_out(
                simulator,
                bot,
                rivals,
                known,
                plans,
                count=arguments.rivers,
                seed=arguments.seed,
                sizes=arguments.sizes,
                all_in=arguments.all_in,
                rare=arguments.rare,
                helpers=arguments.threads,
            )
    text, output = report(found)
    print(f"{output['drawn']} finales sorteados de {arguments.tournaments} torneos")
    print(text)
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        options = json.loads(json.dumps(vars(arguments), default=str))
        measured = {
            "options": options,
            "plans": {name: asdict(plan) for name, plan in plans.items()},
            "sha256": digests,
            "match": match,
            "results": output,
        }
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
