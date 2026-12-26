"""Six more people, kept for an exam: whoever tunes the bot should not look at them before.

Each one is a kind of player that is easy to meet among friends or in cheap tournaments, and
none of them is in ``people.py``. Their numbers were moved until each one entered, bet and
folded about as often as the public averages of its kind, where there are any.

They answer with the same ``Rules`` about the same ``Look``, and ``people.person`` finds them by
their names, so they can sit wherever those of ``people.py`` do. All of them mind how many can
still answer, the price, how many are left in the hand and their own chips. With few chips they
only go all in or fold.
"""

from __future__ import annotations

from collections.abc import Mapping

import torch
from torch import Tensor

from .network import FOLD
from .people import (
    ALL_IN,
    CALL,
    FLOP,
    HALF,
    HALF_MORE,
    MOST_OF_IT,
    POT,
    RIVER,
    SMALLEST,
    Look,
    Person,
    Rules,
)

THIRD, TURN = 3, 2
NEVER = 2000
"""No starting hand is worth so much."""
OPENS = (605, 456, 445, 503, 534, 549)
"""What the regular wants of a hand to enter, by how many can still answer."""
HOT = 34
"""Of 255 parts of all the chips. Everybody comes with 43, so a fifth of them is gone."""


def _waiting(look: Look) -> Tensor:
    """How many can still answer. The fewer they are, the worse the hands that are enough."""
    return look.count("still_to_act", 6)


def _rivals(look: Look) -> Tensor:
    """How many are left in the hand."""
    return look.count("live_opponents", 5) + 1


def _fresh(look: Look) -> Tensor:
    """It faces the first bet of this street and has not raised it."""
    return ~look.free & (look.raises == 1) & ~look.raised


def _by_street(look: Look, flop: float, turn: float, river: float) -> Tensor:
    return torch.tensor((0.0, flop, turn, river))[look.street]


def _by_players(look: Look, two: float, three: float, four: float) -> Tensor:
    """A number for when so many are left in the tournament, and nothing for five or six."""
    return torch.tensor((two, three, four, 0.0, 0.0))[look.count("dealt_in", 5)]


def _all_or_nothing(
    rules: Rules, hand: Tensor, short: float, opens: float | Tensor, calls: float | Tensor
) -> None:
    """With less than ``short`` big blinds it goes all in or folds, and with fewer it takes
    worse hands. A raise that asks for a third of the chips gets the same answer, by the price
    that it has once the prizes count."""
    look = rules.look
    start, first, few = look.street == 0, look.raises == 0, look.stack < short
    rules.when(start & few & first & (hand >= opens - 8 * (short - look.stack)), ALL_IN)
    rules.when(start & few & first, FOLD)
    dear = few | (look.seen("call_share_of_stack") >= 85)
    rules.when(start & ~first & dear & (hand >= 4 * look.seen("call_price") + calls), ALL_IN)
    rules.when(start & ~first & dear, FOLD)


def _starts(
    rules: Rules,
    hand: Tensor,
    size: int,
    *,
    opens: float | Tensor,
    limps: float | Tensor,
    again: float | Tensor,
    calls: float | Tensor,
    jams: float | Tensor,
) -> None:
    """Before the flop, what a hand has to be worth to enter with a raise or with a call, to
    raise again, to call a raise, more the dearer it is, and to go all in against two."""
    look = rules.look
    start, price = look.street == 0, 3 * look.seen("pot_odds")
    first, once, twice = look.raises == 0, look.raises == 1, look.raises >= 2
    rules.when(start & first & (hand >= opens), size)
    rules.when(start & first & (hand >= limps), CALL)
    rules.when(start & once & (hand >= again), POT)
    rules.when(start & once & (hand >= calls + price), CALL)
    rules.when(start & twice & (hand >= jams), ALL_IN)
    rules.when(start & twice & (hand >= calls + 100 + price), CALL)
    rules.when(start, FOLD)


def _answers(
    rules: Rules, strong: float, size: int, needs: tuple[float, float, float], draws: float
) -> None:
    """Raises a bet once if it is strong and calls with what beats enough, more the bigger the
    bet is and the more rivals there are, or with a draw if the bet is not too big."""
    look = rules.look
    enough = _by_street(look, *needs) + 0.12 * look.bet.clamp(max=2.0)
    rules.when(_fresh(look) & (look.beats >= strong), size)
    rules.when(~look.free & (look.beats >= enough + 0.03 * (_rivals(look) - 1)), CALL)
    rules.when(~look.free & look.draw & (look.bet < draws), CALL)


