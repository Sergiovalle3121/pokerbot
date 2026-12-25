"""Where a player wins or loses, from its own decisions.

A match says what somebody wins in a tournament. This tells the hands apart: how many players
were dealt in and with how many big blinds it began. What it wins in each one, in entries,
adds up to the whole match, but for the hands in which it had nothing to decide.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import torch

from .people import RIVER, STACK_KNOTS, Look
from .simulator import Rows

PRIZES = (3.9, 2.1)
"""In entries, for the first two."""
STACKS = {"hasta 10": 10.0, "10 a 20": 20.0, "20 a 50": 50.0, "más de 50": math.inf}
"""Big blinds at the beginning of the hand."""


@dataclass(frozen=True)
class Hands:
    """The hands in which the bot decided something, one line for each."""

    dealt: np.ndarray
    seen: np.ndarray
    """Hands of this tournament that it had seen before."""
    gain: np.ndarray
    """In big blinds of its prizes."""
    blind: np.ndarray
    """What a big blind is worth for it, in entries."""
    opponents: np.ndarray
    """How many it had left when it first spoke on the river, or none if it did not."""
    pot: np.ndarray
    """At the beginning of that river, in big blinds."""
    stack: np.ndarray
    """What the bot had when the hand began, in big blinds."""


def began_with(look: Look) -> np.ndarray:
    """The big blinds that it had when the hand began."""

    def blinds(name: str) -> torch.Tensor:
        return torch.expm1(look.seen(name).float() / 255 * math.log(451.0))

    # What is read from its knots is more exact, but they end there.
    small = look.stack < STACK_KNOTS[-1]
    stack = torch.where(small, look.stack, blinds("stack_log").clamp(min=STACK_KNOTS[-1]))
    return (stack + blinds("total_contribution_log")).numpy()


def blind_value(look: Look) -> np.ndarray:
    """What a big blind is worth for it, in entries, from its first decision of a hand. It is
    the same as in the simulator: its prizes, less the one that it has for certain, are spread
    over its chips."""
    certain = np.where(look.count("dealt_in", 5).numpy() == 0, PRIZES[1], 0.0)
    prize = look.seen("icm_equity").numpy() / 255.0 * sum(PRIZES)
    return np.maximum(prize - certain, 0.0) / began_with(look)


def note(rows: Rows) -> Hands:
    """What the bot saw in some hands, from its decisions in them."""
    last = np.flatnonzero(rows.last)
    first = np.concatenate(([0], last[:-1] + 1))
    look = Look(torch.from_numpy(rows.features))
    dealt = look.count("dealt_in", 5).numpy() + 2
    memory = np.stack([look.seen("rival_read", 7, slot).numpy() for slot in range(5)]).max(axis=0)
    share = memory / 255.0
    # The first decision of each hand on the river, if there is one.
    river = (look.street == RIVER).numpy()
    hand = np.cumsum(np.concatenate(([0], rows.last[:-1] != 0)))
    begins = river & np.concatenate(([True], ~river[:-1] | (hand[1:] != hand[:-1])))
    there = np.flatnonzero(begins)
    opponents, pot = np.zeros(len(first)), np.zeros(len(first))
    opponents[hand[there]] = look.count("live_opponents", 5).numpy()[there] + 1

    def blinds(name: str, which: int = 0) -> np.ndarray:
        return np.expm1(look.seen(name, 0, which).numpy()[there] / 255.0 * math.log(451.0))

    bets = sum(blinds("rival_street_contribution", slot) for slot in range(5))
    pot[hand[there]] = np.maximum(blinds("pot_log") - bets, 1.0)
    return Hands(
        dealt=dealt[first],
        seen=np.rint(15.0 * share / np.maximum(1.0 - share, 1e-3))[first],
        gain=rows.result[first].astype(float),
        blind=blind_value(look)[first],
        opponents=opponents,
        pot=pot,
        stack=began_with(look)[first],
    )


def joined(parts: Sequence[Hands]) -> Hands:
    return Hands(
        **{
            name: np.concatenate([getattr(part, name) for part in parts])
            for name in Hands.__dataclass_fields__
        }
    )


def in_part(hands: Hands, where: np.ndarray, tournaments: float) -> dict[str, float]:
    """What the bot wins in some of its hands: big blinds per 100 of them, and in entries for
    each tournament, also of those that did not get there."""
    gain, money = hands.gain[where], hands.gain[where] * hands.blind[where]
    count = max(int(where.sum()), 1)
    return {
        "hands": int(where.sum()),
        "bb_per_100": 100.0 * float(gain.mean()) if where.any() else 0.0,
        "ci95": 196.0 * float(gain.std()) / math.sqrt(count) if where.any() else 0.0,
        "percent_of_entry": 100.0 * float(money.sum()) / tournaments,
        "percent_of_entry_ci95": 196.0 * float(money.std()) * math.sqrt(count) / tournaments
        if where.any()
        else 0.0,
    }


def by_players(hands: Hands, tournaments: float) -> dict[str, dict[str, float]]:
    return {f"{count}": in_part(hands, hands.dealt == count, tournaments) for count in range(2, 7)}


def by_stack(hands: Hands, tournaments: float) -> dict[str, dict[str, float]]:
    group = np.searchsorted(list(STACKS.values()), hands.stack)
    return {name: in_part(hands, group == place, tournaments) for place, name in enumerate(STACKS)}


def shown(parts: Mapping[str, Mapping[str, float]]) -> str:
    """In % of an entry, and in big blinds per 100 of those hands."""
    return "; ".join(
        f"{name} {part['percent_of_entry']:+.1f} ±{part['percent_of_entry_ci95']:.1f} % "
        f"({part['bb_per_100']:+.1f})"
        for name, part in parts.items()
    )
