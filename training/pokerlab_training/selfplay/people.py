"""People that the bot could meet at a table, as a few rules about what a network sees.

Nobody has the hands of the acquaintances that it will play with, so these are made up. The
normal one is set to public averages of people who play for fun, though it raises about twice
as often as they do. Nothing else is set to anybody: each of the others has one habit of its
own, like to give up, to call only, to bluff a lot or to change after a while. They answer like
a network, so whatever measures networks measures them too, and each one plays the same way
for ever: none of them learns anything about the bot.

How good a starting hand is goes by ``Look.worth``, from 0 to 1,020, and a hand after the flop
by the share of all the others that it beats.
"""

from __future__ import annotations

import argparse
import json
import math
import random
from collections.abc import Callable, Mapping, Sequence
from functools import cached_property, lru_cache
from pathlib import Path
from typing import NamedTuple

import torch
from torch import Tensor

from .network import ACTION_COUNT, FOLD, ILLEGAL_LOGIT
from .river_rule import Player
from .simulator import feature_names, people_tables

CALL, SMALLEST, HALF, MOST_OF_IT, POT, HALF_MORE, TWICE, ALL_IN = 1, 2, 4, 5, 6, 7, 8, 9
FLOP, RIVER = 1, 3
STACK_KNOTS = (0.0, 1.0, 2.5, 4.0, 6.0, 9.0, 13.0, 18.0, 25.0, 40.0, 75.0, 200.0)
RATIO_KNOTS = (0.0, 0.33, 0.7, 1.2, 2.0, 3.5, 6.0, 12.0)
"""The same numbers as in ``crates/poker-policy/src/features.rs``."""
OPPONENTS = 5
UNKNOWN = (77, 51, 38, 153, 89, 115, 20, 0)
"""What a network remembers of somebody that it has not seen play yet."""
SMALL, LARGE = 0.36, 0.9
"""A bet of so many pots is small, and one of so many is large."""
ODD_SIZES = 0.5
"""How often a person bets a little more or less than one of the sizes of the bot."""


@lru_cache(maxsize=1)
def _places() -> dict[str, list[int]]:
    """Where each input is. Those with one for each street or opponent have several places."""
    places: dict[str, list[int]] = {}
    for place, name in enumerate(feature_names()):
        places.setdefault(name, []).append(place)
    return places