def rock(rules: Rules) -> None:
    """Enters with one hand in eight, goes on only with good ones and never bluffs."""
    look = rules.look
    start, hand = look.street == 0, look.worth + _by_players(look, 50, 20, 5)
    _all_or_nothing(rules, hand, 10.5, 480.5 + 25 * _waiting(look), 130)
    rules.when(start & look.free & (hand < 650), CALL)
    # A small pair waits for a third card of its rank, if that is cheap.
    small = look.flag("hole_pair") & (hand < 600) & (look.seen("call_share_of_stack") <= 20)
    rules.when(start & (look.raises <= 1) & small, CALL)
    opens = 520 + 18 * _waiting(look)
    _starts(rules, hand, MOST_OF_IT, opens=opens, limps=NEVER, again=684, calls=370, jams=748)
    good = (look.own > 0) & (look.beats >= 0.62 + 0.04 * _rivals(look))
    rules.when(look.free & good, MOST_OF_IT)
    flop = look.leads & look.alone & (look.street == FLOP)
    rules.when(look.free & flop & (look.beats >= 0.58), HALF)
    rules.when(look.free, CALL)
    _answers(rules, 0.93, POT, (0.49, 0.55, 0.63), 0.55)


def regular(rules: Rules) -> None:
    """Enters with few hands, nearly always with a raise, more of them the later it speaks,
    and compares its hand with the price before it calls."""
    look = rules.look
    start, first, once = look.street == 0, look.raises == 0, look.raises == 1
    hand = look.worth + _by_players(look, 95, 35, 10)
    _all_or_nothing(rules, hand, 12.5, 400.5 + 35 * _waiting(look), 90)
    limped = look.count("callers_since_raise", 4) > 0
    rules.when(start & first & limped & (hand >= 560), POT)
    rules.when(start & first & limped, FOLD)
    rules.when(start & once & look.flag("hole_suited") & (hand >= 520), POT, 0.25)
    opens = torch.tensor(OPENS)[_waiting(look)]
    _starts(rules, hand, HALF, opens=opens, limps=NEVER, again=650, calls=310, jams=667)
    _fires(rules)
    _answers(rules, 0.90, POT, (0.55, 0.58, 0.63), 1.05)


def _fires(rules: Rules) -> None:
    """If it raised before, it bets two flops out of three, and goes on with good hands, draws
    and some that are worth nothing: about a third of its bets on the river are bluffs."""
    look = rules.look
    value = _by_street(look, 0.61, 0.70, 0.83)
    good, nothing, last = look.beats >= value, look.beats < 0.41, _waiting(look) == 0
    flop, turn, river = look.street == FLOP, look.street == TURN, look.street == RIVER
    mine, theirs = look.free & look.leads, look.free & ~look.leads
    rules.when(look.free & good & (look.beats >= 0.70) & (look.behind < 0.95), ALL_IN, 0.80)
    rules.when(mine & flop & (good | look.draw), HALF, 0.88)
    rules.when(mine & flop, HALF, torch.where(look.alone, 0.45, 0.12))
    rules.when(mine & turn & (good | look.draw), MOST_OF_IT, 0.70)
    rules.when(mine & turn & (look.beats < 0.50), MOST_OF_IT, 0.35)
    rules.when(mine & river & good, MOST_OF_IT, 0.85)
    rules.when(mine & river & nothing, MOST_OF_IT, 0.75)
    rules.when(theirs & last & good, HALF, 0.70)
    rules.when(theirs & last & nothing, HALF, 0.50)
    rules.when(theirs & ~last & ~flop & (look.beats >= value + 0.04), HALF, 0.60)
    rules.when(look.free, CALL)


