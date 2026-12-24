"""PokerLab's engine-agnostic training contracts and algorithms."""

import os

# Recent versions of ONNX Runtime report their use to Microsoft unless this says no
# before they are imported. Nothing here may leave the machine.
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

from .action_masking import ActionId, BettingState, LegalActionSet, legal_actions
from .icm import icm_equities, icm_potential, shape_hand_reward
from .reward_shaping import TournamentRewardShaper, public_boundary_stacks
from .schema import (
    ACTION_COUNT,
    FEATURE_SCHEMA_VERSION,
    MAX_PLAYERS,
    Observation,
    TournamentConfig,
)

__all__ = [
    "ACTION_COUNT",
    "FEATURE_SCHEMA_VERSION",
    "MAX_PLAYERS",
    "ActionId",
    "BettingState",
    "LegalActionSet",
    "Observation",
    "TournamentConfig",
    "TournamentRewardShaper",
    "icm_equities",
    "icm_potential",
    "legal_actions",
    "public_boundary_stacks",
    "shape_hand_reward",
]
