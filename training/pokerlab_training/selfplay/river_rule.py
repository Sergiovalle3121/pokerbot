"""A rule for the river that self-play does not find on its own, in its two versions.

Among copies of itself the bot neither wins nor loses by calling very large bets on the
river, so it never learns to, and a rival trained against it alone lives on those folds.
The rule: against a single opponent who bets on the river, a hand that beats enough of all
hands is not folded. How many it has to beat grows with the bet, so the bot does not call
too much either.

* ``river_rule.v1`` is about bets and raises of about the pot or more.
* ``river_rule.v2`` is also about all smaller bets, but not about smaller raises. Who is
  raised has bet before, and with those hands the same limits would hardly ever fold.

The app plays with the rule that the manifest of its model names. So far it knows the first
one: its code is ``crates/poker-policy/src/river_rule.rs``, and its table is what ``limits``
answers here, kept in ``golden/`` of that crate.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

import numpy as np
import torch
from torch import Tensor

from .network import FOLD, Policy

Player = Callable[[Tensor], Tensor]
RULES = ("river_rule.v1", "river_rule.v2")
"""How a manifest names each one. A published model keeps playing with its own, so another
table is another rule with another name."""
TURN, RIVER = 2, 3
SHORT = 20.0
"""Big blinds with which a hand still begins short."""
BIG_BET = 1.25
ENOUGH = (
    *((1.0, 0.73), (1.25, 0.78), (1.5, 0.81), (2.0, 0.82)),
    *((3.0, 0.88), (4.0, 0.9), (10.0, 0.9), (20.0, 0.94)),
)
"""Bet in pots, and the share of all hands to beat for as many to call as it takes to leave
bluffs of that size with no profit of their own. From the river hands of the bot's average."""
SMALLER_BETS = (
    *((0.05, 0.21), (0.1, 0.25), (0.15, 0.31), (0.2, 0.34), (0.25, 0.42)),
    *((0.33, 0.48), (0.5, 0.62), (0.75, 0.66), (0.9, 0.7)),
)
"""The same for the bets that only the second version is about. Even smaller ones count as
the smallest here."""


def limits(rule: str | float) -> np.ndarray:
    """For each of the 256 values of ``pot_odds[0]``, the lowest of ``strength[0]`` that is
    not folded to such a bet, or 256 if the rule is not about it.

    ``rule`` is one of ``RULES`` or, to try others, what a hand has to beat to call any bet
    of ``BIG_BET`` pots or more.
    """
    odds = np.arange(256)
    if isinstance(rule, float):
        big = odds >= round(255 * BIG_BET / (1 + 2 * BIG_BET))
        return np.where(big, round(255 * rule), 256).astype(np.int64)
    if rule not in RULES:
        raise ValueError(f"{rule} is not a river rule; there are {' and '.join(RULES)}")
    size = odds / np.maximum(255 - 2 * odds, 0.01)
    found = np.where(size >= 0.95, np.interp(size, *zip(*ENOUGH)), 256 / 255)
    if rule == RULES[1]:
        # From about a pot up it is the first one.
        found = np.where(size >= 0.95, found, np.interp(size, *zip(*SMALLER_BETS, ENOUGH[0])))
    return np.round(255 * found).astype(np.int64)


def river_duels(names: Sequence[str], street: int = RIVER) -> Callable[[Tensor], Tensor]:
    """Tells which encoded decisions are on the river, or on another street, against a single
    opponent."""
    at = list(names).index
    street, opponents = at("street[0]") + street, at("live_opponents[0]")
    return lambda features: (features[:, street] > 0) & (features[:, opponents] > 0)


def short_hands(names: Sequence[str]) -> Callable[[Tensor], Tensor]:
    """Tells which encoded decisions are of a hand that the player began short of chips."""
    # What it has left and what it has put in.
    chips = [list(names).index(f"{name}_log[0]") for name in ("stack", "total_contribution")]
    step = float(np.log(451.0)) / 255
    return lambda features: (features[:, chips] * step).expm1().sum(dim=1) <= SHORT + 1e-3


def forbidden_folds(
    names: Sequence[str], rule: str | float
) -> Callable[[Tensor], tuple[Tensor, Tensor]]:
    """Tells, for encoded decisions, which answer a bet the rule is about, and in which of
    those the hand is good enough for the rule to forbid folding it. See ``limits``."""
    at = list(names).index
    # One table for the answers to a bet and another for those to a raise.
    raised = RULES[0] if rule == RULES[1] else rule
    limit = torch.from_numpy(np.stack((limits(rule), limits(raised))))
    duels = river_duels(names)
    to_call, pot_odds, strength = at("to_call_log[0]"), at("pot_odds[0]"), at("strength[0]")
    raises = slice(at("raises_this_street[0]") + 2, at("raises_this_street[0]") + 4)

    def masks(features: Tensor) -> tuple[Tensor, Tensor]:
        again = (features[:, raises] > 0).any(dim=-1).long()
        needed = limit[again, features[:, pot_odds].long()]
        asked = duels(features) & (features[:, to_call] > 0) & (needed < 256)
        return asked, asked & (features[:, strength].long() >= needed)

    return masks


def with_rule(policy: Policy, names: Sequence[str], rule: str | float) -> Player:
    """The policy, but it does not fold decent hands to a bet on the river."""
    masks = forbidden_folds(names, rule)
    return lambda features: policy(features, masks(features)[1])


def switched(one: Player, other: Player, when: Callable[[Tensor], Tensor]) -> Player:
    """A player who decides as ``other`` where ``when`` says so, and as ``one`` everywhere
    else. Each of them only sees its own decisions."""

    def play(features: Tensor) -> Tensor:
        there = when(features)
        if not there.any():
            return one(features)
        answers = other(features[there])
        if len(answers) == len(features):
            return answers
        logits = answers.new_empty((len(features), answers.shape[-1]))
        logits[there], logits[~there] = answers, one(features[~there])
        return logits

    return play


def by_street(before: Player, river: Player, names: Sequence[str]) -> Player:
    """A player who decides as ``river`` on the river against a single opponent, and as
    ``before`` everywhere else."""
    return switched(before, river, river_duels(names))


def seated(
    policy: Policy,
    names: Sequence[str],
    rule: str | None,
    river: Policy | None = None,
    turn: Policy | None = None,
) -> Player:
    """The player that the code of a bot makes of its network: with a rule, if it has one,
    and with other networks for the river and for the turn against a single opponent, if it has
    them. The rule only acts on the river, so it goes with that one."""
    last = river or policy
    ruled = with_rule(last, names, rule) if rule else last
    played = by_street(policy, ruled, names) if river else ruled
    return switched(played, turn, river_duels(names, TURN)) if turn else played
