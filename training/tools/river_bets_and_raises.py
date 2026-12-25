#!/usr/bin/env python3
"""How a policy answers bets and raises on the river, and what each rule does to both.

The rules of ``river_rule.py`` measure a raise like a bet: by its price, in pots as they are
once the last bet is called. But who raises puts in that call too, so he needs more folds,
and who is raised has already bet, so his hands are others. Here the answers are told apart:

    python training/tools/river_bets_and_raises.py bot=<checkpoint> --rival rival=<snapshot>
    python training/tools/river_bets_and_raises.py bot=<checkpoint>

The first command seats five copies of the bot and the rival, and counts only the answers to
the rival, not those of one copy to another. The second seats six copies and counts them all.
The bot plays whole tournaments with the first rule, or with the one that ``--river-rule``
names, and the tables say how often it would fold those same decisions without a rule and
with each of them. The hands of both are known, so calling has a price:
the last columns are what the bot earns by calling with the hands that it would fold and
that the second rule makes it play, instead of folding them. Amounts are chips, in big
blinds, not prizes, and only two players are left in every hand that is counted.
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import Player, load_policy, named_path  # noqa: E402
from pokerlab_training.selfplay.network import ILLEGAL_LOGIT, half_precision  # noqa: E402
from pokerlab_training.selfplay.river_rule import (  # noqa: E402
    FOLD,
    RIVER,
    RULES,
    forbidden_folds,
    limits,
    river_duels,
)
from pokerlab_training.selfplay.simulator import IDLE, Lineup, Simulator  # noqa: E402

BOT, RIVAL = 0, 1
SIZES = (0.0, 0.24, 0.45, 0.7, 0.95, 1.3, 2.5, math.inf)
COLUMNS = ("raises", "odds", "strength", "held", "fold", "price", "pot", "needs")
"""How many bets and raises there are to answer, the two inputs that the rules read, the hand
of who made the last one, how often the bot folds without a rule, what it costs to call, the
pot that it can win, and how often a bluff has to win at once, all three with that bet in."""


def big_blinds(column: np.ndarray) -> np.ndarray:
    """What an input that ends in ``_log`` stands for."""
    return np.expm1(column / 255 * math.log(451.0))


@torch.inference_mode()
def note(
    bot: Player,
    rival: Player | None,
    *,
    rule: str = RULES[0],
    tournaments: int,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
) -> tuple[np.ndarray, float]:
    """One row of ``COLUMNS`` for every answer of the bot on the river to the rival, if nobody
    else is left, and the hands that the rival played. Without one, the same of six bots."""
    bettor = BOT if rival is None else RIVAL
    lineup = Lineup((bettor, *((BOT,) * 5)))
    players = {BOT: bot} if rival is None else {BOT: bot, RIVAL: rival}
    each = math.ceil(tournaments / tables)
    tables = math.ceil(tournaments / each)
    noise = torch.Generator().manual_seed(seed)
    noted: list[np.ndarray] = []
    with Simulator(
        [lineup], tables=tables, threads=threads, seed=seed, collect=False, quota=each
    ) as simulator:
        names = list(simulator.feature_names)
        at = names.index
        masks, duels = forbidden_folds(names, rule), river_duels(names)
        shown = simulator.features
        # Of the last bet or raise of every table: whose it is, his hand and what he had put in.
        whose, held, already = np.zeros(tables), np.zeros(tables), np.zeros(tables)
        actions = np.empty(tables, dtype=np.uint8)
        ignored = np.zeros(tables, dtype=np.float32)
        while np.any(simulator.policy != IDLE):
            for slot, network in players.items():
                selected = np.flatnonzero(simulator.policy == slot)
                if len(selected) == 0:
                    continue
                features = torch.from_numpy(shown[selected])
                with half_precision():
                    logits = network(features).float()
                if slot == BOT:
                    asked = duels(features) & (features[:, at("to_call_log[0]")] > 0)
                    asked &= torch.from_numpy(whose[selected] == bettor)
                    if asked.any():
                        rows, table = shown[selected[asked.numpy()]], selected[asked.numpy()]
                        price = big_blinds(rows[:, at("to_call_log[0]")])
                        pot = big_blinds(rows[:, at("pot_log[0]")])
                        put = big_blinds(rows[:, at("street_contribution_log[0]")])
                        raises = at("raises_this_street[0]")
                        noted.append(
                            np.column_stack(
                                (
                                    rows[:, raises : raises + 4].argmax(axis=1),
                                    rows[:, at("pot_odds[0]")],
                                    rows[:, at("strength[0]")],
                                    held[table],
                                    logits[asked].softmax(dim=-1)[:, FOLD].double().numpy(),
                                    price,
                                    pot,
                                    (put + price - already[table]) / pot,
                                )
                            )
                        )
                    logits[masks(features)[1], FOLD] = ILLEGAL_LOGIT
                logits = logits - torch.empty_like(logits).exponential_(generator=noise).log_()
                actions[selected] = logits.argmax(dim=-1).numpy()
            river = (simulator.policy != IDLE) & (shown[:, at("street[0]") + RIVER] > 0)
            bets = np.flatnonzero(river & (actions > 1))
            whose[bets] = simulator.policy[bets]
            held[bets] = shown[bets, at("strength[0]")]
            already[bets] = big_blinds(shown[bets, at("street_contribution_log[0]")])
            simulator.step(actions, ignored)
        if simulator.illegal_actions:
            raise RuntimeError("a policy chose an illegal action")
        hands = simulator.tally(simulator.tallies(), 0, bettor)["hands"]
    return np.concatenate(noted) if noted else np.empty((0, len(COLUMNS))), hands


def summary(rows: np.ndarray, hands: float) -> dict[str, float]:
    """Of some answers. The margins are of 95 %, as if no two came from the same hand."""
    _, odds, strength, held, fold, price, pot, needs = rows.T
    folds = {
        rule: np.where(strength >= limits(rule)[odds.astype(int)], 0.0, fold) for rule in RULES
    }
    second = folds[RULES[1]]
    played = fold - second
    call = np.where(strength > held, pot, np.where(strength < held, -price, (pot - price) / 2))
    earned = float((played * call).sum() / max(played.sum(), 1e-9))
    away = played * (call - earned)
    return {
        "per_100_hands": 100 * len(rows) / hands,
        "folds": fold.mean(),
        **{rule: values.mean() for rule, values in folds.items()},
        "needs": needs.mean(),
        "short_of_needs": (needs - second).mean(),
        "short_margin": 1.96 * (needs - second).std() / len(rows) ** 0.5,
        "earned": earned,
        "earned_margin": 1.96 * float((away**2).sum()) ** 0.5 / max(played.sum(), 1e-9),
        "earned_per_100_hands": 100 * float((played * call).sum()) / hands,
    }


def report(rows: np.ndarray, hands: float) -> str:
    size = rows[:, 1] / np.maximum(255 - 2 * rows[:, 1], 0.01)
    lines = [f"{len(rows):,} answers, {hands:,.0f} hands of who bets"]
    for title, group in (("bets", rows[:, 0] == 1), ("raises", rows[:, 0] > 1)):
        lines += [
            "",
            f"  {f'answers to {title}, pots':24s}{'cases':>8s}{'per 100':>9s}"
            f"{'folds, %':>10s}{'v1, %':>8s}{'v2, %':>8s}{'bluff needs, %':>16s}"
            f"{'v2 short of it':>16s}{'called instead, bb':>20s}{'per 100':>9s}",
        ]
        parts = [(f"{low:g} to {high:g}", low, high) for low, high in zip(SIZES, SIZES[1:])]
        for name, low, high in (*parts, ("less than 0.95", 0.0, 0.95), ("0.95 or more", 0.95, math.inf)):
            some = rows[group & (size >= low) & (size < high)]
            if len(some) >= 30:
                row = summary(some, hands)
                short = f"{100 * row['short_of_needs']:+.1f} ±{100 * row['short_margin']:.1f}"
                earned = f"{row['earned']:+.2f} ±{row['earned_margin']:.2f}"
                lines.append(
                    f"  {name:24s}{len(some):8,d}{row['per_100_hands']:9.3f}{100 * row['folds']:10.1f}"
                    f"{100 * row[RULES[0]]:8.1f}{100 * row[RULES[1]]:8.1f}{100 * row['needs']:16.1f}"
                    f"{short:>16s}{earned:>20s}{row['earned_per_100_hands']:+9.2f}"
                )
    lines += ["", "  The second rule is shown here as if it was also about raises below 0.95 pots."]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named_path, "metavar": "[NAME=]PATH"}
    parser.add_argument("policy", **which, help="checkpoint or snapshot of the bot")
    parser.add_argument("--rival", **which, help="policy for one seat; without it, six bots")
    parser.add_argument("--river-rule", choices=RULES, default=RULES[0])
    parser.add_argument("--tournaments", type=int, default=12_000)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    name, path = options.policy
    rival_name, rival = None, None
    if options.rival:
        rival_name, rival_path = options.rival
        rival = load_policy(rival_path)[0]
    seats = f"five copies and {rival_name}" if rival_name else "six copies"
    print(f"{name} with {options.river_rule}, {seats}")
    rows, hands = note(
        load_policy(path)[0],
        rival,
        rule=options.river_rule,
        tournaments=options.tournaments,
        threads=options.threads,
        seed=options.seed,
    )
    print(report(rows, hands))


if __name__ == "__main__":
    main()
