from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping, Protocol, Sequence

from .action_masking import LegalActionSet
from .schema import Observation


@dataclass(frozen=True, slots=True)
class SeatTransition:
    observation: Observation
    legal_actions: LegalActionSet
    reward: float
    tournament_done: bool
    hand_reset: bool
    placement: int | None = None


class VectorPokerEngine(Protocol):
    """Boundary implemented by the Rust engine adapter, never by the policy."""

    @property
    def environment_count(self) -> int: ...

    def reset(self, seeds: Sequence[int]) -> Sequence[SeatTransition]: ...

    def step(self, decisions: Mapping[int, tuple[int, int]]) -> Sequence[SeatTransition]: ...


def validate_engine_batch(engine: VectorPokerEngine, transitions: Sequence[SeatTransition]) -> None:
    if len(transitions) != engine.environment_count:
        raise ValueError("engine returned a partial or oversized vector batch")
    for transition in transitions:
        if transition.tournament_done and transition.placement is None:
            raise ValueError("terminal transitions must include a placement target")

