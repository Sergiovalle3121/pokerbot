from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence
import math

from .icm import shape_hand_reward, terminal_centered_reward
from .schema import MAX_PLAYERS, Observation


def public_boundary_stacks(observation: Observation) -> tuple[float, ...]:
    """Reconstruct hand-start stacks from public tournament information only.

    During a hand, ``stack + total contribution`` is invariant for every seat.
    In particular, this does not inspect or retain either the acting player's
    cards or any engine-private tournament state.
    """
    return tuple(
        float(stack + committed)
        for stack, committed in zip(observation.stacks, observation.committed, strict=True)
    )


@dataclass(slots=True)
class TournamentRewardShaper:
    """Stateful, public-information ICM shaping at hand boundaries.

    The terminal potential is zero and gamma is fixed to one, so the shaping
    terms telescope.  The object deliberately stores no Observation and no
    card, action-history, deck or RNG field.
    """

    payouts: tuple[float, ...]
    scale: float
    gamma: float
    hand_number: int
    boundary_stacks: tuple[float, ...]
    chip_total: float
    finished: bool = False

    @classmethod
    def from_observation(
        cls,
        observation: Observation,
        *,
        scale: float = 100.0,
        gamma: float = 1.0,
    ) -> "TournamentRewardShaper":
        stacks = public_boundary_stacks(observation)
        cls._validate_public_contract(observation.hand_number, stacks, observation.payouts)
        if scale <= 0 or not math.isfinite(scale):
            raise ValueError("reward scale must be finite and positive")
        if gamma != 1.0:
            raise ValueError("PokerLab's ICM shaping contract requires gamma=1")
        return cls(
            payouts=tuple(float(value) for value in observation.payouts),
            scale=float(scale),
            gamma=float(gamma),
            hand_number=observation.hand_number,
            boundary_stacks=stacks,
            chip_total=sum(stacks),
        )

    @staticmethod
    def _validate_public_contract(
        hand_number: int,
        stacks: Sequence[float],
        payouts: Sequence[float],
    ) -> None:
        if hand_number < 1:
            raise ValueError("hand number must be positive")
        if len(stacks) != MAX_PLAYERS:
            raise ValueError(f"boundary stacks must contain {MAX_PLAYERS} seats")
        if not payouts or len(payouts) > MAX_PLAYERS:
            raise ValueError("payouts must be non-empty and fit the table")
        if any(value < 0 or not math.isfinite(float(value)) for value in (*stacks, *payouts)):
            raise ValueError("public stacks and payouts must be finite and non-negative")
        if sum(stacks) <= 0:
            raise ValueError("the tournament must contain chips")

    def advance(self, observation: Observation) -> tuple[float, ...]:
        """Return a shaping vector when ``observation`` begins a newer hand."""
        if self.finished:
            raise RuntimeError("cannot advance a finished reward shaper")
        stacks = public_boundary_stacks(observation)
        payouts = tuple(float(value) for value in observation.payouts)
        self._validate_public_contract(observation.hand_number, stacks, payouts)
        if payouts != self.payouts:
            raise ValueError("payouts changed during a tournament")
        if not math.isclose(sum(stacks), self.chip_total, rel_tol=0.0, abs_tol=1e-6):
            raise ValueError("public tournament stacks do not conserve chips")
        if observation.hand_number < self.hand_number:
            raise ValueError("hand number moved backwards")
        if observation.hand_number == self.hand_number:
            if stacks != self.boundary_stacks:
                raise ValueError("stack plus committed changed within a hand")
            return (0.0,) * MAX_PLAYERS

        shaped = shape_hand_reward(
            (0.0,) * MAX_PLAYERS,
            self.boundary_stacks,
            stacks,
            self.payouts,
            terminal=False,
            scale=self.scale,
            gamma=self.gamma,
        )
        self.hand_number = observation.hand_number
        self.boundary_stacks = stacks
        return shaped

    def finish(
        self,
        final_stacks: Sequence[float],
        prizes: Sequence[float],
    ) -> tuple[float, ...]:
        """Add terminal centered utility and close the final ICM potential."""
        if self.finished:
            raise RuntimeError("cannot finish a reward shaper twice")
        stack_tuple = tuple(float(value) for value in final_stacks)
        prize_tuple = tuple(float(value) for value in prizes)
        self._validate_public_contract(self.hand_number, stack_tuple, self.payouts)
        if len(prize_tuple) != MAX_PLAYERS:
            raise ValueError(f"terminal prizes must contain {MAX_PLAYERS} seats")
        if not math.isclose(sum(stack_tuple), self.chip_total, rel_tol=0.0, abs_tol=1e-6):
            raise ValueError("terminal stacks do not conserve chips")
        base_reward = terminal_centered_reward(prize_tuple, scale=self.scale)
        shaped = shape_hand_reward(
            base_reward,
            self.boundary_stacks,
            stack_tuple,
            self.payouts,
            terminal=True,
            scale=self.scale,
            gamma=self.gamma,
        )
        self.finished = True
        return shaped
