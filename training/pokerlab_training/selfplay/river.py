"""How much the best answer wins from a bot on the river, worked out exactly.

A rival trained against a bot takes most of an hour and brings the luck of its training.
This takes minutes. It plays tournaments, sets aside the rivers that two networks begin
alone, and adds up in each one what the best player would win there, minus what the network
in its seat wins. The sums are in ``crates/poker-river/src/lib.rs``; here the networks say
what they do with each hand that they may have.

The result is what is won by whoever plays as the bot until those rivers and as well as
possible in them: big blinds per 100 hands of that player. It is the best for one hand. It
does not count that the bot remembers how its opponents play.
"""

from __future__ import annotations

import argparse
import json
import math
from collections.abc import Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor

from .evaluate import load_policy, play_out, shape, summarise
from .network import ACTION_COUNT, Policy, half_precision
from .river_rule import RULES, Player, seated, short_hands, switched
from .simulator import LEARNER, River, Simulator, Table, feature_names, river_layout

ROWS = 16_384
"""Decisions that the networks answer at once."""
GROUP = 8
"""Rivers that ask the networks at once."""
RARE = 1e-6
"""Hands less likely than this to be the one that a player has in a decision are not asked."""
STACKS = {
    "hasta 10 ciegas": 10.0,
    "10 a 25": 25.0,
    "25 a 50": 50.0,
    "más de 50": math.inf,
}
PLAYS = (
    *("retirarse", "pasar o pagar", "subida mínima", "33 %", "50 %", "75 %", "100 %"),
    *("150 %", "200 %", "todo"),
)
MADE = (
    *("carta alta", "pareja", "dobles parejas", "trío", "escalera", "color", "full"),
    *("póker", "escalera de color"),
)
LINES = {
    "speaks first": "habla primero",
    "after a check": "tras un paso",
    "bet up to 0.42 pots": "ante hasta 0.42 botes",
    "bet of 0.42 to 0.62": "ante 0.42 a 0.62",
    "bet of 0.62 to 0.95": "ante 0.62 a 0.95",
    "bet of 0.95 to 1.25": "ante 0.95 a 1.25",
    "bet of 1.25 to 2.1": "ante 1.25 a 2.1",
    "bet over 2.1 pots": "ante más de 2.1 botes",
    "after a raise": "ante una subida",
}
NO_RULE = "sin regla"


class Asked:
    """A network that answers once the decisions that several players share, so that two
    rules can be compared for the price of one."""

    def __init__(self, policy: Policy) -> None:
        self.policy = policy
        self._features: Tensor | None = None
        self._wishes = torch.empty(0)

    def __call__(self, features: Tensor, no_fold: Tensor | None = None) -> Tensor:
        if features is not self._features:
            parts = [self.policy.wishes(part) for part in features.split(ROWS)]
            self._features, self._wishes = features, torch.cat(parts)
        return self.policy.permitted(self._wishes, features, no_fold)


def in_parts(player: Player) -> Player:
    """The same player, but it never has to answer more than ``ROWS`` decisions at once: a
    network keeps thousands of numbers for each of them while it answers."""
    return lambda features: torch.cat([player(part) for part in features.split(ROWS)])


