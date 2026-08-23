from __future__ import annotations

from typing import Any
import hashlib
import json
import re

CHECKPOINT_SCHEMA = "pokerlab_training_checkpoint.v2"
LEAGUE_SCHEMA = "pokerlab_training_league.v1"
PHASES = frozenset({"pilot", "main", "attackers", "evaluation"})
RUN_ID = re.compile(r"^[a-z][a-z0-9-]{2,62}$")
REWARD_OBJECTIVE = "centered_terminal_prize_plus_icm_hand_boundary_v1"
REWARD_SCALE = 100.0
CONFIG_FILENAMES = (
    "sng6_regular_65_35_v1.json",
    "ppo_recurrent_v1.toml",
    "league_v1.toml",
    "evaluation_holdout_v1.json",
)


def model_state_sha256(model: Any) -> str:
    """Stable hash of named model tensors, independent of a torch-save container."""
    digest = hashlib.sha256()
    for name, tensor in sorted(model.state_dict().items()):
        value = tensor.detach().cpu().contiguous()
        digest.update(name.encode("utf-8"))
        digest.update(str(value.dtype).encode("ascii"))
        digest.update(json.dumps(list(value.shape), separators=(",", ":")).encode("ascii"))
        digest.update(value.numpy().tobytes())
    return digest.hexdigest()
