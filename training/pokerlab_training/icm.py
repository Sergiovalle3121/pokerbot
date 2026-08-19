from __future__ import annotations

from functools import lru_cache
from typing import Sequence
import math


def _validate(stacks: Sequence[float], payouts: Sequence[float]) -> tuple[tuple[float, ...], tuple[float, ...]]:
    stack_tuple = tuple(float(value) for value in stacks)
    payout_tuple = tuple(float(value) for value in payouts)
    if not stack_tuple or not payout_tuple or len(payout_tuple) > len(stack_tuple):
        raise ValueError("payouts must be non-empty and no longer than stacks")
    if any(value < 0 or not math.isfinite(value) for value in stack_tuple + payout_tuple):
        raise ValueError("stacks and payouts must be finite and non-negative")
    if sum(stack_tuple) <= 0:
        raise ValueError("at least one player must have chips")
    return stack_tuple, payout_tuple


def icm_equities(stacks: Sequence[float], payouts: Sequence[float]) -> tuple[float, ...]:
    """Exact Independent Chip Model equities for small single-table tournaments."""
    stack_tuple, payout_tuple = _validate(stacks, payouts)
    player_count = len(stack_tuple)

    @lru_cache(maxsize=None)
    def recurse(remaining: tuple[int, ...], place: int) -> tuple[float, ...]:
        result = [0.0] * player_count
        if place >= len(payout_tuple) or not remaining:
            return tuple(result)
        total = sum(stack_tuple[index] for index in remaining)
        if total <= 0:
            return tuple(result)
        for winner in remaining:
            probability = stack_tuple[winner] / total
            if probability == 0:
                continue
            result[winner] += probability * payout_tuple[place]
            tail = recurse(tuple(index for index in remaining if index != winner), place + 1)
            for index, equity in enumerate(tail):
                result[index] += probability * equity
        return tuple(result)

    # A zero stack is already eliminated and cannot receive future ICM equity.
    return recurse(tuple(index for index, stack in enumerate(stack_tuple) if stack > 0), 0)


def centered(values: Sequence[float]) -> tuple[float, ...]:
    if not values:
        raise ValueError("cannot center an empty sequence")
    mean = sum(float(value) for value in values) / len(values)
    return tuple(float(value) - mean for value in values)


def icm_potential(
    stacks: Sequence[float], payouts: Sequence[float], *, scale: float = 1.0
) -> tuple[float, ...]:
    if scale <= 0 or not math.isfinite(scale):
        raise ValueError("scale must be finite and positive")
    return tuple(value / scale for value in centered(icm_equities(stacks, payouts)))


def terminal_centered_reward(prizes: Sequence[float], *, scale: float = 1.0) -> tuple[float, ...]:
    if scale <= 0 or not math.isfinite(scale):
        raise ValueError("scale must be finite and positive")
    if any(value < 0 or not math.isfinite(float(value)) for value in prizes):
        raise ValueError("prizes must be finite and non-negative")
    return tuple(value / scale for value in centered(prizes))


def shape_hand_reward(
    base_reward: Sequence[float],
    previous_stacks: Sequence[float],
    next_stacks: Sequence[float],
    payouts: Sequence[float],
    *,
    terminal: bool,
    scale: float = 1.0,
    gamma: float = 1.0,
) -> tuple[float, ...]:
    """Potential-based ICM redistribution between hands.

    The terminal potential is zero. With gamma=1 the shaping terms telescope and
    therefore do not change the tournament's terminal objective.
    """
    if gamma != 1.0:
        raise ValueError("PokerLab's certified shaping contract requires gamma=1")
    if len(base_reward) != len(previous_stacks) or len(next_stacks) != len(previous_stacks):
        raise ValueError("reward and stack vectors must have identical lengths")
    before = icm_potential(previous_stacks, payouts, scale=scale)
    after = (0.0,) * len(before) if terminal else icm_potential(next_stacks, payouts, scale=scale)
    return tuple(float(reward) + gamma * new - old for reward, old, new in zip(base_reward, before, after))