@dataclass(frozen=True)
class Drawn:
    """Some rivers, with a line for each of the measured players of each one.

    They are drawn by chance, and those with more to win come out more often: ``weight``
    says how much more. A line counts for what it gives divided by its weight, so that in
    the end every river of those tournaments counts the same."""

    about: dict[str, np.ndarray]
    """Of each line: where it comes from, its weight, the share of the pot that it should win
    if there were no more bets, the one with the real cards, what it did win, and what a big
    blind is worth for it and for the other player of that river, in entries."""
    hands: np.ndarray
    weights: np.ndarray
    draws: np.ndarray
    """Of each table: hands that the measured players were dealt, the weight of all the
    rivers that were set aside, also of those that were not drawn, and how many were."""
    entries: float
    """Tournaments that the measured players entered."""

    def factor(self) -> float:
        """From what the average draw gives, by its weight, to big blinds per 100 hands."""
        return 100.0 * self.weights.sum() / self.hands.sum() / self.draws.sum()

    def total(self, gains: np.ndarray) -> float:
        """Big blinds per 100 hands, when each line gives so many of them."""
        return self.factor() * float((gains / self.about["weight"]).sum())

    def money(self, gains: np.ndarray, *, theirs: bool = False) -> np.ndarray:
        """From big blinds to prizes: with this, the total is what each tournament of a player
        gives, in % of an entry. A blind is worth much more when few players are left, and not
        the same for each one. The gains may be ``theirs``, those of whoever is in front."""
        blind = self.about["their blind" if theirs else "blind"]
        return gains * blind * self.hands.sum() / self.entries / 100.0

    def totals(self, gains: np.ndarray, count: int = 2000) -> np.ndarray:
        """The same number for other tournaments like these: whole tables drawn again. They
        are always the same ones, so a difference between two of them has its own margin."""
        tables = len(self.hands)
        times = np.random.default_rng(1).multinomial(tables, np.full(tables, 1 / tables), count)
        table = self.about["table"].astype(int)
        sums = times @ np.bincount(table, gains / self.about["weight"], minlength=tables)
        draws = np.maximum(times @ self.draws, 1)
        return 100.0 * (times @ self.weights) / (times @ self.hands) * sums / draws

    def error(self, gains: np.ndarray) -> float:
        """The margin of that number, at 95 %."""
        return 1.96 * float(self.totals(gains).std())

    def in_groups(
        self, gains: np.ndarray, group: np.ndarray, groups: Sequence[str]
    ) -> dict[str, float]:
        """The number of each group of lines, as a part of the hands of all of them."""
        sums = np.bincount(group, gains / self.about["weight"], minlength=len(groups))
        return dict(zip(groups, (self.factor() * sums).tolist()))

    def groups(self) -> dict[str, tuple[np.ndarray, list[str]]]:
        stack = np.searchsorted(list(STACKS.values()), self.about["stack"])
        return {
            "jugadores": (
                self.about["dealt in"].astype(int) - 2,
                ["2", "3", "4", "5", "6"],
            ),
            "fichas": (stack, list(STACKS)),
        }

    def mean(self, values: np.ndarray) -> float:
        """Average over all the rivers, each one counted once."""
        return float((values / self.about["weight"]).sum() / (1 / self.about["weight"]).sum())


@dataclass(frozen=True)
class Found(Drawn):
    """What the best answers win in some rivers, for several ways to play."""

    values: dict[str, np.ndarray]
    """For each way to play, a row per line with the values of ``fields``."""
    fields: tuple[str, ...]

    def gains(self, name: str) -> np.ndarray:
        """What the best answer adds in each line."""
        at = self.fields.index
        return self.values[name][:, at("best")] - self.values[name][:, at("usual")]

    def number(self, name: str) -> float:
        """Big blinds per 100 hands that the best answer adds."""
        return self.total(self.gains(name))

    def margin(self, name: str, against: str | None = None) -> float:
        others = self.gains(against) if against else 0.0
        return self.error(self.gains(name) - others)

    def by_field(self, name: str, prefix: str) -> dict[str, float]:
        """What each part of the number is worth; together they are the number."""
        sums = self.factor() * (self.values[name] / self.about["weight"][:, None]).sum(axis=0)
        parts = dict(zip(self.fields, sums.tolist()))
        return {key[len(prefix) :]: value for key, value in parts.items() if key.startswith(prefix)}

    def by_group(self, name: str, group: np.ndarray, groups: Sequence[str]) -> dict[str, float]:
        return self.in_groups(self.gains(name), group, groups)

    def average(self, name: str, field: str) -> float:
        """Average of a field over all the rivers, each one counted once."""
        return self.mean(self.values[name][:, self.fields.index(field)])


