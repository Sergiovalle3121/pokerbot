from __future__ import annotations

from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True, slots=True)
class SampleFactorySpec:
    environment_name: str = "pokerlab_sng6_v1"
    recurrence: int = 32
    rollout: int = 64
    workers: int = 8
    environments_per_worker: int = 16
    batch_size: int = 4096
    ppo_epochs: int = 2
    learning_rate: float = 2.5e-4
    gamma: float = 1.0
    gae_lambda: float = 0.95

    def __post_init__(self) -> None:
        if self.gamma != 1.0:
            raise ValueError("tournament training requires gamma=1")
        if self.rollout % self.recurrence != 0:
            raise ValueError("rollout must be divisible by recurrence")

    def cli_arguments(self) -> tuple[str, ...]:
        return (
            f"--env={self.environment_name}",
            "--algo=APPO",
            f"--recurrence={self.recurrence}",
            f"--rollout={self.rollout}",
            f"--num_workers={self.workers}",
            f"--num_envs_per_worker={self.environments_per_worker}",
            f"--batch_size={self.batch_size}",
            f"--num_epochs={self.ppo_epochs}",
            f"--learning_rate={self.learning_rate}",
            f"--gamma={self.gamma}",
            f"--gae_lambda={self.gae_lambda}",
            "--use_rnn=True",
            "--rnn_type=gru",
            "--rnn_size=256",
        )


def register_sample_factory_environment(make_env: Callable[..., object]) -> None:
    """Late import keeps rule/config tests usable without Sample Factory installed."""
    try:
        from sample_factory.envs.env_utils import register_env
    except ModuleNotFoundError as exc:
        raise RuntimeError("install the `train` extra to register Sample Factory") from exc
    register_env(SampleFactorySpec().environment_name, make_env)