class Look:
    """What a network sees in some decisions, by its meaning."""

    def __init__(self, features: Tensor) -> None:
        self.features = features

    def seen(self, name: str, index: int = 0, which: int = 0) -> Tensor:
        return self.features[:, _places()[f"{name}[{index}]"][which]].long()

    def flag(self, name: str, index: int = 0, which: int = 0) -> Tensor:
        return self.seen(name, index, which) > 0

    def _several(self, name: str, size: int) -> Tensor:
        start = _places()[f"{name}[0]"][0]
        return self.features[:, start : start + size]

    def count(self, name: str, size: int) -> Tensor:
        """The place of the one that is set, of so many."""
        return self._several(name, size).long().argmax(dim=-1)

    def _amount(self, name: str, knots: tuple[float, ...]) -> Tensor:
        shares = self._several(name, len(knots)).float() / 255
        return shares @ torch.tensor(knots)

    @cached_property
    def street(self) -> Tensor:
        return self.count("street", 4)

    @cached_property
    def raises(self) -> Tensor:
        """Bets and raises on this street, three at most."""
        return self.count("raises_this_street", 4)

    @cached_property
    def free(self) -> Tensor:
        """There is nothing to call."""
        return self.seen("to_call_log") == 0

    @cached_property
    def alone(self) -> Tensor:
        """There is a single opponent left."""
        return self.flag("live_opponents")

    @cached_property
    def bet(self) -> Tensor:
        """What there is to call, in the pots that there were before it."""
        odds = self.seen("pot_odds").float() / 255
        return odds / (1 - 2 * odds).clamp(min=0.004)

    @cached_property
    def stack(self) -> Tensor:
        """In big blinds."""
        return self._amount("stack", STACK_KNOTS)

    @cached_property
    def put(self) -> Tensor:
        """What it has put in the pot in this hand, in big blinds."""
        return torch.expm1(self.seen("total_contribution_log") / 255 * math.log(451.0))

    @cached_property
    def behind(self) -> Tensor:
        """What can still be played for after calling, in pots."""
        return self._amount("stack_to_pot", RATIO_KNOTS)

    @cached_property
    def worth(self) -> Tensor:
        """How good a starting hand is: against any hand, twice, and against good ones."""
        strength = self._several("preflop_strength", 9).long()
        return 2 * strength[:, 0] + strength[:, 5] + strength[:, 8]

    @cached_property
    def rank(self) -> Tensor:
        """The share of all the starting hands that this one beats, in 255 parts."""
        return self.seen("preflop_strength")

    @cached_property
    def beats(self) -> Tensor:
        """The share of all the hands that this one beats with this board."""
        return self.seen("strength").float() / 255

    @cached_property
    def made(self) -> Tensor:
        """From a high card, 0, to a straight flush, 8. Only after the flop."""
        return self.count("made_hand", 9)

    @cached_property
    def own(self) -> Tensor:
        """It has at least a pair with one of its own cards."""
        pair = (self._several("pair_kind", 6) > 0).any(dim=-1)
        ranks = self._several("board_ranks", 13) > 0
        paired = self._several("board_paired_ranks", 13) > 0
        cards, kinds = self.street + 2, ranks.sum(dim=-1)
        pairs, missing = paired.sum(dim=-1), cards - kinds
        # What the board is by itself, from how often its ranks come out.
        board = torch.zeros_like(cards)
        board[(pairs == 1) & (missing == 1)] = 1
        board[(pairs == 2) & (missing == 2)] = 2
        board[(pairs == 1) & (missing == 2)] = 3
        wheel = torch.cat((ranks[:, 12:], ranks), dim=-1)
        board[wheel.unfold(1, 5, 1).all(dim=-1).any(dim=-1)] = 4
        board[self.flag("board_main_suit", 5)] = 5
        board[(pairs == 2) & (missing == 3)] = 6
        board[(pairs == 1) & (missing == 3)] = 7
        better = self.made > board
        # On a board with two pairs, a better one of its own.
        high, low = self.count("hole_high", 13), self.count("hole_low", 13)
        lower = torch.where(paired, torch.arange(13), 99).amin(dim=-1)
        both = (self.made == 2) & (board == 2)
        for card in (high, low):
            hit = (ranks & ~paired).gather(1, card[:, None])[:, 0]
            better |= both & hit & (card > lower)
        better |= both & self.flag("hole_pair") & (high > lower)
        # Whoever only has a straight or more of the board ties with almost everybody.
        better |= (self.made == board) & (board >= 4) & (self.beats > 0.55)
        return (self.street >= FLOP) & (pair | ((self.made >= 2) & better))

    @cached_property
    def draw(self) -> Tensor:
        """It is one card away from a flush, or from a straight in two ways."""
        return self.flag("flush_draw") | self.flag("straight_draw", 2)

    @cached_property
    def leads(self) -> Tensor:
        """It made the last bet or raise of the streets before this one."""
        return self.flag("hero_has_initiative")

    @cached_property
    def raised(self) -> Tensor:
        """It has bet or raised on this street."""
        did = [self.flag("hero_raised", 0, street) for street in range(4)]
        return torch.stack(did, dim=-1).gather(1, self.street[:, None])[:, 0]

    @cached_property
    def legal(self) -> Tensor:
        return self.features[:, -ACTION_COUNT:] != 0

    def size(self, wanted: int) -> Tensor:
        """The raise that is meant by an action: the nearest smaller one that is legal, or the
        smallest one of all, or a call if there is none."""
        legal = self.legal.clone()
        legal[:, :SMALLEST] = False
        places = torch.arange(ACTION_COUNT)
        smaller = torch.where(legal & (places <= wanted), places, -1).amax(dim=-1)
        larger = torch.where(legal & (places > wanted), places, ACTION_COUNT).amin(dim=-1)
        found = torch.where(smaller > 0, smaller, larger)
        return torch.where(found < ACTION_COUNT, found, CALL)


