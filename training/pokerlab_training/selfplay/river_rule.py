"""One rule for the river that self-play does not find on its own.

Among copies of itself the bot neither wins nor loses by calling very large bets on the
river, so it never learns to, and a rival trained against it alone lives on those folds.
The rule: against a single opponent who bets about the pot or more on the river, a hand
that beats enough of all hands is not folded. How many it has to beat grows with the bet,
so the bot does not call too much either.

The app plays with the same rule if the manifest of its model names it, ``RULE_VERSION``.
Its code is ``crates/poker-policy/src/river_rule.rs``, and its table is what ``limits``
answers here, kept in ``golden/`` of that crate.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

import numpy as np
import torch
from torch import Tensor

from .network import FOLD, Policy

RULE_VERSION = "river_rule.v1"
"""How a manifest names the rule. With another table it needs another name."""
RIVER = 3
BIG_BET = 1.25
ENOUGH = (
    *((1.0, 0.73), (1.25, 0.78), (1.5, 0.81), (2.0, 0.82)),
    *((3.0, 0.88), (4.0, 0.9), (10.0, 0.9), (20.0, 0.94)),
)
"""Bet in pots, and the share of all hands to beat for as many to call as it takes to leave
bluffs of that size with no profit of their own. From the river hands of the bot's average."""


def limits(beats: float | None = None) -> np.ndarray:
    """For each of the 256 values of ``pot_odds[0]``, the lowest of ``strength[0]`` that is
    not folded, or 256 if the rule is not about that bet.

    ``beats`` is what such a hand beats; without it, it depends on the bet, as in ``ENOUGH``.
    """
    odds = np.arange(256)
    if beats is None:
        size = odds / np.maximum(255 - 2 * odds, 0.01)
        found = np.where(size >= 0.95, np.round(255 * np.interp(size, *zip(*ENOUGH))), 256)
    else:
        big = odds >= round(255 * BIG_BET / (1 + 2 * BIG_BET))
        found = np.where(big, round(255 * beats), 256)
    return found.astype(np.int64)


def river_duels(names: Sequence[str]) -> Callable[[Tensor], Tensor]:
    """Tells which encoded decisions are on the river against a single opponent."""
    at = list(names).index
    street, opponents = at("street[0]") + RIVER, at("live_opponents[0]")
    return lambda features: (features[:, street] > 0) & (features[:, opponents] > 0)


def big_river_bets(
    names: Sequence[str], beats: float | None = None
) -> Callable[[Tensor], tuple[Tensor, Tensor]]:
    """Tells, for encoded decisions, which answer a bet the rule is about, and in which of
    those the hand is good enough for the rule to forbid folding it. See ``limits``."""
    at = list(names).index
    limit = torch.from_numpy(limits(beats))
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
    return lambda features: policy(features, masks(features)[1])
