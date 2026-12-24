"""One rule for the river that self-play does not find on its own.

Among copies of itself the bot neither wins nor loses by calling very large bets on the
river, so it never learns to, and a rival trained against it alone lives on those folds.
The rule: against a single opponent who bets about the pot or more on the river, a hand
that beats enough of all hands is not folded. How many it has to beat grows with the bet,
so the bot does not call too much either.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

import numpy as np
import torch
from torch import Tensor

from .network import ILLEGAL_LOGIT, Policy

RIVER = 3
FOLD = 0
BIG_BET = 1.25
ENOUGH = (
    *((1.0, 0.73), (1.25, 0.78), (1.5, 0.81), (2.0, 0.82)),
    *((3.0, 0.88), (4.0, 0.9), (10.0, 0.9), (20.0, 0.94)),
)
"""Bet in pots, and the share of all hands to beat for as many to call as it takes to leave
bluffs of that size with no profit of their own. From the river hands of the bot's average."""


def river_duels(names: Sequence[str]) -> Callable[[Tensor], Tensor]:
    """Tells which encoded decisions are on the river against a single opponent."""
    at = list(names).index
    street, opponents = at("street[0]") + RIVER, at("live_opponents[0]")
    return lambda features: (features[:, street] > 0) & (features[:, opponents] > 0)


def big_river_bets(
    names: Sequence[str], beats: float | None = None
) -> Callable[[Tensor], tuple[Tensor, Tensor]]:
    """Tells, for encoded decisions, which answer a bet the rule is about, and in which of
    those the hand is good enough for the rule to forbid folding it.

    ``beats`` is what such a hand beats; without it, it depends on the bet, as in ``ENOUGH``.
    """
    at = list(names).index
    odds = np.arange(256)
    if beats is None:
        size = odds / np.maximum(255 - 2 * odds, 0.01)
        limits = np.where(size >= 0.95, np.round(255 * np.interp(size, *zip(*ENOUGH))), 256)
    else:
        big = odds >= round(255 * BIG_BET / (1 + 2 * BIG_BET))
        limits = np.where(big, round(255 * beats), 256)
    limit = torch.from_numpy(limits.astype(np.int64))
    duels = river_duels(names)
    to_call, pot_odds, strength = at("to_call_log[0]"), at("pot_odds[0]"), at("strength[0]")

    def masks(features: Tensor) -> tuple[Tensor, Tensor]:
        needed = limit[features[:, pot_odds].long()]
        asked = duels(features) & (features[:, to_call] > 0) & (needed < 256)
        return asked, asked & (features[:, strength].long() >= needed)

    return masks


def with_rule(
    policy: Policy, names: Sequence[str], beats: float | None = None
) -> Callable[[Tensor], Tensor]:
    """The policy, but it does not fold decent hands to a big bet on the river."""
    masks = big_river_bets(names, beats)

    def play_with_rule(features: Tensor) -> Tensor:
        logits = policy(features).float()
        logits[masks(features)[1], FOLD] = ILLEGAL_LOGIT
        return logits

    return play_with_rule