class Rules:
    """What somebody does in some decisions. The first rule about each one counts, and what
    one does only now and then leaves the rest of the time to the next ones."""

    def __init__(self, look: Look) -> None:
        self.look = look
        self.left = torch.ones(len(look.features))
        self.chances = torch.zeros(len(look.features), ACTION_COUNT)

    def when(self, where: Tensor, action: int, often: float | Tensor = 1.0) -> None:
        self.does(action, self.left * where * often)

    def does(self, action: int, share: Tensor) -> None:
        """That action, so often of all the time."""
        look = self.look
        if action >= SMALLEST:
            play = look.size(action)
        elif action == FOLD:
            play = torch.where(look.legal[:, FOLD], FOLD, CALL)
        else:
            play = torch.full((len(share),), CALL)
        self.chances.scatter_add_(1, play[:, None], share[:, None])
        self.left -= share

    def does_as(self, other: Person, share: Tensor) -> None:
        """What somebody else would do, so often of all the time."""
        rules = Rules(self.look)
        other(rules)
        rules.when(torch.ones_like(rules.left, dtype=torch.bool), FOLD)
        self.chances += share[:, None] * rules.chances
        self.left -= share

    def logits(self) -> Tensor:
        """Whatever no rule is about is folded, or checked if that is free."""
        self.when(torch.ones_like(self.left, dtype=torch.bool), FOLD)
        logits = self.chances.log()
        return logits.masked_fill(self.chances <= 0, ILLEGAL_LOGIT)


Person = Callable[[Rules], None]
"""Adds its rules, in order. Most of them are those of the normal one after its own."""

ENTERS, RAISES, AGAIN = 410, 480, 610
"""What a normal player wants of a hand to call, to raise and to raise again."""
FOLDS = (0.0, 0.10, 0.25, 0.35)
"""How often it folds a pair of its own to a bet, by street, and twice as often to a big one."""
GIVES_UP, TO_BIG_ONES = (0.0, 0.62, 0.78, 0.90), (0.0, 0.80, 0.92, 0.98)
"""How often it folds everything else, by street, and when it is a bet of about the pot or
more, or one that costs half of its chips."""
LESS_AND_LESS, HARDLY = (0.0, 0.55, 0.70, 0.88), 0.05
"""The same for one that pays more to see more cards, whatever they cost, and how often it
still calls a big bet on the river."""
CHEAP, INVESTED = 0.12, 0.25
"""The share of the pot that anybody pays before the flop with any hand, and the same for
whoever has raised already."""


def _folds_before_the_flop(rules: Rules, where: Tensor) -> None:
    """Nobody folds what costs next to nothing."""
    look = rules.look
    price = look.seen("pot_odds") / 255
    rules.when(where & ((price <= CHEAP) | (look.raised & (price <= INVESTED))), CALL)
    rules.when(where, FOLD)


def _bets_before_the_flop(rules: Rules) -> None:
    """The normal one: the short stacks go all in, and nobody pays a third of its chips for
    a hand that is not good."""
    look = rules.look
    start, unraised = look.street == 0, look.raises == 0
    short, dear = look.stack <= 10, look.seen("call_share_of_stack") >= 0.35 * 255
    rules.when(start & short & unraised & (look.worth >= 496), ALL_IN)
    _folds_before_the_flop(rules, start & short & unraised)
    rules.when(start & ~unraised & dear & (look.worth >= 543), ALL_IN)
    _folds_before_the_flop(rules, start & ~unraised & dear)
    rules.when(start & unraised & (look.worth >= RAISES), MOST_OF_IT)
    rules.when(start & unraised & (look.worth >= ENTERS), CALL)
    rules.when(start & (look.raises == 1) & (look.worth >= AGAIN), POT)
    rules.when(start & (look.raises == 1) & (look.worth >= ENTERS + 20), CALL)
    rules.when(start & (look.worth >= AGAIN), CALL)
    _folds_before_the_flop(rules, start)


