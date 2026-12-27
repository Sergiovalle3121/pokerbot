#!/usr/bin/env python3
"""Rivers that have been worked out here, for the tests of the app to compare with.

The app works out its rivers with its own network runtime and from what one player sees. This
plays some tournaments with the network of a model and works out their rivers as
``river_solve.py`` does. It writes the seed and all the actions of each tournament, and what
the two players of each river would do in their turns, with the cards that they had:

    python training/tools/river_cases.py entrenamiento/bot/checkpoint.pt \\
        models/sng6_selfplay_v1 crates/poker-river/golden/river_plan.v1.json

If the plan copies people as they have been seen to play, somebody has to say what they usually
do. Some people may sit at the table, so that the bot has them in front, and it may make the
small bet of ``reads.py``.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.absent_rule import takes_the_blinds  # noqa: E402
from pokerlab_training.selfplay.evaluate import load_policy, play_out  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
from pokerlab_training.selfplay.people import (  # noqa: E402
    ALL_IN,
    CALL,
    CROWD,
    number,
    person,
    somebody,
)
from pokerlab_training.selfplay.reads import (  # noqa: E402
    RAISES_TO_STOP,
    SMALL_BET,
    looks_in_front,
    small_bet,
)
from pokerlab_training.selfplay.recognise import (  # noqa: E402
    NEAREST,
    READ,
    Company,
    exact_and_rough,
)
from pokerlab_training.selfplay.river import RARE, ask, in_parts  # noqa: E402
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.river_solve import (  # noqa: E402
    LIMIT,
    MIXTURE,
    for_the_app,
    read_plan,
)
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    Lineup,
    Plan,
    River,
    Simulator,
)

PLAN = "known=0.35 exit=0 least=0 plays=3-5-7-9 iterations=400 mixture=95/0/5"
Turn = tuple[int, bool, int, int]
"""A hand, whether it was already in the river, the action, and how many times the small bet of
whoever does it had been raised before that hand."""


def unrounded(policy: Player) -> Player:
    """The measurements round what a network computes, to go faster. The app does not."""

    def answer(features: Tensor) -> Tensor:
        with half_precision(False):
            return policy(features)

    return answer


def allowed(raises: int, action: int) -> bool:
    """What the tree of a river has: see ``Limits::OFFICIAL``."""
    return action <= CALL or raises < 2 or raises == 2 and action == ALL_IN


def worked_out(
    river: River, me: int, plan: Plan, pot: float, done: list[int], limit: float
) -> list[list[float] | None]:
    """What one of the two does in each of its turns when ``done`` is all that was done in the
    river, or nothing where its network has to play. The network took those decisions, so it
    may have done what this plan never does, and then nobody has worked out what comes next.
    It ends before something of the other one that is not in the tree, which the app puts
    there and this does not."""
    before, met = river.by_pair(1 - me)
    solution = river.solve(me, plan)
    after, _ = river.by_pair(1 - me, 0, solution)
    plays = ((after - before) / pot)[met > 0].max() <= limit
    found: list[list[float] | None] = []
    raises = 0
    for turn, action in enumerate(done):
        there = allowed(raises, action)
        if turn % 2 == me:
            chances = river.choices(me, solution, done[:turn]).tolist() if plays else None
            found.append(chances and [round(chance, 5) for chance in chances])
            plays &= there and (action <= CALL or action in plan.plays)
        elif not there:
            break
        raises += action > CALL
    return found


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="the checkpoint that the model came from")
    parser.add_argument("model", type=Path, help="path of the model without its extension")
    parser.add_argument("output", type=Path)
    parser.add_argument("--plan", default=PLAN, help="as in river_solve.py")
    parser.add_argument("--usual", type=Path, help="and so are these three")
    parser.add_argument("--nearest", type=int, default=NEAREST)
    parser.add_argument("--person", action="append", type=somebody, default=[], metavar="NAME")
    parser.add_argument("--small-bet", action="store_true", help="the bot makes that of reads.py")
    parser.add_argument("--tournaments", type=int, default=32)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=2)
    arguments = parser.parse_args()

    manifest = arguments.model.with_name(arguments.model.name + ".manifest.json")
    about = json.loads(manifest.read_text(encoding="utf-8"))
    digest = hashlib.sha256(arguments.policy.read_bytes()).hexdigest()
    if about["training"]["checkpoint_sha256"] != digest:
        raise SystemExit(f"{arguments.model.name} did not come from {arguments.policy}")
    named = read_plan(f"app: {arguments.plan}", Plan(mixture=MIXTURE))
    usual = json.loads(arguments.usual.read_text("utf-8")) if arguments.usual else None
    in_manifest, people = for_the_app(named, usual, nearest=arguments.nearest)
    if about.get("river_rule"):
        raise SystemExit("nobody has measured that rule of the river together with a plan")
    absent_rule = about.get("absent_rule")
    policy = unrounded(load_policy(arguments.policy)[0])
    # The ways to play of a river: the network, and then the people that the plan knows.
    known = [name for name in named.among if name != CROWD]
    crowd = [name for name in usual or () if number(name) is not None]
    exact, rough = exact_and_rough([named], {name: person(name) for name in known})
    ways = {name: in_parts(person(name)) for name in crowd}
    ways |= {name: in_parts(who) for name, who in (rough or exact).items()}
    places = {name: place for place, name in enumerate(known, 1)}
    seated = {LEARNER: policy} | {
        code: person(name) for code, name in enumerate(arguments.person, LEARNER + 1)
    }
    # As it plays while nobody has raised its small bet too often, and as it does after that.
    alone = in_parts(policy)
    parts = in_parts(small_bet(policy)) if arguments.small_bet else alone
    limit = in_manifest.get("reads", {}).get("limit", LIMIT)

    turns: list[list[Turn]] = [[] for _ in range(arguments.tournaments)]
    cases: list[list[Any]] = [[] for _ in range(arguments.tournaments)]
    with (
        Simulator(
            [Lineup((*(LEARNER,) * (6 - len(arguments.person)), *range(1, len(seated))))],
            tables=arguments.tournaments,
            threads=arguments.threads,
            seed=arguments.seed,
            collect=False,
            quota=1,
        ) as simulator,
        ThreadPoolExecutor(1) as pool,
    ):
        simulator.watch_rivers(1.0, seed=arguments.seed, absent_rule=absent_rule is not None)
        on_river = simulator.feature_names.index("street[3]")

        def keep(simulator: Simulator, actions: np.ndarray) -> None:
            if absent_rule:
                takes_the_blinds(simulator, actions)
            hands, late = simulator.hands(), simulator.features[:, on_river] > 0
            there = np.flatnonzero(simulator.policy != IDLE)
            each = (values[there].tolist() for values in (hands, late, actions, simulator.punished))
            for table, turn in zip(there.tolist(), zip(*each)):
                turns[table].append(turn)

        small_bets = (LEARNER,) if arguments.small_bet else ()
        play_out(simulator, seated, seed=arguments.seed, change=keep, small_bets=small_bets)
        seeds, rivers = simulator.seeds().tolist(), simulator.rivers()
        company = Company(
            rivers,
            [named],
            {} if rough else places,
            1 + len(known),
            rough=places if rough else None,
            crowd=crowd,
            usual=usual,
            nearest=arguments.nearest,
        )
        for index, (table, hand, pot) in enumerate(
            zip(rivers["table"].astype(int), rivers["hand"].astype(int), rivers["pot"])
        ):
            played = [turn for turn in turns[table] if turn[0] == hand and turn[1]]
            done = [action for _, _, action, _ in played]
            others = [ways[name] for name in (*known, *company.nearest_ones(index))]
            for me in range(min(2, len(done))):
                if rivers[f"code/{me}"][index] != LEARNER:
                    continue
                read: dict[int, dict[str, float]] = {}
                bot = alone if played[me][3] >= RAISES_TO_STOP else parts
                if named.strong == READ:
                    bot = looks_in_front(bot, read, lists=(named.compared,))
                with simulator.river(index, ways=1 + len(others)) as river:
                    # Whoever is in front may be another copy of the bot, so each way answers
                    # for all.
                    each = [dict.fromkeys(seated, way) for way in (bot, *others)]
                    ask(pool, [river], each, RARE)
                    (plan,) = company.shares(index, me, read.get(me))
                    found = worked_out(river, me, plan, float(pot), done, limit)
                    for turn, chances in enumerate(found):
                        cases[table].append([int(hand), 2 * turn + me, chances])
            print(f"\r{index + 1} rivers of {len(rivers['pot'])}", end="", flush=True)
    print()

    tournaments = [
        {
            "seed": seed,
            "actions": "".join(str(action) for _, _, action, _ in played),
            "rivers": sorted(rivers, key=lambda river: river[:2]),
        }
        for seed, played, rivers in zip(seeds, turns, cases)
    ]
    head = {"model_sha256": about["model_sha256"], "plan": in_manifest}
    head |= {"absent_rule": absent_rule} if absent_rule else {}
    head |= {"small_bet": SMALL_BET} if arguments.small_bet else {}
    head |= {"people": people} if people else {}
    lines = ",\n".join(json.dumps(tournament, separators=(",", ":")) for tournament in tournaments)
    text = json.dumps(head)[:-1] + ',\n"tournaments": [\n' + lines + "\n]}\n"
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(text, encoding="utf-8", newline="\n")
    count = sum(len(rivers) for rivers in cases)
    refused = sum(found is None for rivers in cases for _, _, found in rivers)
    print(
        f"{arguments.output}: {count} turns, {refused} of them for the network, {len(text)} bytes"
    )


if __name__ == "__main__":
    main()