def shows_it(rules: Rules) -> None:
    """Bets little with bad hands and a lot with good ones: the size of its bets tells them."""
    look = rules.look
    start, first, once = look.street == 0, look.raises == 0, look.raises == 1
    hand = look.worth + _by_players(look, 60, 20, 5)
    _all_or_nothing(rules, hand, 10.5, 430.5 + 25 * _waiting(look), 80)
    rules.when(start & first & (hand >= 640), HALF_MORE)
    rules.when(start & once & (hand >= 684), HALF_MORE)
    limps = 420 + 14 * _waiting(look)
    _starts(rules, hand, SMALLEST, opens=528, limps=limps, again=NEVER, calls=280, jams=696)
    more = 0.03 * (_rivals(look) - 1)
    rules.when(look.free & (look.beats >= 0.88), HALF_MORE)
    rules.when(look.free & (look.beats >= 0.76 + more), POT, 0.85)
    some = torch.where(look.leads, _by_street(look, 0.50, 0.30, 0.20), 0.12)
    rules.when(look.free & (look.beats >= 0.52 + more), THIRD, some)
    rules.when(look.free & look.leads, SMALLEST, _by_street(look, 0.35, 0.20, 0.35))
    rules.when(look.free, SMALLEST, 0.12)
    rules.when(look.free, CALL)
    asks = (look.beats >= 0.72) & (look.beats < 0.88)
    rules.when(_fresh(look) & asks, SMALLEST, 0.30)
    _answers(rules, 0.88, HALF_MORE, (0.43, 0.49, 0.55), 1.1)


def _missed(look: Look) -> Tensor:
    """On the river, without a pair, it has four cards of a suit or four ranks in a row that
    could grow at both ends, and the board does not have them by itself."""
    mine = look.count("hole_in_main_suit", 3)
    suit = (mine > 0) & (look.count("board_main_suit", 6) + mine == 4)
    # Without the ace, which is always at one end.
    names = ("board_ranks", "hole_high", "hole_low")
    board, high, low = (look._several(name, 12) > 0 for name in names)
    four, there = (
        ranks.unfold(1, 4, 1).all(dim=-1).any(dim=-1) for ranks in (board | high | low, board)
    )
    return (look.street == RIVER) & (look.own == 0) & (suit | (four & ~there))


def chases(rules: Rules) -> None:
    """Enters with anything suited or connected, never folds a draw and, when it does not
    come, bets a lot."""
    look = rules.look
    start, first, once = look.street == 0, look.raises == 0, look.raises == 1
    hand = look.worth + _by_players(look, 50, 20, 5)
    dreams = look.flag("hole_suited") | look.flag("hole_gap", 0) | look.flag("hole_gap", 1)
    _all_or_nothing(rules, hand, 8.5, 430.5 + 20 * _waiting(look), 50)
    likes = dreams & (hand >= 374 + 6 * _waiting(look)) & (hand < 610)
    rules.when(start & first & likes, CALL)
    likes = dreams & (hand >= 390) & (hand < 696) & (look.seen("call_share_of_stack") <= 26)
    rules.when(start & once & likes, CALL)
    limps = 450 + 10 * _waiting(look)
    _starts(rules, hand, MOST_OF_IT, opens=610, limps=limps, again=696, calls=260, jams=696)
    lost = _missed(look) & (_rivals(look) <= 2)
    rules.when(look.free & lost, POT, 0.90)
    rules.when(look.free & (look.beats >= 0.84), POT, 0.85)
    rules.when(look.free & (look.beats >= 0.65), HALF, _by_street(look, 0.45, 0.45, 0.15))
    hopes = look.draw | (look.leads & (look.street == FLOP))
    rules.when(look.free & hopes, HALF, 0.25)
    rules.when(look.free, CALL)
    _never_lets_go(rules, lost)


def _never_lets_go(rules: Rules, lost: Tensor) -> None:
    """How it answers a bet: any draw calls, and a pair or two high cards while it is cheap."""
    look = rules.look
    rules.when(_fresh(look) & (look.beats >= 0.88), POT)
    rules.when(_fresh(look) & (lost | look.draw), POT, 0.10)
    rules.when(look.draw | (look.beats >= 0.88), CALL)
    rules.when(look.flag("straight_draw", 1) & (look.bet < 0.6), CALL)
    folds = _by_street(look, 0.05, 0.20, 0.30) + 0.15 * look.bet.clamp(max=2.0)
    rules.when(look.own > 0, CALL, 1 - folds)
    cheap = (look.bet < 0.6) & (look.street < RIVER)
    rules.when(cheap & (look.beats >= 0.42), CALL, 0.60)