def _bets_first(rules: Rules) -> None:
    look = rules.look
    free = (look.street >= FLOP) & look.free
    rules.when(free & look.leads & (look.beats >= 0.60), HALF)
    rules.when(free & look.leads, HALF, 0.35)
    rules.when(free & (look.beats >= 0.65), HALF)
    rules.when(free & ~look.leads, HALF, 0.12)
    rules.when(free, CALL)


def _gives_up_with_nothing(look: Look, folds: float = 1.0) -> Tensor:
    """How often a normal player folds it to a bet, and somebody who folds so many times as
    often: but big bets are the same for both."""
    big = (look.bet >= 0.9) | (look.seen("call_share_of_stack") >= 0.5 * 255)
    usual, to_big_ones = torch.tensor((GIVES_UP, TO_BIG_ONES))[:, look.street]
    return torch.where(big, to_big_ones, usual * folds)


def _answers_bets(rules: Rules, folds: float = 1.0, nothing: Tensor | None = None) -> None:
    """``folds`` makes it fold more or less often than a normal player. ``nothing`` is how
    often it folds with nothing, if it has nothing to do with that."""
    look = rules.look
    if nothing is None:
        nothing = _gives_up_with_nothing(look, folds)
    faced = (look.street >= FLOP) & ~look.free
    rules.when(faced & (look.beats >= 0.85) & ~look.raised & (look.raises == 1), POT)
    rules.when(faced & (look.beats >= 0.85), CALL)
    doubt = torch.tensor(FOLDS)[look.street] * (1 + (look.bet >= 0.9).float()) * folds
    rules.when(faced & look.own, CALL, 1 - doubt)
    rules.when(faced & look.own, FOLD)
    rules.when(faced & look.draw & (look.street < RIVER), CALL)
    rules.when(faced, CALL, 1 - nothing)


def normal(rules: Rules) -> None:
    _bets_before_the_flop(rules)
    _bets_first(rules)
    _answers_bets(rules)


def gives_up_later(rules: Rules) -> None:
    """The normal one, but with nothing it pays more on the flop and on the turn."""
    look = rules.look
    by_street = torch.tensor(LESS_AND_LESS)[look.street]
    big = (look.street == RIVER) & (look.bet >= 0.9)
    _bets_before_the_flop(rules)
    _bets_first(rules)
    _answers_bets(rules, nothing=torch.where(big, 1 - HARDLY, by_street))


def gives_up(rules: Rules) -> None:
    """Folds whatever is neither a pair nor a draw, and does not bluff if it did not lead."""
    look = rules.look
    later = look.street >= FLOP
    draw = look.draw & (look.street < RIVER)
    rules.when(later & ~look.free & ~look.own & ~draw & (look.beats < 0.85), FOLD)
    rules.when(later & look.free & ~look.leads & (look.beats < 0.65), CALL)
    normal(rules)


def only_calls(rules: Rules) -> None:
    """A normal player that enters the same hands and never raises before the flop."""
    look = rules.look
    start = (look.street == 0) & (look.stack > 12)
    for raises, enough in ((0, ENTERS), (1, ENTERS + 20)):
        rules.when(start & (look.raises == raises) & (look.worth >= enough), CALL)
    rules.when(start & (look.raises >= 2) & (look.worth >= AGAIN), CALL)
    _folds_before_the_flop(rules, start)
    normal(rules)


def _big_on_the_river(rules: Rules, bluffs: float) -> None:
    look = rules.look
    last = (look.street == RIVER) & look.free
    rules.when(last & (look.beats >= 0.90), HALF_MORE)
    rules.when(last & (look.beats >= 0.75), HALF)
    rules.when(last & (look.beats < 0.40), HALF_MORE, bluffs)
    rules.when(last, CALL)
    normal(rules)


def bluffs(rules: Rules) -> None:
    """Bets one pot and a half on the river with the best hands and most of the worst ones."""
    _big_on_the_river(rules, 0.8)


def never_bluffs(rules: Rules) -> None:
    """The same player without the bluffs."""
    _big_on_the_river(rules, 0.0)


