from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence
import json

FEATURE_SCHEMA_VERSION = "observation.v1"
ACTION_SCHEMA_VERSION = "discrete_bets.v1"
MAX_PLAYERS = 6
SCALAR_FEATURES = 32
PLAYER_FEATURES = 8
CARD_SLOTS = 7
ACTION_COUNT = 10
UNKNOWN_CARD = 52


def _finite_nonnegative(name: str, value: float) -> None:
    if value < 0 or value != value or value in (float("inf"), float("-inf")):
        raise ValueError(f"{name} must be finite and non-negative")


@dataclass(frozen=True, slots=True)
class BlindLevel:
    small_blind: int
    big_blind: int
    ante: int = 0

    def __post_init__(self) -> None:
        if self.small_blind <= 0 or self.big_blind <= self.small_blind:
            raise ValueError("blinds must satisfy 0 < small_blind < big_blind")
        if self.ante < 0:
            raise ValueError("ante cannot be negative")


@dataclass(frozen=True, slots=True)
class TournamentConfig:
    config_id: str
    rules_version: str
    seats: int
    starting_stack: int
    entry_fee: int
    payouts: tuple[int, ...]
    hands_per_level: int
    blind_levels: tuple[BlindLevel, ...]
    repeat_last_level_by_doubling: bool = True
    rake: int = 0
    reentry: bool = False
    bounty: int = 0

    def __post_init__(self) -> None:
        if self.seats != MAX_PLAYERS:
            raise ValueError(f"v1 supports exactly {MAX_PLAYERS} seats")
        if self.starting_stack <= 0 or self.entry_fee <= 0:
            raise ValueError("starting_stack and entry_fee must be positive")
        if self.hands_per_level <= 0 or not self.blind_levels:
            raise ValueError("at least one non-empty blind level is required")
        if not self.payouts or len(self.payouts) > self.seats:
            raise ValueError("payouts must contain between one and seats entries")
        if any(p < 0 for p in self.payouts):
            raise ValueError("payouts cannot be negative")
        if self.rake != 0 or self.reentry or self.bounty != 0:
            raise ValueError("the certified v1 preset is freezeout/no-rake/no-bounty")

    def level_for_hand(self, hand_number: int) -> BlindLevel:
        if hand_number < 1:
            raise ValueError("hand_number is one-based")
        level_index = (hand_number - 1) // self.hands_per_level
        if level_index < len(self.blind_levels):
            return self.blind_levels[level_index]
        if not self.repeat_last_level_by_doubling:
            return self.blind_levels[-1]
        extra = level_index - len(self.blind_levels) + 1
        last = self.blind_levels[-1]
        factor = 2**extra
        return BlindLevel(last.small_blind * factor, last.big_blind * factor, last.ante * factor)

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> "TournamentConfig":
        levels = tuple(BlindLevel(**item) for item in value["blind_levels"])
        return cls(
            config_id=str(value["config_id"]),
            rules_version=str(value["rules_version"]),
            seats=int(value["seats"]),
            starting_stack=int(value["starting_stack"]),
            entry_fee=int(value["entry_fee"]),
            payouts=tuple(int(item) for item in value["payouts"]),
            hands_per_level=int(value["hands_per_level"]),
            blind_levels=levels,
            repeat_last_level_by_doubling=bool(value.get("repeat_last_level_by_doubling", True)),
            rake=int(value.get("rake", 0)),
            reentry=bool(value.get("reentry", False)),
            bounty=int(value.get("bounty", 0)),
        )

    @classmethod
    def from_json(cls, path: str | Path) -> "TournamentConfig":
        with Path(path).open("r", encoding="utf-8") as handle:
            return cls.from_mapping(json.load(handle))


@dataclass(frozen=True, slots=True)
class ActionRecord:
    street: int
    seat: int
    action: int
    amount: int
    pot_after: int

    def __post_init__(self) -> None:
        if not 0 <= self.street <= 3 or not 0 <= self.seat < MAX_PLAYERS:
            raise ValueError("invalid action street or seat")
        if self.amount < 0 or self.pot_after < 0:
            raise ValueError("action amounts cannot be negative")


