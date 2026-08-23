from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping, Protocol, Sequence

from .action_masking import ActionId, LegalActionSet
from .schema import MAX_PLAYERS, Observation, assert_no_private_leak


DEFAULT_BASELINE_STYLES = (
    "random",
    "nit",
    "tag",
    "lag",
    "calling_station",
    "shove",
)


@dataclass(frozen=True, slots=True)
class ResetRequest:
    seed: int
    baseline_styles: tuple[str, ...] = DEFAULT_BASELINE_STYLES

    def __post_init__(self) -> None:
        if isinstance(self.seed, bool) or not isinstance(self.seed, int) or not 0 <= self.seed < 2**64:
            raise ValueError("Rust tournament seed must fit in u64")
        styles = tuple(str(style) for style in self.baseline_styles)
        if len(styles) != MAX_PLAYERS or any(style not in DEFAULT_BASELINE_STYLES for style in styles):
            raise ValueError("baseline_styles must contain six supported Rust styles")
        object.__setattr__(self, "baseline_styles", styles)


@dataclass(frozen=True, slots=True)
class EngineCommand:
    kind: str
    action_id: int | None = None

    def __post_init__(self) -> None:
        if self.kind == "baseline":
            if self.action_id is not None:
                raise ValueError("a baseline command cannot contain an action_id")
            return
        if self.kind != "action":
            raise ValueError("engine command kind must be 'action' or 'baseline'")
        if isinstance(self.action_id, bool) or not isinstance(self.action_id, int):
            raise ValueError("an action command requires an integer action_id")
        if not 0 <= self.action_id < len(ActionId):
            raise ValueError("action_id is outside the versioned action schema")

    @classmethod
    def action(cls, action_id: int | ActionId) -> "EngineCommand":
        return cls("action", int(action_id))

    @classmethod
    def baseline(cls) -> "EngineCommand":
        return cls("baseline")


@dataclass(frozen=True, slots=True)
class SeatTransition:
    """Legacy aspirational transition retained for source compatibility.

    The concrete vector bridge returns ``Mapping[int, BridgeStateLike]`` because
    terminal engine states deliberately contain no observation.
    """

    observation: Observation
    legal_actions: LegalActionSet
    reward: float
    tournament_done: bool
    hand_reset: bool
    placement: int | None = None


class TerminalPlayerLike(Protocol):
    seat: int
    place: int
    prize: int
    stack: int


class BridgeStateLike(Protocol):
    done: bool
    observation: Observation | None
    legal_actions: LegalActionSet | None
    hand_reset: bool
    terminal_players: tuple[TerminalPlayerLike, ...]
    replay_hash: str | None


class VectorPokerEngine(Protocol):
    """Private-information-safe, keyed boundary implemented by the Rust pool."""

    @property
    def environment_count(self) -> int: ...

    def reset_many(
        self,
        resets: Mapping[int, ResetRequest | tuple[int, Sequence[str]]],
    ) -> dict[int, BridgeStateLike]: ...

    def step_many(self, commands: Mapping[int, EngineCommand]) -> dict[int, BridgeStateLike]: ...

    def close(self) -> None: ...


def _valid_replay_hash(value: str | None) -> bool:
    if not isinstance(value, str) or len(value) != 64:
        return False
    return all(character in "0123456789abcdef" for character in value)


def validate_engine_batch(
    engine: VectorPokerEngine,
    states: Mapping[int, BridgeStateLike],
    *,
    expected_env_ids: Sequence[int] | None = None,
) -> None:
    """Validate a canonical batch before it can enter a rollout collector."""

    raw_expected = (
        tuple(range(engine.environment_count))
        if expected_env_ids is None
        else tuple(expected_env_ids)
    )
    if any(isinstance(env_id, bool) or not isinstance(env_id, int) for env_id in raw_expected):
        raise ValueError("expected environment ids must be integers")
    expected = tuple(sorted(raw_expected))
    if len(set(expected)) != len(expected):
        raise ValueError("expected environment ids contain duplicates")
    if any(env_id < 0 or env_id >= engine.environment_count for env_id in expected):
        raise ValueError("expected environment id is outside the configured pool")
    actual = tuple(states)
    if actual != expected:
        raise ValueError(
            f"engine batch must contain canonical environment ids {expected}, received {actual}"
        )

    for env_id, state in states.items():
        if not isinstance(state.hand_reset, bool):
            raise ValueError(f"environment {env_id} returned a non-boolean hand_reset")
        if state.done:
            if state.observation is not None or state.legal_actions is not None:
                raise ValueError(f"terminal environment {env_id} exposed an observation")
            players = tuple(state.terminal_players)
            if len(players) != MAX_PLAYERS:
                raise ValueError(f"terminal environment {env_id} must contain six placements")
            if sorted(player.seat for player in players) != list(range(MAX_PLAYERS)):
                raise ValueError(f"terminal environment {env_id} contains invalid player seats")
            if sorted(player.place for player in players) != list(range(1, MAX_PLAYERS + 1)):
                raise ValueError(f"terminal environment {env_id} contains invalid places")
            if any(player.prize < 0 or player.stack < 0 for player in players):
                raise ValueError(f"terminal environment {env_id} contains negative results")
            if not _valid_replay_hash(state.replay_hash):
                raise ValueError(f"terminal environment {env_id} omitted a canonical replay hash")
            continue

        if state.observation is None or state.legal_actions is None:
            raise ValueError(f"live environment {env_id} omitted its infoset or legal actions")
        if state.terminal_players or state.replay_hash is not None:
            raise ValueError(f"live environment {env_id} contained terminal-only fields")
        assert_no_private_leak(state.observation.public_dict())