def _goes_wild(rules: Rules, wild: Tensor) -> None:
    """It plays most of its hands, bets the pot with anything and folds half as often."""
    look = rules.look
    start = wild & (look.street == 0)
    rules.when(start & (look.stack <= 10) & (look.worth >= 394), ALL_IN)
    rules.when(start & (look.raises == 0) & (look.worth >= 394), POT)
    rules.when(start & (look.raises == 1) & (look.worth >= 496), POT)
    rules.when(start & (look.raises == 1) & (look.worth >= 425), CALL)
    rules.when(start & (look.raises >= 2) & (look.worth >= 543), ALL_IN)
    # It does not leave a third of its chips there.
    rules.when(start & (look.raises >= 2) & (2 * look.put >= look.stack), CALL)
    _folds_before_the_flop(rules, start)
    free = wild & (look.street >= FLOP) & look.free
    rules.when(free & (look.beats >= 0.50), POT)
    rules.when(free, POT, 0.60)
    rules.when(free, CALL)
    # The rest is an answer to a bet: half as many folds.
    if wild.any():
        share = rules.left * (wild & (look.street >= FLOP))
        rules.does_as(lambda other: _answers_bets(other, 0.5), share)


def changes(rules: Rules) -> None:
    """A normal player for 25 hands, and after that a wild one."""
    _goes_wild(rules, rules.look.seen("rival_read", 7) >= 159)
    normal(rules)


def always_wild(rules: Rules) -> None:
    _goes_wild(rules, torch.ones_like(rules.left, dtype=torch.bool))


def hardly_folds(rules: Rules) -> None:
    """The normal one, but after the flop it folds a third of the times. Big bets are the same
    for it when it has nothing."""
    _bets_before_the_flop(rules)
    _bets_first(rules)
    _answers_bets(rules, 1 / 3)


def keeps_its_pair(rules: Rules) -> None:
    look = rules.look
    later = look.street >= FLOP
    strong = (look.beats >= 0.85) & ~look.raised & (look.raises == 1)
    rules.when(later & ~look.free & look.own & strong, POT)
    rules.when(later & ~look.free & look.own, CALL)
    rules.when(later & look.free & (look.beats >= 0.70), HALF)
    rules.when(later & look.free, CALL)
    normal(rules)


def leads_and_pushes(rules: Rules) -> None:
    """A normal player who pushes everybody around when it has the most chips."""
    look = rules.look
    first = look.flag("larger_stacks") & (look.seen("chip_share") >= 64)
    start = first & (look.street == 0)
    rules.when(start & (look.raises == 0) & (look.rank >= 103), MOST_OF_IT)
    rules.when(start & (look.raises == 1) & (look.rank >= 142), POT)
    free = first & (look.street >= FLOP) & look.free
    rules.when(free & (look.street < RIVER), MOST_OF_IT)
    rules.when(free & (look.beats >= 0.55), MOST_OF_IT)
    rules.when(free, MOST_OF_IT, 0.5)
    rules.when(free, CALL)
    normal(rules)


def traps(rules: Rules) -> None:
    """Never raises before the flop, unless it is short and goes all in, waits on it with a
    good hand and raises later."""
    look = rules.look
    start = look.street == 0
    rules.when(start & (look.stack <= 8) & (look.rank >= 142), ALL_IN)
    _folds_before_the_flop(rules, start & (look.stack <= 8))
    for raises, enough in ((0, 131), (1, 142)):
        rules.when(start & (look.raises == raises) & (look.rank >= enough), CALL)
    rules.when(start & (look.raises >= 2) & (look.rank >= 155), CALL)
    _folds_before_the_flop(rules, start)
    flop, later = look.street == FLOP, look.street > FLOP
    rules.when(flop & (look.beats >= 0.70), CALL)
    rules.when(later & (look.beats >= 0.80) & (look.raises < 2), POT)
    rules.when(later & (look.beats >= 0.80), CALL)
    rules.when(look.free, CALL)
    rules.when((look.beats >= 0.50) & (look.bet <= 0.75 + 0.02), CALL)
    rules.when(look.draw & (look.street < RIVER), CALL)
    rules.when(look.street >= FLOP, FOLD)


