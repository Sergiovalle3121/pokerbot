"""Who is somebody like, and how would the bot's network play if it did things as often?

A bot remembers a few things about everybody at its table: how many hands each one enters, how
often it folds to a bet... Two things come out of that, and ``river_solve.py`` uses them:

- Each known player has its own usual numbers. Whoever has done much the same so far is
  probably like that one, and gets more of the share of the known ones.
- Nobody real is in that list. But the network itself can be made to bet and to fold as often
  as the other one has done, with the hands with which it makes the most sense.

The usual numbers come from tables with the bot and up to five others, one of each.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
import torch
from torch import Tensor

from .evaluate import load_policy, play_out, shape
from .network import FOLD
from .people import CROWD, ODD_SIZES, SMALLEST, Look, crowd, person, somebody
from .river_rule import Player
from .simulator import LEARNER, Lineup, Plan, River, Simulator

BOT = "el bot"
WORTH = 30.0
"""How many times the usual numbers of a player count for. The same one does things more or
less often from one table to the next, so they are never exact."""
PRIOR = 15.0
"""The same for the numbers of the network as those of anybody: people differ much more."""
KINDS = ("nadie ha subido", "alguien ha subido", "le pasan", "le apuestan")
"""The kinds of decision of ``River.lean``: two before the flop and two after it."""
SAMPLES = 2000
"""Decisions of the network that are kept of each kind."""
LEAST = 0.005
"""Nobody does anything less often than this, nor more often than the rest."""
MIXTURE = (0.95, 0.0, 0.05)
"""Whose hands the forced part of the other player brings: those of the bot, those of the
others that it knows, all of them together, and any pair at all."""
IN_FRONT = "rival"
"""In a plan, whoever plays against the bot, to see how far it helps to know it."""
NEAREST = 12
"""How many of those drawn at random are copied, the most like the one in front."""


def habits(rivers: Mapping[str, np.ndarray], player: int) -> np.ndarray:
    """For each river and each habit, how often that player did it before and how often it
    could. The rivers are those of ``Simulator.rivers``."""
    names = [name.partition("/0/")[2] for name in rivers if name.startswith("did/0/")]
    parts = [[rivers[f"{part}/{player}/{name}"] for part in ("did", "could")] for name in names]
    return np.array(parts).transpose(2, 0, 1)


def all_of(rivers: Mapping[str, np.ndarray], code: int) -> np.ndarray:
    """The same of all the players with a code, over all the rivers."""
    each = [habits(rivers, me)[rivers[f"code/{me}"] == code] for me in range(2)]
    return np.concatenate(each).sum(axis=0)


def alike(
    done: np.ndarray, numbers: np.ndarray, worth: float | Sequence[float] = WORTH
) -> np.ndarray:
    """How likely each player, with a row of usual numbers that are ``worth`` so many times,
    is to have done what is in ``done``, compared with the likeliest one."""
    did, could = torch.from_numpy(done).double().unbind(dim=-1)
    times = torch.as_tensor(worth, dtype=torch.float64).expand(len(numbers))[:, None]
    does = times * torch.from_numpy(numbers).double()
    parts = torch.lgamma(did + does) - torch.lgamma(does)
    parts += torch.lgamma(could - did + times - does) - torch.lgamma(times - does)
    parts += torch.lgamma(times) - torch.lgamma(could + times)
    likely = parts.sum(dim=-1)
    return torch.exp(likely - likely.max()).numpy()


def lean(chances: np.ndarray, often: Sequence[float], more: np.ndarray | float = 1) -> np.ndarray:
    """How many times likelier folding and raising have to be, compared with calling, to come
    out as often as is said in some decisions, whose chances of both are given. Among all the
    ways to get there, it is the one that changes the least what is done, if the bets of each
    decision may move ``more`` times as much as that."""
    can = chances.max(axis=0) > 0
    wanted = np.clip(often, LEAST, 1 - LEAST) * can
    wanted *= min(1.0, (1 - LEAST) / max(wanted.sum(), LEAST))
    call, moves = 1 - chances.sum(axis=1), np.zeros(2)
    each = np.stack(np.broadcast_arrays(1.0, more, chances[:, 0])[:2], axis=1)
    for _ in range(50):
        now = chances * np.exp(moves * each)
        now /= (now.sum(axis=1) + call)[:, None]
        missing = (wanted - now.mean(axis=0)) * can
        # How fast what is done grows with each move, so this is the method of Newton.
        slope = np.diag((now * each).mean(axis=0) + ~can) - now.T @ (now * each) / len(now)
        slope += 1e-6 * np.eye(2)
        moves = np.clip(moves + np.clip(np.linalg.solve(slope, missing), -1, 1), -7, 7)
        if np.abs(missing).max() < 1e-4:
            break
    return np.exp(moves)


@dataclass(frozen=True)
class Usual:
    """What is known of how often the bot and the players that it knows do each thing."""

    numbers: Mapping[str, Sequence[float]]
    decisions: Sequence[Sequence[Sequence[float]]]
    """For each kind of decision, the chances of folding and raising of the network in some of
    them, and the share of all the hands that it beat."""

    @classmethod
    def read(cls, path: Path) -> Usual:
        return cls(**json.loads(path.read_text(encoding="utf-8")))

    def write(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        output = {"numbers": self.numbers, "decisions": self.decisions}
        path.write_text(json.dumps(output, ensure_ascii=False) + "\n", encoding="utf-8")

    def leaning(self, done: np.ndarray, worst: float = 1.0) -> np.ndarray:
        """How the network has to lean, in each kind of decision, to do things as often as
        somebody who has done this. It is not believed all at once: at first, the network is
        its best guess. The bets move as many times more as ``worst`` with the worst hand."""
        own = np.array(self.numbers[BOT])
        now = (done[:, 0] + PRIOR * own) / (done[:, 1] + PRIOR)

        def odds(numbers: np.ndarray) -> np.ndarray:
            return np.log(numbers / (1 - numbers))

        entered, raised, again, folded, bets, gave_up, _ = odds(now) - odds(own)
        output = []
        for kind, moves in zip(
            map(np.asarray, self.decisions),
            # Whoever enters more hands folds fewer.
            ((-entered, raised), (folded, again), (0.0, bets), (gave_up, bets)),
        ):
            chances, beats = kind[:, :2], kind[:, 2]
            often = np.clip(chances.mean(axis=0), 1e-6, 1 - 1e-6)
            wanted = 1 / (1 + np.exp(-odds(often) - moves))
            times = lean(chances, wanted, 1 + (worst - 1) * (1 - beats))
            output.append((*times, worst))
        return np.array(output)


class Named(NamedTuple):
    """A plan, and what it knows of the others."""

    name: str
    plan: Plan
    """Its mixture has three shares here: see ``MIXTURE``. What it copies has the first two."""
    among: tuple[str, ...] = ()
    """The only players that it knows. If there are none, it knows them all."""
    after: str = ""
    """The plan that it begins with, if there is one."""
    remembers: bool = False
    """It believes more in those who have done things as often as the other one."""
    leans: float = 0.0
    """What it copies of the bot does things as often as the other one did, and with the worst
    hands its bets move so many times more. It is copied as it is with a zero."""
    spares: bool = False
    """It does not copy the bot: whoever plays like it is taken for somebody who plays the
    river as well as it can."""


def complete(
    plans: Sequence[Named],
    known: Collection[str] = (),
    crowd: Collection[str] = (),
    usual: Usual | None = None,
) -> list[Named]:
    """The same plans, but each one has the names of all those that it knows. It is an error if
    a plan needs somebody, or something, that is not there."""
    output: list[Named] = []
    for named in plans:
        among = named.among or (*known, *(CROWD,) * bool(crowd))
        about = f"the plan {named.name!r}"
        if named.after and named.after not in {other.name for other in output}:
            raise ValueError(f"{about} can only come after one of those before it")
        if missing := {*among} - {*known, IN_FRONT, *(CROWD,) * bool(crowd)}:
            raise ValueError(f"{about} knows {', '.join(sorted(missing))}, and nobody is called so")
        if not among and sum(named.plan.copied[1:]) > 0:
            raise ValueError(f"{about} has nobody to copy")
        if not among and (named.plan.mixture or MIXTURE)[1] > 0:
            raise ValueError(f"{about} knows nobody whose hands could be in its mixture")
        counted = {*among} - {CROWD} if named.remembers else {*()}
        counted |= {*crowd} if CROWD in among else {*()}
        if usual is None and (counted or named.remembers or named.leans):
            raise ValueError(f"somebody has to say how often everybody does things, for {about}")
        if usual is not None and (missing := counted - usual.numbers.keys()):
            raise ValueError(f"nobody says how often {', '.join(sorted(missing))} does things")
        output.append(named._replace(among=among))
    return output


class Company:
    """Who could be in front of the bot in each river, for the plans that know somebody.

    The ways to play of a river are those that all the rivers have, of which the first one is
    the bot; then those of the crowd that are the most like whoever is in front of the bot; and
    then the bot itself, once for each way to lean of the plans."""

    def __init__(
        self,
        rivers: Mapping[str, np.ndarray],
        plans: Sequence[Named],
        places: Mapping[str, int],
        ways: int,
        *,
        crowd: Sequence[str] = (),
        usual: Usual | None = None,
        nearest: int = NEAREST,
    ) -> None:
        """``places`` has the way to play of each of those that are known. Of the crowd only
        so many count in each river, the ``nearest``."""
        self.plans = complete(plans, [name for name in places if name != IN_FRONT], crowd, usual)
        self.places, self.ways, self.usual = places, ways, usual
        self.crowd = crowd if any(CROWD in named.among for named in self.plans) else ()
        self.nearest = min(nearest, len(self.crowd))
        self.leans = sorted({named.leans for named in plans if named.leans})
        self.bot = [rivers[f"code/{player}"] == LEARNER for player in range(2)]
        if usual is None:
            return
        self.done = [habits(rivers, player) for player in range(2)]
        # Those of whom nobody has said anything only play in plans that do not remember.
        often = np.full((ways, len(usual.numbers[BOT])), 0.5)
        often[0] = usual.numbers[BOT]
        for name, place in places.items():
            often[place] = usual.numbers.get(name, often[place])
        crowd = self.crowd
        rows = [*often, *(usual.numbers[name] for name in crowd), *([often[0]] * len(self.leans))]
        self.often = np.array(rows)
        self.worth = [WORTH] * (ways + len(crowd)) + [PRIOR] * len(self.leans)
        self.alike = lru_cache(maxsize=64)(self._alike)

    def _alike(self, index: int, player: int) -> tuple[np.ndarray, np.ndarray]:
        """How much each way to play is like that player of that river, and the places among
        the crowd of those that are the most."""
        likely = alike(self.done[player][index], self.often, self.worth)
        crowd = likely[self.ways : self.ways + len(self.crowd)]
        return likely, np.argsort(-crowd, kind="stable")[: self.nearest]

    def in_front(self, index: int) -> list[int]:
        """The players of a river that have the bot in front."""
        return [player for player in range(2) if self.bot[1 - player][index]]

    def nearest_ones(self, index: int) -> list[str]:
        """Those of the crowd that have a way to play in a river, some of them for each of the
        players that have the bot in front."""
        if not self.crowd:
            return []
        near = [self.alike(index, player)[1] for player in self.in_front(index)]
        return [self.crowd[place] for part in near for place in part]

    def lean(self, river: River, index: int) -> None:
        """Adds the bot leaning to the ways to play of a river."""
        for worst in self.leans:
            leanings = [self.usual.leaning(done[index], worst) for done in self.done]
            river.lean(0, np.stack(leanings))

    def shares(self, index: int, me: int) -> list[Plan]:
        """The plans for one of the players of a river, with a share for each way to play."""
        front, leans = self.in_front(index), len(self.leans)
        first = self.ways + front.index(1 - me) * self.nearest
        last = self.ways + len(front) * self.nearest
        mine = np.arange(first, first + self.nearest)
        like = np.zeros(last + leans)
        if self.usual is not None:
            likely, near = self.alike(index, 1 - me)
            like[: self.ways], like[mine] = likely[: self.ways], likely[self.ways + near]
            like[last:] = likely[len(likely) - leans :]

        def each(named: Named, own: float, others: float, place: int) -> tuple[float, ...]:
            shares = np.zeros(last + leans)
            shares[place] = own
            several = sum(len(self.crowd) if name == CROWD else 1 for name in named.among)
            for name in named.among if others else ():
                if name != CROWD:
                    shares[self.places[name]] += others / several
                elif named.remembers:
                    shares[mine] += others / several
                else:
                    shares[mine] += others / several * len(self.crowd) / self.nearest
            if named.remembers:
                shares *= like
                shares *= (own + others) / max(shares.sum(), 1e-300)
            return tuple(shares.tolist())

        output = []
        for named in self.plans:
            plan = named.plan
            place = last + self.leans.index(named.leans) if named.leans else 0
            mixture = each(named, *(plan.mixture or MIXTURE)[:2], 0)
            copied = each(named, *plan.copied, place) if plan.copied else ()
            if named.spares and copied:
                plan = replace(plan, known=plan.known + copied[place])
                copied = tuple(0.0 if way == place else share for way, share in enumerate(copied))
            output.append(replace(plan, mixture=mixture, copied=copied))
        return output


class Noted:
    """A player that remembers how it decided, by the kinds of ``KINDS``."""

    def __init__(self, player: Player) -> None:
        self.player, self.parts = player, [[] for _ in KINDS]

    def __call__(self, features: Tensor) -> Tensor:
        logits = self.player(features)
        look = Look(features)
        kinds = 2 * (look.street > 0) + (look.raises > 0)
        chances = logits.float().softmax(dim=-1)
        rows = (chances[:, FOLD], chances[:, SMALLEST:].sum(dim=-1), look.beats)
        for kind, part in enumerate(self.parts):
            part.append(torch.stack(rows, dim=-1)[kinds == kind])
        return logits

    def some(self, seed: int) -> list[Any]:
        rng = torch.Generator().manual_seed(seed)
        whole = [torch.cat(part) for part in self.parts]
        drawn = [part[torch.randperm(len(part), generator=rng)[:SAMPLES]] for part in whole]
        return [(part * 1e4).round().div(1e4).tolist() for part in drawn]


def meet(
    bot: Player,
    known: Mapping[str, Player],
    *,
    tournaments: int = 2048,
    threads: int = 4,
    seed: int = 1,
) -> Usual:
    """What the bot and the known players do, with five of them at each table."""
    names, noted = list(known), Noted(bot)
    done: dict[str, np.ndarray] = {}
    tables, each = shape(tournaments)
    for start in range(0, len(names), 5):
        codes = dict(enumerate(names[start : start + 5], 1))
        players = {LEARNER: noted} | {code: known[name] for code, name in codes.items()}
        with Simulator(
            [Lineup((LEARNER, *codes, *(LEARNER,) * (5 - len(codes))))],
            tables=tables,
            threads=threads,
            seed=seed,
            collect=False,
            odd_sizes=ODD_SIZES,
            quota=each,
        ) as simulator:
            simulator.watch_rivers(1.0, seed=seed)
            play_out(simulator, players, seed=seed)
            rivers = simulator.rivers()
        for code, name in {LEARNER: BOT, **codes}.items():
            done[name] = done.get(name, 0) + all_of(rivers, code)
    numbers = {
        name: ((part[:, 0] + 0.5) / (part[:, 1] + 1.0)).tolist() for name, part in done.items()
    }
    return Usual(numbers=numbers, decisions=noted.some(seed))


def main(arguments: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument("--person", action="append", type=somebody, default=[], metavar="NAME")
    parser.add_argument(
        "--crowd", type=int, default=0, help="and so many people drawn at random, from the first"
    )
    parser.add_argument("--tournaments", type=int, default=2048)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path, required=True)
    given = parser.parse_args(arguments)
    people = [*given.person, *crowd(given.crowd)]
    if not people:
        parser.error("somebody has to be at the table")
    torch.set_num_threads(given.threads)
    found = meet(
        load_policy(given.policy)[0],
        {name: person(name) for name in people},
        tournaments=given.tournaments,
        threads=given.threads,
        seed=given.seed,
    )
    for name, often in found.numbers.items():
        print(f"{name:20s} " + " ".join(f"{100 * value:5.1f}" for value in often))
    for name, chances in zip(KINDS, found.decisions):
        folds, raises, _ = 100 * np.mean(chances, axis=0)
        print(f"{BOT}, {name}: se retira el {folds:.1f} % y sube el {raises:.1f} %")
    found.write(given.json)


if __name__ == "__main__":
    main()
