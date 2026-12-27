"""The people measured in real hands play what their tables say, and see the same as the program that fits them.

``python tests/test_measured.py --save`` writes some 2,000 decisions in
``real_hands/test/measured-decisions.json``: what the app shows in each one, and what these people see and do
there. ``real_hands/test/measured-python.test.mjs`` compares them with ``measured/model.mjs``. Some of them are
whole hands, that are played there again from the actions alone. It has to be done again whenever
``measured.json`` changes.

Like the rest of the simulator tests, these need ``cargo build --release -p poker-sim`` and the variable
``POKERLAB_STRENGTH_TABLE``.
"""

from __future__ import annotations

import json
import os
import sys
import unittest
from collections import Counter
from pathlib import Path
from typing import Any

TRAINING_ROOT = Path(__file__).resolve().parents[1]
if str(TRAINING_ROOT) not in sys.path:
    sys.path.insert(0, str(TRAINING_ROOT))

try:
    import numpy as np
    import torch
except ImportError as error:
    raise unittest.SkipTest("self-play needs numpy and torch") from error

from pokerlab_training.selfplay import evaluate, measured, people  # noqa: E402
from pokerlab_training.selfplay.network import ACTION_COUNT, ILLEGAL_LOGIT  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    TABLE_ENVIRONMENT_VARIABLE,
    Lineup,
    Simulator,
    SimulatorError,
    find_library,
)

SAVED = TRAINING_ROOT / "real_hands" / "test" / "measured-decisions.json"
ASKED = ("medida 1", "medida 2", "medida B 1")
HANDS_EACH, EACH_SITUATION, SINGLE = 30, 14, 1200
"""Whole hands with each number of players; and of the single decisions, how many of each
situation at most, and in all."""


def _chances(name: str, features: torch.Tensor) -> np.ndarray:
    logits = people.person(name)(features)
    return torch.where(logits <= ILLEGAL_LOGIT / 2, 0.0, logits.double().exp()).numpy()


def _some_action(features: torch.Tensor, dice: np.random.Generator) -> np.ndarray:
    """Mostly what the first one of them would do, and now and then anything that is legal."""
    legal = (features[:, -ACTION_COUNT:] != 0).numpy().astype(float)
    chances = 0.7 * _chances(ASKED[0], features) + 0.3 * legal / legal.sum(axis=1, keepdims=True)
    upto = (chances / chances.sum(axis=1, keepdims=True)).cumsum(axis=1)
    return np.minimum((upto < dice.random((len(upto), 1))).sum(axis=1), 9).astype(np.uint8)


def _seen(features: torch.Tensor, turn: int) -> list[dict[str, Any]]:
    """In each decision, the situation and the hand that they see, and what one of them does."""
    look, name = people.Look(features), ASKED[turn % len(ASKED)]
    places, kinds = measured.situation(look).tolist(), measured.kind(look).tolist()
    return [
        {
            "sit": place,
            "kind": kind,
            "who": name,
            "does": {str(k): round(float(x), 7) for k, x in enumerate(row) if x > 0},
        }
        for place, kind, row in zip(places, kinds, _chances(name, features))
    ]


def _cards(features: torch.Tensor) -> list[dict[str, Any]]:
    look = people.Look(features)
    columns = {
        "worth": look.worth,
        "pair": look.flag("hole_pair").long(),
        "suited": look.flag("hole_suited").long(),
        "beats": look.seen("strength"),
        "own": look.own.long(),
        "draw": look.draw.long(),
    }
    rows = zip(*(column.tolist() for column in columns.values()))
    return [dict(zip(columns, row)) for row in rows]