class Table(NamedTuple):
    """How somebody plays the river, by what there is to call and by how many of the other hands
    its own beats. The numbers are in ``crates/poker-river/src/people``, where the app has the
    same ones."""

    before: tuple[str, ...]
    """Nobody has seen how it plays until there: in each decision, as any of these."""
    beats: Tensor
    """Where each part of the hands begins, but the first one."""
    does: Tensor
    """How often it means to do each thing, by situation and by part of the hands. Two of the
    situations are to speak first, without having led until there and having led. The others are
    to answer a small bet, a medium one, a large one and a raise."""


@lru_cache(maxsize=1)
def _tables() -> dict[str, Table]:
    return _read_tables(people_tables())


_BESIDES: dict[str, Table] = {}


def more_tables(path: str) -> Path:
    """Also those of this file are people from now on, for whoever measures against them. It is
    like ``tables.json``. The bot does not have their tables, so it cannot copy them."""
    _BESIDES.update(_read_tables(Path(path).read_text(encoding="utf-8")))
    return Path(path)


def _read_tables(text: str) -> dict[str, Table]:
    def shares(numbers: Sequence) -> Tensor:
        rows = torch.tensor(numbers, dtype=torch.float64)
        return rows / rows.sum(dim=-1, keepdim=True)

    folds, calls = torch.eye(ACTION_COUNT, dtype=torch.float64)[[FOLD, CALL]]
    tables = {}
    for name, of in json.loads(text).items():
        first = torch.stack((calls, shares(of["little"]), shares(of["much"])))
        faced = torch.stack((folds, calls, shares(of["raise"])))
        does = torch.cat((shares(of["first"]) @ first, shares(of["to_a_bet"]) @ faced))
        tables[name] = Table(tuple(of["before"]), torch.tensor(of["beats"]), does.float())
    return tables


def by_table(name: str) -> Person:
    """The one of those who play by a table that has this name."""

    def rules_of(rules: Rules) -> None:
        look, of = rules.look, {**_tables(), **_BESIDES}[name]
        early = (look.street < RIVER).float()
        several = {**PEOPLE, **TO_COPY}
        for other in of.before:
            rules.does_as(several[other], early / len(of.before))
        size = (look.bet > SMALL).long() + (look.bet >= LARGE).long()
        faced = torch.where(look.raises >= 2, 5, 2 + size)
        situation = torch.where(look.free, look.leads.long(), faced)
        part = (look.beats[:, None] >= of.beats).sum(dim=-1)
        for action, share in enumerate(((1 - early)[:, None] * of.does[situation, part]).T):
            rules.does(action, share)
        # All of it has been said, but for what is lost when it is rounded.
        rules.left.zero_()

    return rules_of


class Drawn(NamedTuple):
    """What makes somebody different from the rest of those drawn at random."""

    enters: float
    raises: float
    pays: float
    again: float
    pushes: float
    """Before the flop, what it wants of a hand to call, to raise, to pay a raise, to raise again
    and to go all in when it is short."""
    good: float
    often: float
    bluffs: float
    """After it, what it bets with, how often, and how often with anything else."""
    waits: bool
    size: int
    last: int
    """It never bets on the flop; and how much it bets there, on the turn and on the river."""
    strong: float
    doubt: float
    with_nothing: float
    """And to a bet, what it raises with, how many times as often as the normal one it folds a
    pair of its own, and how many it pays with nothing at all."""


def drawn(seed: int) -> Drawn:
    """One of the many ways that there are to play without knowing how: more or less careful
    before the flop and after it, with bluffs or without them... One of each three is shy in
    everything: hardly ever raises or bluffs, and waits with good hands."""
    dice = random.Random(seed)
    never = 9999.0
    shy = dice.random() < 1 / 3

    def between(low: float, high: float, share: float = 0.0, otherwise: float = never) -> float:
        """Anything between two numbers, but for that share of the people."""
        value = dice.uniform(low, high)
        return otherwise if dice.random() < share else value

    enters = between(340, 560)
    raises, pays = enters + between(0, 200, share=0.6 if shy else 0.1), enters + between(0, 110)
    again, pushes = pays + between(60, 220, share=0.6 if shy else 0.1), between(430, 560)
    good, often = between(0.6 if shy else 0.5, 0.9), between(0.5, 1.0)
    bluffs = between(0.0, 0.6, share=0.7 if shy else 0.1, otherwise=0.0)
    waits = dice.random() < (0.5 if shy else 0.15)
    size, last = dice.choices((HALF, MOST_OF_IT, POT, HALF_MORE), (2, 1, 1, 1), k=2)
    strong, doubt = between(0.75, 1.0, share=0.4 if shy else 0.1), between(0, 3)
    with_nothing = between(0, 2.5, share=0.2, otherwise=0.0)
    return Drawn(
        enters,
        raises,
        pays,
        again,
        pushes,
        good,
        often,
        bluffs,
        waits,
        size,
        last,
        strong,
        doubt,
        with_nothing,
    )


