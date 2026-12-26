"""Teaches a network to play the river as the bot does when it works it out with a plan.

To work out a river takes half a second, so to train somebody against a bot that does it would
take days. A network that has learned what comes out answers at once: it is not as good, but what
a rival finds against it says how much there is left to win from the bot.

The bot plays tournaments against itself, against five copies of it with each rival, and among
five strangers of each kind. In some of the rivers that it begins against one of them, it works
out what to do as it would in a real game: with the hands that its network brings, and reading how
strong the other one seems by what it has seen of it. From each river come so many decisions with
what to do there, the ones that come often and those with much to win first, also after things that
the other one hardly ever does: see ``crates/poker-river/src/lessons.rs``. A copy of the network
learns them in one pass.

What it has learned is only good for the river against one opponent, with the hands that the
first network brings and that plan. See ``--target-river-policy`` in ``train.py``.
"""

from __future__ import annotations

import argparse
import math
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import torch

from .evaluate import load_policy, play_out, shape
from .people import ODD_SIZES, person
from .recognise import Named
from .river import draw
from .river_rule import Player
from .river_solve import LIMIT_OF_READING, RIVAL, STRANGERS, ask_all, named, read_plan
from .simulator import LEARNER, Lineup, Plan, River, Simulator, Table
from .strangers import KINDS, Strangers
from .turn_lessons import teach

EACH = 512
"""Rivers that come from the same tournaments, and that are kept in one file."""
TOURNAMENTS = 256
DECISIONS = 200
"""How many are learned from each river."""


def gather(
    bot: Player,
    others: Mapping[int, Player],
    path: Path,
    *,
    seed: int,
    plan: Named,
    rivers: int = EACH,
    decisions: int = DECISIONS,
    tournaments: int = TOURNAMENTS,
    threads: int = 4,
) -> None:
    """Writes the lessons of so many rivers of the bot against these others, all from the same
    tournaments. One of them plays alone against five bots, and several play five against one."""
    players = {LEARNER: bot, **others}
    tables, each = shape(tournaments)
    several = len(others) > 1
    who, whom = (RIVAL, LEARNER) if others else (LEARNER, LEARNER)
    lineups = [Table().one_among(who, whom)]
    if several:
        lineups = [Lineup((LEARNER, *range(first, first + 5))) for first in list(others)[::5]]
    with Simulator(
        lineups,
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        odd_sizes=ODD_SIZES if several else 0.0,
        quota=each,
    ) as simulator:
        simulator.watch_rivers(1.0, seed=seed, code=LEARNER if several else who)
        play_out(simulator, players, seed=seed)
        begun = simulator.rivers()
        times = Counter(draw(begun, rivers, seed)[1].tolist())

        def learn(
            index: int, river: River, shares: Mapping[int, Sequence[Plan]], rival: int, _: int
        ) -> list[tuple[np.ndarray, np.ndarray]]:
            lessons = []
            count = decisions * times[index] // len(shares)
            most = LIMIT_OF_READING * float(begun["pot"][index])
            for me, (known,) in shares.items():
                worth, met = river.by_pair(1 - me)
                solution = river.solve(me, known)
                more = (river.by_pair(1 - me, 0, solution)[0] - worth)[met > 0]
                # As in the app, the network plays wherever some pair would win too much.
                side = 0, None if more.max() > most else solution
                sides = [side, (rival, None)][:: 1 - 2 * me]
                chosen = int(np.random.default_rng((seed, index, me)).integers(2**32))
                lessons.append(river.teach(me, count, *sides, seed=chosen))
            return lessons

        with torch.inference_mode():
            known = {name: person(name) for name in plan.among}
            asked = ask_all(
                simulator, players, known, [plan], learn, count=rivers, seed=seed, helpers=threads
            )
    lessons = [lesson for index in sorted(asked.found) for lesson in asked.found[index]]
    features, does = (np.concatenate(parts) for parts in zip(*lessons))
    part = path.with_suffix(".part.npz")
    np.savez_compressed(part, features=features, chances=does)
    part.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("checkpoint", type=Path, help="the network of the bot")
    parser.add_argument("folder", type=Path, help="for the lessons, and for what has learned them")
    parser.add_argument("--plan", required=True, metavar="TEXT", help="as for river_solve.py")
    parser.add_argument(
        "--rival",
        type=named,
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="the bot also plays against it, as when it was trained",
    )
    parser.add_argument(
        "--strangers",
        choices=KINDS,
        action="append",
        default=[],
        help=f"the bot also plays among {STRANGERS} rivals of strangers.py",
    )
    parser.add_argument("--rivers", type=int, default=10_240, help="how many to work out in all")
    parser.add_argument("--each", type=int, default=EACH, help="how many of them in each file")
    parser.add_argument("--tournaments", type=int, default=TOURNAMENTS, help="for each file")
    parser.add_argument("--decisions", type=int, default=DECISIONS, help="from each river")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    options = parser.parse_args()
    try:
        plan = read_plan(options.plan, Plan())
    except ValueError as error:
        parser.error(str(error))

    torch.set_num_threads(options.threads)
    bot, _ = load_policy(options.checkpoint)
    against: dict[str, Mapping[int, Player]] = {"él mismo": {}}
    against |= {name: {RIVAL: load_policy(path)[0]} for name, path in options.rival}
    for kind in options.strangers:
        several = Strangers(kind, STRANGERS, options.seed)
        codes = range(RIVAL, RIVAL + STRANGERS)
        against[f"desconocidos ({kind})"] = {code: several.one(code - RIVAL) for code in codes}
    folder: Path = options.folder / "lessons"
    folder.mkdir(parents=True, exist_ok=True)
    count = math.ceil(options.rivers / options.each)
    files = [folder / f"{number:04d}.npz" for number in range(count)]
    for number, path in enumerate(files):
        name = list(against)[number % len(against)]
        # What there was when it was stopped does not have to be worked out again.
        if not path.exists():
            gather(
                bot,
                against[name],
                path,
                seed=options.seed * 10_000 + number,
                plan=plan,
                rivers=options.each,
                decisions=options.decisions,
                tournaments=options.tournaments,
                threads=options.threads,
            )
            done = (number + 1) * options.each
            print(f"{done} finales calculados; los últimos, contra {name}", flush=True)
    result = teach(options.checkpoint, files, options.folder, seed=options.seed)
    print(
        f"aprendidas {result['learned']} decisiones: en las que no vio, la distancia al cálculo "
        f"baja de {result['before']:.4f} a {result['after']:.4f}"
    )


if __name__ == "__main__":
    main()
