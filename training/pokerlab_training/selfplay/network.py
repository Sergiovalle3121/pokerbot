"""Policy and critic networks for ``observation.v2``."""

from __future__ import annotations

from dataclasses import asdict, dataclass

import torch
from torch import Tensor, nn

ACTION_COUNT = 10
FOLD = 0
ILLEGAL_LOGIT = -1.0e9
INPUT_SCALE = 1.0 / 256.0
"""A power of two, so bytes become network inputs without any rounding, in
half precision while training and in single precision when served."""


@dataclass(frozen=True)
class NetworkSpec:
    feature_count: int
    privileged_count: int
    policy_width: int = 512
    policy_depth: int = 3
    critic_width: int = 512
    critic_depth: int = 3

    def to_json(self) -> dict[str, int]:
        return asdict(self)


def _tower(inputs: int, width: int, depth: int, outputs: int, output_gain: float) -> nn.Sequential:
    layers: list[nn.Module] = []
    size = inputs
    for _ in range(depth):
        layer = nn.Linear(size, width)
        nn.init.orthogonal_(layer.weight, gain=2**0.5)
        nn.init.zeros_(layer.bias)
        layers += [layer, nn.ReLU()]
        size = width
    head = nn.Linear(size, outputs)
    nn.init.orthogonal_(head.weight, gain=output_gain)
    nn.init.zeros_(head.bias)
    return nn.Sequential(*layers, head)


def _inputs(features: Tensor) -> Tensor:
    half = torch.is_autocast_enabled("cpu")
    return features.to(torch.bfloat16 if half else torch.float32) * INPUT_SCALE


def half_precision(wanted: bool = True) -> torch.autocast:
    """Computes in bfloat16 on processors with matrix instructions for it (AMX).
    On all the others single precision is faster, often several times."""
    supported = getattr(torch.cpu, "_is_amx_tile_supported", lambda: False)
    return torch.autocast("cpu", dtype=torch.bfloat16, enabled=wanted and supported())


def checked_minimum(probability: float) -> float:
    """A limit for rare actions that always leaves at least one of the ten."""
    if not 0.0 <= probability < 1 / ACTION_COUNT:
        raise ValueError(f"the minimum probability must be in [0, {1 / ACTION_COUNT})")
    return probability


def legal_mask(features: Tensor, no_fold: Tensor | None = None) -> Tensor:
    """The encoder ends every row with the ten legality flags. ``no_fold`` marks decisions
    whose fold a rule of the bot's code takes away, as if it was illegal."""
    legal = features[..., -ACTION_COUNT:] != 0
    if no_fold is not None:
        legal[no_fold, FOLD] = False
    return legal


class Policy(nn.Module):
    """Maps one encoded decision to logits; illegal actions are masked out.

    The network sees only the public encoding, so exporting it can never leak
    the critic's privileged inputs.
    """

    def __init__(self, spec: NetworkSpec) -> None:
        super().__init__()
        self.minimum_probability = 0.0
        """Actions less likely than this are never taken, as in the manifest."""
        self.tower = _tower(
            spec.feature_count, spec.policy_width, spec.policy_depth, ACTION_COUNT, 0.01
        )

    def forward(self, features: Tensor, no_fold: Tensor | None = None) -> Tensor:
        """``no_fold`` is that of ``legal_mask``. Those folds go before the rare actions do:
        after them, a fold that was almost certain can be all that is left."""
        return self.permitted(self.wishes(features), features, no_fold)

    def wishes(self, features: Tensor) -> Tensor:
        """What the network alone answers, with the plays that it cannot choose among them."""
        return self.tower(_inputs(features)).float()

    def permitted(
        self, logits: Tensor, features: Tensor, no_fold: Tensor | None = None
    ) -> Tensor:
        """Those answers without the plays that are illegal, forbidden or too rare."""
        logits = logits.masked_fill(~legal_mask(features, no_fold), ILLEGAL_LOGIT)
        if self.minimum_probability > 0.0:
            rare = logits.softmax(dim=-1) < self.minimum_probability
            logits = logits.masked_fill(rare, ILLEGAL_LOGIT)
        return logits


class Critic(nn.Module):
    """Values a hand while seeing every card. It exists only during training.

    The output is relative to the pot, which keeps targets near one from the
    first blind level to the last.
    """

    def __init__(self, spec: NetworkSpec) -> None:
        super().__init__()
        self.tower = _tower(
            spec.feature_count + spec.privileged_count,
            spec.critic_width,
            spec.critic_depth,
            1,
            0.1,
        )

    def forward(self, features: Tensor, privileged: Tensor) -> Tensor:
        joined = _inputs(torch.cat((features, privileged), dim=-1))
        return self.tower(joined).float().squeeze(-1)


def parameter_count(module: nn.Module) -> int:
    return sum(parameter.numel() for parameter in module.parameters())