def anyone(seed: int) -> Person:
    """Somebody drawn at random: see ``drawn``."""
    of = drawn(seed)

    def rules_of(rules: Rules) -> None:
        look = rules.look
        start, unraised = look.street == 0, look.raises == 0
        short, dear = look.stack <= 10, look.seen("call_share_of_stack") >= 0.35 * 255
        rules.when(start & (short | (dear & ~unraised)) & (look.worth >= of.pushes), ALL_IN)
        _folds_before_the_flop(rules, start & (short | (dear & ~unraised)))
        rules.when(start & unraised & (look.worth >= of.raises), MOST_OF_IT)
        rules.when(start & unraised & (look.worth >= of.enters), CALL)
        rules.when(start & (look.raises == 1) & (look.worth >= of.again), POT)
        rules.when(start & (look.raises == 1) & (look.worth >= of.pays), CALL)
        rules.when(start & (look.worth >= of.pays + 90), CALL)
        _folds_before_the_flop(rules, start)
        for street, bet in ((look.street < RIVER, of.size), (look.street == RIVER, of.last)):
            free = street & look.free & ~(of.waits & (look.street == FLOP))
            rules.when(free & (look.beats >= of.good), bet, of.often)
            rules.when(free & (look.beats < of.good), bet, of.bluffs)
        rules.when(look.free, CALL)
        rules.when((look.beats >= of.strong) & ~look.raised & (look.raises == 1), POT)
        rules.when(look.beats >= 0.9, CALL)
        big = 1 + (look.bet >= 0.9).float()
        folds = (torch.tensor(FOLDS)[look.street] * big * of.doubt).clamp(max=1)
        rules.when(look.own, CALL, 1 - folds)
        rules.when(look.own, FOLD)
        rules.when(look.draw & (look.street < RIVER), CALL)
        pays_nothing = of.with_nothing * (1 - _gives_up_with_nothing(look))
        rules.when(look.street >= FLOP, CALL, pays_nothing.clamp(max=1))

    return rules_of


PEOPLE: Mapping[str, Person] = {
    "normal": normal,
    "normal 2": gives_up_later,
    "se rinde": gives_up,
    "solo paga": only_calls,
    "farolero": bluffs,
    "farolero sin faroles": never_bluffs,
    "cambia": changes,
    "no suelta una pareja": keeps_its_pair,
    "líder que aprieta": leads_and_pushes,
    "tramposo": traps,
}
REAL = "gente real"
"""Plays the river as in ``docs/manos-reales``: real people, all of them together."""
TO_COPY: Mapping[str, Person] = {
    "loca": always_wild,
    "casi no se retira": hardly_folds,
    REAL: by_table(REAL),
}
"""Three more that a plan for the river may copy. What is won from them is not measured."""
UNTIL_THE_TURN = " hasta el turn"
"""«normal hasta el turn» is «normal», but plays the river as those real people. And «normal hasta
el turn y NAME», as whoever has that name."""
ANYONE, CROWD = "alguien", "cualquiera"
"""«alguien 7» is number seven of those drawn at random, and «cualquiera» is all of them."""


def crowd(size: int) -> list[str]:
    """The names of the first ones of those drawn at random."""
    return [f"{ANYONE} {number}" for number in range(1, size + 1)]