def weigh(rivers: Mapping[str, np.ndarray]) -> np.ndarray:
    """How often to draw each river, in proportion: about what there is to win in it, which
    lies between the pot and what the pot may become. With the same margin it takes a third
    of the rivers that would be needed if all came out as often."""
    behind = np.minimum(rivers["behind/0"], rivers["behind/1"])
    return np.sqrt(rivers["pot"] * (rivers["pot"] + behind))


@torch.inference_mode()
def chances(
    ways: Sequence[Mapping[int, Player]], features: Tensor, codes: np.ndarray
) -> np.ndarray:
    """For each way to play, the probability of each action in each decision, that every player
    answers for itself. Whoever has the same place in several of them answers once."""
    output = torch.zeros(len(ways), len(features), ACTION_COUNT)
    with half_precision():
        for code in np.unique(codes).tolist():
            mine = torch.from_numpy(codes == code)
            asked = features if mine.all() else features[mine]
            answers = {
                player: player(asked).float().softmax(dim=-1)
                for player in dict.fromkeys(players[code] for players in ways)
            }
            for way, players in zip(output, ways):
                way[mine] = answers[players[code]]
    return output.numpy()


def ask(
    pool: ThreadPoolExecutor,
    rivers: Sequence[River],
    ways: Sequence[Mapping[int, Player]],
    rare: float = RARE,
    *,
    whole: bool = True,
) -> None:
    """Lets the players of each way to play answer all that those rivers ask, or only what
    tells which hands they bring."""
    while True:
        asked = list(pool.map(partial(River.ask, least=rare), rivers))
        codes = np.concatenate([codes for _, codes in asked])
        if len(codes) == 0:
            break
        rows = torch.from_numpy(np.concatenate([features for features, _ in asked]))
        answers = chances(ways, rows, codes)
        ends = np.cumsum([len(codes) for _, codes in asked])
        for _ in pool.map(River.put, rivers, np.split(answers, ends[:-1], axis=1)):
            pass
        if not whole:
            break


def draw(
    rivers: Mapping[str, np.ndarray], most: int, seed: int, among: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray]:
    """The weight of each river, and so many of them drawn by it. ``among`` says which ones may be
    drawn, if they are not all of them: the others weigh nothing."""
    weight = weigh(rivers) if among is None else weigh(rivers) * among
    if not weight.any():
        raise ValueError("no river began with two players and chips behind; play more tournaments")
    draws = np.random.default_rng(seed).choice(len(weight), most, p=weight / weight.sum())
    return weight, draws


def lines(
    simulator: Simulator,
    rivers: Mapping[str, np.ndarray],
    weight: np.ndarray,
    draws: np.ndarray,
    asked: Mapping[int, Sequence[int]],
    code: int = LEARNER,
) -> tuple[Drawn, list[tuple[int, int]]]:
    """A line for each of the players of ``asked`` in each river that was drawn, and which
    river and which of its two players it is. The totals are for the hands and the tournaments
    of the players with that code, as if all their rivers were like those that may be drawn."""
    each = [(i, index, me) for i, index in enumerate(draws.tolist()) for me in asked[index]]
    place, index, me = np.array(each).T.astype(int)

    def of_player(name: str) -> np.ndarray:
        return np.where(me == 0, rivers[f"{name}/0"][index], rivers[f"{name}/1"][index])

    alike = np.count_nonzero(weight) / len(weight)
    hands = simulator.watched(code)[:, 0] * alike
    table = rivers["table"].astype(int)
    share = rivers["real share"][index]
    about = {
        "draw": place,
        "river": index,
        "table": rivers["table"][index],
        "weight": weight[index],
        "dealt in": rivers["dealt in"][index],
        "pot": rivers["pot"][index],
        "stack": of_player("stack"),
        "behind": np.minimum(rivers["behind/0"], rivers["behind/1"])[index],
        "speaks first": me == 0,
        "real share": np.where(me == 0, share, 1.0 - share),
        "gain": of_player("gain"),
        "blind": of_player("blind"),
        "their blind": np.where(me == 0, rivers["blind/1"][index], rivers["blind/0"][index]),
    }
    drawn = Drawn(
        about=about,
        hands=hands,
        weights=np.bincount(table, weight, minlength=len(hands)),
        draws=np.bincount(table[draws], minlength=len(hands)).astype(float),
        entries=simulator.everywhere(code)["tournaments"] * alike,
    )
    return drawn, [(line[1], line[2]) for line in each]


