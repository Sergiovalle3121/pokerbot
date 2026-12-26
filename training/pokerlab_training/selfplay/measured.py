"""People measured in real hands, as tables: how often each class of them folds, calls or raises, in
each situation and with each kind of hand.

The tables are in ``measured.json``, which ``training/real_hands/measured`` writes: see
``docs/encargo-gente-medida.md``. The situations, the kinds of hands and what somebody does with
a size that is not legal are the same as in ``model.mjs`` there, with the same names. «medida 3»
is the third class of those to train with and to copy, and «medida B 3», of those that are only
for the exam: they come from other players.

There may be more to it: people of one class who enter or fold more or less than the rest of it.
Then «medida 3.7» is number seven of them, always the same one.
"""

from __future__ import annotations

import json
import math
import random
import re
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any, NamedTuple

import torch
from torch import Tensor

from .network import FOLD
from .people import (
    CALL,
    CHEAP,
    FLOP,
    INVESTED,
    LARGE,
    RATIO_KNOTS,
    SMALL,
    SMALLEST,
    STACK_KNOTS,
    Look,
    Person,
    Rules,
    person,
)
from .river_rule import Player
from .simulator import SEATS, Lineup

FILE = Path(__file__).with_name("measured.json")
MEASURED, OF_THE_EXAM = "medida", "medida B"
SETS = {MEASURED: "A", OF_THE_EXAM: "B"}
NAME = re.compile(r"(medida(?: B)?) (\d+)(?:\.(\d+))?")
BY_HANDS, BY_PLAYERS, AT_THE_END = "en_la_mesa", "jugadores", "en_el_final"
"""How many of them there are: among those who sit at a table, among the players, and among those
who get to the river against one opponent."""

CUTS = (0.30, 0.42, 0.54, 0.65, 0.75, 0.85, 0.93)
"""Of ``Look.beats``, after the flop."""
CUTS_BEFORE = (350, 385, 410, 440, 480, 515, 543, 610, 700)
"""Of ``Look.worth``, before it."""
TYPES, KINDS = 3, 30
"""In each part: nothing, a draw or a pair of its own; and before the flop, two suits, one or a
pair."""
BEFORE, SITUATIONS = 21, 2 * 21 + 72
FEW_CHIPS, NOT_THREE, QUARTER, IN_ALREADY, LATE = 20, 3.25, 64, 0.9, 3
SIZE_GROUPS, STRENGTHS, SIZES = 16, 4, 8


def _exactly(look: Look, name: str, knots: tuple[float, ...]) -> Tensor:
    """``Look.stack`` or ``Look.behind``, without losing anything: one pot exactly is not less than
    one pot, and with ``half_precision`` the others would read nineteen big blinds and a bit as
    twenty."""
    shares = look._several(name, len(knots)).double()
    return shares @ torch.tensor(knots).double() / 255


def situation(look: Look) -> Tensor:
    """Which one of the 114: ``situationOf`` of model.mjs."""
    several = (~look.alone).long()
    # After the flop: the boxes of the report, and whether there is less than a pot left behind.
    size = (look.bet > SMALL).long() + (look.bet >= LARGE).long()
    faced = 8 + 8 * look.street + 2 * torch.where(look.raises > 1, 3, size) + several
    unasked = 4 * look.street + 2 * (~look.leads).long() + several
    box = torch.where(look.free, unasked, faced)
    after = 2 * BEFORE + 2 * (box - 4) + (_exactly(look, "stack_to_pot", RATIO_KNOTS) < 1).long()
    # Before it: who speaks, and what for.
    small, big = look.flag("is_small_blind"), look.flag("is_big_blind")
    dear = look.seen("call_share_of_stack") >= QUARTER
    late = (look.count("still_to_act", 6) <= LATE).long()
    entered = (look.count("callers_since_raise", 4) > 0).long()
    cost = torch.expm1(look.seen("to_call_log").double() / 255 * math.log(451.0))
    place = torch.where(big, 3, torch.where(look.put > IN_ALREADY, 1, 2 * small.long()))
    unraised = torch.where(small, 2, late) + 3 * entered
    once = torch.where(dear, 14, 6 + place + 4 * (cost > NOT_THREE).long())
    again = 15 + 2 * dear.long() + look.raised.long()
    asked = torch.where(look.raises == 0, unraised, torch.where(look.raises == 1, once, again))
    before = torch.where(look.free, 19 + several, asked)
    began = _exactly(look, "stack", STACK_KNOTS) + look.put
    before = before + BEFORE * (began < FEW_CHIPS).long()
    return torch.where(look.street < FLOP, before, after)


def kind(look: Look) -> Tensor:
    """What it holds, one of 30 before the flop and one of 24 after it."""
    start = look.street < FLOP
    worth = (look.worth[:, None] >= torch.tensor(CUTS_BEFORE)).sum(dim=-1)
    beats = (look.beats[:, None] >= torch.tensor(CUTS)).sum(dim=-1)
    dealt = torch.where(look.flag("hole_pair"), 2, look.flag("hole_suited").long())
    made = torch.where(look.draw, 1, 2 * look.own.long())
    return TYPES * torch.where(start, worth, beats) + torch.where(start, dealt, made)