def number(name: str) -> int | None:
    """Which one it is of those drawn at random, if it is one of them."""
    before, _, last = name.rpartition(" ")
    return int(last) if before == ANYONE and last.isdecimal() else None


def person(name: str) -> Player:
    """One of them, to sit at a table instead of a network. Those of the exam are there too."""
    from .exam import EXAM  # its rules are written with what there is here
    from .measured import measured  # and so are those of the people measured in real hands

    before, until, after = name.partition(UNTIL_THE_TURN)
    if until and (not after or after.startswith(" y ")):
        return until_the_turn(person(before), person(after.removeprefix(" y ") or REAL))
    several = {**PEOPLE, **TO_COPY, **EXAM, **{name: by_table(name) for name in _BESIDES}}
    if (seed := number(name)) is not None:
        rules_of = anyone(seed)
    elif (found := measured(name)) is not None:
        rules_of = found
    elif name in several:
        rules_of = several[name]
    else:
        raise ValueError(f"{name!r} is nobody; there are {', '.join(several)} and {ANYONE} 1, 2...")

    def play(features: Tensor) -> Tensor:
        rules = Rules(Look(features))
        rules_of(rules)
        return rules.logits()

    return play


def until_the_turn(player: Player, after: Player) -> Player:
    """The first one, but whoever plays the river is the other one."""

    def play(features: Tensor) -> Tensor:
        river = Look(features).street == RIVER
        return torch.where(river[:, None], after(features), player(features).float())

    return play


def somebody(name: str) -> str:
    """A name that somebody has, for a command."""
    try:
        person(name)
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None
    return name


ALIKE = (FOLD, CALL, *(SMALLEST,) * (ALL_IN - SMALLEST), ALL_IN)
"""For whoever does not look at how large it is, all the raises are the same but going all in."""
DOUBT = 0.1
"""How often somebody who is not that well known does anything at all."""


def roughly(player: Player) -> Player:
    """The same player for whoever does not know it so well. It plays the river as it is, but of
    what it did before it only counts what kind of thing it was, and now and then it does
    anything. So somebody who is not quite like it could have brought the same hands."""
    alike = torch.tensor(ALIKE)

    def play(features: Tensor) -> Tensor:
        look = Look(features)
        logits = player(features).float()
        before = look.street < RIVER
        if not before.any():
            return logits
        legal = look.legal.float()
        nothing = torch.zeros_like(legal)
        many = nothing.index_add(1, alike, legal)
        there = (many > 0).float()
        often = nothing.index_add(1, alike, logits.softmax(dim=-1))
        often = (1 - DOUBT) * often + DOUBT * there / there.sum(dim=-1, keepdim=True)
        rough = (often / many.clamp(min=1))[:, alike] * legal
        rough = rough.log().masked_fill(rough <= 0, ILLEGAL_LOGIT)
        return torch.where(before[:, None], rough, logits)

    return play


def remembering(
    reads: Sequence[int], since: int = 0, whom: Callable[[Look], Tensor] | None = None
) -> Callable[[Tensor], Tensor]:
    """What somebody sees if, from that street on, those eight numbers are all that it remembers
    of each opponent, or of those that ``whom`` chooses, each of them in its column."""
    places = [
        [_places()[f"rival_read[{index}]"][slot] for index in range(len(UNKNOWN))]
        for slot in range(OPPONENTS)
    ]
    dealt = [_places()["rival_dealt[0]"][slot] for slot in range(OPPONENTS)]

    def change(features: Tensor) -> Tensor:
        look = Look(features)
        there = (look.street >= since)[:, None].expand(-1, OPPONENTS)
        if whom is not None:
            there = there & whom(look)
        features = features.clone()
        numbers = torch.tensor(reads, dtype=features.dtype)
        for slot, (where, here) in enumerate(zip(places, dealt)):
            fresh = (features[:, here] > 0)[:, None] * numbers
            features[:, where] = torch.where(there[:, slot, None], fresh, features[:, where])
        return features

    return change


def forgetful(player: Player, since: int = 0) -> Player:
    """The same player if, from that street on, it had never seen the others before."""
    forgets = remembering(UNKNOWN, since)
    return lambda features: player(forgets(features))
