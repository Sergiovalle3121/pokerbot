#!/usr/bin/env python3
"""How Pluribus and the professionals it faced played, counted from their public hands.

Pluribus (Brown and Sandholm, Science, 2019) was never released, so nobody can play
against it. What is public is the record of 10,000 hands that it played against five
professionals at a time: blinds of 50 and 100, no ante, and everybody starts every hand
with 10,000 chips, which is 100 big blinds. It is a cash game, not a tournament.

The hands are part of https://github.com/uoftcprg/phh-dataset (MIT licence), one TOML
file each, and are not copied here:

    git clone --depth 1 https://github.com/uoftcprg/phh-dataset
    python training/tools/pluribus_habits.py phh-dataset/data/pluribus

They are downloaded data. This script only parses them; never run anything from that
folder. Every hand is played again from its bets, and its final stacks must be the ones
in the file; otherwise the script stops.

``bot_habits.py`` counts the same rows for a policy of this repository, with the
functions of this file, so that a row means the same for everybody. ``--json`` saves the
counts for its option ``--beside``.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import tomllib
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path

SEATS = ("SB", "BB", "UTG", "HJ", "CO", "BTN")
"""In the order in which they act after the flop, which is also the order of the files."""
SB, BB, UTG, HJ, CO, BTN = range(6)
STREETS = ("before the flop", "flop", "turn", "river")

SIZES = (
    (0.42, "up to 42 %"),
    (0.62, "42-62 %"),
    (0.87, "62-87 %"),
    (1.25, "87-125 %"),
    (math.inf, "over 125 %"),
)
"""Bets as a share of the pot. The bot only bets 33, 50, 75, 100, 150 or 200 % of it, so
the limits lie halfway between those sizes, where few bets of a person fall."""
OPENS = ((2.0, "up to 2"), (2.5, "2-2.5"), (3.0, "2.5-3"), (math.inf, "over 3"))
"""First raises before the flop, in big blinds."""


def name_size(size: float, limits: Sequence[tuple[float, str]]) -> str:
    # A bet of exactly 2.5 big blinds must not depend on how its division is rounded.
    return next(name for limit, name in limits if size <= limit + 1e-9)


class Betting:
    """One hand among six players, seen through its bets."""

    def __init__(self, small_blind: float, big_blind: float, stacks: Sequence[float]) -> None:
        self.big_blind = big_blind
        self.stacks = list(stacks)
        self.put = [0] * 6  # on this street
        self.paid = [0] * 6  # in the whole hand
        self.folded = [False] * 6
        self.entered = [False] * 6  # money before the flop that was not a blind
        self.raised = [False] * 6  # before the flop
        self.pot = 0
        self.pot_before_bet = 0  # the last bet or raise, and what it cost
        self.risk = 0
        self.street = 0
        self.raises = 0  # bets and raises on this street
        self.callers = 0  # since the last of them
        self.limped = False
        self.opener: int | None = None  # first to raise before the flop
        self.aggressor: int | None = None  # last to bet or raise on this street
        self.initiative: int | None = None  # the same on the last street that had a bet
        self.smallest_raise = big_blind
        self.saw_flop: tuple[int, ...] = ()
        self.over = False
        self._pay(SB, small_blind)
        self._pay(BB, big_blind)
        self.bet = big_blind
        self.waiting = [UTG, HJ, CO, BTN, SB, BB]

    @property
    def live(self) -> list[int]:
        return [seat for seat in range(6) if not self.folded[seat]]

    @property
    def to_call(self) -> float:
        seat = self.waiting[0]
        return min(self.bet - self.put[seat], self.stacks[seat])

    @property
    def bluff_needs(self) -> float:
        """How often the last bet or raise has to win at once to pay for itself with any
        cards, in %: what it risks, as a share of that and the pot it was made into."""
        unmatched = self.bet - self.put[self.waiting[0]] - self.to_call
        risk = self.risk - unmatched
        return 100 * risk / (risk + self.pot_before_bet)

    def _pay(self, seat: int, chips: float) -> None:
        self.stacks[seat] -= chips
        self.put[seat] += chips
        self.paid[seat] += chips
        self.pot += chips

    def act(self, action: str, to: float = 0.0) -> None:
        """The next player folds, calls (or checks), or raises to ``to`` chips on this street."""
        seat = self.waiting.pop(0)
        pays = action == "raise" or action == "call" and self.bet > self.put[seat]
        self.entered[seat] |= self.street == 0 and pays
        if action == "fold":
            self.folded[seat] = True
        elif action == "call":
            if self.bet > self.put[seat]:
                self.callers += 1
                self.limped |= self.street == 0 and self.raises == 0
            self._pay(seat, min(self.bet - self.put[seat], self.stacks[seat]))
        else:
            if not self.bet < to <= self.put[seat] + self.stacks[seat]:
                raise ValueError(f"{SEATS[seat]} cannot raise to {to}")
            if self.street == 0:
                self.raised[seat] = True
                self.opener = seat if self.opener is None else self.opener
            self.pot_before_bet = self.pot
            self.risk = to - self.put[seat]
            # An all-in below the minimum does not make the next raise smaller.
            self.smallest_raise = max(self.smallest_raise, to - self.bet)
            self._pay(seat, to - self.put[seat])
            self.bet = to
            self.raises += 1
            self.callers = 0
            self.aggressor = seat
            others = [(seat + step) % 6 for step in range(1, 6)]
            self.waiting = [other for other in others if self._can_act(other)]
        if len(self.live) == 1:
            self.over = True
        elif not self.waiting:
            self._next_street()

    def _can_act(self, seat: int) -> bool:
        return not self.folded[seat] and self.stacks[seat] > 0

    def _next_street(self) -> None:
        if self.street == 0:
            self.saw_flop = tuple(self.live)
        self.street += 1
        self.waiting = [seat for seat in self.live if self._can_act(seat)]
        if self.street == 4 or len(self.waiting) < 2:
            self.over = True  # the hands are shown, after the missing cards if all are in
            return
        self.initiative = self.initiative if self.aggressor is None else self.aggressor
        self.aggressor = None
        self.put = [0] * 6
        self.bet = 0
        self.raises = self.callers = 0
        self.smallest_raise = self.big_blind


class Habits:
    """What one player, or a group counted together, did in each situation."""

    def __init__(self) -> None:
        self.rows: dict[str, Counter[str]] = {}
        self.sums: dict[str, list[float]] = {}  # cases, sum and sum of squares

    def add(self, row: str, outcome: str) -> None:
        self.rows.setdefault(row, Counter())[outcome] += 1

    def measure(self, row: str, value: float) -> None:
        total = self.sums.setdefault(row, [0, 0.0, 0.0])
        total[0] += 1
        total[1] += value
        total[2] += value * value

    def decision(self, hand: Betting, action: str, to: float = 0.0) -> None:
        """Files a choice under its situation. Call it before ``hand.act``."""
        seat = hand.waiting[0]
        if action == "raise" and to == hand.put[seat] + hand.stacks[seat]:
            action = "all-in"
        if hand.street > 0:
            self._after_the_flop(hand, seat, action, to)
        elif hand.raises == 0 and not hand.limped:
            # The big blind never gets here: when everybody folds, the hand is over.
            self.add(f"open {SEATS[seat]}", action)
            if action in ("raise", "all-in"):
                size = to / hand.big_blind
                self.add(f"open size {SEATS[seat]}", name_size(size, OPENS))
                self.measure(f"open size {SEATS[seat]}", size)
        elif hand.raises == 0 and seat == BB and hand.live == [SB, BB]:
            self.add("BB against a limp of SB", "check" if action == "call" else action)
        elif hand.raises == 1 and not hand.limped and hand.callers == 0:
            # A first raise that nobody has called yet: the only other player in is the raiser.
            rows = [f"{SEATS[seat]} against a raise"]
            if seat == BB:
                rows.append(f"BB against a raise from {SEATS[hand.opener]}")
            elif seat != SB:
                rows.append("HJ, CO, BTN against a raise")
            for row in rows:
                self.add(row, action)
                self.measure(row, hand.bet / hand.big_blind)
        elif hand.raises == 2 and seat == hand.opener and hand.callers == 0:
            self.add("first raiser against a re-raise", action)
            self.measure("first raiser against a re-raise", hand.bet / hand.big_blind)

    def _after_the_flop(self, hand: Betting, seat: int, action: str, to: float) -> None:
        street = STREETS[hand.street]
        two = len(hand.live) == 2
        aggressive = action in ("raise", "all-in")
        if hand.raises == 0:
            if hand.initiative is None:
                role = "nobody raised"
            elif hand.initiative == seat:
                role = "last raiser"
            elif hand.initiative in hand.waiting:
                role = "before the last raiser"
            elif hand.stacks[hand.initiative] > 0:
                role = "the last raiser checked"
            else:
                role = "the last raiser is all in"
            outcome = "bet" if aggressive else "check"
            self.add(f"{'two' if two else 'more'}, {role}, {street}", outcome)
            if aggressive:
                for row in (f"bet size {street}", "bet size"):
                    self.add(row, name_size(to / hand.pot, SIZES))
                self.add("all-in among bets", "all-in" if action == "all-in" else "less")
            return
        if hand.raises == 1:
            # What this player can match of the bet, which is less with fewer chips.
            size = name_size(hand.to_call / hand.pot_before_bet, SIZES)
            rows = ("a bet", f"a bet of {size}", f"a bet, {street}")
        else:
            rows = ("a raise",)
        if not two:
            rows = (f"{rows[0]}, more players",)
        for row in rows:
            self.add(f"against {row}", "raise" if aggressive else action)
            self.measure(f"against {row}", hand.bluff_needs)

    def finished(self, hand: Betting, seat: int) -> None:
        """Files the whole hand of a player once the betting is over."""
        if hand.opener == seat and not hand.limped:
            at_once = hand.street == 0 and hand.raises == 1 and len(hand.live) == 1
            self.add(f"open raise of {SEATS[seat]} wins at once", "yes" if at_once else "no")
        shown = len(hand.live) > 1 and not hand.folded[seat]
        self.add("enters before the flop", "yes" if hand.entered[seat] else "no")
        self.add("raises before the flop", "yes" if hand.raised[seat] else "no")
        self.add("sees the flop", "yes" if seat in hand.saw_flop else "no")
        self.add("reaches the showdown", "yes" if shown else "no")
        if seat in hand.saw_flop:
            self.add("reaches the showdown after seeing the flop", "yes" if shown else "no")

    def to_json(self) -> dict[str, object]:
        return {"rows": self.rows, "sums": self.sums}

    @classmethod
    def from_json(cls, saved: Mapping[str, Mapping[str, object]]) -> Habits:
        habits = cls()
        habits.rows = {row: Counter(counts) for row, counts in saved["rows"].items()}
        habits.sums = {row: list(total) for row, total in saved["sums"].items()}
        return habits


def wilson(hits: int, cases: int) -> tuple[float, float]:
    """95 % interval of a frequency; unlike the usual formula it works near 0 and 1."""
    z = 1.96
    centre = (hits + z * z / 2) / (cases + z * z)
    margin = z * math.sqrt(hits * (cases - hits) / cases + z * z / 4) / (cases + z * z)
    return centre - margin, centre + margin


def mean(total: Sequence[float]) -> tuple[float, float]:
    """Average and half of its 95 % interval."""
    cases, first, second = total
    average = first / cases
    spread = max(second / cases - average * average, 0.0) * cases / max(cases - 1, 1)
    return average, 1.96 * math.sqrt(spread / cases)


YES = ("yes",)
RESPONSES = ("fold", "call", "raise", "all-in")
OPENERS = (UTG, HJ, CO, BTN, SB)
SECTIONS: tuple[tuple[str, tuple[str, ...], str, tuple[tuple[str, str], ...]], ...] = (
    (
        "BEFORE THE FLOP, nobody has entered yet ('call' is a limp)",
        RESPONSES,
        "",
        tuple((f"open {SEATS[seat]}", SEATS[seat]) for seat in OPENERS),
    ),
    (
        "SIZE OF THAT RAISE, in big blinds",
        tuple(name for _, name in OPENS),
        "average",
        tuple((f"open size {SEATS[seat]}", SEATS[seat]) for seat in OPENERS),
    ),
    (
        "HOW OFTEN THAT RAISE WINS AT ONCE, because everybody folds",
        YES,
        "",
        tuple((f"open raise of {SEATS[seat]} wins at once", SEATS[seat]) for seat in OPENERS),
    ),
    (
        "AGAINST THE FIRST RAISE, which nobody has called",
        RESPONSES,
        "raise to, bb",
        (
            ("BB against a raise", "BB, whoever raised"),
            *(
                (f"BB against a raise from {SEATS[seat]}", f"BB, raise from {SEATS[seat]}")
                for seat in OPENERS
            ),
            ("SB against a raise", "SB"),
            ("HJ, CO, BTN against a raise", "HJ, CO or BTN"),
            *((f"{SEATS[seat]} against a raise", f"  {SEATS[seat]}") for seat in (HJ, CO, BTN)),
            ("first raiser against a re-raise", "first raiser, re-raised"),
        ),
    ),
    (
        "BIG BLIND, only the small blind is in and has limped",
        ("check", "raise", "all-in"),
        "",
        (("BB against a limp of SB", "BB"),),
    ),
    (
        "AFTER THE FLOP, nobody has bet yet on this street: how often each one bets",
        ("bet",),
        "",
        tuple(
            (f"{key}, {role}, {street}", f"{text}, {label}, {street}")
            for key, text in (("two", "2 players"), ("more", "3 or more"))
            for role, label in (
                ("last raiser", "last raiser"),
                ("the last raiser checked", "raiser checked"),
                ("before the last raiser", "before raiser"),
                ("nobody raised", "no raiser"),
            )
            for street in STREETS[1:]
        ),
    ),
    (
        "SIZE OF THOSE BETS, as a share of the pot",
        tuple(name for _, name in SIZES),
        "",
        (("bet size", "all streets"), *((f"bet size {street}", street) for street in STREETS[1:])),
    ),
    ("BETS THAT ARE ALL IN", ("all-in",), "", (("all-in among bets", "all streets"),)),
    (
        "AFTER THE FLOP, AGAINST A BET (2 players unless it says otherwise)",
        ("fold", "call", "raise"),
        "a bluff needs, %",
        (
            ("against a bet", "any size"),
            *((f"against a bet of {name}", name) for _, name in SIZES),
            *((f"against a bet, {street}", street) for street in STREETS[1:]),
            ("against a raise", "against a raise"),
            ("against a bet, more players", "a bet, 3 or more players"),
            ("against a raise, more players", "a raise, 3 or more players"),
        ),
    ),
    (
        "WHOLE HANDS, of all that were dealt",
        YES,
        "",
        (
            ("enters before the flop", "enters voluntarily (VPIP)"),
            ("raises before the flop", "raises before the flop (PFR)"),
            ("sees the flop", "sees the flop"),
            ("reaches the showdown", "reaches the showdown"),
            ("reaches the showdown after seeing the flop", "the same, of flops seen"),
        ),
    ),
)
"""Title, outcomes, what the average is of, and the rows with their labels."""


def report(players: Mapping[str, Habits], fewest: int = 20) -> str:
    """Every row for every player, one under the other. Frequencies are percentages,
    with their 95 % interval. Rows with fewer cases than ``fewest`` say nothing."""
    width = max(len(name) for name in players)
    lines = []
    for title, outcomes, average_of, rows in SECTIONS:
        lines += ["", title]
        heading = f"  {'':{34 + width}s}{'cases':>9s}"
        heading += "".join(f"{name:>20s}" for name in outcomes)
        lines.append(heading + (f"{average_of:>18s}" if average_of else ""))
        for row, label in rows:
            for name, habits in players.items():
                counts = habits.rows.get(row, Counter())
                cases = sum(counts.values())
                line = f"  {label:34s}{name:{width}s}{cases:9,d}"
                label = ""
                if cases >= fewest:
                    for outcome in outcomes:
                        low, high = wilson(counts[outcome], cases)
                        share = f"{100 * counts[outcome] / cases:.1f}"
                        line += f"{f'{share} ({100 * low:.1f}-{100 * high:.1f})':>20s}"
                    if average_of and row in habits.sums:
                        average, margin = mean(habits.sums[row])
                        line += f"{f'{average:.2f} ±{margin:.2f}':>18s}"
                lines.append(line)
    lines += ["", "RESULT, big blinds per 100 hands, exactly as the cards fell"]
    for name, habits in players.items():
        if "result" in habits.sums:
            hands, (average, margin) = habits.sums["result"][0], mean(habits.sums["result"])
            lines.append(f"  {name:28s}{hands:9,d} hands {100 * average:+7.1f} ±{100 * margin:.1f}")
    return "\n".join(lines)


RANKS = "23456789TJQKA"


def value(cards: Iterable[str]) -> tuple[int, list[int]]:
    """How good five cards are; more is better."""
    cards = tuple(cards)
    ranks = sorted((RANKS.index(card[0]) for card in cards), reverse=True)
    copies = Counter(ranks)
    # Pairs and trips count before the cards that only accompany them.
    order = sorted(copies, key=lambda rank: (copies[rank], rank), reverse=True)
    shape = sorted(copies.values(), reverse=True)
    flush = len({card[1] for card in cards}) == 1
    if ranks == [12, 3, 2, 1, 0]:
        order = [3, 2, 1, 0, -1]  # an ace below a two
    straight = len(order) == 5 and order[0] - order[4] == 4
    if straight and flush:
        kind = 8
    elif shape[0] == 4:
        kind = 7
    elif shape == [3, 2]:
        kind = 6
    elif flush:
        kind = 5
    elif straight:
        kind = 4
    else:
        kind = {(3, 1): 3, (2, 2): 2, (2, 1): 1, (1, 1): 0}[shape[0], shape[1]]
    return kind, order


def final_stacks(
    hand: Betting, holes: Sequence[Sequence[str]], board: Sequence[str]
) -> list[float]:
    """Pays the pot of a finished hand. There is only one, because the stacks were equal."""
    winners = hand.live
    if len(winners) > 1:
        if len(board) != 5:
            raise ValueError("the hands are shown before the board is complete")
        best = [
            max(map(value, itertools.combinations([*holes[seat], *board], 5))) for seat in winners
        ]
        winners = [seat for seat, one in zip(winners, best) if one == max(best)]
    stacks = list(hand.stacks)
    for seat in winners:
        stacks[seat] += hand.pot / len(winners)
    return stacks


def read_hand(text: str, players: Mapping[str, Habits], others: Habits) -> None:
    """Plays one file again, counting every choice under whoever made it."""
    saved = tomllib.loads(text)
    small_blind, big_blind, *rest = saved["blinds_or_straddles"]
    stack = saved["starting_stacks"][0]
    usual = saved["variant"] == "NT" and not any(rest) and not any(saved["antes"])
    if not usual or saved["starting_stacks"] != [stack] * 6:
        raise ValueError("not a hand of six players with equal stacks and no ante")
    hand = Betting(small_blind, big_blind, [stack] * 6)
    who = [players.get(name, others) for name in saved["players"]]
    holes: list[list[str]] = [[] for _ in SEATS]
    board: list[str] = []
    dealt = {0: 0, 3: 1, 4: 2, 5: 3}
    for line in saved["actions"]:
        actor, verb, *details = line.split()
        if verb == "dh":
            holes[int(details[0][1:]) - 1] = [details[1][:2], details[1][2:]]
        elif verb == "db":
            board += [details[0][start : start + 2] for start in range(0, len(details[0]), 2)]
        elif verb != "sm":  # showing or mucking changes nothing
            seat = int(actor[1:]) - 1
            if hand.over or hand.waiting[0] != seat or dealt[len(board)] != hand.street:
                raise ValueError(f"{line!r} is out of turn")
            action = {"f": "fold", "cc": "call", "cbr": "raise"}[verb]
            to = float(details[0]) if verb == "cbr" else 0.0
            who[seat].decision(hand, action, to)
            hand.act(action, to)
    if not hand.over:
        raise ValueError("the betting is not over")
    stacks = final_stacks(hand, holes, board)
    if stacks != saved["finishing_stacks"] or sum(stacks) != 6 * stack:
        raise ValueError(f"the stacks end as {stacks}, not {saved['finishing_stacks']}")
    for seat, habits in enumerate(who):
        habits.finished(hand, seat)
        habits.measure("result", (stacks[seat] - stack) / big_blind)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path, help="data/pluribus of the downloaded dataset")
    parser.add_argument("--json", type=Path, help="save the counts, for bot_habits.py --beside")
    arguments = parser.parse_args()
    files = sorted(arguments.folder.rglob("*.phh"))
    if not files:
        parser.error(f"there are no .phh files in {arguments.folder}")
    players = {"Pluribus": Habits(), "professionals": Habits()}
    for file in files:
        try:
            read_hand(file.read_text(encoding="utf-8"), players, players["professionals"])
        except (KeyError, ValueError) as error:
            raise SystemExit(f"{file}: {error}") from error
    print(f"{len(files):,} hands; in every one the chips add up and end where the file says")
    print(report(players))
    if arguments.json:
        saved = {name: habits.to_json() for name, habits in players.items()}
        arguments.json.write_text(json.dumps(saved, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