def work_out(
    simulator: Simulator,
    ways: Mapping[str, Mapping[int, Player]],
    *,
    least: int,
    most: int,
    margin: float,
    sizes: int = 2,
    all_in: int = 3,
    rare: float = RARE,
    seed: int = 1,
    helpers: int = 2,
) -> Found:
    """Works out rivers of a simulator that has finished, drawn by chance: ``least`` of them,
    and then more until every number has that margin or there are ``most``. ``ways`` are the
    players of each comparison, by their code; the one with code zero is measured."""
    _, fields = river_layout()
    rivers = simulator.rivers()
    weight, draws = draw(rivers, most, seed)
    # One that is drawn twice is worked out once.
    left = list(dict.fromkeys(draws.tolist()))
    results: dict[int, tuple[int, dict[int, list[np.ndarray]]]] = {}

    def finish(index: int, river: River) -> None:
        with river:
            asked = [me for me in range(2) if rivers[f"code/{me}"][index] == LEARNER]
            answers = {me: [river.answer(me, way) for way in range(len(ways))] for me in asked}
            results[index] = river.nodes, answers

    def found(done: int) -> Found:
        # Other threads may be adding the next ones.
        asked = {index: list(results[index][1]) for index in dict.fromkeys(draws[:done].tolist())}
        drawn, each = lines(simulator, rivers, weight, draws[:done], asked)
        drawn.about["nodes"] = np.array([results[index][0] for index, _ in each])
        return Found(
            **vars(drawn),
            values={
                name: np.array([results[index][1][me][way] for index, me in each])
                for way, name in enumerate(ways)
            },
            fields=tuple(fields),
        )

    # The last rivers are added up in other threads while the networks answer the next ones.
    with ThreadPoolExecutor(helpers) as pool:
        finishing: list[Future[None]] = []
        done = checked = 0
        for start in range(0, len(left), GROUP):
            group = left[start : start + GROUP]
            opened = partial(
                simulator.river,
                sizes=sizes,
                all_in=all_in,
                only=LEARNER,
                ways=len(ways),
            )
            working = list(pool.map(opened, group))
            ask(pool, working, list(ways.values()), rare)
            for future in finishing:
                future.result()
            finishing = [pool.submit(finish, *each) for each in zip(group, working)]
            while done < most and int(draws[done]) in results:
                done += 1
            if done >= max(least, checked + 200):
                now, checked = found(done), done
                if all(now.margin(name) <= margin for name in ways):
                    break
        for future in finishing:
            future.result()
    while done < most and int(draws[done]) in results:
        done += 1
    return found(done)


def agreement(expected: np.ndarray, real: np.ndarray) -> dict[str, float]:
    """Whether something that was worked out is what happens on average, and how much more of
    it there is for each unit more that was expected: one, if all is right."""
    error = 1.96 / math.sqrt(len(real))
    away = expected - expected.mean()
    slope = float((away * real).sum() / (away**2).sum())
    rest = real - real.mean() - slope * away
    return {
        "rivers": len(real),
        "expected": float(expected.mean()),
        "real": float(real.mean()),
        "difference_ci95": error * float((real - expected).std()),
        "slope": slope,
        "slope_ci95": 1.96 * float(np.sqrt((rest**2 * away**2).sum()) / (away**2).sum()),
    }


def check(found: Found) -> dict[str, dict[str, float]]:
    """The hands that the players may have against those that they have, and what they should
    win in the hand against what they do win. The tournaments are those of the first way to
    play. A river counts once, although it was drawn more often, and only one of its two
    players, or both would always win half."""
    first = next(iter(found.values.values()))
    _, one = np.unique(found.about["river"], return_index=True)
    at = found.fields.index
    unit = found.about["weight"][one]
    return {
        "share": agreement(first[one, at("share")], found.about["real share"][one]),
        "gain": agreement(first[one, at("usual")] / unit, found.about["gain"][one] / unit),
    }