def gets_scared(rules: Rules) -> None:
    """Folds more the more it is asked to pay and the nearer the prizes are."""
    look = rules.look
    near, share = _by_players(look, 0.0, 1.0, 0.5), look.seen("call_share_of_stack")
    hand = look.worth + _by_players(look, 40, -50, -25)
    _all_or_nothing(rules, hand, 7.5, 450.5 + 20 * _waiting(look), 130)
    limps = 440 + 12 * _waiting(look)
    _starts(rules, hand, HALF, opens=620, limps=limps, again=798, calls=310 + share, jams=748)
    rules.when(look.free & (look.beats >= 0.80 + 0.03 * _rivals(look)), HALF, 0.80)
    brave = torch.where(look.alone, 0.5, 0.2) * (1 - 0.6 * near)
    rules.when(look.free & look.leads & (look.street == FLOP), THIRD, brave)
    nothing = (look.street == RIVER) & (look.beats < 0.41)
    rules.when(look.free & look.leads & nothing, THIRD, 0.30)
    rules.when(look.free & (look.beats >= 0.65), THIRD, 0.35)
    rules.when(look.free, CALL)
    fear = 0.14 * look.street + 0.40 * look.bet.clamp(max=1.5) + 0.25 * near
    fear = fear + 0.5 * share / 255 + 0.05 * (_rivals(look) - 1)
    rules.when(_fresh(look) & (look.beats >= 0.96), HALF)
    rules.when(look.beats >= 0.92, CALL)
    rules.when((look.own > 0) | look.draw, CALL, 1 - fear.clamp(max=0.97))
    rules.when((look.beats >= 0.50) & (look.bet < 0.4), CALL, 0.4 * (1 - near))


def heats_up(rules: Rules) -> None:
    """Plays well enough until a fifth of its chips is gone. Then it plays almost everything,
    and does not calm down until it has them back. Nothing that a network sees tells who has
    just lost a big pot, and this is the nearest."""
    look = rules.look
    hot, waiting = look.seen("chip_share") <= HOT, _waiting(look)
    hand = look.worth + _by_players(look, 70, 25, 10)
    opens = torch.where(hot, 370.5, 430.5) + 25 * waiting
    _all_or_nothing(rules, hand, 10.5, opens, torch.where(hot, 10, 90))
    _starts(
        rules,
        hand,
        MOST_OF_IT,
        opens=torch.where(hot, 430, 470 + 14 * waiting),
        limps=torch.where(hot, 370, 440 + 14 * waiting),
        again=torch.where(hot, 590, 684),
        calls=torch.where(hot, 150, 280),
        jams=torch.where(hot, 560, 696),
    )
    _explodes(rules, hot)
    good = look.beats >= _by_street(look, 0.64, 0.70, 0.77)
    rules.when(look.free & good, MOST_OF_IT, 0.80)
    mine = look.free & look.leads
    rules.when(mine & (look.street == FLOP), HALF, torch.where(look.alone, 0.55, 0.25))
    goes_on = (look.street == TURN) | (look.beats < 0.41)
    rules.when(mine & goes_on, HALF, _by_street(look, 0.0, 0.30, 0.50))
    rules.when(look.free, CALL)
    _answers(rules, 0.88, POT, (0.46, 0.55, 0.58), 1.1)


def _explodes(rules: Rules, hot: Tensor) -> None:
    """After the flop it bets the pot with anything, less against several, and hardly folds."""
    look = rules.look
    free, faced = hot & look.free, hot & ~look.free
    rules.when(free & (look.beats >= 0.55), POT, 0.90)
    rules.when(free, POT, 0.5 / _rivals(look))
    rules.when(free, CALL)
    rules.when(faced & _fresh(look) & (look.beats >= 0.79), POT)
    rules.when(faced & _fresh(look), POT, 0.08)
    rules.when(faced & ((look.own > 0) | look.draw), CALL)
    rules.when(faced & (look.beats >= 0.31 + 0.1 * look.bet.clamp(max=2.0)), CALL, 0.70)
    rules.when(faced, FOLD)


EXAM: Mapping[str, Person] = {
    "roca": rock,
    "regular": regular,
    "se delata": shows_it,
    "persigue proyectos": chases,
    "asustadizo": gets_scared,
    "se calienta": heats_up,
}
