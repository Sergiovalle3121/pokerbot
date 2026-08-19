from __future__ import annotations

from dataclasses import dataclass
from typing import Any

try:
    import torch
    from torch import Tensor
except ModuleNotFoundError:
    torch = None
    Tensor = Any


@dataclass(frozen=True, slots=True)
class PPOConfig:
    clip_ratio: float = 0.2
    value_clip: float = 0.2
    value_coefficient: float = 0.5
    entropy_coefficient: float = 0.01
    place_coefficient: float = 0.1
    max_gradient_norm: float = 0.5
    gamma: float = 1.0
    gae_lambda: float = 0.95

    def __post_init__(self) -> None:
        if self.gamma != 1.0:
            raise ValueError("the certified tournament objective requires gamma=1")
        if not 0 < self.clip_ratio < 1 or not 0 <= self.gae_lambda <= 1:
            raise ValueError("invalid PPO clipping or GAE lambda")


@dataclass(slots=True)
class PPOLoss:
    total: Tensor
    policy: Tensor
    value: Tensor
    entropy: Tensor
    place: Tensor
    approximate_kl: Tensor
    clip_fraction: Tensor


def ppo_loss(
    *,
    logits: Tensor,
    values: Tensor,
    actions: Tensor,
    old_log_probabilities: Tensor,
    old_values: Tensor,
    advantages: Tensor,
    returns: Tensor,
    valid: Tensor,
    place_logits: Tensor | None = None,
    place_targets: Tensor | None = None,
    config: PPOConfig | None = None,
) -> PPOLoss:
    if torch is None:
        raise RuntimeError("PyTorch is required for PPO loss computation")
    cfg = config or PPOConfig()
    mask = valid.bool()
    if not torch.any(mask):
        raise ValueError("a PPO minibatch must contain at least one valid timestep")
    distribution = torch.distributions.Categorical(logits=logits)
    new_log_probabilities = distribution.log_prob(actions)
    log_ratio = new_log_probabilities - old_log_probabilities
    ratio = log_ratio.exp()
    normalized_advantages = advantages
    selected = advantages[mask]
    normalized_advantages = (advantages - selected.mean()) / (selected.std(unbiased=False) + 1e-8)
    unclipped = ratio * normalized_advantages
    clipped = ratio.clamp(1.0 - cfg.clip_ratio, 1.0 + cfg.clip_ratio) * normalized_advantages
    policy = -torch.minimum(unclipped, clipped)[mask].mean()

    value_delta = values - old_values
    clipped_values = old_values + value_delta.clamp(-cfg.value_clip, cfg.value_clip)
    raw_value_loss = (values - returns).square()
    clipped_value_loss = (clipped_values - returns).square()
    value = 0.5 * torch.maximum(raw_value_loss, clipped_value_loss)[mask].mean()
    entropy = distribution.entropy()[mask].mean()

    place = logits.new_zeros(())
    if place_logits is not None and place_targets is not None:
        place_mask = mask & (place_targets >= 0)
        if torch.any(place_mask):
            place = torch.nn.functional.cross_entropy(place_logits[place_mask], place_targets[place_mask])

    total = policy + cfg.value_coefficient * value - cfg.entropy_coefficient * entropy + cfg.place_coefficient * place
    with torch.no_grad():
        approximate_kl = ((ratio - 1.0) - log_ratio)[mask].mean()
        clip_fraction = ((ratio - 1.0).abs() > cfg.clip_ratio)[mask].float().mean()
    return PPOLoss(total, policy, value, entropy, place, approximate_kl, clip_fraction)

