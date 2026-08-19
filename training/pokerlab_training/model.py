from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .schema import ACTION_COUNT, CARD_SLOTS, MAX_PLAYERS, PLAYER_FEATURES, SCALAR_FEATURES

try:
    import torch
    from torch import Tensor, nn
except ModuleNotFoundError:  # The contracts and cloud controller remain usable without ML extras.
    torch = None
    Tensor = Any
    nn = None


class MissingModelDependency(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class ModelSpec:
    card_embedding: int = 32
    card_width: int = 256
    scalar_width: int = 256
    player_width: int = 64
    fused_width: int = 384
    hidden_size: int = 256
    places: int = MAX_PLAYERS


if nn is not None:

    @dataclass(slots=True)
    class PolicyOutput:
        logits: Tensor
        value: Tensor
        place_logits: Tensor
        hidden: Tensor


    class RecurrentPokerPolicy(nn.Module):
        """Shared actor-critic used independently at every seat.

        Input sequence shapes are cards [B,T,7], scalars [B,T,32], players
        [B,T,6,8], legal_mask [B,T,10], reset [B,T]. Hidden state is never
        shared between seats and reset=True clears it at a hand boundary.
        """

        def __init__(self, spec: ModelSpec | None = None) -> None:
            super().__init__()
            self.spec = spec or ModelSpec()
            self.card_embedding = nn.Embedding(53, self.spec.card_embedding)
            self.card_encoder = nn.Sequential(
                nn.Linear(CARD_SLOTS * self.spec.card_embedding, self.spec.card_width),
                nn.GELU(),
                nn.Linear(self.spec.card_width, self.spec.card_width),
                nn.GELU(),
            )
            self.scalar_encoder = nn.Sequential(
                nn.Linear(SCALAR_FEATURES, self.spec.scalar_width),
                nn.GELU(),
                nn.Linear(self.spec.scalar_width, self.spec.scalar_width),
                nn.GELU(),
            )
            self.seat_embedding = nn.Embedding(MAX_PLAYERS, 16)
            self.player_encoder = nn.Sequential(
                nn.Linear(PLAYER_FEATURES + 16, self.spec.player_width),
                nn.GELU(),
                nn.Linear(self.spec.player_width, self.spec.player_width),
                nn.GELU(),
            )
            concatenated = self.spec.card_width + self.spec.scalar_width + MAX_PLAYERS * self.spec.player_width
            self.fusion = nn.Sequential(
                nn.Linear(concatenated, 512),
                nn.GELU(),
                nn.Linear(512, self.spec.fused_width),
                nn.GELU(),
            )
            self.gru = nn.GRU(self.spec.fused_width, self.spec.hidden_size, batch_first=True)
            self.head_trunk = nn.Sequential(nn.Linear(self.spec.hidden_size, 256), nn.GELU())
            self.policy_head = nn.Linear(256, ACTION_COUNT)
            self.value_head = nn.Linear(256, 1)
            self.place_head = nn.Linear(256, self.spec.places)

        @property
        def parameter_count(self) -> int:
            return sum(parameter.numel() for parameter in self.parameters())

        def initial_hidden(self, batch_size: int, *, device: Any = None, dtype: Any = None) -> Tensor:
            reference = next(self.parameters())
            return torch.zeros(
                1,
                batch_size,
                self.spec.hidden_size,
                device=device or reference.device,
                dtype=dtype or reference.dtype,
            )

        def _encode(self, cards: Tensor, scalars: Tensor, players: Tensor) -> Tensor:
            batch, steps, _ = cards.shape
            card_features = self.card_embedding(cards.long()).reshape(batch, steps, -1)
            card_features = self.card_encoder(card_features)
            scalar_features = self.scalar_encoder(scalars)
            seats = torch.arange(MAX_PLAYERS, device=players.device)
            seat_features = self.seat_embedding(seats).reshape(1, 1, MAX_PLAYERS, -1)
            seat_features = seat_features.expand(batch, steps, -1, -1)
            player_features = self.player_encoder(torch.cat((players, seat_features), dim=-1))
            player_features = player_features.reshape(batch, steps, -1)
            return self.fusion(torch.cat((card_features, scalar_features, player_features), dim=-1))

        @staticmethod
        def _masked_logits(logits: Tensor, legal_mask: Tensor) -> Tensor:
            # -1e9 is stable in FP32 and exports cleanly to ONNX Runtime.
            return torch.where(legal_mask.bool(), logits, torch.full_like(logits, -1.0e9))

        def forward_sequence(
            self,
            cards: Tensor,
            scalars: Tensor,
            players: Tensor,
            legal_mask: Tensor,
            hidden: Tensor | None = None,
            hand_reset: Tensor | None = None,
        ) -> PolicyOutput:
            if cards.ndim != 3 or cards.shape[-1] != CARD_SLOTS:
                raise ValueError("cards must have shape [batch, time, 7]")
            batch, steps, _ = cards.shape
            if hidden is None:
                hidden = self.initial_hidden(batch, device=scalars.device, dtype=scalars.dtype)
            if hand_reset is None:
                hand_reset = torch.zeros(batch, steps, dtype=torch.bool, device=cards.device)
            encoded = self._encode(cards, scalars, players)
            outputs: list[Tensor] = []
            for step in range(steps):
                keep = (~hand_reset[:, step].bool()).to(hidden.dtype).reshape(1, batch, 1)
                hidden = hidden * keep
                output, hidden = self.gru(encoded[:, step : step + 1], hidden)
                outputs.append(output)
            recurrent = torch.cat(outputs, dim=1)
            trunk = self.head_trunk(recurrent)
            logits = self._masked_logits(self.policy_head(trunk), legal_mask)
            return PolicyOutput(logits, self.value_head(trunk).squeeze(-1), self.place_head(trunk), hidden)

        def forward_step(
            self,
            cards: Tensor,
            scalars: Tensor,
            players: Tensor,
            legal_mask: Tensor,
            hidden: Tensor,
            hand_reset: Tensor,
        ) -> tuple[Tensor, Tensor, Tensor, Tensor]:
            output = self.forward_sequence(
                cards.unsqueeze(1),
                scalars.unsqueeze(1),
                players.unsqueeze(1),
                legal_mask.unsqueeze(1),
                hidden,
                hand_reset.unsqueeze(1),
            )
            return (
                output.logits[:, 0],
                output.value[:, 0],
                output.place_logits[:, 0],
                output.hidden,
            )

        def forward(self, *args: Tensor, **kwargs: Tensor) -> PolicyOutput:
            return self.forward_sequence(*args, **kwargs)


else:

    class RecurrentPokerPolicy:  # type: ignore[no-redef]
        def __init__(self, spec: ModelSpec | None = None) -> None:
            raise MissingModelDependency(
                "PyTorch is optional. Install `pip install -e .[model]` from training/."
            )


def require_torch() -> None:
    if torch is None:
        raise MissingModelDependency("PyTorch is required for this operation; install the model extra")

