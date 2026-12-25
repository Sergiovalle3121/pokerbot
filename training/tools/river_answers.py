#!/usr/bin/env python3
"""How a policy answers bets on the river, and what calling them would have earned.

Counting habits next to Pluribus does not show what a trained rival does to the bot: it
bets several times the pot on the river, which professionals hardly ever do, and the bot
folds too much. Here both hands are known, so the answer has a price:

    python training/tools/river_answers.py rival=<rival> --others bot=<checkpoint>
    python training/tools/river_answers.py bot=<checkpoint>
    python training/tools/river_answers.py rival=<rival> --others bot=<checkpoint> --rule 60
    python training/tools/river_answers.py rival=<rival> --others bot=<bot> \\
        --others-river-rule river_rule.v2

The first command prints how five copies of the bot answer the first policy, and the
second how six copies answer each other. ``--rule 60`` plays whole tournaments twice, the
second time with one rule added to the five bots: against a single opponent who bets more
than 125 % of the pot on the river, they never fold a hand that beats 60 % of all hands.
If the first policy stops winning, that fold was what it lived on. ``--rule size`` is the
one to learn from: what a hand has to beat grows with the bet, so they do not call too much.

That is the first rule of ``river_rule.py``. With ``--others-river-rule`` the five bots play
the counted hands with one of them, as if their code had it, and the tables show what is left
to win from them; ``--river-rule`` does the same for the first policy.

The hands are those of ``bot_habits.py``: first blind level, nobody out, 50 to 100 big
blinds. Amounts are chips, in big blinds, not prizes.
"""

from __future__ import annotations

import argparse
import sys
from functools import partial
from pathlib import Path

import numpy as np
import torch

from bot_habits import BIG_BLIND, CALL, FOLD, HANDS_PER_LEVEL, Table, first_level, load_players

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import named_path, play  # noqa: E402
from pokerlab_training.selfplay.river_rule import RIVER, RULES, with_rule  # noqa: E402
from pokerlab_training.selfplay.simulator import Lineup, feature_names  # noqa: E402

SIZES = (0.0, 0.45, 0.9, 1.3, 2.5, 5.0, 10.0, np.inf)
COSTS = (0.0, 0.45, 0.7, 0.95, 1.3, 2.5, 5.0, 10.0, np.inf)
"""The river rule is about answers that cost 0.95 pots or more."""
HANDS = (0.0, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01)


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
                        action > CALL,
                    )
                )
            self.held[seat] = own
        super().act(shown, row, code, action)


def spread(values: np.ndarray) -> float:
    return 1.96 * values.std() / max(len(values), 1) ** 0.5


def bets_earned(answers: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """What each bet or raise cost to answer, in pots as the river rule measures it, and
    what it earned the bettor, in big blinds, with the hands that both had.

    It is compared with not making it: showing the hands down for the pot as it was or,
    for a raise, calling instead. A fold earns that pot to a bettor who would have lost
    it, and nothing to one who would have won it anyway. A call earns its price to the
    better hand. A raise in answer counts as a call, as everywhere here.
    """
    stays, price, pot, before, needs, own, held = answers.T[:7]
    ahead = np.sign(held - own)
    # What the bettor put in and the other can match; in a raise, part of it only called.
    called_first = np.maximum(before * needs / (1 - needs) - price, 0.0)
    earned = np.where(stays > 0, ahead * price, (1 - ahead) / 2 * (before + called_first))
    return price / np.maximum(pot - price, 1e-9), earned


def report(answers: np.ndarray, hands: int) -> str:
    """``hands`` is how many the bettor was dealt; a weak one beats less than half of all."""
    stays, price, pot, before, needs, own, held, raises = answers.T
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
    cost, earned = bets_earned(answers)
    lines.append(
        "\n  What the bets earned, in big blinds per 100 hands of the bettor, next to not"
        " making them"
        f"\n  {'answer costs, pots':18s}{'cases':>8s}{'per 100 hands':>15s}{'weak hands, %':>15s}"
        f"{'folds, %':>10s}{'raises, %':>11s}{'when called':>13s}{'when folded to':>16s}"
        f"{'in all':>16s}"
    )
    for low, high in (*zip(COSTS, COSTS[1:]), (COSTS[0], COSTS[-1])):
        some = (cost >= low) & (cost < high)
        if some.sum() >= 50:
            total, margin = earned[some].sum(), spread(earned[some]) * some.sum()
            lines.append(
                f"  {'any' if (low, high) == (COSTS[0], COSTS[-1]) else f'{low:g} to {high:g}':18s}"
                f"{some.sum():8,d}{100 * some.sum() / hands:15.2f}"
                f"{100 * (held[some] < 0.5).mean():15.1f}"
                f"{100 * (~stays[some]).mean():10.1f}{100 * raises[some].mean():11.1f}"
                f"{100 * earned[some & stays].sum() / hands:+13.2f}"
                f"{100 * earned[some & ~stays].sum() / hands:+16.2f}"
                f"{f'{100 * total / hands:+.2f} ±{100 * margin / hands:.2f}':>16s}"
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named_path, "metavar": "[NAME=]PATH"}
    parser.add_argument("policy", **which, help="checkpoint or snapshot; the one who bets")
    parser.add_argument("--others", **which, help="policy for the other five seats, who answer")
    parser.add_argument("--rule", metavar="PERCENT|size", help="see above; needs --others")
    parser.add_argument(
        "--river-rule", choices=RULES, help="the policy plays with this rule of river_rule.py"
    )
    parser.add_argument("--others-river-rule", choices=RULES, help="the same for --others")
    parser.add_argument("--tournaments", type=int, default=12_000)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--seed", type=int, default=1)
    arguments = parser.parse_args()
    if arguments.rule is not None and not arguments.others:
        parser.error("--rule needs --others")
    if arguments.others_river_rule and not arguments.others:
        parser.error("--others-river-rule needs --others")
    if arguments.others_river_rule and arguments.rule is not None:
        parser.error("--rule already plays with and without a rule for --others")
    torch.set_num_threads(arguments.threads)
    named = [arguments.policy] + ([arguments.others] if arguments.others else [])
    rules = [arguments.river_rule, arguments.others_river_rule][: len(named)]
    players = load_players(named, rules)
    titles = [
        f"{name} with {rule}" if rule else name for (name, _), rule in zip(named, rules)
    ]
    name, others_name = titles[0], titles[-1]
    policy, others = players[0], players[-1]

    if arguments.rule is not None:
        rule = RULES[0] if arguments.rule == "size" else float(arguments.rule) / 100
        seats = {
            f"among five {others_name}": Lineup((0, 1, 1, 1, 1, 1)),
            f"among five {others_name} with the rule": Lineup((0, 2, 2, 2, 2, 2)),
        }
        results = play(
            {0: policy, 1: others, 2: with_rule(others, feature_names(), rule)},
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
        players,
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