def table(title: str, parts: Mapping[str, float]) -> str:
    cells = "  ".join(f"{name} {value:.2f}" for name, value in parts.items())
    return f"  por {title}: {cells}"


def report(found: Found) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    first = next(iter(found.values))
    output: dict[str, Any] = {
        "drawn": int(found.draws.sum()),
        "lines": len(found.about["draw"]),
        "hands": int(found.hands.sum()),
        "nodes": float(found.about["nodes"].mean()),
        "checks": check(found),
        "results": {},
    }
    text = []
    for name in found.values:
        number, margin = found.number(name), found.margin(name)
        parts = found.by_field(name, "line/")
        lines = {
            shown: sum(parts[f"{line}/{play}"] for play in range(ACTION_COUNT))
            for line, shown in LINES.items()
        }
        plays = {
            shown: sum(parts[f"{line}/{play}"] for line in LINES)
            for play, shown in enumerate(PLAYS)
        }
        missing = found.average(name, "missing")
        result = {
            "bb_per_100": number,
            "ci95": margin,
            "missing_sizes": missing,
            "by_line": lines,
            "by_best_play": plays,
            "by_line_and_play": {
                f"{shown}: {PLAYS[play]}": parts[f"{line}/{play}"]
                for line, shown in LINES.items()
                for play in range(ACTION_COUNT)
            },
            "by_made_hand": dict(zip(MADE, found.by_field(name, "made/").values())),
        }
        text.append(f"{name}: {number:.2f} ±{margin:.2f} ciegas por cada 100 manos")
        if name != first:
            other = found.margin(name, first)
            result["difference"], result["difference_ci95"] = (
                number - found.number(first),
                other,
            )
            text[-1] += f" ({number - found.number(first):+.2f} ±{other:.2f} frente a «{first}»)"
        text.append(table("situación", lines))
        text.append(table("la mejor jugada", plays))
        text.append(table("mano", result["by_made_hand"]))
        for title, (group, groups) in found.groups().items():
            result[f"by_{title}"] = found.by_group(name, group, groups)
            text.append(table(title, result[f"by_{title}"]))
        text.append(f"  tamaños que el árbol no tiene: {100 * missing:.2f} % de las veces")
        output["results"][name] = result
    for title, name in (
        ("del bote al enseñar", "share"),
        ("en la mano, dividido entre el peso del sorteo", "gain"),
    ):
        seen = output["checks"][name]
        text.append(
            f"comprobación en {seen['rivers']} finales distintos, lo que gana {title}: debía ser "
            f"{seen['expected']:.4f} y es {seen['real']:.4f} (±{seen['difference_ci95']:.4f}); por "
            f"cada punto que se espera de más, {seen['slope']:.3f} ±{seen['slope_ci95']:.3f}"
        )
    return "\n".join(text), output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument(
        "--rule",
        choices=("none", *RULES),
        action="append",
        help="rule of river_rule.py that it plays with. Give several to compare them in the "
        "same rivers; the tournaments are played with the first one",
    )
    parser.add_argument(
        "--river-policy",
        type=Path,
        help="plays the river against one opponent for the bot",
    )
    parser.add_argument(
        "--short-policy",
        type=Path,
        help="plays for the bot the hands that it begins with 20 big blinds or less",
    )
    parser.add_argument(
        "--against",
        type=Path,
        metavar="PATH",
        help="five copies of this one play at the table, instead of the same bot. Then the "
        "result is what the first one could still add on the river to what it wins",
    )
    parser.add_argument("--against-rule", choices=RULES)
    parser.add_argument("--against-river-policy", type=Path)
    parser.add_argument("--minimum-probability", type=float, default=0.0, help="for all of them")
    Table.options(parser)
    parser.add_argument("--tournaments", type=int, default=3072)
    parser.add_argument("--rivers", type=int, default=1000, help="how many to work out at least")
    parser.add_argument("--most", type=int, default=6000, help="and at most")
    parser.add_argument("--margin", type=float, default=0.3, help="stop when it is this small")
    parser.add_argument(
        "--sizes",
        type=int,
        default=2,
        help="the best answer bets any size below so many bets",
    )
    parser.add_argument("--all-in", type=int, default=3, help="and only goes all in below so many")
    parser.add_argument(
        "--rare",
        type=float,
        default=RARE,
        help="hands less likely than this are not asked",
    )
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    if not arguments.against and (arguments.against_rule or arguments.against_river_policy):
        parser.error("--against-rule and --against-river-policy need --against")

    torch.set_num_threads(arguments.threads)
    names = feature_names()
    rules = [None if rule == "none" else rule for rule in arguments.rule or ["none"]]
    if len(set(rules)) < len(rules):
        parser.error("the same rule is there twice")
    minimum = arguments.minimum_probability
    digests: dict[str, str] = {}

    def load(path: Path | None) -> Policy | None:
        if path is None:
            return None
        policy, digests[str(path)] = load_policy(path, minimum_probability=minimum)
        return policy

    network, river = load(arguments.policy), load(arguments.river_policy)
    short = load(arguments.short_policy)
    other, other_river = load(arguments.against), load(arguments.against_river_policy)
    assert network is not None

    def players(rule: str | None, wrap: Any = lambda policy: policy) -> dict[int, Player]:
        networks = (network, river, short, other, other_river)
        asked = {policy: wrap(policy) for policy in networks if policy}
        seats = {LEARNER: seated(asked[network], names, rule, asked.get(river))}
        if short is not None:
            low = seated(asked[short], names, rule)
            seats[LEARNER] = switched(seats[LEARNER], low, short_hands(names))
        if other is not None:
            rule = arguments.against_rule
            seats[1] = seated(asked[other], names, rule, asked.get(other_river))
        return seats

    kind = Table(arguments.seats, arguments.cash)
    tables, each = shape(arguments.tournaments)
    with Simulator(
        [kind.one_among(LEARNER, LEARNER if other is None else 1)],
        tables=tables,
        threads=arguments.threads,
        seed=arguments.seed,
        collect=False,
        quota=each,
    ) as simulator:
        # A river weighs a few kilobytes; more than these would never be worked out.
        simulator.watch_rivers(1.0, seed=arguments.seed)
        play_out(simulator, players(rules[0]), seed=arguments.seed)
        match = summarise(simulator.tally(simulator.tallies(), 0, LEARNER))
        shared: dict[Policy, Asked] = {}
        ways = {
            rule or NO_RULE: players(rule, lambda policy: shared.setdefault(policy, Asked(policy)))
            for rule in rules
        }
        found = work_out(
            simulator,
            ways,
            least=arguments.rivers,
            most=arguments.most,
            margin=arguments.margin,
            sizes=arguments.sizes,
            all_in=arguments.all_in,
            rare=arguments.rare,
            seed=arguments.seed,
        )
    text, output = report(found)
    print(
        f"{output['drawn']} finales sorteados de {tables * each} {kind.played()}; "
        f"{output['nodes']:.0f} decisiones de media en cada uno"
    )
    if other is not None:
        print(
            f"{arguments.policy} ya gana {match['bb_per_100']:+.1f} "
            f"±{match['bb_per_100_ci95']:.1f} ciegas por cada 100 manos en esas partidas. Además "
            "podría ganar:"
        )
    print(text)
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        options = {
            key: str(value) if isinstance(value, Path) else value
            for key, value in vars(arguments).items()
            if key != "json"
        }
        measured = {"options": options, "sha256": digests, "match": match, **output}
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        arguments.json.write_text(text + "\n", encoding="utf-8")
        np.savez_compressed(
            arguments.json.with_suffix(".npz"),
            fields=np.array(found.fields),
            hands=found.hands,
            weights=found.weights,
            draws=found.draws,
            **{f"about/{name}": column for name, column in found.about.items()},
            **{f"values/{name}": rows.astype(np.float32) for name, rows in found.values.items()},
        )


if __name__ == "__main__":
    main()
