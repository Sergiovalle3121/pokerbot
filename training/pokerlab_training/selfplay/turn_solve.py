"""What a bot gains if it works out the turn against one opponent, with all the rivers in it.

It plays tournaments, sets aside the turns that two networks begin alone, and draws some of
them. In each one it adds up what the two win when they play the turn as their networks and
when the bot plays it as ``crates/poker-river/src/turn.rs`` says. The bot does not know how the
other one plays: it works the turn out against the hands that a copy of itself would have. The
rivers are played well by both, because the bot already works them out: what is measured is only
the turn.

The one that is measured is the opponent. The numbers are what it wins from the turn on, in big
blinds per 100 hands that it is dealt: if it plays as its network, and if it knew what the bot
does with each hand and played as well as possible.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .evaluate import load_policy, play_out, shape, summarise
from .network import Policy
from .river import RARE, Drawn, chances, draw, lines, table
from .river_rule import Player, seated
from .simulator import LEARNER, Simulator, Table, Turn, TurnPlan, TurnSizes, feature_names

RIVAL = 1
FIELDS = (
    *("red", "calculando", "red, lo más", "calculando, lo más"),
    *("bot con la red", "bot calculando", "sin acabar"),
)
"""What the opponent wins against each of the two bots as its network and at the most, what the
bot wins in the first two cases, and how much is left to learn where both play well."""


@dataclass(frozen=True)
class Found(Drawn):
    """What the opponent wins in some turns, with a row per line and the values of ``FIELDS``."""

    values: np.ndarray

    def of(self, name: str) -> np.ndarray:
        return self.values[:, FIELDS.index(name)]


def play_well(
    turn: Turn, ways: Sequence[Mapping[int, Player]], me: int, plan: TurnPlan, rare: float
) -> list[float]:
    """What the opponent of ``me`` wins in one turn: the values of ``FIELDS``. The first of the
    ways to play is what the bot believes, and the last one is true."""
    while True:
        features, codes = turn.ask(rare)
        if len(codes) == 0:
            break
        turn.put(chances(ways, torch.from_numpy(features), codes))
    other, true = 1 - me, len(ways) - 1
    network, learns = (true, None), (true, Turn.LEARNS)

    def judge(mine: tuple[int, int | None], theirs: tuple[int, int | None]) -> np.ndarray:
        return turn.judge(plan, *((mine, theirs) if me == 0 else (theirs, mine)))

    solved = (true, turn.solve(me, plan))
    today, better = judge(network, network), judge(solved, network)
    most, least = judge(network, learns), judge(solved, learns)
    return [
        today[0][other],
        better[0][other],
        # What is still to learn is on both sides of the truth.
        most[:, other].mean(),
        least[:, other].mean(),
        today[0][me],
        better[0][me],
        float((least[1] - least[0]).max()),
    ]


def work_out(
    simulator: Simulator,
    players: Mapping[int, Player],
    plan: TurnPlan,
    sizes: TurnSizes,
    *,
    count: int,
    code: int,
    rare: float,
    seed: int,
    threads: int,
) -> Found:
    """Works out so many turns, drawn by chance. The players with that code are measured."""
    turns = simulator.rivers()
    weight, draws = draw(turns, count, seed)
    ways = [dict.fromkeys(players, players[LEARNER]), players]
    ways = ways if len(players) > 1 else ways[:1]

    def solve(index: int) -> dict[int, list[float]]:
        with simulator.turn(index, sizes, ways=len(ways)) as turn:
            asked = [who for who in range(2) if turns[f"code/{who}"][index] == code]
            return {who: play_well(turn, ways, 1 - who, plan, rare) for who in asked}

    left = list(dict.fromkeys(draws.tolist()))
    with ThreadPoolExecutor(threads) as pool:
        results = dict(zip(left, pool.map(solve, left)))
    asked = {index: list(found) for index, found in results.items()}
    drawn, each = lines(simulator, turns, weight, draws, asked, code)
    values = np.array([results[index][who] for index, who in each])
    return Found(**vars(drawn), values=values)


def report(found: Found) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.values),
        "hands": int(found.hands.sum()),
        "missing": found.mean(100.0 * found.of("sin acabar") / found.about["pot"]),
        "results": {},
    }
    text = []

    def add(name: str, title: str, gains: np.ndarray) -> None:
        number, margin = found.total(gains), found.error(gains)
        money = found.money(gains)
        result = {
            "bb_per_100": number,
            "ci95": margin,
            "money": found.total(money),
            "money_ci95": found.error(money),
        }
        text.append(
            f"{title}: {number:+.2f} ±{margin:.2f} ciegas por cada 100 manos y "
            f"{result['money']:+.2f} ±{result['money_ci95']:.2f} % de una entrada"
        )
        for kind, (group, groups) in found.groups().items():
            result[f"by_{kind}"] = found.in_groups(gains, group, groups)
            text.append(table(kind, result[f"by_{kind}"]))
        output["results"][name] = result

    of = found.of
    add("loses", "el otro deja de ganar, si el bot calcula el turn", of("red") - of("calculando"))
    add("gains", "el bot gana de más", of("bot calculando") - of("bot con la red"))
    add("open", "a la red le ganaría quien jugara perfecto", of("red, lo más") - of("red"))
    add("left", "y al cálculo, sobre lo mismo", of("calculando, lo más") - of("red"))
    text.append(f"lo que queda por aprender: {output['missing']:.2f} % del bote")
    return "\n".join(text), output


def actions(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("-") if part)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument(
        "--rival",
        type=Path,
        help="plays alone against five copies of the bot, as when it was trained. Without it "
        "the opponent is another copy of the bot",
    )
    parser.add_argument(
        "--turn-policy",
        type=Path,
        help="checkpoint or snapshot that plays the turn against one opponent for the bot, "
        "when it does not work it out",
    )
    parser.add_argument("--rounds", type=int, default=TurnPlan.rounds)
    parser.add_argument("--rivers", type=int, default=TurnPlan.rivers, help="in each round")
    parser.add_argument(
        "--own", type=float, default=0.95, help="how often the other one is thought to be a copy"
    )
    parser.add_argument("--near", type=float, default=0.0)
    for name in ("bets", "raises", "rivers"):
        usual = getattr(TurnSizes, name)
        parser.add_argument(f"--{name}-with", type=actions, default=usual, metavar="3-5-7")
    parser.add_argument(
        "--all-in", type=float, default=TurnSizes.all_in, help="for so many pots at the most"
    )
    Table.options(parser)
    parser.add_argument("--tournaments", type=int, default=1536)
    parser.add_argument("--turns", type=int, default=400, help="how many to work out")
    parser.add_argument("--rare", type=float, default=RARE)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    options = parser.parse_args()

    torch.set_num_threads(1)
    digests: dict[str, str] = {}

    def load(path: Path) -> Policy:
        policy, digests[str(path)] = load_policy(path)
        return policy

    turn = load(options.turn_policy) if options.turn_policy else None
    players: dict[int, Player] = {
        LEARNER: seated(load(options.policy), feature_names(), None, turn=turn)
    }
    if options.rival:
        players[RIVAL] = load(options.rival)
    plan = TurnPlan(
        rounds=options.rounds, rivers=options.rivers, mixture=(options.own,), near=options.near
    )
    sizes = TurnSizes(options.bets_with, options.raises_with, options.rivers_with, options.all_in)
    who = max(players)
    kind = Table(options.seats, options.cash)
    tables, each = shape(options.tournaments)
    with Simulator(
        [kind.one_among(who, LEARNER)],
        tables=tables,
        threads=options.threads,
        seed=options.seed,
        collect=False,
        quota=each,
    ) as simulator:
        simulator.watch_rivers(1.0, seed=options.seed, code=who, turns=True)
        play_out(simulator, players, seed=options.seed)
        match = summarise(simulator.everywhere(who))
        found = work_out(
            simulator,
            players,
            plan,
            sizes,
            count=options.turns,
            code=who,
            rare=options.rare,
            seed=options.seed,
            threads=options.threads,
        )
    text, output = report(found)
    print(
        f"{output['drawn']} turns sorteados de {tables * each} {kind.played()}, en los que el otro "
        f"gana {match['bb_per_100']:+.1f} ±{match['bb_per_100_ci95']:.1f} por cada 100 manos"
    )
    print(text)
    if options.json:
        options.json.parent.mkdir(parents=True, exist_ok=True)
        measured = {
            "options": json.loads(json.dumps(vars(options), default=str)),
            "sha256": digests,
            "match": match,
            **output,
        }
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        options.json.write_text(text + "\n", encoding="utf-8")
        np.savez_compressed(
            options.json.with_suffix(".npz"),
            fields=np.array(FIELDS),
            values=found.values,
            hands=found.hands,
            weights=found.weights,
            draws=found.draws,
            **{f"about/{name}": column for name, column in found.about.items()},
        )


if __name__ == "__main__":
    main()
