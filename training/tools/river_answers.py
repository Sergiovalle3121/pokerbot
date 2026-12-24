#!/usr/bin/env python3
"""How a policy answers bets on the river, and what calling them would have earned.

Counting habits next to Pluribus does not show what a trained rival does to the bot: it
bets several times the pot on the river, which professionals hardly ever do, and the bot
folds too much. Here both hands are known, so the answer has a price:

    python training/tools/river_answers.py rival=<rival> --others bot=<checkpoint>
    python training/tools/river_answers.py bot=<checkpoint>
    python training/tools/river_answers.py rival=<rival> --others bot=<checkpoint> --rule 60

The first command prints how five copies of the bot answer the first policy, and the
second how six copies answer each other. ``--rule 60`` plays whole tournaments twice, the
second time with one rule added to the five bots: against a single opponent who bets more
than 125 % of the pot on the river, they never fold a hand that beats 60 % of all hands.
If the first policy stops winning, that fold was what it lived on.

The hands are those of ``bot_habits.py``: first blind level, nobody out, 50 to 100 big
blinds. Amounts are chips, in big blinds, not prizes.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable
from functools import partial
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

from bot_habits import BIG_BLIND, FOLD, HANDS_PER_LEVEL, Table, first_level

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import load_policy, named_path, play  # noqa: E402
from pokerlab_training.selfplay.network import ILLEGAL_LOGIT, Policy  # noqa: E402
from pokerlab_training.selfplay.simulator import Lineup, Simulator  # noqa: E402

RIVER = 3
SIZES = (0.0, 0.45, 0.9, 1.3, 2.5, 5.0, 10.0, np.inf)
HANDS = (0.0, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01)
BIG_BET = 1.25


class RiverTable(Table):
    """Notes every answer to a bet or raise on the river between two players."""

    def __init__(self, *arguments: object, answers: list[tuple]) -> None:
        super().__init__(*arguments)
        self.answers = answers
        self.held = [0.0] * 6

    def act(self, shown: dict[str, list], row: int, code: int, action: int) -> None:
        hand = self.hand
        if hand is not None and hand.street == RIVER and not hand.over:
            seat = hand.waiting[0]
            own = shown["strength"][row]
            if hand.raises > 0 and len(hand.live) == 2:
                bettor = hand.aggressor
                extra = hand.bet - hand.put[seat] - hand.to_call  # goes back to the bettor
                self.answers.append(
                    (
                        code,
                        self.codes[bettor],
                        action != FOLD,
                        hand.to_call / BIG_BLIND,
                        (hand.pot - extra) / BIG_BLIND,
                        hand.pot_before_bet / BIG_BLIND,
                        hand.bluff_needs / 100,
                        own,
                        self.held[bettor],
                    )
                )
            self.held[seat] = own
        super().act(shown, row, code, action)


def spread(values: np.ndarray) -> float:
    return 1.96 * values.std() / max(len(values), 1) ** 0.5


def report(answers: np.ndarray, hands: int) -> str:
    """``hands`` is how many the bettor was dealt; a weak one beats less than half of all."""
    stays, price, pot, before, needs, own, held = answers.T
    stays = stays > 0
    # Folding is worth nothing here. The hands are compared by the share of all hands that
    # each one beats, which orders them as a showdown does, except for almost equal ones.
    call = np.where(own > held, pot, np.where(own < held, -price, (pot - price) / 2))
    wins = np.where(own == held, 0.5, own > held)
    bluff = np.where(stays, -before * needs / (1 - needs), before)
    size = needs / (1 - needs)
    each = 100 * len(answers) / hands
    lines = [f"{len(answers):,} answers, {each:.1f} per 100 hands of the bettor"]
    lines.append(
        f"\n  {'size, in pots':18s}{'cases':>8s}{'folds, %':>16s}{'a bluff needs, %':>18s}"
        f"{'a bluff earns, bb':>19s}{'weak hands, %':>15s}"
    )
    for low, high in zip(SIZES, SIZES[1:]):
        some = (size >= low) & (size < high)
        if some.sum() >= 50:
            folds = ~stays[some]
            lines.append(
                f"  {f'{low:g} to {high:g}':18s}{some.sum():8,d}"
                f"{f'{100 * folds.mean():.1f} ±{100 * spread(folds):.1f}':>16s}"
                f"{100 * needs[some].mean():18.1f}"
                f"{f'{bluff[some].mean():+.2f} ±{spread(bluff[some]):.2f}':>19s}"
                f"{100 * (held[some] < 0.5).mean():15.1f}"
            )
    lines.append(
        f"\n  {'own hand beats, %':18s}{'cases':>8s}{'folds, %':>16s}{'a call needs, %':>18s}"
        f"{'would win, %':>19s}{'a call earns, bb':>20s}"
    )
    for low, high in zip(HANDS, HANDS[1:]):
        some = (own >= low) & (own < high)
        if some.sum() >= 50:
            folds = ~stays[some]
            lines.append(
                f"  {f'{100 * low:.0f} to {min(100 * high, 100):.0f}':18s}{some.sum():8,d}"
                f"{f'{100 * folds.mean():.1f} ±{100 * spread(folds):.1f}':>16s}"
                f"{100 * (price[some] / (pot[some] + price[some])).mean():18.1f}"
                f"{100 * wins[some].mean():19.1f}"
                f"{f'{call[some].mean():+.2f} ±{spread(call[some]):.2f}':>20s}"
            )
    # The limit is chosen on half of the cases and measured on the others. A raise counts
    # as a call, because what would have come after it is not known.
    chosen = np.arange(len(answers)) % 2 == 0
    limits = np.arange(0.0, 1.05, 0.05)
    best = max(limits, key=lambda limit: np.where(own >= limit, call, 0.0)[chosen].mean())
    gain = (np.where(own >= best, call, 0.0) - np.where(stays, call, 0.0))[~chosen]
    lines.append(
        f"\n  Calling with whatever beats {100 * best:.0f} % of all hands, and nothing else,"
        f" would earn {gain.mean() * each:+.0f} ±{spread(gain) * each:.0f} big blinds more"
        " per 100 hands of the bettor."
    )
    return "\n".join(lines)


def with_rule(policy: Policy, names: list[str], beats: float) -> Callable[[Tensor], Tensor]:
    """The policy, but it does not fold decent hands to a very big bet on the river."""
    at = names.index
    odds = round(255 * BIG_BET / (1 + 2 * BIG_BET))

    def play_with_rule(features: Tensor) -> Tensor:
        logits = policy(features).float()
        river = features[:, at("street[0]") + RIVER] > 0
        alone = features[:, at("live_opponents[0]")] > 0
        big = (features[:, at("to_call_log[0]")] > 0) & (features[:, at("pot_odds[0]")] >= odds)
        decent = features[:, at("strength[0]")] >= round(255 * beats)
        logits[river & alone & big & decent, FOLD] = ILLEGAL_LOGIT
        return logits

    return play_with_rule


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named_path, "metavar": "[NAME=]PATH"}
    parser.add_argument("policy", **which, help="checkpoint or snapshot; the one who bets")
    parser.add_argument("--others", **which, help="policy for the other five seats, who answer")
    parser.add_argument("--rule", type=float, metavar="PERCENT", help="see above; needs --others")
    parser.add_argument("--tournaments", type=int, default=12_000)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--seed", type=int, default=1)
    arguments = parser.parse_args()
    if arguments.rule is not None and not arguments.others:
        parser.error("--rule needs --others")
    torch.set_num_threads(arguments.threads)
    name, path = arguments.policy
    policy = load_policy(path)[0]
    others_name, others = name, policy
    if arguments.others:
        others_name, path = arguments.others
        others = load_policy(path)[0]

    if arguments.rule is not None:
        with Simulator([Lineup((0,) * 6)], tables=1, threads=1, seed=1, collect=False) as simulator:
            names = list(simulator.feature_names)
        seats = {
            f"among five {others_name}": Lineup((0, 1, 1, 1, 1, 1)),
            f"among five {others_name} with the rule": Lineup((0, 2, 2, 2, 2, 2)),
        }
        results = play(
            {0: policy, 1: others, 2: with_rule(others, names, arguments.rule / 100)},
            seats,
            tournaments=arguments.tournaments,
            threads=arguments.threads,
            seed=arguments.seed,
        )
        for title, row in results.items():
            print(
                f"{name} {title:36s}{row['tournaments']:8,.0f} tournaments, return"
                f" {100 * row['roi']:+.1f} % ±{100 * row['roi_ci95']:.1f}"
            )
        return

    answers: list[tuple] = []
    habits = first_level(
        [policy, others] if arguments.others else [policy],
        tournaments=arguments.tournaments,
        hands=(1, HANDS_PER_LEVEL),
        depth=(50, 100),
        threads=arguments.threads,
        seed=arguments.seed,
        table=partial(RiverTable, answers=answers),
    )
    table = np.array(answers, dtype=float)
    if arguments.others:
        table = table[(table[:, 0] == 1) & (table[:, 1] == 0)]
    hands = sum(habits[0].rows["enters before the flop"].values())
    print(f"How {others_name} answers the bets and raises of {name} on the river, two players")
    print(report(table[:, 2:], hands))


if __name__ == "__main__":
    main()
