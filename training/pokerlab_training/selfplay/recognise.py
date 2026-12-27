"""Who is somebody like, by what they have done so far?

A bot remembers a few things about everybody at its table: how many hands each one enters, how
often it folds to a bet... Each known player has its own usual numbers, so whoever has done
much the same is probably like that one. ``river_solve.py`` copies those that it knows, and
then that one gets more of their share.

The usual numbers come from tables with the bot and up to five others, one of each.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

import numpy as np
import torch

from .evaluate import load_policy, play_out, shape
from .people import CROWD, ODD_SIZES, crowd, person, roughly, somebody
from .reads import INVENTED, MOST
from .river_rule import Player
from .simulator import LEARNER, Lineup, Plan, Simulator

BOT = "el bot"
WORTH = 30.0
"""How many times the usual numbers of a player count for. The same one does things more or
less often from one table to the next, so they are never exact."""
MIXTURE = (0.95, 0.0, 0.05)
"""Whose hands the forced part of the other player brings: those of the bot, those of the
others that it knows, all of them together, and any pair at all."""
NEAREST = 12
"""How many of those drawn at random are copied, the most like the one in front."""
HIMSELF = "el de verdad"
"""The one who is really in front, for a plan that is told who it is. It says how much there
would be to win."""
READ = "read"
"""For a plan that asks ``reads.py`` in each river how strong the other one seems."""
Usual = Mapping[str, Sequence[float]]
"""How often the bot and each of the others does each thing that is remembered."""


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


def alike(done: np.ndarray, numbers: np.ndarray) -> np.ndarray:
    """How likely each player, with a row of usual numbers, is to have done what is in ``done``,
    compared with the likeliest one."""
    did, could = torch.from_numpy(done).double().unbind(dim=-1)
    does = WORTH * torch.from_numpy(numbers).double()
    # The part that is the same for all of them is left out.
    parts = torch.lgamma(did + does) - torch.lgamma(does)
    parts += torch.lgamma(could - did + WORTH - does) - torch.lgamma(WORTH - does)
    likely = parts.sum(dim=-1)
    return torch.exp(likely - likely.max()).numpy()


class Named(NamedTuple):
    """A plan, and what it knows of the others."""

    name: str
    plan: Plan
    """Its mixture has three shares here: see ``MIXTURE``. What it copies has the first two."""
    among: tuple[str, ...] = ()
    """The only players that it knows. If there are none, it knows them all."""
    remembers: bool = False
    """It believes more in those who have done things as often as the other one."""
    strong: float | str | None = None
    """How likely the other one is to be a strong player, or ``READ``. Then what the plan knows
    is about strong players and those that it copies are not, so each part is that much less."""
    most: float = MOST
    """However strong it reads that the other one is, it takes it for this at the most."""
    roughly: bool = False
    """It does not trust so much what the ones that it copies did before the river: see
    ``people.roughly``."""
    compared: str = INVENTED
    """With whom it compares the other one to read it: one of the ``LISTS`` of ``reads.py``."""


def complete(
    plans: Sequence[Named],
    known: Collection[str] = (),
    crowd: Collection[str] = (),
    usual: Usual | None = None,
) -> list[Named]:
    """The same plans, but each one has the names of all those that it knows. It is an error if
    a plan needs somebody, or something, that is not there."""
    everybody = {*known, HIMSELF, *(CROWD,) * bool(crowd)}
    output: list[Named] = []
    for named in plans:
        among = named.among or (*known, *(CROWD,) * bool(crowd))
        about = f"the plan {named.name!r}"
        if missing := {*among} - everybody:
            raise ValueError(f"{about} knows {', '.join(sorted(missing))}, and nobody is called so")
        if named.roughly and CROWD in among:
            raise ValueError(f"{about} copies roughly, and nobody does that with «{CROWD}»")
        if not among and sum(named.plan.copied[1:]) > 0:
            raise ValueError(f"{about} has nobody to copy")
        if not among and (named.plan.mixture or MIXTURE)[1] > 0:
            raise ValueError(f"{about} knows nobody whose hands could be in its mixture")
        counted = {*among} - {CROWD} if named.remembers else {*()}
        counted |= {*crowd} if CROWD in among else {*()}
        if usual is None and (counted or named.remembers):
            raise ValueError(f"somebody has to say how often everybody does things, for {about}")
        if usual is not None and (missing := counted - usual.keys()):
            raise ValueError(f"nobody says how often {', '.join(sorted(missing))} does things")
        output.append(named._replace(among=among))
    return output


def exact_and_rough(
    plans: Sequence[Named], known: Mapping[str, Player]
) -> tuple[dict[str, Player], dict[str, Player]]:
    """The ``known`` ones that play just as they are, and those that some plan copies
    ``roughly``. These do not bring the same hands, so they are other ways to play, and somebody
    may be in both places."""
    rough = {name: roughly(known[name]) for each in plans if each.roughly for name in each.among}
    asked_for = {name for each in plans if not each.roughly for name in each.among}
    exact = {name: way for name, way in known.items() if name in asked_for or name not in rough}
    return exact, rough


class Company:
    """Who could be in front of the bot in each river, for the plans that know somebody.

    The ways to play of a river are those that all the rivers have, of which the first one is
    the bot, and then those of the crowd that are the most like whoever is in front of it."""

    def __init__(
        self,
        rivers: Mapping[str, np.ndarray],
        plans: Sequence[Named],
        places: Mapping[str, int],
        ways: int,
        *,
        rough: Mapping[str, int] | None = None,
        crowd: Sequence[str] = (),
        usual: Usual | None = None,
        nearest: int = NEAREST,
    ) -> None:
        """``places`` has the way to play of each of those that are known, and ``rough`` that of
        those that are copied ``roughly``. Of the crowd only so many count in each river, the
        ``nearest``."""
        self.rough = rough or {}
        self.plans = complete(plans, {**places, **self.rough}, crowd, usual)
        self.places, self.ways, self.usual = places, ways, usual
        self.crowd = crowd if any(CROWD in named.among for named in self.plans) else ()
        self.nearest = min(nearest, len(self.crowd))
        self.bot = [rivers[f"code/{player}"] == LEARNER for player in range(2)]
        if usual is None:
            return
        self.done = [habits(rivers, player) for player in range(2)]
        # Those of whom nobody has said anything only play in plans that do not remember.
        often = np.full((ways, len(usual[BOT])), 0.5)
        often[0] = usual[BOT]
        for name, place in places.items():
            often[place] = usual.get(name, often[place])
        self.often = np.array([*often, *(usual[name] for name in self.crowd)])
        self.alike = lru_cache(maxsize=64)(self._alike)

    def _alike(self, index: int, player: int) -> tuple[np.ndarray, np.ndarray]:
        """How much each way to play is like that player of that river, and the places among
        the crowd of those that are the most."""
        likely = alike(self.done[player][index], self.often)
        return likely, np.argsort(-likely[self.ways :], kind="stable")[: self.nearest]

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

    def shares(self, index: int, me: int, strong: Mapping[str, float] | None = None) -> list[Plan]:
        """The plans for one of the players of a river, with a share for each way to play. What
        is read of the other one with each list says how likely it is to be a ``strong``
        player."""
        front = self.in_front(index)
        first = self.ways + front.index(1 - me) * self.nearest
        mine = np.arange(first, first + self.nearest)
        like = np.zeros(self.ways + len(front) * self.nearest)
        if self.usual is not None:
            likely, near = self.alike(index, 1 - me)
            like[: self.ways], like[mine] = likely[: self.ways], likely[self.ways + near]

        def each(named: Named, own: float, others: float) -> tuple[float, ...]:
            shares = np.zeros(len(like))
            shares[0] = own
            places = self.rough if named.roughly else self.places
            several = sum(len(self.crowd) if name == CROWD else 1 for name in named.among)
            for name in named.among if others else ():
                if name != CROWD:
                    shares[places[name]] += others / several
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
            mixture = each(named, *(plan.mixture or MIXTURE)[:2])
            copied = each(named, *plan.copied) if plan.copied else ()
            if named.strong is not None:
                sure = named.strong
                if sure == READ:
                    if strong is None:
                        raise ValueError(f"nobody has read who is in front, for {named.name!r}")
                    sure = min(strong[named.compared], named.most)
                plan = replace(plan, known=plan.known * sure)
                copied = tuple((1 - sure) * share for share in copied)
            output.append(replace(plan, mixture=mixture, copied=copied))
        return output


def meet(
    bot: Player,
    known: Mapping[str, Player],
    *,
    tournaments: int = 2048,
    threads: int = 4,
    seed: int = 1,
) -> Usual:
    """What the bot and the known players do, with five of them at each table."""
    names = list(known)
    done: dict[str, np.ndarray] = {}
    tables, each = shape(tournaments)
    for start in range(0, len(names), 5):
        codes = dict(enumerate(names[start : start + 5], 1))
        players = {LEARNER: bot} | {code: known[name] for code, name in codes.items()}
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
    return {name: ((part[:, 0] + 0.5) / (part[:, 1] + 1.0)).tolist() for name, part in done.items()}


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
    for name, often in found.items():
        print(f"{name:20s} " + " ".join(f"{100 * value:5.1f}" for value in often))
    given.json.parent.mkdir(parents=True, exist_ok=True)
    given.json.write_text(json.dumps(found, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
