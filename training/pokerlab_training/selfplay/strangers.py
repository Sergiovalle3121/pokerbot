"""People that nobody has used to decide anything, to measure what is won from them.

Those of ``people.py`` are ten, each one with a habit, and whoever plays against them knows them
too well. These are as many as one likes. The ``flexible`` ones have ten numbers each, drawn once:
how many hands they enter, how often they give up, how much the price matters to them... They
answer in proportion, and now and then they do something for no reason.

Two more are the same people, but they do not like small bets: the ``pesimista`` gives up half
as often to them and raises twice as often, and the ``castigador`` raises every smallest bet of
the one that is measured, with anything.

The ``tipico`` ones are for the last exam, and they were written when everything else had been
decided. They have six numbers each and play by the book: before the flop they look at what they
hold and at the price, they bet half a pot with something and hardly ever raise.

None of those notices who they play with. The ``atento`` ones are like the flexible ones, but
they remember who bets all the time and believe him less, some of them a little and some a lot.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import NamedTuple

import numpy as np
import torch
from torch import Tensor

from .network import ACTION_COUNT, FOLD, ILLEGAL_LOGIT
from .people import (
    ALL_IN,
    CALL,
    FLOP,
    HALF,
    MOST_OF_IT,
    OPPONENTS,
    POT,
    RIVER,
    SMALL,
    UNKNOWN,
    Look,
)
from .river_rule import Player

HANDS = (
    *((321, 0.0), (330, 0.036), (350, 0.090), (370, 0.202), (385, 0.288), (400, 0.379)),
    *((410, 0.434), (420, 0.477), (430, 0.531), (440, 0.566), (450, 0.584), (465, 0.633)),
    *((480, 0.677), (496, 0.721), (515, 0.748), (543, 0.821), (575, 0.890), (610, 0.922)),
    *((650, 0.953), (700, 0.982), (760, 0.986), (850, 0.995), (866, 1.0)),
)
"""For ``Look.worth``, the share of the starting hands that are worse, in straight lines."""
DIALS = 10
"""Those of each flexible one."""
SPREADS = (0.5, 0.8, 1.0, 1.0, 0.8, 0.5)
"""How much each number of the typical ones changes from one to another."""


class Turn(NamedTuple):
    """What they look at in each decision."""

    street: Tensor
    raises: Tensor
    free: Tensor
    stack: Tensor
    dear: Tensor
    """To call costs a third of its chips or more."""
    worse: Tensor
    """The share of the starting hands that are worse than its own, for before the flop."""
    beats: Tensor
    several: Tensor
    """There are two opponents left, or more."""
    leads: Tensor
    draw: Tensor
    own: Tensor
    bet: Tensor
    raised: Tensor
    """It has already bet or raised on this street."""
    his_bets: Tensor
    """How often whoever made the last bet does it after the flop, by what it remembers of him: the
    logarithm of the odds, over those of somebody that it has not seen. Zero if nobody has bet."""
    his_raises: Tensor
    """The same of how many hands he raises before the flop."""

    @staticmethod
    def of(look: Look) -> Turn:
        worse = np.interp(np.arange(1021), *zip(*HANDS))
        theirs = [look.flag("rival_last_aggressor", 0, slot) for slot in range(OPPONENTS)]

        def of_the_bettor(place: int) -> Tensor:
            seen = torch.full_like(look.raises, UNKNOWN[place])
            for slot, his in enumerate(theirs):
                seen = torch.where(his, look.seen("rival_read", place, slot), seen)
            return _odds((seen.double() / 255).clamp(0.02, 0.98)) - _odds(UNKNOWN[place] / 255)

        return Turn(
            street=look.street,
            raises=look.raises,
            free=look.free,
            stack=look.stack,
            dear=look.seen("call_share_of_stack") >= 0.35 * 255,
            worse=torch.from_numpy(worse)[look.worth],
            beats=look.beats,
            several=look.count("live_opponents", OPPONENTS) >= 1,
            leads=look.leads,
            draw=look.draw,
            own=look.own,
            bet=look.bet,
            raised=look.raised,
            his_bets=of_the_bettor(4),
            his_raises=of_the_bettor(1),
        )

    @property
    def answers_a_bet(self) -> Tensor:
        """Somebody has bet on the flop or on the turn, and nobody has raised."""
        early = (self.street >= FLOP) & (self.street < RIVER)
        return early & (self.raises == 1) & ~self.free

    @property
    def answers_a_small_bet(self) -> Tensor:
        return self.answers_a_bet & (self.bet <= SMALL)


def _often(number: Tensor) -> Tensor:
    return torch.sigmoid(number.clamp(-60, 60))


def _odds(share: float | Tensor) -> Tensor:
    return torch.logit(torch.as_tensor(share, dtype=torch.float64))


def flexible(turn: Turn, dials: Tensor) -> Tensor:
    """How often each one folds, checks or calls, bets its first size, bets a pot and goes all
    in, from its ten ``dials``: a row of them for each decision."""
    enters, opens, gives_up, bluffs, bets, raises, large, tells, price, late = dials.unbind(-1)
    zero, one = torch.zeros_like(enters), torch.ones_like(enters)

    def by_street(*values: float) -> Tensor:
        return torch.tensor((0.0, *values), dtype=torch.float64)[turn.street]

    def best(share: Tensor, width: float) -> Tensor:
        """It plays about that share of its hands, the best ones."""
        return _often((turn.worse - 1 + share) / width)

    # Before the flop.
    calls = _often(_odds(0.55) + 0.6 * enters)
    leads = calls * _often(_odds(0.46) + 0.9 * opens)
    first = turn.raises == 1
    unraised, raised = turn.raises == 0, turn.raises > 0
    short, dear = unraised & (turn.stack <= 10), raised & turn.dear
    pushes = short | dear
    push = torch.where(
        short,
        best((0.75 * calls).clamp(max=0.6), 0.05) * torch.where(turn.free, 0.6, 1.0),
        best(0.12 + 0.22 * calls, 0.04),
    )
    opening = best(leads, 0.05)
    again = best(torch.where(first, 0.28, 0.12) * leads + 0.01, 0.03)
    size, pot = torch.where(unraised, opening, zero), torch.where(raised, again, zero)
    plays = torch.where(
        unraised,
        torch.where(turn.free, one, opening.maximum(best(calls, 0.05))),
        again.maximum(best(torch.where(first, 0.80, 0.30) * calls, 0.05)),
    )
    size, pot = torch.where(pushes, zero, size), torch.where(pushes, zero, pot)
    all_in = torch.where(pushes, push, zero)
    # Whoever goes all in or not checks with the rest if that is free.
    plays = torch.where(pushes, torch.where(turn.free & unraised, one, push), plays)
    before = torch.stack((1 - plays, plays - size - pot - all_in, size, pot, all_in), dim=-1)

    # When nobody has bet.
    draw = turn.draw & (turn.street < RIVER) & ~turn.own
    river = turn.street == RIVER
    good = _often((turn.beats - 0.64) / 0.04)
    value = _often(_odds(0.72) + 0.8 * bets - 0.2 * turn.several)
    bluff = _often(
        _odds(0.13) + bluffs + late * river + 1.2 * turn.leads + 0.6 * draw - 0.7 * turn.several
    )
    bluff = bluff * torch.where(river & (turn.beats >= 0.45), 0.35, 1.0)
    bet = good * value + (1 - good) * bluff
    much = _often(_odds(0.25) + large + 0.9 * (turn.beats >= 0.85))
    free = torch.stack((zero, 1 - bet, bet * (1 - much), bet * much, zero), dim=-1)

    # And to a bet.
    more = turn.raises > 1
    base = torch.where(
        turn.own,
        _odds(by_street(0.12, 0.25, 0.38)) + 0.45 * tells,
        torch.where(draw, _odds(0.15), _odds(by_street(0.60, 0.68, 0.76)) - 0.45 * tells),
    )
    size = (turn.bet.double().clamp(min=0.15) / 0.5).log()
    folds = _often(base + (1 + 0.7 * price).clamp(min=0) * size + 0.9 * gives_up + 0.6 * more)
    top = _often((turn.beats - 0.86) / 0.02)
    bluff = torch.where(turn.own, zero, _often(_odds(0.03) + bluffs - 1.0 * more))
    bet = top * _often(raises - 1.2 * more) + (1 - top) * bluff
    folds = (1 - bet) * (1 - top) * folds
    faced = torch.stack((folds, 1 - bet - folds, zero, bet, zero), dim=-1)

    start, nothing = (turn.street == 0)[:, None], turn.free[:, None]
    chances = torch.where(start, before, torch.where(nothing, free, faced))
    for_no_reason = torch.tensor(
        (
            ((0.010, 0.008, 0, 0, 0.002), (0, 0.014, 0.006, 0, 0)),
            ((0.008, 0.008, 0, 0.004, 0), (0, 0.012, 0.004, 0.004, 0)),
        ),
        dtype=torch.float64,
    )[(turn.street > 0).long(), turn.free.long()]
    return 0.98 * chances + for_no_reason


def does_not_like_small_bets(turn: Turn, dials: Tensor) -> Tensor:
    """The same, but it folds half as often to a small bet and raises twice as often."""
    chances = flexible(turn, dials)
    folds = chances[:, 0] / 2
    raises = (2 * chances[:, 2:].sum(dim=-1)).minimum(1 - folds)
    zero = torch.zeros_like(folds)
    other = torch.stack((folds, 1 - folds - raises, zero, raises, zero), dim=-1)
    return torch.where(turn.answers_a_small_bet[:, None], other, chances)


def alert(turn: Turn, dials: Tensor) -> Tensor:
    """The same as ``flexible``, but it notices who bets all the time: it folds less to him and
    raises him more. And the other way round to who hardly ever bets. The last of its ``dials``
    says how much it changes for each unit of ``Turn.his_bets``: from nothing to 1, a third on
    average, all in logarithms of odds. Real people change 0.07: see ``docs/continuar.md``."""
    enters, opens, gives_up, bluffs, bets, raises, *others, notices = dials.unbind(-1)
    much = torch.special.ndtr(notices) ** 2 * (turn.raises > 0)
    before = torch.where(turn.street == 0, much * turn.his_raises, 0.0)
    after = torch.where(turn.street > 0, much * turn.his_bets, 0.0)
    # What ``flexible`` multiplies each of these by is taken out.
    changed = (enters + before / 0.6, opens + before / 0.9, gives_up - after / 0.9)
    changed += (bluffs + after, bets, raises + after, *others)
    return flexible(turn, torch.stack(changed, dim=-1))


def typical(turn: Turn, dials: Tensor) -> Tensor:
    """The same for the typical ones, from their six ``dials``."""
    enters, opens, gives_up, bluffs, bets, price = (
        dials * torch.tensor(SPREADS, dtype=torch.float64)
    ).unbind(-1)
    price, zero = price.exp(), torch.zeros_like(price)

    def by_street(*values: float) -> Tensor:
        return torch.tensor((0.0, *values), dtype=torch.float64)[turn.street]

    def best(share: float, more: Tensor) -> Tensor:
        """Whether it has one of its best hands: that share of them, or some more."""
        return turn.worse >= 1 - _often(_odds(share) + more)

    # Before the flop each hand is always played in the same way.
    first = turn.raises == 1
    unraised, raised = turn.raises == 0, turn.raises > 0
    short, dear = unraised & (turn.stack <= 10), raised & turn.dear
    pushes = short | dear
    bet = turn.bet.double()
    asked = (bet / (1 + 2 * bet)).clamp(0.08, 0.5)
    pays = best(0.184, enters + price * (0.30 / asked).log())
    pays |= first & best(0.469, enters + price * (0.33 / asked).log())
    all_in = (short & best(0.281, enters)) | (dear & best(0.184, enters))
    size = unraised & ~pushes & best(0.324, enters + opens)
    pot = first & ~pushes & best(0.083, enters + opens)
    calls = torch.where(unraised, turn.free | (~pushes & best(0.566, enters)), ~pushes & pays)
    calls &= ~(all_in | size | pot)
    folds = ~(all_in | size | pot | calls)
    before = torch.stack((folds, calls, size, pot, all_in), dim=-1).double()

    # When nobody has bet.
    good = turn.beats >= torch.where(turn.leads, 0.60, 0.65)
    bluff = _often(torch.where(turn.leads, _odds(0.35), _odds(0.12)) + bluffs)
    size = torch.where(good, _often(_odds(0.80) + bets), bluff)
    free = torch.stack((zero, 1 - size, size, zero, zero), dim=-1)

    # And to a bet.
    top, draw = turn.beats >= 0.85, turn.draw & (turn.street < RIVER)
    nothing = torch.where(draw, 0.15, by_street(0.58, 0.68, 0.80))
    usual = _odds(torch.where(turn.own, by_street(0.10, 0.22, 0.36), nothing))
    folds = _often(usual + price * (bet.clamp(min=0.2) / 0.5).log() + gives_up)
    folds = torch.where(top, zero, folds)
    again = torch.where(top & first & ~turn.raised, 0.5, zero)
    faced = torch.stack((folds, 1 - folds - again, zero, again, zero), dim=-1)

    start, unasked = (turn.street == 0)[:, None], turn.free[:, None]
    return torch.where(start, before, torch.where(unasked, free, faced))


class Kind(NamedTuple):
    does: Callable[[Turn, Tensor], Tensor]
    dials: int = DIALS


KINDS = {
    "flexible": Kind(flexible),
    "pesimista": Kind(does_not_like_small_bets),
    "castigador": Kind(flexible),
    "tipico": Kind(typical, len(SPREADS)),
    "atento": Kind(alert, DIALS + 1),
}


def as_actions(look: Look, chances: Tensor) -> Tensor:
    """What a network would answer to do each thing so often."""
    first = torch.where(look.street == 0, look.size(MOST_OF_IT), look.size(HALF))
    folds = torch.where(look.legal[:, FOLD], FOLD, CALL)
    places = (folds, torch.full_like(folds, CALL), first, look.size(POT), look.size(ALL_IN))
    actions = torch.zeros(len(chances), ACTION_COUNT, dtype=torch.float64)
    actions.scatter_add_(1, torch.stack(places, dim=-1), chances)
    return actions.log().masked_fill(actions <= 0, ILLEGAL_LOGIT).float()


class Strangers:
    """So many of a kind. The same number is always the same one, whoever else there is."""

    def __init__(self, kind: str, count: int, seed: int) -> None:
        self.kind = kind
        self._does, dials = KINDS[kind]
        self._dials = torch.from_numpy(
            np.random.default_rng(seed).standard_normal((count, dials), dtype=np.float64)
        )

    @torch.autocast("cpu", enabled=False)
    def answer(self, features: Tensor, who: Tensor, bet_little: Tensor | None = None) -> Tensor:
        """What each of them, by its number, does in one decision. ``bet_little`` says where the
        one that is measured has made the smallest bet on this street."""
        look = Look(features)
        turn = Turn.of(look)
        logits = as_actions(look, self._does(turn, self._dials[who]))
        if self.kind != "castigador" or bet_little is None:
            return logits
        return raises_a_pot(look, bet_little & turn.answers_a_bet, logits)

    def one(self, number: int) -> Player:
        """One of them, to sit at a table instead of a network."""
        return lambda features: self.answer(features, torch.full((len(features),), number))


def raises_a_pot(look: Look, where: Tensor, logits: Tensor) -> Tensor:
    """What somebody answers who raises one pot there, whatever it has."""
    only = torch.full_like(logits, ILLEGAL_LOGIT)
    only.scatter_(1, look.size(POT)[:, None], 0.0)
    return torch.where(where[:, None], only, logits)


def raises_small_bets(player: Player) -> Player:
    """The same player, but it raises one pot, with anything, whenever somebody makes a small
    bet first on the flop or on the turn."""

    def play(features: Tensor) -> Tensor:
        look = Look(features)
        there = Turn.of(look).answers_a_small_bet
        return raises_a_pot(look, there, player(features).float())

    return play