def _bytes(features: torch.Tensor) -> list[dict[str, Any]]:
    """What the app shows of a decision, as it is written there."""
    look = people.Look(features)
    columns = {
        "street": look.street,
        "raises": look.raises,
        "free": look.free.long(),
        "leads": look.leads.long(),
        "raised": look.raised.long(),
        "others": look.count("live_opponents", 5) + 1,
        "price": look.seen("pot_odds"),
        "callShare": look.seen("call_share_of_stack"),
        "later": look.count("still_to_act", 6),
        "callers": look.count("callers_since_raise", 4),
        "isSmall": look.flag("is_small_blind").long(),
        "isBig": look.flag("is_big_blind").long(),
        "put": look.seen("total_contribution_log"),
        "cost": look.seen("to_call_log"),
        "stack": look._several("stack", len(people.STACK_KNOTS)),
        "behind": look._several("stack_to_pot", len(people.RATIO_KNOTS)),
        "legal": look.legal.long(),
    }
    rows = zip(*(column.tolist() for column in columns.values()))
    return [dict(zip(columns, row)) for row in rows]


def _whole_hands(players: int) -> list[dict[str, Any]]:
    """The first hand of some tables: everybody has 100 big blinds, and all the bets are of the sizes
    of the bot. So the actions are enough to play them again."""
    dice, turn = np.random.default_rng(players), 0
    hands: list[dict[str, Any]] = [{"players": players, "acts": []} for _ in range(HANDS_EACH)]
    with Simulator(
        [Lineup((0,) * players, cash=True)], tables=HANDS_EACH, threads=1, seed=players, collect=False
    ) as simulator:
        ignored = np.zeros(HANDS_EACH, dtype=np.float32)
        while (first := np.flatnonzero(simulator.hands() == 1)).size:
            features = torch.from_numpy(simulator.features).clone()
            actions, look = _some_action(features, dice), people.Look(features)
            # The first one after the button is the first of the hand.
            seats = (look.count("position_from_button", 6) - 1) % players
            told = [_seen(features, turn), _cards(features)]
            for table in first:
                hands[table]["acts"].append(
                    {"seat": int(seats[table]), "action": int(actions[table])}
                    | told[0][table]
                    | told[1][table]
                )
            simulator.step(actions, ignored)
            turn += 1
    return hands


def _single_decisions() -> list[dict[str, Any]]:
    """Decisions of tables where each one has another number of chips, from 10 big blinds to 300; and of
    tournaments, that also have less. Few of each situation, so that there are some of all."""
    dice, found, turn = np.random.default_rng(1), [], 0
    many: Counter[int] = Counter()
    lineups = [Lineup((0,) * players, cash=cash) for players in range(3, 7) for cash in (True, False)]
    with Simulator(
        lineups, tables=256, threads=1, seed=1, collect=False, random_start=1.0, odd_sizes=0.5
    ) as simulator:
        ignored = np.zeros(256, dtype=np.float32)
        while len(found) < SINGLE and turn < 3000:
            features = torch.from_numpy(simulator.features).clone()
            places = measured.situation(people.Look(features)).tolist()
            some = []
            for table, place in enumerate(places):
                if many[place] < EACH_SITUATION:
                    many[place] += 1
                    some.append(table)
            if some:
                here = features[some]
                rows = zip(_bytes(here), _cards(here), _seen(here, turn))
                found += [shown | cards | seen for shown, cards, seen in rows]
            simulator.step(_some_action(features, dice), ignored)
            turn += 1
    return found[:SINGLE]


def decisions() -> dict[str, Any]:
    return {
        "about": "What the app shows in some decisions, and what the measured people see and do there. It "
        "comes from tests/test_measured.py --save.",
        "hands": [hand for players in range(2, 7) for hand in _whole_hands(players)],
        "single": _single_decisions(),
    }


def _text(saved: dict[str, Any]) -> str:
    def lines(rows: list[dict[str, Any]]) -> str:
        return ",\n".join(json.dumps(row, separators=(",", ":")) for row in rows)

    about = json.dumps(saved["about"])
    hands, single = lines(saved["hands"]), lines(saved["single"])
    return f'{{"about":{about},"hands":[\n{hands}\n],"single":[\n{single}\n]}}\n'