@dataclass(frozen=True, slots=True)
class Observation:
    """Legal information set for exactly one acting seat.

    There is deliberately no field for opponent hole cards, deck order, RNG state,
    or another agent's recurrent state.  Engine adapters should construct a fresh
    instance per seat and per decision.
    """

    schema_version: str
    tournament_id: str
    hand_number: int
    acting_seat: int
    button_seat: int
    hero_cards: tuple[int, int]
    board: tuple[int, ...]
    stacks: tuple[int, ...]
    committed: tuple[int, ...]
    active: tuple[bool, ...]
    all_in: tuple[bool, ...]
    pot: int
    amount_to_call: int
    min_raise_to: int
    small_blind: int
    big_blind: int
    level_index: int
    payouts: tuple[int, ...]
    action_history: tuple[ActionRecord, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        if self.schema_version != FEATURE_SCHEMA_VERSION:
            raise ValueError(f"unsupported schema version: {self.schema_version}")
        if self.hand_number < 1 or not 0 <= self.acting_seat < MAX_PLAYERS:
            raise ValueError("invalid hand number or acting seat")
        if not 0 <= self.button_seat < MAX_PLAYERS:
            raise ValueError("invalid button seat")
        if len(self.hero_cards) != 2 or len(self.board) > 5:
            raise ValueError("Hold'em observations require two hero cards and up to five board cards")
        known_cards = self.hero_cards + self.board
        if any(not 0 <= card < 52 for card in known_cards) or len(set(known_cards)) != len(known_cards):
            raise ValueError("known cards must be unique ids in [0, 52)")
        for name, values in (
            ("stacks", self.stacks),
            ("committed", self.committed),
            ("active", self.active),
            ("all_in", self.all_in),
        ):
            if len(values) != MAX_PLAYERS:
                raise ValueError(f"{name} must contain {MAX_PLAYERS} seats")
        for name, value in (
            ("pot", self.pot),
            ("amount_to_call", self.amount_to_call),
            ("min_raise_to", self.min_raise_to),
            ("small_blind", self.small_blind),
            ("big_blind", self.big_blind),
        ):
            _finite_nonnegative(name, float(value))
        if any(stack < 0 for stack in self.stacks) or any(value < 0 for value in self.committed):
            raise ValueError("stacks and commitments cannot be negative")
        if not self.active[self.acting_seat] or self.all_in[self.acting_seat]:
            raise ValueError("the acting seat must be active and able to act")

    @property
    def players_remaining(self) -> int:
        return sum(self.active)

    def padded_cards(self) -> tuple[int, ...]:
        # Canonicalize suits by first appearance. Any global permutation of
        # clubs/diamonds/hearts/spades therefore produces identical features.
        suit_map: dict[int, int] = {}
        canonical: list[int] = []
        for card in self.hero_cards + self.board:
            rank, suit = card % 13, card // 13
            if suit not in suit_map:
                suit_map[suit] = len(suit_map)
            canonical.append(suit_map[suit] * 13 + rank)
        return tuple(canonical) + (UNKNOWN_CARD,) * (5 - len(self.board))

    def public_dict(self) -> dict[str, Any]:
        """A serialization contract containing only the legal information set."""
        return {
            "schema_version": self.schema_version,
            "tournament_id": self.tournament_id,
            "hand_number": self.hand_number,
            "acting_seat": self.acting_seat,
            "button_seat": self.button_seat,
            "hero_cards": list(self.hero_cards),
            "board": list(self.board),
            "stacks": list(self.stacks),
            "committed": list(self.committed),
            "active": list(self.active),
            "all_in": list(self.all_in),
            "pot": self.pot,
            "amount_to_call": self.amount_to_call,
            "min_raise_to": self.min_raise_to,
            "small_blind": self.small_blind,
            "big_blind": self.big_blind,
            "level_index": self.level_index,
            "payouts": list(self.payouts),
            "action_history": [
                {
                    "street": item.street,
                    "seat": item.seat,
                    "action": item.action,
                    "amount": item.amount,
                    "pot_after": item.pot_after,
                }
                for item in self.action_history
            ],
        }


def assert_no_private_leak(payload: Mapping[str, Any], extra_forbidden: Sequence[str] = ()) -> None:
    forbidden = {
        "opponent_cards",
        "opponent_hole_cards",
        "all_hole_cards",
        "deck",
        "deck_order",
        "rng_state",
        "other_agent_hidden_state",
        *extra_forbidden,
    }
    leaked = sorted(forbidden.intersection(payload))
    if leaked:
        raise ValueError(f"private information leaked into observation: {', '.join(leaked)}")
