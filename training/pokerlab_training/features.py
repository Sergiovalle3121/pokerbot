from __future__ import annotations

from dataclasses import dataclass
import math
import statistics

from .action_masking import LegalActionSet
from .schema import (
    CARD_SLOTS,
    MAX_PLAYERS,
    PLAYER_FEATURES,
    SCALAR_FEATURES,
    Observation,
)

SCALAR_NAMES = (
    "pot_chip_fraction",
    "call_chip_fraction",
    "min_raise_chip_fraction",
    "hero_stack_chip_fraction",
    "hero_commitment_chip_fraction",
    "small_blind_chip_fraction",
    "big_blind_chip_fraction",
    "pot_big_blinds",
    "call_big_blinds",
    "hero_stack_big_blinds",
    "effective_stack_big_blinds",
    "players_remaining_fraction",
    "active_fraction",
    "all_in_fraction",
    "button_distance_fraction",
    "log_hand_number",
    "log_level_index",
    "board_fraction",
    "street_preflop",
    "street_flop",
    "street_turn",
    "street_river",
    "first_prize_fraction",
    "second_prize_fraction",
    "first_to_second_prize_ratio",
    "mean_stack_chip_fraction",
    "stack_stddev_chip_fraction",
    "total_commitment_chip_fraction",
    "history_length_fraction",
    "last_action_fraction",
    "last_amount_chip_fraction",
    "constant_bias",
)

PLAYER_NAMES = (
    "stack_chip_fraction",
    "commitment_chip_fraction",
    "active",
    "all_in",
    "relative_seat_sin",
    "relative_seat_cos",
    "is_button",
    "is_hero",
)

if len(SCALAR_NAMES) != SCALAR_FEATURES or len(PLAYER_NAMES) != PLAYER_FEATURES:
    raise RuntimeError("feature name tables do not match the versioned schema dimensions")


@dataclass(frozen=True, slots=True)
class EncodedObservation:
    cards: tuple[int, ...]
    scalars: tuple[float, ...]
    players: tuple[tuple[float, ...], ...]
    legal_mask: tuple[bool, ...]

    def __post_init__(self) -> None:
        if len(self.cards) != CARD_SLOTS:
            raise ValueError("incorrect card tensor width")
        if len(self.scalars) != SCALAR_FEATURES:
            raise ValueError("incorrect scalar tensor width")
        if len(self.players) != MAX_PLAYERS or any(len(row) != PLAYER_FEATURES for row in self.players):
            raise ValueError("incorrect player tensor shape")


def encode_observation(observation: Observation, actions: LegalActionSet) -> EncodedObservation:
    total_chips = max(1, sum(observation.stacks) + sum(observation.committed))
    big_blind = max(1, observation.big_blind)
    hero = observation.acting_seat
    active_opponent_stacks = [
        observation.stacks[index]
        for index in range(MAX_PLAYERS)
        if index != hero and observation.active[index]
    ]
    effective_stack = min(
        observation.stacks[hero],
        max(active_opponent_stacks, default=observation.stacks[hero]),
    )
    board_count = len(observation.board)
    street = 0 if board_count == 0 else 1 if board_count == 3 else 2 if board_count == 4 else 3
    prize_pool = max(1, sum(observation.payouts))
    first = observation.payouts[0] if observation.payouts else 0
    second = observation.payouts[1] if len(observation.payouts) > 1 else 0
    last = observation.action_history[-1] if observation.action_history else None

    scalars = (
        observation.pot / total_chips,
        observation.amount_to_call / total_chips,
        observation.min_raise_to / total_chips,
        observation.stacks[hero] / total_chips,
        observation.committed[hero] / total_chips,
        observation.small_blind / total_chips,
        observation.big_blind / total_chips,
        observation.pot / big_blind,
        observation.amount_to_call / big_blind,
        observation.stacks[hero] / big_blind,
        effective_stack / big_blind,
        observation.players_remaining / MAX_PLAYERS,
        sum(observation.active) / MAX_PLAYERS,
        sum(observation.all_in) / MAX_PLAYERS,
        ((observation.button_seat - hero) % MAX_PLAYERS) / MAX_PLAYERS,
        math.log1p(observation.hand_number) / 10.0,
        math.log1p(observation.level_index) / 5.0,
        board_count / 5.0,
        float(street == 0),
        float(street == 1),
        float(street == 2),
        float(street == 3),
        first / prize_pool,
        second / prize_pool,
        first / max(1, second),
        statistics.fmean(observation.stacks) / total_chips,
        statistics.pstdev(observation.stacks) / total_chips,
        sum(observation.committed) / total_chips,
        min(len(observation.action_history), 64) / 64.0,
        (last.action / 9.0) if last else 0.0,
        (last.amount / total_chips) if last else 0.0,
        1.0,
    )

    players: list[tuple[float, ...]] = []
    for relative in range(MAX_PLAYERS):
        seat = (hero + relative) % MAX_PLAYERS
        angle = 2.0 * math.pi * relative / MAX_PLAYERS
        players.append(
            (
                observation.stacks[seat] / total_chips,
                observation.committed[seat] / total_chips,
                float(observation.active[seat]),
                float(observation.all_in[seat]),
                math.sin(angle),
                math.cos(angle),
                float(seat == observation.button_seat),
                float(seat == hero),
            )
        )
    return EncodedObservation(observation.padded_cards(), scalars, tuple(players), actions.mask)