def _simulator_is_ready() -> bool:
    try:
        find_library()
    except SimulatorError:
        return False
    return bool(os.environ.get(TABLE_ENVIRONMENT_VARIABLE))


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class MeasuredTests(unittest.TestCase):
    def test_they_play_whole_tournaments(self) -> None:
        for name in ASKED:
            seen: list[torch.Tensor] = []

            def watched(features: torch.Tensor, player=people.person(name)) -> torch.Tensor:
                logits = player(features)
                seen.append(logits.exp().sum(dim=-1))
                self.assertTrue(bool((logits[features[:, -ACTION_COUNT:] == 0] < -1e6).all()))
                place = measured.situation(people.Look(features))
                self.assertTrue(0 <= int(place.min()) and int(place.max()) < measured.SITUATIONS)
                return logits

            lineups = {"alone": Lineup((0,) * 6)}
            evaluate.play({0: watched}, lineups, tournaments=24, tables=24, threads=2, odd_sizes=0.5)
            np.testing.assert_allclose(torch.cat(seen), 1.0, atol=1e-5)

    def test_they_see_the_same_with_half_precision(self) -> None:
        """Some processors do the networks in bfloat16, where 19.95 big blinds are 20."""
        ignored = np.zeros(256, dtype=np.float32)
        lineups, dice = [Lineup((0,) * 6)], np.random.default_rng(5)
        with Simulator(
            lineups, tables=256, threads=1, seed=5, collect=False, random_start=1.0, odd_sizes=0.5
        ) as simulator:
            for _ in range(100):
                features = torch.from_numpy(simulator.features).clone()
                right = measured.situation(people.Look(features))
                with torch.autocast("cpu", dtype=torch.bfloat16):
                    self.assertTrue(torch.equal(measured.situation(people.Look(features)), right))
                simulator.step(_some_action(features, dice), ignored)

    def test_who_has_these_names(self) -> None:
        for name in ("medida 0", "medida 99", "medida B 99", "medida", "medida 1.x"):
            with self.assertRaisesRegex(ValueError, "is nobody"):
                people.person(name)
        self.assertEqual(measured.names()[:2], ["medida 1", "medida 2"])
        self.assertEqual(measured.names("medida B")[0], "medida B 1")
        drawn = [name.partition(".")[0] for name in measured.crowd(4000)]
        for name, one in zip(measured.names(), measured._set("medida")["clases"]):
            self.assertAlmostEqual(drawn.count(name) / 4000, one["en_la_mesa"], delta=0.04)
        players, lineups = measured.tables_of(20)
        self.assertEqual(len(lineups), 20)
        for lineup in lineups:
            self.assertEqual((lineup.codes[0], len(lineup.codes)), (0, 6))
            self.assertLessEqual({*lineup.codes[1:]}, {*players})

    def test_who_moves_enters_and_folds_more(self) -> None:
        of = measured._class("medida", 1)
        moved = measured._moved(of, 0.5, 0.5)
        start = 2 * measured.BEFORE
        self.assertTrue(bool((moved.folds[:start] <= of.folds[:start] + 1e-9).all()))
        self.assertTrue(bool((moved.folds[start:] >= of.folds[start:] - 1e-9).all()))
        self.assertTrue(bool((moved.folds + moved.raises <= 1 + 1e-9).all()))
        same = measured._moved(of, 0.0, 0.0)
        torch.testing.assert_close(same.folds, of.folds)
        torch.testing.assert_close(same.raises, of.raises)

    @unittest.skipUnless(SAVED.exists(), "nobody has saved the decisions yet")
    def test_the_saved_decisions_are_those_of_today(self) -> None:
        """If this fails, the program that fits them has been compared with something else: save them again."""
        self.assertEqual(SAVED.read_text(encoding="utf-8"), _text(decisions()))


if __name__ == "__main__":
    if sys.argv[1:] == ["--save"]:
        SAVED.write_text(_text(decisions()), encoding="utf-8", newline="\n")
        print(f"{SAVED}: {SAVED.stat().st_size:,} bytes")
    else:
        unittest.main()
