from __future__ import annotations

import random
from typing import Sequence

from .action_masking import ActionId, masked_probabilities


def sample_masked_action(
    logits: Sequence[float], legal_mask: Sequence[bool], rng: random.Random
) -> tuple[ActionId, tuple[float, ...]]:
    """Reproducible stochastic policy sampling for CPU evaluation."""
    probabilities = masked_probabilities(logits, legal_mask)
    index = rng.choices(range(len(probabilities)), weights=probabilities, k=1)[0]
    return ActionId(index), probabilities

