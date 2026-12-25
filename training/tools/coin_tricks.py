#!/usr/bin/env python3
"""What some simple tricks win from a policy before the river, or anywhere: a coin decides.

Five copies of a policy play with a sixth one that has tricks. In each hand it has one of them,
at random. The first time that it could use it and its network wants to do something else, it
tosses a coin. Heads, it does the trick, and again whenever it can in that hand. Tails, its
network plays the rest of the hand. So what the hands with heads win on average, less what
those with tails do, is what the trick wins each time that somebody uses it:

    python training/tools/coin_tricks.py entrenamiento/bot/checkpoint.pt --json tricks.json

The first one is not a trick: on the river, whatever the network would do if it was asked
again. It has to win nothing.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import load_policy, shape  # noqa: E402
from pokerlab_training.selfplay.hands import blind_value  # noqa: E402
from pokerlab_training.selfplay.network import FOLD, half_precision  # noqa: E402
from pokerlab_training.selfplay.people import (  # noqa: E402
    FLOP,
    HALF,
    MOST_OF_IT,
    RIVER,
    SMALLEST,
    Look,
)
from pokerlab_training.selfplay.river_rule import Player  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    Lineup,
    Rows,
    Simulator,
)

COPY = 1
Trick = Callable[[Look, Tensor, Tensor], tuple[Tensor, Tensor]]
"""From what is seen, what the network wants and what it would want if it was asked again:
where the trick can be used, and what it does there."""


def _raise(look: Look, where: Tensor, size: int) -> tuple[Tensor, Tensor]:
    """To the nearest smaller size that is legal, where there is one."""
    plays = look.size(size)
    return where & (plays >= SMALLEST), plays


def _another_draw(look: Look, wanted: Tensor, again: Tensor) -> tuple[Tensor, Tensor]:
    return look.street == RIVER, again


def _steals_from_the_button(look: Look, wanted: Tensor, again: Tensor) -> tuple[Tensor, Tensor]:
    three = look.count("dealt_in", 5) == 1
    first = (look.street == 0) & look.flag("position_from_button") & (look.raises == 0)
    return _raise(look, three & first & (wanted == FOLD), SMALLEST)


def _never_stops_betting(look: Look, wanted: Tensor, again: Tensor) -> tuple[Tensor, Tensor]:
    leads = look.flag("hero_raised", 0, 0) & look.leads
    return _raise(look, (look.street >= FLOP) & leads & look.free, MOST_OF_IT)


def _raises_the_first_bet(look: Look, wanted: Tensor, again: Tensor) -> tuple[Tensor, Tensor]:
    cheap = look.seen("call_share_of_stack") <= 0.25 * 255
    bet = (look.street == FLOP) & (look.raises == 1) & ~look.free
    return _raise(look, bet & cheap, HALF)


TRICKS: dict[str, Trick] = {
    "0. control: la red, otra vez": _another_draw,
    "1. con tres, sube al mínimo desde el botón en vez de retirarse": _steals_from_the_button,
    "2. subió y sigue apostando 75 % en cada ronda": _never_stops_betting,
    "3. sube a medio bote la primera apuesta del flop": _raises_the_first_bet,
}
FIELDS = ("trick", "heads", "players", "gain", "money")
"""Of each coin: which trick, how it fell, how many were dealt in, and what the hand won,
plus what was in the pot already, in big blinds and in entries."""


def draw(logits: Tensor, noise: torch.Generator) -> Tensor:
    return (logits - torch.empty_like(logits).exponential_(generator=noise).log_()).argmax(dim=-1)


def coins(rows: Rows) -> np.ndarray:
    """A line for each one that was tossed in some hands that have ended."""
    there = np.flatnonzero(rows.log_probability)
    ends = np.flatnonzero(rows.last)
    first = np.concatenate(([0], ends + 1))[np.searchsorted(ends, there)]
    look = Look(torch.from_numpy(rows.features[there]))
    put = np.expm1(look.seen("total_contribution_log").numpy() / 255 * math.log(451.0))
    mark = rows.log_probability[there]
    # What it had put in does not depend on the coin, and most of the luck is in it.
    gain = rows.result[there] + put
    return np.column_stack(
        (
            np.abs(mark) - 1,
            mark > 0,
            look.count("dealt_in", 5).numpy() + 2,
            gain,
            gain * blind_value(Look(torch.from_numpy(rows.features[first]))),
        )
    )


@torch.inference_mode()
def play(
    policy: Player,
    tricks: Mapping[str, Trick] = TRICKS,
    *,
    tournaments: int,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
) -> tuple[np.ndarray, float]:
    """The columns of ``FIELDS`` for every coin, and the hands that the one with tricks was
    dealt."""
    tables, each = shape(tournaments, tables)
    noise, random = torch.Generator().manual_seed(seed), np.random.default_rng(seed)
    hand, trick, coin = (np.zeros(tables, dtype=np.int64) for _ in range(3))
    actions = np.empty(tables, dtype=np.uint8)
    found: list[np.ndarray] = []
    lineup = Lineup((LEARNER, *(COPY,) * 5))
    with Simulator([lineup], tables=tables, threads=threads, seed=seed, quota=each) as simulator:
        while np.any(simulator.policy != IDLE):
            marks = np.zeros(tables, dtype=np.float32)
            asked = np.flatnonzero(simulator.policy != IDLE)
            features = torch.from_numpy(simulator.features[asked])
            with half_precision():
                logits = policy(features)
            logits = logits.float()
            wanted = draw(logits, noise)
            mine = np.flatnonzero(simulator.policy[asked] == LEARNER)
            table = asked[mine]
            dealt = simulator.hands()[table]
            new = table[hand[table] != dealt]
            hand[table] = dealt
            trick[new], coin[new] = random.integers(len(tricks), size=len(new)), 0
            look = Look(features[mine])
            instead = wanted[mine].clone()
            again = draw(logits[mine], noise)
            for number, answer in enumerate(tricks.values()):
                where, plays = answer(look, wanted[mine], again)
                where = where & torch.from_numpy((trick[table] == number) & (coin[table] >= 0))
                instead = torch.where(where, plays, instead)
            tossed = table[(instead != wanted[mine]).numpy() & (coin[table] == 0)]
            coin[tossed] = random.choice((-1, 1), size=len(tossed))
            marks[tossed] = coin[tossed] * (trick[tossed] + 1)
            wanted[mine] = torch.where(torch.from_numpy(coin[table] > 0), instead, wanted[mine])
            actions[asked] = wanted.numpy()
            if simulator.step(actions, marks):
                found.append(coins(simulator.take_rows()))
        if simulator.illegal_actions:
            raise RuntimeError("a trick chose an illegal action")
        hands = simulator.tally(simulator.tallies(), 0, LEARNER)["hands"]
    return np.concatenate(found), hands


def difference(rows: np.ndarray, field: str) -> tuple[float, float]:
    """What heads win more than tails, and its margin of 95 %."""
    heads, values = rows[:, 1] == 1, rows[:, FIELDS.index(field)]
    one, other = values[heads], values[~heads]
    if min(len(one), len(other)) < 2:
        return 0.0, math.inf
    error = math.sqrt(one.var() / len(one) + other.var() / len(other))
    return float(one.mean() - other.mean()), 1.96 * error


def report(rows: np.ndarray, hands: float, names: list[str]) -> tuple[str, dict[str, Any]]:
    """What a person reads, and the same for a file."""
    text, output = [], {}
    for number, name in enumerate(names):
        some = rows[rows[:, 0] == number]
        money, margin = difference(some, "money")
        gain, gain_margin = difference(some, "gain")
        often = 100 * len(names) * len(some) / hands
        players = {}
        for count in range(2, 7):
            part = some[some[:, 2] == count]
            if len(part) >= 100:
                value, error = difference(part, "money")
                players[str(count)] = {
                    "coins": len(part),
                    "percent_of_entry": 100 * value,
                    "ci95": 100 * error,
                }
        output[name] = {
            "coins": len(some),
            "times_per_100_hands": often,
            "percent_of_entry": 100 * money,
            "percent_of_entry_ci95": 100 * margin,
            "big_blinds": gain,
            "big_blinds_ci95": gain_margin,
            "by_players": players,
        }
        text.append(
            f"{name}: {100 * money:+.2f} ±{100 * margin:.2f} % de una entrada cada vez "
            f"({gain:+.2f} ±{gain_margin:.2f} ciegas), {often:.2f} veces por cada 100 manos; "
            f"{len(some):,} monedas"
        )
        if players:
            text.append(
                "    por jugadores vivos: "
                + "; ".join(
                    f"{count} {value['percent_of_entry']:+.2f} ±{value['ci95']:.2f}"
                    for count, value in players.items()
                )
            )
    return "\n".join(text), output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("policy", type=Path, help="checkpoint or snapshot of the bot")
    parser.add_argument("--tournaments", type=int, default=20_000)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    torch.set_num_threads(arguments.threads)
    policy, digest = load_policy(arguments.policy)
    rows, hands = play(
        policy,
        tournaments=arguments.tournaments,
        threads=arguments.threads,
        seed=arguments.seed,
    )
    text, output = report(rows, hands, list(TRICKS))
    print(text)
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        measured = {
            "options": json.loads(json.dumps(vars(arguments), default=str)),
            "sha256": digest,
            "hands": hands,
            "tricks": output,
        }
        text = json.dumps(measured, indent=2, ensure_ascii=False)
        arguments.json.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
