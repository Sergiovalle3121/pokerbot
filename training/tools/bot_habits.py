#!/usr/bin/env python3
"""How a trained policy plays, in the rows that ``pluribus_habits.py`` counts for Pluribus.

The nearest this repository gets to the table of Pluribus is the first blind level of a
tournament while nobody is out: six players, blinds of 10 and 20 for twelve hands, and
1,500 chips each at the start, which is 75 big blinds instead of 100. Six copies of the
policy play it thousands of times or, with ``--others``, one copy against five of
another policy:

    python training/tools/bot_habits.py bot=<checkpoint> --beside pluribus.json
    python training/tools/bot_habits.py rival=<rival> --others bot=<checkpoint>

``pluribus.json`` is what ``pluribus_habits.py --json`` saves. Only hands in which every
player starts with 50 to 100 big blinds are counted. With ``--river-rule`` the policy plays
with the rule of ``river_rule.py``, as if its code had it, and with ``--others-river-rule``
the other five do.

What to keep in mind when reading the columns side by side:

* The policy plays for the prizes of a tournament. Losing chips costs more than winning
  as many earns, so it should be somewhat more careful than in a cash game.
* It remembers what the others did in this tournament, and it plays the first hands, when
  it knows nothing about them, in another way than the last ones. ``--hands 1 1`` and
  ``--hands 9 12`` show both.
* It can only bet the ten sizes of ``discrete_bets.v2``.

It needs what the self-play training needs; see ``training/README.md``.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np
import torch

from pluribus_habits import BB, SB, UTG, Betting, Habits, report

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pokerlab_training.selfplay.evaluate import Player, load_policy, named_path  # noqa: E402
from pokerlab_training.selfplay.network import half_precision  # noqa: E402
from pokerlab_training.selfplay.river_rule import with_rule  # noqa: E402
from pokerlab_training.selfplay.simulator import Lineup, Simulator, feature_names  # noqa: E402

SMALL_BLIND, BIG_BLIND, HANDS_PER_LEVEL = 10, 20, 12
FOLD, CALL, SMALLEST, ALL_IN = 0, 1, 2, 9
SHARES = {3: 3_300, 4: 5_000, 5: 7_500, 6: 10_000, 7: 15_000, 8: 20_000}
"""Raises in between, in hundredths of a percent of the pot once the bet is called."""
STACK_KNOTS = (0.0, 1.0, 2.5, 4.0, 6.0, 9.0, 13.0, 18.0, 25.0, 40.0, 75.0, 200.0)
"""The same numbers as in ``crates/poker-policy/src/features.rs``."""


def raise_to(hand: Betting, action: int) -> int:
    """Chips behind an output of the network, by the rule of ``crates/poker-engine``."""
    least = hand.bet + hand.smallest_raise
    if action == SMALLEST:
        return least
    share = (hand.pot + hand.to_call) * SHARES[action]
    return max(least, hand.bet + -(-share // 10_000))


class View:
    """Reads back from the inputs of the network where each hand is."""

    def __init__(self, names: Sequence[str]) -> None:
        self.names = names

    def _columns(self, features: np.ndarray, name: str, size: int) -> np.ndarray:
        start = self.names.index(f"{name}[0]")
        return features[:, start : start + size].astype(float)

    def _amount(self, features: np.ndarray, name: str) -> np.ndarray:
        """Big blinds behind every column of a logarithmic share."""
        columns = [index for index, other in enumerate(self.names) if other == f"{name}[0]"]
        return np.expm1(features[:, columns] / 255.0 * math.log(451.0))

    def __call__(self, features: np.ndarray) -> dict[str, list]:
        position = self._columns(features, "position_from_button", 6).argmax(axis=1)
        progress = self._columns(features, "level_progress", 1)[:, 0] / 255
        columns = {
            "six": self._columns(features, "dealt_in", 5)[:, 4] > 0,
            "first_level": self._columns(features, "table_chips", 8)[:, 7] == 255,
            "number": np.rint(progress * HANDS_PER_LEVEL).astype(int) + 1,
            "street": self._columns(features, "street", 4).argmax(axis=1),
            "seat": (position - 1) % 6,  # the small blind is the first seat after the button
            "raises": self._columns(features, "raises_this_street", 4).argmax(axis=1),
            "callers": self._columns(features, "callers_since_raise", 4).argmax(axis=1),
            "stack": self._columns(features, "stack", 12) @ np.array(STACK_KNOTS) / 255,
            # Calling 774 of 775 chips looks like calling with all of them, but whoever has
            # any left can still raise.
            "calls_all_in": (self._columns(features, "call_share_of_stack", 1)[:, 0] == 255)
            & (self._columns(features, "legal", ALL_IN + 1)[:, ALL_IN] == 0),
            "pot": self._amount(features, "pot_log")[:, 0],
            "to_call": self._amount(features, "to_call_log")[:, 0],
            "others": self._amount(features, "rival_stack_log"),
            # Share of all possible hands that the player's own beats, on average.
            "strength": self._columns(features, "strength", 1)[:, 0] / 255,
        }
        return {name: column.tolist() for name, column in columns.items()}


def close(one: float, other: float, margin: float) -> bool:
    """Whether two amounts of big blinds fall on the same byte of the inputs, or almost."""
    step = math.log(451.0) / 255
    return abs(one - other) <= margin + 1.6 * step * (1 + max(one, other))


class Table:
    """Follows the hands of one tournament; the simulator only shows whoever has to act."""

    def __init__(
        self, habits: Sequence[Habits], hands: tuple[int, int], depth: tuple[float, float]
    ) -> None:
        self.habits, self.hands, self.depth = habits, hands, depth
        self.hand: Betting | None = None
        self.codes = [0] * 6

    def look(self, shown: dict[str, list], row: int) -> bool:
        """Takes in the next decision. False once the table has nothing left to count."""
        starts = shown["street"][row] == 0 and shown["seat"][row] == UTG
        starts = starts and shown["raises"][row] == 0 and shown["callers"][row] == 0
        if starts and self.hand is not None and not self.hand.over:
            raise RuntimeError("a hand ended before its betting did")
        if not shown["six"][row] or not shown["first_level"][row]:
            return False
        if starts:
            self.hand = None
            if shown["number"][row] > self.hands[1]:
                return False
            # The others come in the order in which they sit after the player.
            others = shown["others"][row]
            stacks = [others[3], others[4], shown["stack"][row], *others[:3]]
            stacks[SB] += SMALL_BLIND / BIG_BLIND
            stacks[BB] += 1
            fits = all(self.depth[0] <= stack <= self.depth[1] for stack in stacks)
            if shown["number"][row] >= self.hands[0] and fits:
                chips = [round(stack * BIG_BLIND) for stack in stacks]
                self.hand = Betting(SMALL_BLIND, BIG_BLIND, chips)
                # Whoever wins without acting is the one the others are not.
                self.codes = [len(self.habits) - 1] * 6
        return True

    def act(self, shown: dict[str, list], row: int, code: int, action: int) -> None:
        hand = self.hand
        if hand is None:
            return
        # The hand is played again here from the actions alone, so everything the
        # simulator shows of it has to agree.
        there = tuple(shown[name][row] for name in ("street", "seat", "raises", "callers"))
        seat = -1 if hand.over else hand.waiting[0]
        if (hand.street, seat, min(hand.raises, 3), min(hand.callers, 3)) != there:
            raise RuntimeError("the simulator is at another point of the hand")
        # Until now this stack was known to about 1 %, and from here on to a few chips.
        # That must not decide who is all in, and the inputs say so.
        price = hand.bet - hand.put[seat]
        stack = round(shown["stack"][row] * BIG_BLIND)
        all_in = shown["calls_all_in"][row]
        hand.stacks[seat] = min(stack, price) if all_in else max(stack, price + 1)
        # The network only sees the part of the pot that the player is able to win. All
        # amounts are exact except those of an all-in, which come from the bytes above.
        reach = hand.paid[seat] + hand.to_call
        margin = 0.0 if all(hand.stacks) else 0.3
        pot = sum(min(paid, reach) for paid in hand.paid)
        for name, chips in (("pot", pot), ("to_call", hand.to_call)):
            here, there = chips / BIG_BLIND, shown[name][row]
            if not close(here, there, margin):
                raise RuntimeError(f"{name} is {there:.2f} big blinds, not {here:.2f}")
        self.codes[seat] = code
        to = 0
        if action == ALL_IN:
            hand.stacks[seat] = max(hand.stacks[seat], price + 1)
            to = hand.put[seat] + hand.stacks[seat]
        elif action >= SMALLEST:
            to = raise_to(hand, action)
            hand.stacks[seat] = max(hand.stacks[seat], to - hand.put[seat] + 1)
        choice = "fold" if action == FOLD else "call" if action == CALL else "raise"
        self.habits[code].decision(hand, choice, to)
        hand.act(choice, to)
        if hand.over:
            if 0 not in self.codes:
                self.codes[BB] = 0
            for seat, code in enumerate(self.codes):
                self.habits[code].finished(hand, seat)


def load_players(named: Sequence[tuple[str, Path]], rules: Sequence[bool]) -> list[Player]:
    """The policy behind each name, with the river rule in its play where it is asked for."""
    players: list[Player] = [load_policy(path)[0] for _, path in named]
    if any(rules):
        names = feature_names()
        players = [
            with_rule(player, names) if rule else player for player, rule in zip(players, rules)
        ]
    return players


@torch.inference_mode()
def first_level(
    networks: Sequence[Player],
    *,
    tournaments: int,
    hands: tuple[int, int],
    depth: tuple[float, float],
    threads: int,
    seed: int,
    table: Callable[..., Table] = Table,
) -> list[Habits]:
    """Habits of each network; the first one has one seat, or all six if it is alone."""
    habits = [Habits() for _ in networks]
    lineup = Lineup((0,) * 6 if len(networks) == 1 else (0, 1, 1, 1, 1, 1))
    noise = torch.Generator().manual_seed(seed)
    tables = [table(habits, hands, depth) for _ in range(tournaments)]
    playing = np.arange(tournaments)
    ignored = np.zeros(tournaments, dtype=np.float32)
    with Simulator(
        [lineup], tables=tournaments, threads=threads, seed=seed, collect=False
    ) as simulator:
        view = View(simulator.feature_names)
        while len(playing):
            # Tables without anything left to count go on, by calling, which is always
            # possible and needs no network, until the last one has finished.
            shown = view(simulator.features[playing])
            counting = [tables[index].look(shown, row) for row, index in enumerate(playing)]
            rows = np.flatnonzero(counting)
            playing = playing[rows]
            features, codes = simulator.features[playing], simulator.policy[playing]
            actions = np.full(tournaments, CALL, dtype=np.uint8)
            for slot, network in enumerate(networks):
                mine = codes == slot
                if mine.any():
                    with half_precision():
                        logits = network(torch.from_numpy(features[mine])).float()
                    logits -= torch.empty_like(logits).exponential_(generator=noise).log_()
                    actions[playing[mine]] = logits.argmax(dim=-1).numpy()
            for row, index, code in zip(rows, playing, codes):
                tables[index].act(shown, row, int(code), int(actions[index]))
            simulator.step(actions, ignored)
        if simulator.illegal_actions:
            raise RuntimeError("a policy chose an illegal action")
    return habits


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    which = {"type": named_path, "metavar": "[NAME=]PATH"}
    parser.add_argument("policy", **which, help="checkpoint or snapshot")
    parser.add_argument("--others", **which, help="policy for the other five seats")
    parser.add_argument(
        "--river-rule", action="store_true", help="the policy plays with the rule of river_rule.py"
    )
    parser.add_argument("--others-river-rule", action="store_true", help="the same for --others")
    parser.add_argument("--tournaments", type=int, default=8_000)
    parser.add_argument(
        "--hands", type=int, nargs=2, default=(1, HANDS_PER_LEVEL), metavar=("FIRST", "LAST")
    )
    parser.add_argument(
        "--depth", type=float, nargs=2, default=(50, 100), metavar=("LEAST", "MOST"), help="blinds"
    )
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--beside", type=Path, help="counts saved with --json, to print as well")
    parser.add_argument("--json", type=Path, help="save the counts")
    arguments = parser.parse_args()
    if arguments.others_river_rule and not arguments.others:
        parser.error("--others-river-rule needs --others")
    torch.set_num_threads(arguments.threads)
    named = [arguments.policy] + ([arguments.others] if arguments.others else [])
    rules = [arguments.river_rule, arguments.others_river_rule][: len(named)]
    counted = first_level(
        load_players(named, rules),
        tournaments=arguments.tournaments,
        hands=tuple(arguments.hands),
        depth=tuple(arguments.depth),
        threads=arguments.threads,
        seed=arguments.seed,
    )
    players = {name: habits for (name, _), habits in zip(named, counted)}
    if arguments.json:
        saved = {name: habits.to_json() for name, habits in players.items()}
        arguments.json.write_text(json.dumps(saved, indent=1) + "\n", encoding="utf-8")
    if arguments.beside:
        saved = json.loads(arguments.beside.read_text(encoding="utf-8"))
        players = {name: Habits.from_json(counts) for name, counts in saved.items()} | players
    first, last = arguments.hands
    least, most = arguments.depth
    print(
        f"hands {first} to {last} of {arguments.tournaments:,} tournaments,"
        f" with {least:g} to {most:g} big blinds each"
    )
    for (name, _), rule in zip(named, rules):
        if rule:
            print(f"{name} plays with the river rule")
    print(report(players))


if __name__ == "__main__":
    main()
