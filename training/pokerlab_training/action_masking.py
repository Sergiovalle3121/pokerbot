from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum
from typing import Sequence
import math


class ActionId(IntEnum):
    FOLD = 0
    CHECK_CALL = 1
    RAISE_MIN = 2
    POT_033 = 3
    POT_050 = 4
    POT_075 = 5
    POT_100 = 6
    POT_150 = 7
    POT_200 = 8
    ALL_IN = 9


POT_FRACTIONS: dict[ActionId, float] = {
    ActionId.POT_033: 0.33,
    ActionId.POT_050: 0.50,
    ActionId.POT_075: 0.75,
    ActionId.POT_100: 1.00,
    ActionId.POT_150: 1.50,
    ActionId.POT_200: 2.00,
}

POT_BASIS_POINTS: dict[ActionId, int] = {
    ActionId.POT_033: 3_300,
    ActionId.POT_050: 5_000,
    ActionId.POT_075: 7_500,
    ActionId.POT_100: 10_000,
    ActionId.POT_150: 15_000,
    ActionId.POT_200: 20_000,
}


@dataclass(frozen=True, slots=True)
class BettingState:
    """All amounts are integer chips; raises are represented as total street commitment."""

    pot_before_action: int
    street_commitment: int
    stack_behind: int
    amount_to_call: int
    min_raise_to: int
    raising_reopened: bool = True
    other_player_can_call: bool = True

    def __post_init__(self) -> None:
        values = (
            self.pot_before_action,
            self.street_commitment,
            self.stack_behind,
            self.amount_to_call,
            self.min_raise_to,
        )
        if any(value < 0 for value in values):
            raise ValueError("betting amounts cannot be negative")
        if self.amount_to_call > self.stack_behind:
            raise ValueError("amount_to_call must be capped to the acting stack")

    @property
    def all_in_to(self) -> int:
        return self.street_commitment + self.stack_behind

    @property
    def call_to(self) -> int:
        return self.street_commitment + self.amount_to_call


@dataclass(frozen=True, slots=True)
class LegalActionSet:
    mask: tuple[bool, ...]
    amounts: tuple[int, ...]

    def __post_init__(self) -> None:
        if len(self.mask) != len(ActionId) or len(self.amounts) != len(ActionId):
            raise ValueError("mask and amounts must follow ActionId exactly")
        if not any(self.mask):
            raise ValueError("at least one action must be legal")
        if any(amount < 0 for amount in self.amounts):
            raise ValueError("action amounts cannot be negative")

    def require(self, action: int | ActionId) -> int:
        index = int(action)
        if not self.mask[index]:
            raise ValueError(f"action {ActionId(index).name} is illegal")
        return self.amounts[index]


def legal_actions(state: BettingState) -> LegalActionSet:
    mask = [False] * len(ActionId)
    amounts = [0] * len(ActionId)

    # Folding is intentionally suppressed when checking is free.
    mask[ActionId.FOLD] = state.amount_to_call > 0
    amounts[ActionId.FOLD] = state.street_commitment
    mask[ActionId.CHECK_CALL] = True
    amounts[ActionId.CHECK_CALL] = state.call_to

    can_raise = (
        state.raising_reopened
        and state.other_player_can_call
        and state.stack_behind > state.amount_to_call
        and state.all_in_to >= state.min_raise_to
    )
    seen_raise_totals: set[int] = set()

    def add(action: ActionId, total: int) -> None:
        total = min(total, state.all_in_to)
        if total < state.min_raise_to or total <= state.call_to or total in seen_raise_totals:
            return
        mask[action] = True
        amounts[action] = total
        seen_raise_totals.add(total)

    if can_raise:
        add(ActionId.RAISE_MIN, state.min_raise_to)
        pot_after_call = state.pot_before_action + state.amount_to_call
        for action, basis_points in POT_BASIS_POINTS.items():
            raise_by = max(1, (pot_after_call * basis_points + 9_999) // 10_000)
            add(action, state.call_to + raise_by)

    # A short raise is still a legal all-in even when it does not reopen betting;
    # it is distinct from CHECK_CALL only if chips remain after calling.
    if (
        state.stack_behind > state.amount_to_call
        and state.raising_reopened
        and state.other_player_can_call
    ):
        all_in_total = state.all_in_to
        if all_in_total > state.call_to and all_in_total not in seen_raise_totals:
            mask[ActionId.ALL_IN] = True
            amounts[ActionId.ALL_IN] = all_in_total

    return LegalActionSet(tuple(mask), tuple(amounts))


def masked_probabilities(logits: Sequence[float], legal: Sequence[bool]) -> tuple[float, ...]:
    """Stable, dependency-free masked softmax for baselines and diagnostics."""
    if len(logits) != len(ActionId) or len(legal) != len(ActionId):
        raise ValueError("logits and legal mask must match ActionId")
    indices = [index for index, allowed in enumerate(legal) if allowed]
    if not indices:
        raise ValueError("at least one action must be legal")
    maximum = max(float(logits[index]) for index in indices)
    weights = {index: math.exp(float(logits[index]) - maximum) for index in indices}
    total = sum(weights.values())
    return tuple(weights.get(index, 0.0) / total for index in range(len(ActionId)))
