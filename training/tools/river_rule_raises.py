#!/usr/bin/env python3
"""How much more a policy raises on the river because of a rule of ``river_rule.py``.

The rule only takes the fold away. What the policy would have folded goes to its other
actions in the proportion in which it already chose them, so a decision that folded with
probability f and raised with r now raises with r / (1 - f): f * r / (1 - f) more often.
The rest of f becomes calls. Here that is counted where it happens:

    python training/tools/river_rule_raises.py bot=<checkpoint> --rival rival=<snapshot>
    python training/tools/river_rule_raises.py bot=<checkpoint>

The first command seats five copies of the bot and the rival, and the second six copies of
the bot. The bot plays whole tournaments with the rule, as if its code had it: the first
one, or the one that ``--river-rule`` names. Every decision in which the rule forbids the
fold is noted with what the policy wanted before. A bet is measured in pots as the rule
does, and a hand by the share of all hands it beats.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import Player, load_policy, named_path  # noqa: E402
from pokerlab_training.selfplay.network import (  # noqa: E402
    ILLEGAL_LOGIT,
    half_precision,
    legal_mask,
)
from pokerlab_training.selfplay.river_rule import (  # noqa: E402
    FOLD,
    RIVER,
    RULES,
    forbidden_folds,
)
from pokerlab_training.selfplay.simulator import IDLE, Lineup, Simulator  # noqa: E402

CALL, ALL_IN = 1, 9
BOT, RIVAL = 0, 1
HANDS = (0.0, 0.5, 0.73, 0.8, 0.9, 1.01)
BETS = (0.0, 0.24, 0.45, 0.7, 0.95, 1.2, 1.75, 2.5, 5.0, 10.0, math.inf)
"""The bot bets 1/3, 1/2, 3/4, 1, 1.5 or 2 pots, or all its chips; a raise can cost anything.
The first rule is only about the last six, and about the last three groups of hands."""
FOLDS = (0.0, 0.5, 0.9, 0.99, 1.01)
"""How sure the fold was. Of an almost certain one, little is known about what comes next."""
COLUMNS = (
    *("beats", "bet", "forbidden", "can_raise"),
    *("fold", "call", "raise", "more", "more_all_in"),
)


def rule_effect(logits: Tensor, forbidden: Tensor) -> tuple[Tensor, Tensor]:
    """The logits that are played, and for every decision the probabilities of folding,
    calling and raising before the rule, and how much more it raises, and goes all in,
    with the rule."""
    before = logits.softmax(dim=-1)
    played = logits.clone()
    played[forbidden, FOLD] = ILLEGAL_LOGIT
    after = played.softmax(dim=-1)
    raises = before[:, CALL + 1 :].sum(dim=-1)
    more = after[:, CALL + 1 :].sum(dim=-1) - raises
    all_in = after[:, ALL_IN] - before[:, ALL_IN]
    wanted = torch.stack((before[:, FOLD], before[:, CALL], raises, more, all_in), dim=-1)
    return played, wanted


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
) -> tuple[np.ndarray, dict[str, float]]:
    """One row of ``COLUMNS`` for every answer of the bot to a bet the rule is about, and
    how much the bot played: its hands, and its raises in answer to any bet on the river."""
    lineup = Lineup((BOT,) * 6) if rival is None else Lineup((RIVAL, *((BOT,) * 5)))
    players = {BOT: bot} if rival is None else {BOT: bot, RIVAL: rival}
    each = math.ceil(tournaments / tables)
    tables = math.ceil(tournaments / each)
    noise = torch.Generator().manual_seed(seed)
    noted: list[Tensor] = []
    played = {"river_answers": 0.0, "river_raises": 0.0}
    with Simulator(
        [lineup], tables=tables, threads=threads, seed=seed, collect=False, quota=each
    ) as simulator:
        at = list(simulator.feature_names).index
        masks = forbidden_folds(simulator.feature_names, rule)
        river, to_call = at("street[0]") + RIVER, at("to_call_log[0]")
        strength, pot_odds = at("strength[0]"), at("pot_odds[0]")
        features = torch.from_numpy(simulator.features)
        actions = np.empty(tables, dtype=np.uint8)
        ignored = np.zeros(tables, dtype=np.float32)
        while np.any(simulator.policy != IDLE):
            for slot, network in players.items():
                selected = np.flatnonzero(simulator.policy == slot)
                if len(selected) == 0:
                    continue
                shown = features[torch.from_numpy(selected)]
                with half_precision():
                    logits = network(shown).float()
                if slot == BOT:
                    asked, forbidden = masks(shown)
                    logits, wanted = rule_effect(logits, forbidden)
                    answers = (shown[:, river] > 0) & (shown[:, to_call] > 0)
                    played["river_answers"] += float(answers.sum())
                    # What it raised before the rule and what the rule adds to that.
                    played["river_raises"] += float(wanted[answers, 2:4].sum())
                    if asked.any():
                        odds = shown[asked, pot_odds].double()
                        about = (
                            shown[asked, strength].double() / 255,
                            odds / (255 - 2 * odds).clamp(min=0.01),
                            forbidden[asked].double(),
                            legal_mask(shown[asked])[:, CALL + 1 :].any(dim=-1).double(),
                        )
                        noted.append(torch.cat((torch.stack(about, dim=-1), wanted[asked]), dim=-1))
                logits = logits - torch.empty_like(logits).exponential_(generator=noise).log_()
                actions[selected] = logits.argmax(dim=-1).numpy()
            simulator.step(actions, ignored)
        if simulator.illegal_actions:
            raise RuntimeError("a policy chose an illegal action")
        tally = simulator.tally(simulator.tallies(), 0, BOT)
    seats = lineup.codes.count(BOT)
    played |= {"hands": tally["hands"], "tournaments": tally["tournaments"] / seats}
    rows = torch.cat(noted).numpy() if noted else np.empty((0, len(COLUMNS)))
    return rows, played


def summary(rows: np.ndarray, hands: float) -> dict[str, float]:
    """Of some decisions in which the rule forbids the fold. The margin is of 95 %, as if
    the hands had no more of these decisions than they happened to have."""
    fold, call, raises, more, all_in = rows.T[4:]
    cases = len(rows)
    each = 100 / hands
    margin = 1.96 * float(more.std()) * cases**0.5 * each if cases else math.nan
    return {
        "cases": cases,
        "per_100_hands": cases * each,
        "fold": float(fold.mean()) if cases else math.nan,
        "call": float(call.mean()) if cases else math.nan,
        "raise": float(raises.mean()) if cases else math.nan,
        "more": float(more.mean()) if cases else math.nan,
        "folds_less_per_100_hands": float(fold.sum()) * each,
        "raises_more_per_100_hands": float(more.sum()) * each,
        "raises_more_margin": margin,
        "all_in_more_per_100_hands": float(all_in.sum()) * each,
    }


def groups(rows: np.ndarray) -> dict[tuple[str, ...], np.ndarray]:
    """The decisions in which the rule forbids the fold, apart by whether a raise is legal,
    and each of the two by the hand, by the bet and by how sure the fold was."""
    beats, bet, forbidden, can_raise, fold = rows.T[:5]
    # A hand that beats 73 % is seen as 186 parts of 255, which is a little less.
    beats = np.rint(255 * beats)
    fires = forbidden > 0
    chosen = {("all",): fires}
    for title, some in (("a raise is legal", can_raise > 0), ("no raise is legal", can_raise == 0)):
        some = fires & some
        chosen[title,] = some
        for low, high in zip(HANDS, HANDS[1:]):
            name = f"hand beats {100 * low:.0f} to {min(100 * high, 100):.0f} %"
            chosen[title, name] = some & (beats >= round(255 * low)) & (beats < round(255 * high))
        for low, high in zip(BETS, BETS[1:]):
            size = f"{low:g} pots or more" if high == math.inf else f"{low:g} to {high:g} pots"
            chosen[title, f"bet of {size}"] = some & (bet >= low) & (bet < high)
        for low, high in zip(FOLDS, FOLDS[1:]):
            share = f"{100 * low:.0f} % up"
            if high <= 1:
                share = f"{100 * low:.0f} to {100 * high:.0f} %"
            chosen[title, f"it folded {share}"] = some & (fold >= low) & (fold < high)
    return {name: rows[mask] for name, mask in chosen.items()}


def report(rows: np.ndarray, played: Mapping[str, float], rule: str = RULES[0]) -> str:
    hands = played["hands"]
    bets = "a bet of 0.95 pots or more" if rule == RULES[0] else "a bet of any size"
    asked, fires = len(rows), int((rows[:, 2] > 0).sum())
    lines = [
        f"{played['tournaments']:,.0f} tournaments, {hands:,.0f} hands of the bot",
        f"The river, one opponent, and {bets} to answer:"
        f" {asked:,d} decisions, {100 * asked / hands:.3f} per 100 hands",
        f"The rule forbids the fold in {fires:,d} of them, {100 * fires / hands:.3f} per 100 hands",
        "",
        f"  {'':28s}{'cases':>8s}{'per 100':>9s}{'fold, %':>9s}{'call, %':>9s}{'raise, %':>10s}"
        f"{'raises more, %':>16s}{'folds less':>12s}{'raises more':>13s}{'all-in more':>13s}",
        f"  {'':28s}{'':>8s}{'hands':>9s}{'before the rule':>28s}{'':>16s}"
        f"{'per 100 hands':>38s}",
    ]
    for name, some in groups(rows).items():
        row = summary(some, hands)
        if row["cases"]:
            title = "  " * (len(name) - 1) + name[-1]
            line = f"  {title:28s}{row['cases']:8,d}{row['per_100_hands']:9.3f}"
            line += (
                f"{100 * row['fold']:9.1f}{100 * row['call']:9.1f}{100 * row['raise']:10.1f}"
                f"{100 * row['more']:16.2f}{row['folds_less_per_100_hands']:12.4f}"
                f"{row['raises_more_per_100_hands']:13.4f}{row['all_in_more_per_100_hands']:13.4f}"
            )
            lines.append(line)
    answers, raises = played["river_answers"], played["river_raises"]
    lines += [
        "",
        f"In answer to any bet on the river the bot raises {100 * raises / hands:.3f} times per"
        f" 100 hands with the rule ({100 * raises / max(answers, 1):.1f} % of"
        f" {100 * answers / hands:.2f} answers).",
    ]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named_path, "metavar": "[NAME=]PATH"}
    parser.add_argument("policy", **which, help="checkpoint or snapshot of the bot")
    parser.add_argument("--rival", **which, help="policy for one seat; without it, six bots")
    parser.add_argument("--river-rule", choices=RULES, default=RULES[0])
    parser.add_argument("--tournaments", type=int, default=20_000)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--json", type=Path, help="save the numbers")
    options = parser.parse_args()
    torch.set_num_threads(options.threads)
    name, path = options.policy
    rival_name, rival = None, None
    if options.rival:
        rival_name, rival_path = options.rival
        rival = load_policy(rival_path)[0]
    rows, played = note(
        load_policy(path)[0],
        rival,
        rule=options.river_rule,
        tournaments=options.tournaments,
        threads=options.threads,
        seed=options.seed,
    )
    seats = f"five copies and {rival_name}" if rival_name else "six copies"
    print(f"{name} with {options.river_rule}, {seats}")
    print(report(rows, played, options.river_rule))
    if options.json:
        saved = {
            "bot": name,
            "rival": rival_name,
            "river_rule": options.river_rule,
            "seed": options.seed,
            "played": played | {"asked": len(rows)},
            "groups": {
                ": ".join(title): {
                    # Nothing is known of a group without cases, and JSON has no word for that.
                    key: None if math.isnan(value) else value
                    for key, value in summary(some, played["hands"]).items()
                }
                for title, some in groups(rows).items()
            },
        }
        options.json.parent.mkdir(parents=True, exist_ok=True)
        options.json.write_text(json.dumps(saved, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
