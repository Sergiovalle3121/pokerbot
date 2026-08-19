from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import random

from .action_masking import ActionId, LegalActionSet


class BaselineKind(StrEnum):
    RANDOM = "random"
    NIT = "nit"
    TAG = "tag"
    LAG = "lag"
    CALLING_STATION = "calling_station"
    SHOVE_PUSH_FOLD = "shove_push_fold"


@dataclass(frozen=True, slots=True)
class BaselineContext:
    actions: LegalActionSet
    hand_strength: float
    pot_odds: float
    stack_big_blinds: float
    bubble_factor: float = 1.0

    def __post_init__(self) -> None:
        if not 0 <= self.hand_strength <= 1 or not 0 <= self.pot_odds <= 1:
            raise ValueError("hand_strength and pot_odds must be probabilities")
        if self.stack_big_blinds < 0 or self.bubble_factor <= 0:
            raise ValueError("invalid stack or bubble factor")


def _first_legal(actions: LegalActionSet, preferences: tuple[ActionId, ...]) -> ActionId:
    for action in preferences:
        if actions.mask[action]:
            return action
    return ActionId(next(index for index, legal in enumerate(actions.mask) if legal))


def choose_baseline_action(
    kind: BaselineKind | str, context: BaselineContext, rng: random.Random
) -> ActionId:
    kind = BaselineKind(kind)
    legal = [ActionId(index) for index, allowed in enumerate(context.actions.mask) if allowed]
    if kind is BaselineKind.RANDOM:
        return rng.choice(legal)
    if kind is BaselineKind.CALLING_STATION:
        return _first_legal(context.actions, (ActionId.CHECK_CALL, ActionId.POT_033, ActionId.FOLD))

    strength = context.hand_strength
    if kind is BaselineKind.NIT:
        if strength < max(0.68, context.pot_odds * context.bubble_factor):
            return _first_legal(context.actions, (ActionId.FOLD, ActionId.CHECK_CALL))
        return _first_legal(context.actions, (ActionId.POT_075, ActionId.RAISE_MIN, ActionId.ALL_IN, ActionId.CHECK_CALL))
    if kind is BaselineKind.TAG:
        if strength < max(0.48, context.pot_odds * context.bubble_factor):
            return _first_legal(context.actions, (ActionId.FOLD, ActionId.CHECK_CALL))
        return _first_legal(context.actions, (ActionId.POT_075, ActionId.POT_050, ActionId.RAISE_MIN, ActionId.CHECK_CALL))
    if kind is BaselineKind.LAG:
        if strength < 0.28 and context.actions.mask[ActionId.FOLD]:
            return ActionId.FOLD
        return _first_legal(context.actions, (ActionId.POT_100, ActionId.POT_075, ActionId.RAISE_MIN, ActionId.CHECK_CALL))
    # A deterministic push/fold pressure baseline for holdout evaluation.
    threshold = min(0.82, 0.36 + 0.025 * max(context.stack_big_blinds - 8.0, 0.0))
    threshold *= min(1.4, context.bubble_factor)
    if strength >= threshold:
        return _first_legal(context.actions, (ActionId.ALL_IN, ActionId.RAISE_MIN, ActionId.CHECK_CALL))
    return _first_legal(context.actions, (ActionId.FOLD, ActionId.CHECK_CALL))
