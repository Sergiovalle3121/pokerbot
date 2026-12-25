#!/usr/bin/env python3
"""Rivers that have been worked out here, for the tests of the app to compare with.

The app works out its rivers with its own network runtime and from what one player sees. This
plays some tournaments with the network of a model and works out their rivers as
``river_solve.py`` does. It writes the seed and all the actions of each tournament, and what
the two players of each river would do in their first turn, with the cards that they had:

    python training/tools/river_cases.py entrenamiento/bot/checkpoint.pt \\
        models/sng6_selfplay_v1 crates/poker-river/golden/river_plan.v1.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import load_policy, play_out  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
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
Turn = tuple[int, bool, int]
"""A hand, whether it was already in the river, and the action."""


def unrounded(policy: Player) -> Player:
    """The measurements round what a network computes, to go faster. The app does not."""

    def answer(features: Tensor) -> Tensor:
        with half_precision(False):
            return policy(features)

    return answer


def worked_out(
    river: River, me: int, plan: Plan, pot: float, path: list[int]
) -> list[float] | None:
    """What one of the two does after ``path``, or nothing if its network has to play."""
    before, met = river.by_pair(1 - me)
    solution = river.solve(me, plan)
    after, _ = river.by_pair(1 - me, 0, solution)
    if ((after - before) / pot)[met > 0].max() > LIMIT:
        return None
    return [round(chance, 5) for chance in river.choices(me, solution, path).tolist()]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="the checkpoint that the model came from")
    parser.add_argument("model", type=Path, help="path of the model without its extension")
    parser.add_argument("output", type=Path)
    parser.add_argument("--plan", default=PLAN, help="as in river_solve.py")
    parser.add_argument("--tournaments", type=int, default=32)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=2)
    arguments = parser.parse_args()

    manifest = arguments.model.with_name(arguments.model.name + ".manifest.json")
    about = json.loads(manifest.read_text(encoding="utf-8"))
    digest = hashlib.sha256(arguments.policy.read_bytes()).hexdigest()
    if about["training"]["checkpoint_sha256"] != digest:
        raise SystemExit(f"{arguments.model.name} did not come from {arguments.policy}")
    plan = read_plan(f"app: {arguments.plan}", Plan(mixture=MIXTURE)).plan
    in_manifest = for_the_app(plan)
    # The river has no other way to play than that of the network.
    alone = replace(plan, mixture=(in_manifest["own_hands"],))
    policy = unrounded(load_policy(arguments.policy)[0])
    parts = in_parts(policy)

    turns: list[list[Turn]] = [[] for _ in range(arguments.tournaments)]
    cases: list[list[Any]] = [[] for _ in range(arguments.tournaments)]
    with (
        Simulator(
            [Lineup((LEARNER,) * 6)],
            tables=arguments.tournaments,
            threads=arguments.threads,
            seed=arguments.seed,
            collect=False,
            quota=1,
        ) as simulator,
        ThreadPoolExecutor(1) as pool,
    ):
        simulator.watch_rivers(1.0, seed=arguments.seed)
        on_river = simulator.feature_names.index("street[3]")

        def keep(simulator: Simulator, actions: np.ndarray) -> None:
            hands, late = simulator.hands(), simulator.features[:, on_river] > 0
            for table in np.flatnonzero(simulator.policy != IDLE).tolist():
                turns[table].append((int(hands[table]), bool(late[table]), int(actions[table])))

        play_out(simulator, {LEARNER: policy}, seed=arguments.seed, change=keep)
        seeds, rivers = simulator.seeds().tolist(), simulator.rivers()
        for index, (table, hand, pot) in enumerate(
            zip(rivers["table"].astype(int), rivers["hand"].astype(int), rivers["pot"])
        ):
            done = [action for at, late, action in turns[table] if at == hand and late]
            with simulator.river(index) as river:
                ask(pool, [river], [{LEARNER: parts}], RARE)
                for me in range(min(2, len(done))):
                    found = worked_out(river, me, alone, float(pot), done[:me])
                    cases[table].append([int(hand), me, found])
            print(f"\r{index + 1} rivers of {len(rivers['pot'])}", end="", flush=True)
    print()

    tournaments = [
        {
            "seed": seed,
            "actions": "".join(str(action) for _, _, action in played),
            "rivers": sorted(rivers, key=lambda river: river[:2]),
        }
        for seed, played, rivers in zip(seeds, turns, cases)
    ]
    head = {"model_sha256": about["model_sha256"], "plan": in_manifest}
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