def _size_groups() -> Tensor:
    """For each situation and kind of hand, which row of sizes: by street, first bet or raise, few
    chips, and four parts of strength."""
    rows = torch.zeros(SITUATIONS, KINDS, dtype=torch.long)
    for place in range(SITUATIONS):
        if place < 2 * BEFORE:
            street, few = 0, place >= BEFORE
            raising = 6 <= place % BEFORE < 19
        else:
            box, few = 4 + (place - 2 * BEFORE) // 2, place % 2
            raising = box >= 16
            street = (box - 8) // 8 if raising else box // 4
        for hand in range(KINDS):
            part = hand // TYPES
            strength = min(3, int(part / 2.5) if street == 0 else part // 2)
            rows[place, hand] = STRENGTHS * (4 * street + 2 * raising + few) + strength
    return rows


class Class(NamedTuple):
    """One of them, by situation and kind of hand."""

    folds: Tensor
    raises: Tensor
    sizes: Tensor
    """How often each of the eight bets or raises, when it makes one."""


@lru_cache(maxsize=1)
def _file() -> dict[str, Any]:
    """What there is in the file, by name."""
    return json.loads(FILE.read_text(encoding="utf-8"))


def _set(name: str) -> Mapping[str, Any]:
    return _file()["juegos"][SETS[name]]


@lru_cache(maxsize=None)
def _class(name: str, number: int) -> Class:
    of = _set(name)["clases"][number - 1]
    # After the flop there are fewer kinds. The rest is never asked for.
    rows = [[*row, *[[0, 0]] * (KINDS - len(row))] for row in of["tabla"]]
    folds, raises = (torch.tensor(rows, dtype=torch.float64) / 1000).unbind(-1)
    sizes = torch.tensor(of["tamaños"], dtype=torch.float64).reshape(-1, SIZES)
    sizes = sizes / sizes.sum(dim=-1, keepdim=True)
    return Class(folds, raises, sizes[_size_groups()])


def _moved(of: Class, enters: float, more_folds: float) -> Class:
    """The same class, but it enters more hands and folds more to a bet, by so much, in logits."""
    change = torch.full((SITUATIONS, 1), more_folds, dtype=torch.float64)
    change[: 2 * BEFORE] = -enters
    sometimes = (of.folds > 0) & (of.folds < 1)
    moved = torch.sigmoid(torch.logit(of.folds.clamp(1e-9, 1 - 1e-9)) + change)
    folds = torch.where(sometimes, moved, of.folds)
    rest = torch.where(sometimes, (1 - folds) / (1 - of.folds).clamp(min=1e-9), 1.0)
    return Class(folds, of.raises * rest, of.sizes)


def by_class(of: Class) -> Person:
    """``chancesOf`` of model.mjs."""

    def rules_of(rules: Rules) -> None:
        look = rules.look
        here = situation(look), kind(look)
        # Nobody folds what costs next to nothing, as `_folds_before_the_flop`.
        price = look.seen("pot_odds") / 255
        cheap = (look.street < FLOP) & ((price <= CHEAP) | (look.raised & (price <= INVESTED)))
        rules.does(FOLD, torch.where(cheap, 0.0, of.folds[here]).float())
        raises = of.raises[here][:, None] * of.sizes[here]
        for action, share in enumerate(raises.float().unbind(-1), start=SMALLEST):
            rules.does(action, share)
        rules.does(CALL, rules.left.clamp(min=0))
        rules.left.zero_()

    return rules_of


@lru_cache(maxsize=4096)
def measured(name: str) -> Person | None:
    """The one that has this name, if it is one of them."""
    if (found := NAME.fullmatch(name)) is None:
        return None
    which, number, variation = found[1], int(found[2]), found[3]
    if not 1 <= number <= len(_set(which)["clases"]):
        return None
    of = _class(which, number)
    if variation is not None:
        move = _set(which).get("mueve") or {"entra": 0.0, "se_retira": 0.0}
        dice = random.Random(f"{which} {variation}")
        enters, more_folds = dice.gauss(0, 1), dice.gauss(0, 1)
        of = _moved(of, enters * move["entra"], more_folds * move["se_retira"])
    return by_class(of)


def names(which: str = MEASURED) -> list[str]:
    """All those of a set: «medida 1», «medida 2»..."""
    return [f"{which} {number}" for number in range(1, len(_set(which)["clases"]) + 1)]


def crowd(size: int, seed: int = 1, which: str = MEASURED, by: str = BY_HANDS) -> list[str]:
    """So many people drawn from a set, each class as often as there are of them."""
    dice, of = random.Random(seed), _set(which)
    drawn = dice.choices(names(which), [one[by] for one in of["clases"]], k=size)
    if of.get("mueve") is None:
        return drawn
    return [f"{name}.{dice.randrange(10**6)}" for name in drawn]


def tables_of(
    count: int,
    seed: int = 1,
    which: str = MEASURED,
    by: str = BY_HANDS,
    first: int = 1,
    most: int = 31,
) -> tuple[dict[int, Player], list[Lineup]]:
    """The learner alone with five people drawn from a set, at so many different tables: who has
    each seat code from ``first`` to ``most``, and the tables, for a ``Simulator``."""
    others, dice = SEATS - 1, random.Random(seed + 1)
    if _set(which).get("mueve") is None:
        people = names(which)
        drawn = [crowd(others, seed + place, which, by) for place in range(count)]
        tables = [[people.index(name) for name in table] for table in drawn]
    else:
        # There are as many different people as codes, and they sit down in any way.
        people = crowd(most + 1 - first, seed, which, by)
        tables = [dice.sample(range(len(people)), others) for _ in range(count)]
    players = {first + place: person(name) for place, name in enumerate(people)}
    return players, [Lineup((0, *(first + place for place in table))) for table in tables]
