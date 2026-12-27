"""One network that plays the average of several versions of a run.

Self-play circles: each version closes the last leak and opens another. Here a
version drawn at random plays every seat, and one network learns the probabilities
of whoever is deciding. The positions come from that very play, so a version counts
where it really arrives. That is what averaging strategies means; averaging weights
is something else. If the run of ``start`` did not play tournaments (``--cash``), nor do they
here, and as many tables have an ante, unless ``--ante-share`` says how many. A version that never
saw one plays it badly, and the average would copy that: with ``--ante-versions 13`` only the last
13 sit where there is an ante, and all of them at the other tables. If the versions met people in
their run, they should also here, or the average forgets how to play against them: with
``--strangers flexible --strangers-share 0.5`` people sit at half of the tables, as in ``train.py``,
and nothing is learned from what they do.

``--river-rule`` teaches the network what the versions never learned: they play with a
rule of ``river_rule.py``, which does not fold good hands to a bet on the river. Among
themselves they hardly ever bet several pots there, as a rival does, so ``--river-bets``
makes them: that bet is not learned, only the answer to it.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections.abc import Iterator, Sequence
from dataclasses import replace
from pathlib import Path

import numpy as np
import torch

from .network import ACTION_COUNT, ILLEGAL_LOGIT, NetworkSpec, Policy, half_precision, legal_mask
from .people import ODD_SIZES
from .river_rule import FOLD, RULES, forbidden_folds, river_duels
from .simulator import OTHER_INPUTS, SEATS, Lineup, Simulator
from .strangers import KINDS, Strangers
from .train import ALONE_AMONG_STRANGERS, CASH_TABLES

BLOCK = 262_144
"""Positions played, then learned from once, in random order."""
SITTING = 4
"""Blocks before other versions sit down: changing in mid-hand blurs the average."""
BIG_BETS = (0.0,) * 6 + (1.0, 1.0, 1.0, 3.0)
"""How a bet made for practice is drawn: a pot, a pot and a half, two pots or, half of the
times that it can be, all the chips, which is the only way to bet more than two pots."""
ANTES = tuple(0.1 ** (0.95 - 0.1 * size) for size in range(10))
"""In big blinds, spread like those that the simulator draws for practice."""
FIRST_STRANGER = 2 * SEATS
"""The first seat code of the strangers, after those of the versions."""


def dealt(versions: Sequence[Path], random: np.random.Generator) -> Iterator[Path]:
    """The versions like a deck that is shuffled again when it runs out: all play as much."""
    while True:
        for index in random.permutation(len(versions)):
            yield versions[index]


def seated(cash: bool, first: int = 0, share: float = 1.0, ante: float = 0.0) -> list[Lineup]:
    """The tables of six versions, the seat codes from ``first`` on, all as often as each other."""
    if not cash:
        return [Lineup(tuple(range(first, first + SEATS)), share, ante=ante)]
    # Six sit at a time, and each plays as much as the others at the small tables too.
    return [
        Lineup(
            tuple(first + (chair + place) % SEATS for place in range(players)),
            share * part / SEATS,
            True,
            ante,
        )
        for players, part in CASH_TABLES.items()
        for chair in range(SEATS)
    ]


def among_strangers(share: float) -> list[Lineup]:
    """The tables where people sit too, so many of all of them: one version with five, or three
    with three. All the versions that sit at a time play as much as each other."""
    first, second, third, *_ = people = range(FIRST_STRANGER, FIRST_STRANGER + SEATS - 1)
    alone = share * ALONE_AMONG_STRANGERS / SEATS
    tables = []
    for seat in range(SEATS):
        one, two, three = ((seat + place) % SEATS for place in range(3))
        tables.append(Lineup((one, *people), alone))
        tables.append(Lineup((one, first, two, second, three, third), share / SEATS - alone))
    return tables


def distil(
    start: Path,
    versions: list[Path],
    output: Path,
    *,
    decisions: float = 6e7,
    width: int | None = None,
    river_rule: str = "",
    rule_weight: float = 1.0,
    river_bets: float = 0.0,
    ante_share: float | None = None,
    ante_versions: int | None = None,
    strangers: str = "",
    strangers_share: float = 0.0,
    learning_rate: float = 5e-4,
    minibatch: int = 8192,
    tables: int = 6144,
    threads: int = 4,
    seed: int = 1,
) -> float:
    """Writes a run directory and returns the last mean distance to the versions.

    With ``river_rule`` the versions play with that rule, and every answer to a bet it is
    about counts ``rule_weight`` times, on both sides of the limit: they are few.
    ``river_bets`` is the share of the chances to bet a pot or more on the river, against a
    single opponent, in which a version is made to.

    ``ante_share`` is the chance that a table has an ante, that of ``start`` by default, and only
    the last ``ante_versions`` sit there. People of the kind ``strangers`` sit at
    ``strangers_share`` of the tables.
    """
    if river_bets and not river_rule:
        raise ValueError("bets made for practice teach nothing without the rule")
    if ante_versions is not None and not 1 <= ante_versions <= len(versions):
        raise ValueError("those that know the ante are some of the versions")
    if bool(strangers) != (0.0 < strangers_share < 1.0):
        raise ValueError("the strangers are of some kind, and have a share of the tables, not all")
    torch.set_num_threads(threads)
    torch.manual_seed(seed)
    random = np.random.default_rng(seed)
    state = torch.load(start, map_location="cpu", weights_only=True)
    old = NetworkSpec(**state["spec"])
    spec = NetworkSpec(**{**state["spec"], "policy_width": width or old.policy_width})
    student = Policy(spec)
    if spec == old:
        student.load_state_dict(state["average"])
    optimizer = torch.optim.Adam(student.parameters(), lr=learning_rate, eps=1e-5)
    fresh_optimizer = optimizer.state_dict()
    cash = state["config"].get("cash", False)
    if cash and strangers:
        raise ValueError("the strangers play tournaments")
    if ante_share is None:
        ante_share = state["config"].get("ante_share", 0.0)
    state["config"]["ante_share"] = drawn = ante_share
    lineups, decks = seated(cash), [dealt(versions, random)] * SEATS
    if ante_share and ante_versions:
        # Six more, who know the ante, sit where there is one: it is no longer drawn.
        lineups, drawn = seated(cash, share=1.0 - ante_share), 0.0
        for ante in ANTES:
            lineups += seated(cash, SEATS, ante_share / len(ANTES), ante)
        decks += [dealt(versions[-ante_versions:], random)] * SEATS
    people = None
    if strangers:
        lineups = [replace(table, weight=(1 - strangers_share) * table.weight) for table in lineups]
        lineups += among_strangers(strangers_share)
        people = Strangers(strangers, (SEATS - 1) * tables, seed)
        state["config"] |= {"strangers": strangers, "strangers_share": strangers_share}
    seats = [Policy(old).eval() for _ in decks]
    steps = -(-min(BLOCK, int(decisions)) // tables)
    blocks, began, mean = max(1, round(decisions / (steps * tables))), time.monotonic(), 0.0
    with Simulator(
        lineups,
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        random_start=state["config"]["random_start"],
        odd_sizes=ODD_SIZES if strangers else 0.0,
        ante_share=drawn,
    ) as simulator:
        if state["layout_sha256"] != simulator.layout_sha256:
            raise SystemExit(f"{start} {OTHER_INPUTS}")
        shown = torch.from_numpy(simulator.features)
        rule = forbidden_folds(simulator.feature_names, river_rule) if river_rule else None
        duels = river_duels(simulator.feature_names)
        sizes = torch.tensor(BIG_BETS)
        actions = np.empty(tables, np.uint8)
        ignored = np.zeros(tables, np.float32)
        for block in range(blocks):
            if block % SITTING == 0:
                for network, deck in zip(seats, decks, strict=True):
                    network.load_state_dict(torch.load(next(deck), weights_only=True))
            features = torch.empty((steps, *shown.shape), dtype=torch.uint8)
            wanted = torch.empty((steps, tables, ACTION_COUNT))
            asked = torch.zeros((steps, tables), dtype=torch.bool)
            forbidden = torch.zeros((steps, tables), dtype=torch.bool)
            made = torch.zeros((steps, tables), dtype=torch.bool)
            theirs = torch.zeros((steps, tables), dtype=torch.bool)
            with torch.inference_mode(), half_precision():
                for step in range(steps):
                    features[step] = shown
                    for seat, network in enumerate(seats):
                        here = torch.from_numpy(np.flatnonzero(simulator.policy == seat))
                        if len(here):
                            wanted[step, here] = network(shown[here]).log_softmax(dim=-1)
                    if people is not None:
                        who = (SEATS - 1) * np.arange(tables) + simulator.policy - FIRST_STRANGER
                        here = np.flatnonzero(simulator.policy >= FIRST_STRANGER)
                        answers = people.answer(shown[here], torch.from_numpy(who[here]))
                        wanted[step, here] = answers.float().log_softmax(dim=-1)
                        theirs[step, here] = True
                    if rule is not None:
                        asked[step], forbidden[step] = rule(shown)
                        answers = wanted[step, forbidden[step]]
                        answers[:, FOLD] = ILLEGAL_LOGIT
                        wanted[step, forbidden[step]] = answers.log_softmax(dim=-1)
                    noise = torch.empty_like(wanted[step]).exponential_().log_()
                    chosen = (wanted[step] - noise).argmax(dim=-1)
                    if river_bets:
                        can = legal_mask(shown) * sizes
                        made[step] = (
                            duels(shown)
                            & ~asked[step]
                            & (can.sum(dim=-1) > 0)
                            & (torch.rand(tables) < river_bets)
                        )
                        if made[step].any():
                            chosen[made[step]] = torch.multinomial(can[made[step]], 1)[:, 0]
                    actions[:] = chosen.numpy()
                    simulator.step(actions, ignored)
            features, wanted = features.flatten(0, 1), wanted.flatten(0, 1)
            forbidden = forbidden.flatten()
            weights = 1.0 + (rule_weight - 1.0) * asked.flatten().float()
            weights[made.flatten()] = 0.0
            if people is not None:
                ours = ~theirs.flatten()
                features, wanted, forbidden = features[ours], wanted[ours], forbidden[ours]
                weights = weights[ours]
            pace = 0.02 + 0.98 * math.cos(0.5 * math.pi * block / blocks) ** 2
            for group in optimizer.param_groups:
                group["lr"] = learning_rate * pace
            distances, folds = [], []
            for index in torch.randperm(len(features)).split(minibatch):
                batch, target = features[index], wanted[index]
                with half_precision():
                    played = student(batch).log_softmax(dim=-1)
                distance = (target.exp() * (target - played)).masked_fill(~legal_mask(batch), 0.0)
                distance = distance.sum(dim=-1)
                loss = (distance * weights[index]).mean()
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                optimizer.step()
                distances.append(float(distance.detach().mean()))
                folds.append(played.detach()[forbidden[index], FOLD].exp())
            mean = float(np.mean(distances))
            if block % 10 == 9 or block == blocks - 1:
                line = {"decisions": (block + 1) * steps * tables, "distance": round(mean, 4)}
                if rule is not None:
                    # How many decisions answer a bet of the rule, and how often the network
                    # still folds what the rule never folds.
                    line["answers_to_big_bets"] = round(float(asked.float().mean()), 4)
                    line["folds_against_the_rule"] = round(float(torch.cat(folds).mean()), 4)
                print(json.dumps(line | {"seconds": round(time.monotonic() - began)}), flush=True)
        if simulator.illegal_actions:
            raise RuntimeError("a version chose an illegal action")
    state["spec"] = spec.to_json()
    state["config"]["policy_width"] = spec.policy_width
    state["policy"] = state["average"] = student.state_dict()
    state["policy_optimizer"] = fresh_optimizer
    output.mkdir(parents=True)
    torch.save(state, output / "checkpoint.pt")
    run = {name: state[name] for name in ("config", "spec", "layout_sha256")}
    (output / "run.json").write_text(json.dumps(run, indent=2) + "\n")
    return mean


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("start", type=Path, help="checkpoint with the critic and the first weights")
    parser.add_argument("versions", type=Path, nargs="+", help="snapshots, all counted alike")
    parser.add_argument("--output", type=Path, required=True, help="new run directory")
    parser.add_argument("--decisions", type=float, default=6e7)
    parser.add_argument("--width", type=int, help="of the new network; the old one by default")
    parser.add_argument(
        "--river-rule",
        choices=RULES,
        default="",
        help="the versions do not fold good hands to a bet on the river",
    )
    parser.add_argument(
        "--rule-weight",
        type=float,
        default=1.0,
        help="how many decisions each answer to such a bet counts as",
    )
    parser.add_argument(
        "--river-bets",
        type=float,
        default=0.0,
        help="share of the chances to bet big on the river that a version is made to take",
    )
    parser.add_argument(
        "--ante-share",
        type=float,
        help="chance that a table has an ante, 0.1 to 1 big blinds; that of the start by default",
    )
    parser.add_argument(
        "--ante-versions",
        type=int,
        help="only so many versions, the last ones, sit where there is an ante",
    )
    parser.add_argument("--strangers", choices=KINDS, default="", help="people that sit there too")
    parser.add_argument(
        "--strangers-share", type=float, default=0.0, help="at so many of the tables, from 0 to 1"
    )
    parser.add_argument("--threads", type=int, default=4)
    arguments = parser.parse_args()
    if arguments.river_bets and not arguments.river_rule:
        parser.error("--river-bets needs --river-rule")
    if arguments.ante_share is not None and not 0.0 <= arguments.ante_share <= 1.0:
        parser.error("--ante-share is a part of the tables, from 0 to 1")
    if not 1 <= (arguments.ante_versions or 1) <= len(arguments.versions):
        parser.error("--ante-versions counts some of the versions given")
    if bool(arguments.strangers) != (0.0 < arguments.strangers_share < 1.0):
        parser.error("--strangers and --strangers-share, more than 0 and less than 1, go together")
    distil(**vars(arguments))


if __name__ == "__main__":
    main()
