"""Self-play training and measuring.

The simulator tests need ``cargo build --release -p poker-sim`` and the variable
``POKERLAB_STRENGTH_TABLE``, which names the strength table; the first run writes
that file. Without them those tests are skipped.
"""

from __future__ import annotations

import contextlib
import ctypes
import dataclasses
import functools
import hashlib
import io
import itertools
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from functools import partial
from unittest import mock

TRAINING_ROOT = Path(__file__).resolve().parents[1]
if str(TRAINING_ROOT) not in sys.path:
    sys.path.insert(0, str(TRAINING_ROOT))

try:
    import numpy as np
    import torch
except ImportError as error:
    raise unittest.SkipTest("self-play needs numpy and torch") from error

# Before ONNX Runtime, because the package turns its telemetry off.
from pokerlab_training.selfplay import (  # noqa: E402
    absent_rule,
    against_people,
    distill,
    evaluate,
    people,
    publish,
    reads,
    recognise,
    river_habits,
    river_lessons,
    river_solve,
    strangers,
    turn_lessons,
    turn_solve,
)
from pokerlab_training.selfplay import river as river_module  # noqa: E402

try:
    import onnx  # noqa: F401
    import onnxruntime
except ImportError:
    onnxruntime = None

from pokerlab_training.selfplay import simulator as simulator_module  # noqa: E402
from pokerlab_training.selfplay import train as train_module  # noqa: E402
from pokerlab_training.selfplay.distill import dealt, distil  # noqa: E402
from pokerlab_training.selfplay.exam import EXAM  # noqa: E402
from pokerlab_training.selfplay.hands import began_with, by_stack  # noqa: E402
from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    ILLEGAL_LOGIT,
    INPUT_SCALE,
    Critic,
    NetworkSpec,
    Policy,
    half_precision,
)
from pokerlab_training.selfplay.publish import FIRST_PRIZE, measured  # noqa: E402
from pokerlab_training.selfplay.river_rule import (  # noqa: E402
    FOLD,
    RULES,
    Player,
    by_street,
    forbidden_folds,
    limits,
    river_duels,
    seated,
    with_rule,
)
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    EMPTY,
    IDLE,
    LEARNER,
    TABLE_ENVIRONMENT_VARIABLE,
    Lineup,
    Plan,
    Rows,
    Simulator,
    SimulatorError,
    Table,
    TurnPlan,
    TurnSizes,
    feature_names,
    find_library,
    layout_sha256,
)
from pokerlab_training.selfplay.train import (  # noqa: E402
    LEAGUE_SLOTS,
    TrainConfig,
    Trainer,
    hand_advantages,
)

TOOLS = TRAINING_ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import absent_players  # noqa: E402
import bot_habits  # noqa: E402
import coin_tricks  # noqa: E402
import cross_table  # noqa: E402
import old_friends  # noqa: E402
import pluribus_habits  # noqa: E402
import river_answers  # noqa: E402
import river_bets_and_raises  # noqa: E402
import river_cases  # noqa: E402
import river_rule_raises  # noqa: E402
import same_people  # noqa: E402

SPEC = NetworkSpec(feature_count=40, privileged_count=6, policy_width=16, critic_width=16)


def _slow_advantages(values, result, last, trace):
    output = np.zeros_like(values)
    carried = 0.0
    for index in reversed(range(len(values))):
        if last[index]:
            carried = result[index] - values[index]
        else:
            carried = values[index + 1] - values[index] + trace * carried
        output[index] = carried
    return output


def _positions(count: int) -> np.ndarray:
    """Random inputs whose last bytes say which actions are legal."""
    random = np.random.default_rng(5)
    features = random.integers(0, 256, (count, SPEC.feature_count), dtype=np.uint8)
    features[:, -ACTION_COUNT:] = 255 * random.integers(0, 2, (count, ACTION_COUNT), dtype=np.uint8)
    features[:, -ACTION_COUNT + 1] = 255
    return features


class AdvantageTests(unittest.TestCase):
    def test_match_the_textbook_recursion(self) -> None:
        random = np.random.default_rng(3)
        for trace in (0.0, 0.9, 1.0):
            for _ in range(50):
                lengths = random.integers(1, 9, size=random.integers(1, 40))
                last = np.concatenate(
                    [np.eye(1, size, size - 1, dtype=np.uint8)[0] for size in lengths]
                )
                result = np.repeat(random.normal(size=len(lengths)), lengths).astype(np.float32)
                values = random.normal(size=len(last)).astype(np.float32)
                expected = _slow_advantages(values, result, last, trace)
                np.testing.assert_allclose(
                    hand_advantages(values, result, last, trace), expected, atol=1e-5
                )

    def test_full_trace_recovers_result_minus_value(self) -> None:
        values = np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float32)
        result = np.array([7.0, 7.0, 7.0, -1.0], dtype=np.float32)
        last = np.array([0, 0, 1, 1], dtype=np.uint8)
        np.testing.assert_allclose(
            hand_advantages(values, result, last, 1.0), [6.0, 5.0, 4.0, -5.0]
        )


def _river_bet(names: list[str], beats: float = 0.85) -> torch.Tensor:
    """The river, one opponent who bet two pots, a hand that beats 85 % of all, and every
    action legal."""
    row = torch.zeros(1, len(names), dtype=torch.uint8)
    row[0, -ACTION_COUNT:] = 1
    for feature, value in {
        "street[3]": 255,
        "live_opponents[0]": 255,
        "to_call_log[0]": 90,
        "pot_odds[0]": round(255 * 2 / 5),
        "strength[0]": round(255 * beats),
    }.items():
        row[0, names.index(feature)] = value
    return row


def call(module: object, *arguments: object) -> str:
    """Runs a command of the package as from a terminal; returns what it prints."""
    printed = io.StringIO()
    with mock.patch.object(sys, "argv", ["command", *map(str, arguments)]):
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(io.StringIO()):
            module.main()
    return printed.getvalue()


class HelpTests(unittest.TestCase):
    def test_every_command_explains_itself(self) -> None:
        tools = (absent_players, bot_habits, coin_tricks, cross_table, old_friends, pluribus_habits)
        tools += (river_answers, river_bets_and_raises, river_cases, river_rule_raises, same_people)
        measures = (against_people, evaluate, river_habits, river_module, river_solve, turn_solve)
        lessons = river_lessons, turn_lessons
        for module in (*tools, *measures, distill, publish, train_module, *lessons):
            with self.subTest(module.__name__), self.assertRaises(SystemExit) as ended:
                call(module, "--help")
            self.assertEqual(ended.exception.code, 0)


class NetworkTests(unittest.TestCase):
    def test_policy_never_offers_an_illegal_action(self) -> None:
        torch.manual_seed(1)
        features = torch.from_numpy(_positions(64))
        logits = Policy(SPEC)(features)
        legal = features[:, -ACTION_COUNT:] != 0
        self.assertTrue(torch.all(logits[~legal] == ILLEGAL_LOGIT))
        self.assertTrue(torch.all(logits.softmax(-1)[~legal] == 0.0))
        self.assertTrue(torch.all(logits[legal].abs() < 10.0))

    def test_rare_actions_are_never_taken(self) -> None:
        torch.manual_seed(1)
        features, policy = torch.from_numpy(_positions(64)), Policy(SPEC)
        with torch.no_grad():
            policy.tower[-1].weight.mul_(300.0)
        before = policy(features).softmax(-1)
        policy.minimum_probability = 0.05
        after = policy(features).softmax(-1)
        rare = before < 0.05
        self.assertTrue(torch.any(rare & (before > 0.0)))
        self.assertTrue(torch.all(after[rare] == 0.0))
        expected = before.masked_fill(rare, 0.0)
        expected /= expected.sum(-1, keepdim=True)
        self.assertTrue(torch.allclose(after, expected, atol=1e-5))

    def test_half_precision_is_only_for_processors_that_gain_from_it(self) -> None:
        for supported in (False, True):
            with mock.patch.object(
                torch.cpu, "_is_amx_tile_supported", return_value=supported, create=True
            ):
                for wanted in (False, True):
                    with half_precision(wanted):
                        self.assertEqual(torch.is_autocast_enabled("cpu"), supported and wanted)

    def test_policy_cannot_see_the_critics_inputs(self) -> None:
        policy, critic = Policy(SPEC), Critic(SPEC)
        self.assertEqual(policy.tower[0].in_features, SPEC.feature_count)
        self.assertEqual(
            critic.tower[0].in_features, SPEC.feature_count + SPEC.privileged_count
        )


class RivalLogTests(unittest.TestCase):
    def test_what_a_rival_wins_is_told_apart_by_players_and_by_chips(self) -> None:
        names = [f"dealt_in[{index}]" for index in range(5)]
        names += ["stack_log[0]", "total_contribution_log[0]"]

        def shown(players: int, stack: float, put: float) -> list[int]:
            chips = [round(255 * np.log1p(amount) / np.log(451)) for amount in (stack, put)]
            return [255 * (players - 2 == index) for index in range(5)] + chips

        # The second row is an earlier decision of the hand of the third one.
        rows = mock.Mock(
            features=np.array(
                [shown(2, 5, 1), shown(6, 97, 3), shown(6, 60, 40), shown(6, 30, 1), shown(6, 9, 3)],
                dtype=np.uint8,
            ),
            result=np.array([1.0, 7.0, 7.0, -3.0, 0.0], dtype=np.float32),
            last=np.array([1, 0, 1, 1, 1], dtype=np.uint8),
        )
        groups = train_module.HandsByGroup(names)
        groups.add(rows)
        groups.add(rows)
        told = groups.take()
        self.assertEqual(
            {name: (row["hands"], row["gain"]) for name, row in told["by_players"].items()},
            {"2": (2, 1.0), "3": (0, 0.0), "4": (0, 0.0), "5": (0, 0.0), "6": (6, 1.3333)},
        )
        self.assertEqual(
            {name: (row["hands"], row["gain"]) for name, row in told["by_stack"].items()},
            {"up to 10": (2, 1.0), "10 to 25": (2, 0.0), "25 to 50": (2, -3.0), "over 50": (2, 7.0)},
        )
        spread = float(np.std([7.0, -3.0, 0.0]))
        self.assertAlmostEqual(told["by_players"]["6"]["ci95"], 1.96 * spread / 6**0.5, places=4)
        self.assertEqual(told["by_players"]["2"]["ci95"], 0.0)
        self.assertEqual(sum(row["hands"] for row in groups.take()["by_players"].values()), 0)

    def test_a_repeated_iteration_counts_once(self) -> None:
        def row(iteration: int, gain: float, hands: int = 100) -> dict[str, object]:
            groups = {
                "by_players": {
                    "2": {"hands": hands, "gain": 2 * gain, "ci95": 0.3},
                    "6": {"hands": 300, "gain": gain, "ci95": 0.1},
                }
            }
            return {"iteration": iteration, "rows": iteration * 1e6, "gain_target": gain} | groups

        rows = [row(25, 9.0), row(30, 0.1), {"iteration": 31, "rows": 31e6}, row(32, 5.0)]
        # The run stopped, and went on from its last checkpoint.
        rows += [{"iteration": 31, "rows": 31e6}, row(32, 0.2, hands=300), row(35, 0.4)]
        script = TRAINING_ROOT.parent / "entrenamiento" / "medida.py"
        with tempfile.TemporaryDirectory() as name:
            Path(name, "metrics.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
            command = [sys.executable, str(script), name]
            printed = subprocess.run(command, capture_output=True, text=True, check=True).stdout
            with open(Path(name, "metrics.jsonl"), "a") as file:
                file.write("".join(json.dumps(row(number, 0.3)) + "\n" for number in (70, 72, 75)))
            longer = subprocess.run(command, capture_output=True, text=True, check=True).stdout
        self.assertIn(f"{name}: 15.0 (último: 30.0 con 75.0 M)\n", longer)
        self.assertIn(f"{name}, con el doble de práctica: 30.0 (último: 30.0 con 75.0 M)\n", longer)
        first, players = printed.splitlines()
        self.assertEqual(first, f"{name}: 15.0 (último: 40.0 con 35.0 M)")
        # 100 hands at 0.2 and 300 at 0.4 of two players, out of a thousand.
        self.assertIn("2: +35.0 ±23.7 (40 %)", players)
        self.assertIn("6: +15.0 ±7.1 (60 %)", players)

    def test_what_a_rival_wins_is_told_for_each_kind_of_table(self) -> None:
        rows = [
            {"iteration": number, "rows": number * 1e6, "gain_target_2": 0.4, "gain_target_cash": 0.2}
            for number in (30, 35)
        ]
        script = TRAINING_ROOT.parent / "entrenamiento" / "medida.py"
        with tempfile.TemporaryDirectory() as name:
            Path(name, "metrics.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
            command = [sys.executable, str(script), name]
            printed = subprocess.run(command, capture_output=True, text=True, check=True).stdout
        self.assertEqual(printed.splitlines(), [
            f"{name}, mesas de 2: 40.0 (último: 40.0 con 35.0 M)",
            f"{name}, sin torneo: 20.0 (último: 20.0 con 35.0 M)",
        ])  # fmt: skip


class RiverRuleTests(unittest.TestCase):
    NAMES = [f"street[{index}]" for index in range(4)] + [
        "live_opponents[0]",
        "live_opponents[1]",
        "to_call_log[0]",
        "pot_odds[0]",
        *(f"raises_this_street[{index}]" for index in range(4)),
        "strength[0]",
    ]

    WIDE_NAMES = NAMES + [f"other[{index}]" for index in range(SPEC.feature_count - len(NAMES))]
    """As many as the inputs of ``SPEC``; the last ten say which actions are legal."""

    def decision(self, **changes: int) -> list[int]:
        """The river, one opponent who bet two pots, and a hand that beats 85 % of all."""
        row = dict.fromkeys(self.NAMES, 0) | {
            "street[3]": 255,
            "live_opponents[0]": 255,
            "to_call_log[0]": 90,
            "pot_odds[0]": round(255 * 2 / 5),
            "raises_this_street[1]": 255,
            "strength[0]": round(255 * 0.85),
        }
        for name, value in changes.items():
            row[f"{name[:-2]}[{name[-1]}]"] = value
        return [row[name] for name in self.NAMES]

    def test_a_good_hand_is_not_folded_to_a_big_bet_on_the_river(self) -> None:
        rows = {
            "two pots": self.decision(),
            "a weaker hand": self.decision(strength_0=round(255 * 0.8)),
            "the turn": self.decision(street_3=0, street_2=255),
            "two opponents": self.decision(live_opponents_0=0, live_opponents_1=255),
            "nothing to call": self.decision(to_call_log_0=0, pot_odds_0=0),
            "half a pot": self.decision(pot_odds_0=round(255 * 0.5 / 2)),
            "a pot": self.decision(pot_odds_0=round(255 / 3)),
            "ten pots, the same hand": self.decision(pot_odds_0=round(255 * 10 / 21)),
            "ten pots, a better hand": self.decision(
                pot_odds_0=round(255 * 10 / 21), strength_0=round(255 * 0.92)
            ),
        }
        features = torch.tensor(list(rows.values()), dtype=torch.uint8)
        asked, forbidden = forbidden_folds(self.NAMES, RULES[0])(features)
        answers = dict(zip(rows, zip(asked.tolist(), forbidden.tolist())))
        self.assertEqual(
            answers,
            {
                "two pots": (True, True),
                "a weaker hand": (True, False),
                "the turn": (False, False),
                "two opponents": (False, False),
                "nothing to call": (False, False),
                "half a pot": (False, False),
                "a pot": (True, True),
                "ten pots, the same hand": (True, False),
                "ten pots, a better hand": (True, True),
            },
        )
        # The same decisions for a network, with every action legal.
        wide = torch.ones(len(features), SPEC.feature_count, dtype=torch.uint8)
        wide[:, : len(self.NAMES)] = features
        policy = Policy(SPEC)
        alone, ruled = policy(wide), with_rule(policy, self.WIDE_NAMES, RULES[0])(wide)
        self.assertEqual((ruled[:, FOLD] == ILLEGAL_LOGIT).tolist(), forbidden.tolist())
        self.assertTrue(torch.equal(ruled[:, 1:], alone[:, 1:]))
        self.assertTrue(torch.equal(ruled[~forbidden], alone[~forbidden]))

    def test_a_forbidden_fold_goes_before_the_rare_actions(self) -> None:
        """The same case as in ``policy_agent.rs``. After them only the fold is left."""
        policy = Policy(SPEC)
        with torch.no_grad():
            policy.tower[-1].weight.zero_()
            policy.tower[-1].bias[:] = -50.0
            policy.tower[-1].bias[:3] = torch.tensor([0.97, 0.02, 0.01]).log()
        policy.minimum_probability = 0.03
        decision = _river_bet(self.WIDE_NAMES)
        for player, expected in (
            (policy, [1.0, 0.0, 0.0]),
            (with_rule(policy, self.WIDE_NAMES, RULES[0]), [0.0, 2 / 3, 1 / 3]),
        ):
            shares = player(decision).softmax(-1)[0]
            self.assertTrue(torch.allclose(shares[:3], torch.tensor(expected)), shares)
            self.assertAlmostEqual(shares.sum().item(), 1.0, places=6)

    def test_the_app_has_the_same_table(self) -> None:
        table = TRAINING_ROOT.parent / "crates/poker-policy/golden" / f"{RULES[0]}.json"
        self.assertEqual(json.loads(table.read_text(encoding="utf-8")), limits(RULES[0]).tolist())

    def test_the_second_rule_is_also_about_smaller_bets_but_not_raises(self) -> None:
        first, second = (limits(rule) for rule in RULES)
        big = first < 256
        self.assertTrue(np.array_equal(second[big], first[big]))
        # The rule covers any bet, and how much a hand has to beat grows with it.
        self.assertTrue(np.all(second < 256) and np.all(np.diff(second) >= 0))
        cases = {
            "half a pot, 63 %": ({"pot_odds_0": 64, "strength_0": round(255 * 0.63)}, True),
            "half a pot, 60 %": ({"pot_odds_0": 64, "strength_0": round(255 * 0.60)}, False),
            "a tenth of a pot, 26 %": ({"pot_odds_0": 21, "strength_0": round(255 * 0.26)}, True),
            "a tenth of a pot, 20 %": ({"pot_odds_0": 21, "strength_0": round(255 * 0.20)}, False),
            "less than any limit": ({"pot_odds_0": 1, "strength_0": round(255 * 0.22)}, True),
            "two pots, 81 %": ({"strength_0": round(255 * 0.81)}, False),
            "two pots, 85 %": ({}, True),
        }
        masks = forbidden_folds(self.NAMES, RULES[1])
        for title, (changes, expected) in cases.items():
            for raises in (1, 2, 3):
                with self.subTest(title, raises=raises):
                    row = self.decision(
                        **{"raises_this_street_1": 0} | {f"raises_this_street_{raises}": 255} | changes
                    )
                    decision = torch.tensor([row], dtype=torch.uint8)
                    about = "two pots" in title or raises == 1
                    asked, forbidden = (mask.item() for mask in masks(decision))
                    self.assertEqual((asked, forbidden), (about, about and expected))
                    # To a raise it answers as the first rule, which does not tell them apart.
                    if raises > 1:
                        old = forbidden_folds(self.NAMES, RULES[0])(decision)
                        self.assertEqual([mask.item() for mask in old], [asked, forbidden])
        with self.assertRaisesRegex(ValueError, "river_rule.v3 is not a river rule"):
            limits("river_rule.v3")

    def test_another_network_can_play_the_river_against_one_opponent(self) -> None:
        torch.manual_seed(7)
        before, river = Policy(SPEC), Policy(SPEC)
        features = torch.ones(5, SPEC.feature_count, dtype=torch.uint8)
        features[:, : len(self.NAMES)] = torch.tensor(
            [
                self.decision(),
                self.decision(street_3=0, street_2=255),
                self.decision(live_opponents_0=0, live_opponents_1=255),
                self.decision(strength_0=round(255 * 0.5)),
                self.decision(to_call_log_0=0, pot_odds_0=0),
            ],
            dtype=torch.uint8,
        )
        duels = torch.tensor([True, False, False, True, True])
        seen: list[int] = []

        def counted(policy: Policy):
            def play(rows: torch.Tensor) -> torch.Tensor:
                seen.append(len(rows))
                return policy(rows)

            return play

        with torch.inference_mode():
            mixed = by_street(counted(before), counted(river), self.WIDE_NAMES)
            logits = mixed(features)
            self.assertEqual(sorted(seen), [2, 3])
            self.assertTrue(torch.equal(logits[duels], river(features[duels])))
            self.assertTrue(torch.equal(logits[~duels], before(features[~duels])))
            # With a rule, it is the second network that has it.
            ruled = with_rule(river, self.WIDE_NAMES, RULES[1])
            both = seated(before, self.WIDE_NAMES, RULES[1], river)(features)
            self.assertTrue(torch.equal(both[duels], ruled(features[duels])))
            self.assertTrue(torch.equal(both[~duels], before(features[~duels])))
            self.assertEqual((both[:, FOLD] == ILLEGAL_LOGIT).tolist(), [True] + [False] * 4)
            # Decisions of only one kind, and none at all of the other.
            for some in (features[duels], features[~duels]):
                expected = river(some) if len(some) == 3 else before(some)
                self.assertTrue(torch.equal(mixed(some), expected))
        self.assertIs(seated(before, (), None), before)

    def test_one_limit_for_every_size_is_also_a_rule(self) -> None:
        rows = [
            self.decision(strength_0=round(255 * 0.61)),
            self.decision(strength_0=round(255 * 0.59)),
            self.decision(strength_0=255, pot_odds_0=round(255 / 3)),
        ]
        asked, forbidden = forbidden_folds(self.NAMES, 0.6)(torch.tensor(rows, dtype=torch.uint8))
        self.assertEqual(asked.tolist(), [True, True, False])
        self.assertEqual(forbidden.tolist(), [True, False, False])


class PublishTests(unittest.TestCase):
    def test_tournaments_with_the_same_cards_count_as_one_observation(self) -> None:
        random = np.random.default_rng(6)
        luck = random.choice([0.0, 2.1, FIRST_PRIZE], size=(2, 400, 1))
        payouts = np.repeat(luck, 6, axis=2)
        blocks = luck.mean(axis=(0, 2))
        result = measured("Todos", payouts)
        self.assertEqual(result["tournaments"], 2 * 400 * 6)
        self.assertAlmostEqual(result["roi"], blocks.mean() - 1.0)
        self.assertAlmostEqual(
            result["roi_high"] - result["roi"], 1.96 * blocks.std(ddof=1) / 400**0.5
        )
        self.assertAlmostEqual(result["first_rate"], (luck == FIRST_PRIZE).mean())

    def test_the_published_file_holds_the_results_of_this_model(self) -> None:
        for rules in ((None, None), (RULES[0], None), (RULES[0], absent_rule.RULE)):
            with self.subTest(rules):
                self.publish_and_refuse_others(*rules)

    def publish_and_refuse_others(self, rule: str | None, absent: str | None) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            model = directory / "bot"
            model.with_suffix(".onnx").write_bytes(b"network")
            about = {
                "training": {"checkpoint_sha256": "ab", "weights": "average"},
                "minimum_probability": 0.03,
            }
            if rule:
                about["river_rule"] = rule
            if absent:
                about["absent_rule"] = absent
            backend = self.write_manifest(directory, about)
            self.write_protocol(directory / "bot-run", backend, [390, 0, 210, 0, 0, 0])
            lag = {"policy_id": "lag"}
            self.write_protocol(directory / "lag-run", lag, [210, 0, 0, 0, 0, 0])

            describe = functools.partial(evaluate.describe, absent_rule=absent)
            bot = describe("ab", "average", False, 0.03, rule)
            waiting = {"name": evaluate.NEVER_BETS}
            row = {"tournaments": 10.0, "roi_ci95": 0.1, "wins": 0.2, "cashes": 0.4}
            groups = {
                "protocolo": dict.fromkeys(publish.PROTOCOL_LINEUPS, row | {"roi": -0.2}),
                "estilos": dict.fromkeys(publish.STYLE_LINEUPS, row | {"roi": 0.5}),
                "rivales": {"Versión 1": row | {"roi": 0.05}},
            }
            for file, player in (("bot", bot), ("never", waiting)):
                content = {"player": player, "results": groups}
                (directory / f"{file}.json").write_text(json.dumps(content))
            command = [model, "--protocol", directory / "bot-run", "--reference", directory / "lag-run"]
            command += ["--never-bets", directory / "never.json", "--earlier", directory / "bot.json"]
            command += ["--specialist", directory / "bot.json"]

            call(publish, *command, "--styles", directory / "bot.json")
            written = (directory / "bot.evaluation.json").read_bytes()
            self.assertNotIn(b"\r", written)
            evaluation = json.loads(written)
            protocol, styles, earlier, specialist = evaluation["groups"]
            self.assertAlmostEqual(protocol["total"]["roi"], 0.0)
            references = {row["name"]: row["roi"] for row in protocol["references"]}
            self.assertEqual(list(references), ["Cauto (TAG)", "Agresivo (LAG)", "Nunca apuesta"])
            self.assertAlmostEqual(references["Cauto (TAG)"], -1.0)
            self.assertAlmostEqual(references["Agresivo (LAG)"], -0.65)
            self.assertAlmostEqual(references["Nunca apuesta"], -0.2)
            self.assertAlmostEqual(styles["total"]["roi"], 0.5)
            for group in (earlier, specialist):
                self.assertEqual([row["name"] for row in group["opponents"]], ["Versión 1"])

            others = [
                waiting,
                describe("cd", "average", False, 0.03, rule),
                describe("ab", "policy", False, 0.03, rule),
                describe("ab", "average", True, 0.03, rule),
                describe("ab", "average", False, 0.0, rule),
                describe("ab", "average", False, 0.03, None if rule else RULES[0]),
                describe("ab", "average", False, 0.03, rule and RULES[1], "ef"),
                bot | {"absent_rule": None if absent else absent_rule.RULE},
            ]
            for player in others:
                content = {"player": player, "results": groups}
                (directory / "other.json").write_text(json.dumps(content))
                with self.subTest(player), self.assertRaises(SystemExit):
                    call(publish, *command, "--styles", directory / "other.json")
            self.publish_who_played_each_part(directory, about, command)

    def publish_who_played_each_part(
        self, directory: Path, about: dict[str, object], command: list[object]
    ) -> None:
        """If the bot works out its rivers, its network alone plays the protocol, and the whole
        bot a part of it."""
        backend = self.write_manifest(directory, about | {"river_plan": {}})
        alone = backend | {"network_alone": True}

        def publish_run(run: str) -> dict[str, object]:
            files = ["--styles", directory / "bot.json", "--protocol", directory / run]
            call(publish, *command, *files)
            return json.loads((directory / "bot.evaluation.json").read_text(encoding="utf-8"))

        def write_part(run: str, about: str, verdict: str) -> None:
            part = {"tournaments": 84, "first_rate": 0.5, "cash_rate": 0.75}
            total = {
                "network_alone": part | {"roi": 1.5, "margin95": 0.25},
                "difference": part | {"tournaments": 42, "roi": 0.125, "margin95": 0.5},
                "whole_bot": part | {"tournaments": 42, "roi": 1.625, "margin95": 0.5},
            }
            report = {
                "schema_version": "whole_bot_report.v1",
                "plan_sha256": f"plan of {about}",
                "network_sample_fingerprint_sha256": f"samples of {about}",
                "verdict": verdict,
                "total": total,
                "tournaments_with_rivers": 31,
                "rivers": {"worked_out": 57, "again": 3, "too_much": 2, "too_big": 1},
            }
            (directory / run / "whole-bot-report.json").write_text(json.dumps(report))

        payouts = [390, 0, 210, 0, 0, 0]
        self.write_protocol(directory / "together", backend, payouts, "strong")
        with self.assertRaisesRegex(SystemExit, "--network-alone"):
            publish_run("together")
        self.write_protocol(directory / "parts", alone, payouts, "strong")
        with self.assertRaisesRegex(SystemExit, "run-whole-bot"):
            publish_run("parts")
        write_part("parts", "together", "passes")
        with self.assertRaisesRegex(SystemExit, "is not about what its network played"):
            publish_run("parts")

        write_part("parts", "parts", "passes")
        evaluation = publish_run("parts")
        self.assertEqual(evaluation["strength_label"], "strong")
        whole, *others = evaluation["groups"]
        rows = [whole["total"], *whole["opponents"]]
        self.assertEqual([row["tournaments"] for row in rows], [42, 84, 42])
        self.assertEqual([row["roi"] for row in rows], [1.625, 1.5, 0.125])
        self.assertEqual([row["roi_low"] for row in rows], [1.125, 1.25, -0.375])
        self.assertEqual([row["roi_high"] for row in rows], [2.125, 1.75, 0.625])
        self.assertEqual(set(rows[0]), set(others[0]["total"]))
        for number in ("84 torneos", "42 de ellos", "57 rondas", "31 torneos", "2, porque", "1, porque"):
            self.assertIn(number, whole["description"])
        self.assertEqual(others[0]["id"], "frozen_protocol")
        self.assertTrue(all(publish.ALONE in group["description"] for group in others))

        # It takes both of them.
        write_part("parts", "parts", "undecided")
        self.assertEqual(publish_run("parts")["strength_label"], "experimental")
        self.write_protocol(directory / "weak", alone, payouts)
        write_part("weak", "weak", "passes")
        self.assertEqual(publish_run("weak")["strength_label"], "experimental")

    def write_manifest(self, directory: Path, about: dict[str, object]) -> dict[str, object]:
        """Returns how the plan of the protocol names this bot."""
        manifest = directory / "bot.manifest.json"
        manifest.write_text(json.dumps(about))
        files = (directory / "bot.onnx", manifest)
        return {"model": [hashlib.sha256(path.read_bytes()).hexdigest() for path in files]}

    def write_protocol(
        self,
        directory: Path,
        backend: dict[str, object],
        payouts: list[int],
        label: str = "experimental",
    ) -> None:
        """The smallest output of the evaluator: two blocks of seeds, six seats."""
        directory.mkdir()
        plan = {"master_seed": 1, "seed_blocks_per_lineup": 2, "candidate": {"backend": backend}}
        lock = {"plan_sha256": f"plan of {directory.name}", "plan": plan}
        (directory / "plan.lock.json").write_text(json.dumps(lock))
        report = {"promotion": {"label": label}}
        report["sample_fingerprint_sha256"] = f"samples of {directory.name}"
        (directory / "evaluation-report.json").write_text(json.dumps({"report": report}))
        samples = [
            {
                "lineup_id": lineup,
                "entry_fee": 100,
                "payout": payout,
                "paired_baselines": [{"payout": 0}],
            }
            for lineup in publish.PROTOCOL_LINEUPS
            for _ in range(2)
            for payout in payouts
        ]
        (directory / "samples.jsonl").write_text("\n".join(map(json.dumps, samples)) + "\n")


class EvaluateTests(unittest.TestCase):
    ROW = dict.fromkeys(
        "tournaments roi roi_ci95 wins bb_per_100 bb_per_100_ci95 entered raised".split(), 1.0
    )

    def test_the_tables_play_as_many_tournaments_as_they_are_asked(self) -> None:
        for asked, expected in ((3072, (3072, 1)), (10_000, (2500, 4)), (40, (40, 1)), (3073, (1537, 2))):
            with self.subTest(asked=asked):
                self.assertEqual(evaluate.shape(asked), expected)

    def test_results_say_who_played(self) -> None:
        """Even if the checkpoint is replaced while the tournaments are played."""
        policy = Policy(SPEC)
        state = {
            "spec": SPEC.to_json(),
            "layout_sha256": "layout",
            "average": policy.state_dict(),
            "policy": policy.state_dict(),
        }
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            checkpoint, output = directory / "checkpoint.pt", directory / "new" / "results.json"
            torch.save(state, checkpoint)
            played = hashlib.sha256(checkpoint.read_bytes()).hexdigest()
            limits = []

            def play(networks, lineups, **options):
                checkpoint.write_bytes(b"a later iteration")
                limits.append([networks[slot].minimum_probability for slot in sorted(networks)])
                return dict.fromkeys(lineups, self.ROW)

            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(evaluate, "play", side_effect=play),
            ):
                call(
                    evaluate, checkpoint, "--groups", "rivals", "--rival", f"Copia={checkpoint}",
                    "--rival", f"Otra={checkpoint}", "--weights", "policy",
                    "--minimum-probability", "0.03", "--rival-minimum-probability", "0.01",
                    "--json", output,
                )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual(results["player"], evaluate.describe(played, "policy", False, 0.03))
        self.assertEqual(results["results"], {"rivales": {"Copia": self.ROW, "Otra": self.ROW}})
        self.assertEqual(limits, [[0.03, 0.01]] * 2)

    def test_the_river_rule_is_played_by_whoever_is_told_to(self) -> None:
        policy = Policy(SPEC)
        weights = policy.state_dict()
        state = {"spec": SPEC.to_json(), "layout_sha256": "layout", "average": weights}
        names = RiverRuleTests.WIDE_NAMES
        decision = _river_bet(names)
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "results.json")
            torch.save(state, checkpoint)
            folds = []

            def play(networks, lineups, **options):
                with torch.inference_mode():
                    answers = [networks[slot](decision)[0, FOLD] for slot in sorted(networks)]
                folds.append([answer.item() != ILLEGAL_LOGIT for answer in answers])
                return dict.fromkeys(lineups, self.ROW)

            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(evaluate, "feature_names", return_value=tuple(names)),
                mock.patch.object(evaluate, "play", side_effect=play),
            ):
                for ours, theirs in itertools.product((None, *RULES), repeat=2):
                    with self.subTest(ours=ours, theirs=theirs):
                        options = ["--river-rule", ours] if ours else []
                        options += ["--rival-river-rule", theirs] if theirs else []
                        printed = call(
                            evaluate, checkpoint, "--groups", "rivals", "--rival",
                            f"Copia={checkpoint}", *options, "--json", output,
                        )  # fmt: skip
                        results = json.loads(output.read_text(encoding="utf-8"))
                        self.assertEqual(folds.pop(), [not ours, not theirs])
                        self.assertEqual(results["player"]["river_rule"], ours)
                        self.assertNotIn("river_checkpoint_sha256", results["player"])
                        self.assertEqual(
                            results["rivals"], {"minimum_probability": 0.0, "river_rule": theirs}
                        )
                        for rule in RULES:
                            self.assertEqual(printed.count(rule), [ours, theirs].count(rule))
                        self.assertEqual(printed.count("regla"), len(options) // 2)

    def test_only_the_one_that_is_measured_plays_with_the_rule_of_the_absent(self) -> None:
        state = {"spec": SPEC.to_json(), "layout_sha256": "layout"}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "results.json")
            torch.save({**state, "average": Policy(SPEC).state_dict()}, checkpoint)
            changes, players = [], []

            def play(networks, lineups, **options):
                changes.append(options["change"])
                return dict.fromkeys(lineups, self.ROW)

            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(evaluate, "play", side_effect=play),
            ):
                for options in ((), ("--absent-rule", absent_rule.RULE)):
                    printed = call(
                        evaluate, checkpoint, "--groups", "all", *options, "--json", output
                    )
                    self.assertEqual(printed.count(absent_rule.RULE), len(options) // 2)
                    players.append(json.loads(output.read_text(encoding="utf-8"))["player"])
        self.assertEqual(changes, [None] * 2 + [absent_rule.takes_the_blinds] * 2)
        self.assertNotIn("absent_rule", players[0])
        self.assertEqual(players[1], players[0] | {"absent_rule": absent_rule.RULE})

    def test_a_smaller_table_is_measured_but_not_published(self) -> None:
        state = {"spec": SPEC.to_json(), "layout_sha256": "layout"}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "results.json")
            torch.save({**state, "average": Policy(SPEC).state_dict()}, checkpoint)
            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(evaluate, "play", return_value={"any": self.ROW}) as play,
            ):
                for seats, cash, ante in ((6, False, 0), (3, False, 0), (6, True, 0), (6, False, 0.15)):
                    play.reset_mock()
                    call(
                        evaluate, checkpoint, "--rival", f"Copia={checkpoint}", "--json", output,
                        "--seats", seats, *(("--cash",) if cash else ()),
                        *(("--ante", ante) if ante else ()),
                    )  # fmt: skip
                    lineups = {}
                    for asked in play.call_args_list:
                        lineups |= asked.args[1]
                    kinds = {
                        (len(lineup.codes), lineup.cash, lineup.ante) for lineup in lineups.values()
                    }
                    self.assertEqual(kinds, {(seats, cash, ante)})
                    self.assertEqual("mixed" in lineups, seats == 6)
                    self.assertEqual(lineups["Copia"].codes, (LEARNER, *(1,) * (seats - 1)))
                    results = json.loads(output.read_text(encoding="utf-8"))
                    if (seats, cash, ante) == (6, False, 0):
                        self.assertNotIn("table", results)
                        found = publish.quick_results(output, results["player"])
                        self.assertEqual(set(found), {"protocolo", "estilos", "rivales"})
                        continue
                    said = {"seats": seats, "cash": cash} | ({"ante": ante} if ante else {})
                    self.assertEqual(results["table"], said)
                    with self.assertRaisesRegex(SystemExit, "about other tables than those"):
                        publish.quick_results(output, results["player"])

    def test_the_river_can_be_played_by_another_checkpoint(self) -> None:
        names = RiverRuleTests.WIDE_NAMES
        turn = _river_bet(names)
        turn[0, names.index("street[3]")], turn[0, names.index("street[2]")] = 0, 255
        decisions = torch.cat((_river_bet(names), turn))
        with tempfile.TemporaryDirectory() as name:
            paths = [Path(name, "bot.pt"), Path(name, "river.pt")]
            networks = [Policy(SPEC), Policy(SPEC)]
            for path, network in zip(paths, networks):
                about = {"spec": SPEC.to_json(), "layout_sha256": "layout"}
                torch.save({**about, "average": network.state_dict()}, path)
            output, answers = Path(name, "results.json"), []

            def play(networks, lineups, **options):
                with torch.inference_mode():
                    answers.append(networks[0](decisions))
                return dict.fromkeys(lineups, self.ROW)

            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(evaluate, "feature_names", return_value=tuple(names)),
                mock.patch.object(evaluate, "play", side_effect=play),
            ):
                call(
                    evaluate, paths[0], "--river-policy", paths[1], "--river-rule", RULES[1],
                    "--groups", "protocol", "--json", output,
                )  # fmt: skip
            player = json.loads(output.read_text(encoding="utf-8"))["player"]
            digests = [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths]
        with torch.inference_mode():
            before, river = networks[0](decisions[1:]), networks[1](decisions[:1])
        self.assertTrue(torch.equal(answers[0][:1, 1:], river[:, 1:]))
        self.assertEqual(answers[0][0, FOLD].item(), ILLEGAL_LOGIT)
        self.assertTrue(torch.equal(answers[0][1:], before))
        expected = evaluate.describe(digests[0], "average", False, 0.0, RULES[1], digests[1])
        self.assertEqual(player, expected)
        self.assertEqual(player["river_checkpoint_sha256"], digests[1])

    def test_mistakes_are_noticed_before_playing(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            checkpoint, snapshot = directory / "checkpoint.pt", directory / "snapshots" / "40.pt"
            weights = Policy(SPEC).state_dict()
            about = {"spec": SPEC.to_json(), "layout_sha256": "layout"}
            torch.save({**about, "average": weights}, checkpoint)
            snapshot.parent.mkdir()
            torch.save(weights, snapshot)
            (directory / "run.json").write_text(json.dumps(about))
            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout") as layout,
                mock.patch.object(evaluate, "play") as play,
            ):
                for option in ("--minimum-probability", "--rival-minimum-probability"):
                    with self.assertRaisesRegex(ValueError, "minimum probability must be in"):
                        call(evaluate, checkpoint, "--rival", snapshot, option, 0.1)
                with self.assertRaisesRegex(ValueError, "only the averaged weights"):
                    call(evaluate, snapshot, "--weights", "policy")
                with self.assertRaises(SystemExit):
                    call(evaluate, checkpoint, "--json", directory)
                for policy, *option in (
                    (evaluate.NEVER_BETS, "--river-rule", RULES[0]),
                    (evaluate.NEVER_BETS, "--river-policy", checkpoint),
                    (evaluate.NEVER_BETS, "--absent-rule", absent_rule.RULE),
                    (checkpoint, "--rival-river-rule", RULES[0]),
                    (checkpoint, "--river-rule"),
                    (checkpoint, "--river-rule", "river_rule.v3"),
                    (checkpoint, "--absent-rule", "absent_rule.v2"),
                ):
                    with self.assertRaises(SystemExit):
                        call(evaluate, policy, *option)
                layout.return_value = "a later one"
                with self.assertRaisesRegex(RuntimeError, "build it again"):
                    call(evaluate, checkpoint)
        play.assert_not_called()

    def test_rivals_have_different_names(self) -> None:
        texts = ("runs/a/checkpoint.pt", "runs/b/checkpoint.pt", "runs/a/snapshots/000680.pt")
        names = [evaluate.named_path(text)[0] for text in texts]
        self.assertEqual(names, ["a/checkpoint", "b/checkpoint", "a/000680"])
        with tempfile.TemporaryDirectory() as name:
            odd = Path(name, "lr=0.001", "checkpoint.pt")
            odd.parent.mkdir()
            odd.touch()
            self.assertEqual(evaluate.named_path(str(odd)), ("lr=0.001/checkpoint", odd))
            self.assertEqual(evaluate.named_path(f"Primera={odd}"), ("Primera", odd))
        with self.assertRaises(SystemExit):
            call(evaluate, "never-bets", "--rival", "Una=a.pt", "--rival", "Una=b.pt")


class ToolTests(unittest.TestCase):
    def test_tools_give_the_river_rule_to_whoever_is_told_to(self) -> None:
        names = RiverRuleTests.WIDE_NAMES
        decision = _river_bet(names)
        policies = [Policy(SPEC), Policy(SPEC)]
        paths = [("bot", Path("bot.pt")), ("others", Path("others.pt"))]
        loaded = [(policy, "digest") for policy in policies * 3]
        with (
            mock.patch.object(bot_habits, "load_policy", side_effect=loaded),
            mock.patch.object(bot_habits, "feature_names", return_value=tuple(names)) as asked,
        ):
            self.assertEqual(bot_habits.load_players(paths, [None, None]), policies)
            asked.assert_not_called()
            only_others = bot_habits.load_players(paths, [None, RULES[0]])
            alone = bot_habits.load_players(paths[:1], [RULES[1]])
        self.assertIs(only_others[0], policies[0])
        other, ruled = policies[1], only_others[1]
        with torch.inference_mode():
            self.assertNotEqual(other(decision)[0, FOLD].item(), ILLEGAL_LOGIT)
            self.assertEqual(ruled(decision)[0, FOLD].item(), ILLEGAL_LOGIT)
            self.assertEqual(alone[0](decision)[0, FOLD].item(), ILLEGAL_LOGIT)
            # Nothing else changes, and a worse hand is folded as before.
            weaker = _river_bet(names, beats=0.5)
            self.assertTrue(torch.equal(ruled(decision)[0, 1:], other(decision)[0, 1:]))
            self.assertTrue(torch.equal(ruled(weaker), other(weaker)))
        for tool in (bot_habits, river_answers):
            with self.assertRaises(SystemExit):
                call(tool, "a=a.pt", "--others-river-rule", RULES[0])
        both = ("--rule", "size", "--others-river-rule", RULES[0])
        with self.assertRaises(SystemExit):
            call(river_answers, "a=a.pt", "--others", "b=b.pt", *both)

    def test_a_bet_earns_what_not_making_it_would_not_have(self) -> None:
        # Folded or not, price, pot to win, pot before the bet, how often a bluff has to
        # work, the hand that answers, the hand that bet, and whether the answer was a raise.
        pot_bet = (10.0, 20.0, 10.0, 0.5)
        answers = np.array(
            [
                (0, *pot_bet, 0.6, 0.2, 0),  # a bluff that works wins the pot
                (0, *pot_bet, 0.1, 0.9, 0),  # the best hand wins nothing more by betting
                (1, *pot_bet, 0.6, 0.9, 0),  # called by a worse hand, it wins the bet
                (1, *pot_bet, 0.95, 0.9, 1),  # called or raised by a better one, it loses it
                (0, *pot_bet, 0.7, 0.7, 0),  # a pot that would have been split
                # A raise to 20 over a bet of 5 into 10: calling would have lost those 5.
                (0, 15.0, 35.0, 15.0, 20 / 35, 0.8, 0.3, 0),
                (1, 15.0, 35.0, 15.0, 20 / 35, 0.8, 0.3, 0),
            ]
        )
        cost, earned = river_answers.bets_earned(answers)
        np.testing.assert_allclose(cost, [1.0] * 5 + [0.75] * 2)
        np.testing.assert_allclose(earned, [10.0, 0.0, 10.0, -10.0, 5.0, 20.0, -15.0])

        # Sixty bluffs that work and forty value bets that lose, in 1,000 hands of the bettor.
        printed = river_answers.report(np.repeat(answers[[0, 3]], [60, 40], axis=0), 1000)
        row = next(line for line in printed.splitlines() if line.startswith("  0.95 to 1.3"))
        self.assertEqual(
            row.split()[3:], "100 10.00 60.0 60.0 40.0 -40.00 +60.00 +20.00 ±19.20".split()
        )

    def test_another_network_can_decide_in_part_of_the_hand(self) -> None:
        needed = [f"street[{street}]" for street in range(4)]
        needed += [f"live_opponents[{index}]" for index in range(5)]
        needed += ["stack_log[0]", "total_contribution_log[0]"]
        names = [name for name in needed if name not in RiverRuleTests.WIDE_NAMES]
        names += RiverRuleTests.WIDE_NAMES
        rows = torch.zeros(6, len(names), dtype=torch.uint8)
        rows[:, -ACTION_COUNT:] = 1
        log = lambda chips: round(255 * np.log1p(chips) / np.log(451.0))  # noqa: E731
        for row, (street, opponents, left, paid) in enumerate(
            ((0, 3, 30, 1), (1, 2, 12, 7), (2, 1, 5, 40), (3, 2, 90, 9), (3, 1, 2, 60), (3, 1, 9, 9))
        ):
            rows[row, names.index(f"street[{street}]")] = 255
            rows[row, names.index(f"live_opponents[{opponents - 1}]")] = 255
            rows[row, names.index("stack_log[0]")] = log(left)
            rows[row, names.index("total_contribution_log[0]")] = log(paid)
        for place, expected in {
            "flop": [0, 1, 1, 1, 1, 1],
            "turn": [0, 0, 1, 1, 1, 1],
            "river": [0, 0, 0, 1, 1, 1],
            "duel": [0, 0, 0, 0, 1, 1],
            "short": [0, 1, 0, 0, 0, 1],
        }.items():
            with self.subTest(place=place):
                self.assertEqual(cross_table.place(place, names)(rows).int().tolist(), expected)
        with self.assertRaisesRegex(ValueError, "is not a place"):
            cross_table.place("later", names)
        self.assertEqual(
            cross_table.parts("a/b.pt+v1@duel:c=1+2.pt@short:D:d.pt+v2"),
            [
                (None, Path("a/b.pt"), RULES[0]),
                ("duel", Path("c=1+2.pt"), None),
                ("short", Path("D:d.pt"), RULES[1]),
            ],
        )

    def test_a_table_goes_on_with_the_matches_that_it_has(self) -> None:
        network = Policy(SPEC)
        about = {"spec": SPEC.to_json(), "layout_sha256": "layout"}
        played, asked = [], []

        def play(networks, lineups, **options):
            played.append((*lineups, options["seed"]))
            asked.append(options)
            won = 10.0 + len(played)
            return {name: dict.fromkeys(("bb_per_100", "bb_per_100_ci95", "roi", "roi_ci95"), won) for name in lineups}

        with tempfile.TemporaryDirectory() as name:
            paths = [Path(name, f"{index}.pt") for index in range(3)]
            for path in paths:
                torch.save({**about, "average": network.state_dict()}, path)
            output = Path(name, "table.json")
            bots = ["--bot", f"one={paths[0]}", "--bot", f"other={paths[1]}"]
            rivals = ["--rival", f"first={paths[1]}"]
            with (
                mock.patch.object(evaluate, "layout_sha256", return_value="layout"),
                mock.patch.object(cross_table, "feature_names", return_value=tuple(RiverRuleTests.WIDE_NAMES)),
                mock.patch.object(cross_table, "play", side_effect=play),
            ):
                call(cross_table, *bots, *rivals, "--json", output, "--seed", 4)
                rivals += ["--rival", f"second={paths[2]}"]
                printed = call(cross_table, *bots, *rivals, "--json", output, "--seed", 4)
                self.assertEqual(played, [("first", 4), ("first", 4), ("second", 4), ("second", 4)])
                table = [" ".join(line.split()) for line in printed.splitlines()[-3:]]
                self.assertEqual(table, [
                    "most average first second",
                    "one 13.0 ±13.0 12.0 11.0 ±11.0 13.0 ±13.0",
                    "other 14.0 ±14.0 13.0 12.0 ±12.0 14.0 ±14.0",
                ])  # fmt: skip
                for other in (
                    ("--seed", 5), ("--seed", 4, "--seats", 2), ("--seed", 4, "--cash"),
                    ("--seed", 4, "--small-bet"), ("--seed", 4, "--ante", 0.15),
                    ("--seed", 4, "--deep-patch"), ("--seed", 4, "--rival-deep-patch"),
                    ("--seed", 4, "--full-table"), ("--seed", 4, "--cash", "--full-table"),
                ):  # fmt: skip
                    with self.assertRaises(SystemExit):
                        call(cross_table, *bots, *rivals, "--json", output, *other)
                # The same files, but not the same player: it has a rule, or another place.
                mixed = f"mixed={paths[0]}@turn:{paths[1]}"
                call(cross_table, "--bot", mixed, *rivals[:2], "--json", output, "--seed", 4)
                for changed in (f"one={paths[0]}+v1", mixed.replace("turn", "duel")):
                    with self.subTest(changed=changed), self.assertRaises(SystemExit):
                        call(cross_table, "--bot", changed, *rivals[:2], "--json", output, "--seed", 4)
                printed = call(cross_table, *bots, *rivals, "--json", output, "--seed", 4, "--parts")
                self.assertEqual(printed.count("without --parts"), 4)
                self.assertEqual(len(played), 5)
                self.assertFalse(any(options["rows"] for options in asked))
                self.assertFalse(any(options["deep_patch"] for options in asked))
                for given, patched in (("--deep-patch", [1]), ("--rival-deep-patch", [0])):
                    call(cross_table, *bots[:2], *rivals[:2], "--json", Path(name, given), given)
                    self.assertEqual(asked.pop()["deep_patch"], patched)
                # Only the bots, and only where the simulator would do it.
                self.assertFalse(any(options["full_table"] for options in asked))
                cash = Path(name, "cash")
                call(cross_table, *bots[:2], *rivals[:2], "--json", cash, "--cash", "--full-table")
                self.assertEqual(asked.pop()["full_table"], (cross_table.BOT,))
                call(cross_table, *bots[:2], *rivals[:2], "--small-bet")
                # Only the bots make it, and nobody if it is not asked for.
                small = [options["small_bets"] for options in asked]
                self.assertEqual(small, [()] * 5 + [(cross_table.BOT,)])
                with self.assertRaisesRegex(ValueError, "is not a place"):
                    call(cross_table, "--bot", f"mix={paths[0]}@{paths[1]}", *rivals)
                torch.save({**about, "average": Policy(SPEC).state_dict()}, paths[2])
                with self.assertRaises(SystemExit):
                    call(cross_table, *bots, *rivals, "--json", output, "--seed", 4)
            matches = json.loads(output.read_text(encoding="utf-8"))["matches"]
        self.assertEqual({bot: list(row) for bot, row in matches.items()}, {
            "one": ["first", "second"], "other": ["first", "second"], "mixed": ["first"],
        })  # fmt: skip

    def test_the_rule_turns_folds_into_calls_and_raises_in_proportion(self) -> None:
        torch.manual_seed(2)
        names = RiverRuleTests.WIDE_NAMES
        features = torch.from_numpy(_positions(64))
        features[::2] = torch.where(_river_bet(names) > 0, _river_bet(names), features[::2])
        features[:, -ACTION_COUNT:] = torch.from_numpy(_positions(64))[:, -ACTION_COUNT:]
        policy = Policy(SPEC)
        with torch.no_grad():
            policy.tower[-1].weight.mul_(30.0)
            logits = policy(features)
        forbidden = forbidden_folds(names, RULES[0])(features)[1]
        self.assertTrue(forbidden.any() and not forbidden.all())
        played, wanted = river_rule_raises.rule_effect(logits, forbidden)
        with torch.inference_mode():
            self.assertTrue(torch.equal(played, with_rule(policy, names, RULES[0])(features)))
        before = logits.double().softmax(-1)
        fold, raises = before[:, FOLD], before[:, 2:].sum(-1)
        more = torch.where(forbidden, fold * raises / (1 - fold), 0.0)
        self.assertGreater(float(more.max()), 0.01)
        np.testing.assert_allclose(wanted[:, 0], fold, atol=1e-6)
        np.testing.assert_allclose(wanted[:, 1], before[:, 1], atol=1e-6)
        np.testing.assert_allclose(wanted[:, 2], raises, atol=1e-6)
        np.testing.assert_allclose(wanted[:, 3], more, atol=1e-5)
        all_in = torch.where(forbidden, fold * before[:, 9] / (1 - fold), 0.0)
        np.testing.assert_allclose(wanted[:, 4], all_in, atol=1e-5)

    def test_more_raises_are_counted_per_hand_and_kind_of_decision(self) -> None:
        # What the hand beats, the bet in pots, whether the rule forbids the fold and a
        # raise is legal, and fold, call, raise, more raises and more all-ins.
        rows = np.array(
            [
                (186 / 255, 1.0, 1, 1, 0.5, 0.4, 0.1, 0.1, 0.05),  # what the rule calls 73 %
                (0.85, 2.0, 1, 0, 0.2, 0.8, 0.0, 0.0, 0.0),
                (0.95, 1.5, 1, 1, 0.0, 0.5, 0.5, 0.0, 0.0),
                (0.5, 1.0, 0, 1, 0.9, 0.1, 0.0, 0.0, 0.0),  # folded as before
            ]
        )
        groups = {name: len(some) for name, some in river_rule_raises.groups(rows).items()}
        legal, not_legal = "a raise is legal", "no raise is legal"
        expected = {
            ("all",): 3,
            (legal,): 2,
            (legal, "hand beats 73 to 80 %"): 1,
            (legal, "hand beats 90 to 100 %"): 1,
            (legal, "bet of 0.95 to 1.2 pots"): 1,
            (legal, "bet of 1.2 to 1.75 pots"): 1,
            (legal, "it folded 0 to 50 %"): 1,
            (legal, "it folded 50 to 90 %"): 1,
            (not_legal,): 1,
            (not_legal, "hand beats 80 to 90 %"): 1,
            (not_legal, "bet of 1.75 to 2.5 pots"): 1,
            (not_legal, "it folded 0 to 50 %"): 1,
        }
        self.assertEqual({name: count for name, count in groups.items() if count}, expected)
        everything = river_rule_raises.summary(rows[:3], hands=1000)
        self.assertEqual(everything["cases"], 3)
        self.assertAlmostEqual(everything["per_100_hands"], 0.3)
        self.assertAlmostEqual(everything["fold"], 0.7 / 3)
        self.assertAlmostEqual(everything["folds_less_per_100_hands"], 0.07)
        self.assertAlmostEqual(everything["raises_more_per_100_hands"], 0.01)
        self.assertAlmostEqual(everything["all_in_more_per_100_hands"], 0.005)
        played = {"hands": 1000.0, "tournaments": 5.0, "river_answers": 40.0, "river_raises": 4.0}
        printed = river_rule_raises.report(rows, played)
        self.assertIn("a bet of 0.95 pots or more to answer: 4 decisions, 0.400 per 100", printed)
        self.assertIn("a bet of any size", river_rule_raises.report(rows, played, RULES[1]))
        self.assertIn("forbids the fold in 3 of them", printed)
        self.assertIn("raises 0.400 times per 100 hands with the rule", printed)
        self.assertIn("(10.0 % of 4.00 answers)", printed)

    def test_decisions_are_noted_while_the_bot_plays_with_the_rule(self) -> None:
        names = RiverRuleTests.WIDE_NAMES
        only_call = _river_bet(names, beats=0.95)
        only_call[0, -ACTION_COUNT + 2 :] = 0
        turn = _river_bet(names)
        turn[0, names.index("street[3]")], turn[0, names.index("street[2]")] = 0, 255
        decisions = torch.cat((_river_bet(names), _river_bet(names, beats=0.5), turn, only_call))
        wanted = torch.tensor([0.6, 0.3, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.08]).log()

        def bot(features: torch.Tensor) -> torch.Tensor:
            legal = features[:, -ACTION_COUNT:] != 0
            return wanted.expand(len(features), -1).masked_fill(~legal, ILLEGAL_LOGIT)

        class Tables:
            """Shows those four decisions two hundred times each, and then it is over."""

            feature_names, illegal_actions, taken = tuple(names), 0, []

            def __init__(self, lineups: list[Lineup], *, tables: int, **options: object) -> None:
                self.features = decisions.repeat(tables // 4, 1).numpy()
                self.policy = np.zeros(tables, dtype=np.int8)

            def __enter__(self) -> "Tables":
                return self

            def __exit__(self, *_: object) -> None:
                pass

            def step(self, actions: np.ndarray, ignored: np.ndarray) -> None:
                self.taken.append(actions.copy())
                self.policy[:] = IDLE

            def tallies(self) -> None:
                return None

            def tally(self, tallies: None, lineup: int, code: int) -> dict[str, float]:
                return {"hands": 4000.0, "tournaments": 60.0}

        with mock.patch.object(river_rule_raises, "Simulator", Tables):
            rows, played = river_rule_raises.note(bot, None, tournaments=800, tables=800, seed=3)
        (actions,) = Tables.taken
        folded = (actions.reshape(-1, 4) == FOLD).mean(axis=0)
        # Only the worse hand and the hand on the turn are folded, as often as before.
        self.assertEqual(folded[0], 0.0)
        self.assertEqual(folded[3], 0.0)
        self.assertTrue(0.5 < folded[1] < 0.7 and 0.5 < folded[2] < 0.7)
        # The turn is not noted. Of the others: what the hand beats, the bet, whether the
        # rule forbids the fold and a raise is legal, and what the policy wanted.
        self.assertEqual(rows.shape, (600, 9))
        np.testing.assert_allclose(
            rows[:3],
            [
                (217 / 255, 2.0, 1, 1, 0.6, 0.3, 0.1, 0.15, 0.12),
                (128 / 255, 2.0, 0, 1, 0.6, 0.3, 0.1, 0.0, 0.0),
                (242 / 255, 2.0, 1, 0, 2 / 3, 1 / 3, 0.0, 0.0, 0.0),
            ],
            atol=1e-6,
        )
        self.assertEqual(played["hands"], 4000.0)
        self.assertEqual(played["tournaments"], 10.0)
        self.assertEqual(played["river_answers"], 600.0)
        # A tenth of two in three answers as before, and what the rule adds to one of them.
        self.assertAlmostEqual(played["river_raises"], 200 * (0.1 + 0.25), places=3)


def _simulator_is_ready() -> bool:
    try:
        find_library()
    except SimulatorError:
        return False
    return bool(os.environ.get(TABLE_ENVIRONMENT_VARIABLE))


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class SimulatorTests(unittest.TestCase):
    def test_a_library_with_other_arguments_is_refused(self) -> None:
        with mock.patch.object(simulator_module, "INTERFACE_VERSION", 0):
            with self.assertRaisesRegex(SimulatorError, "does not match this package"):
                Simulator([Lineup((0,) * 6)], tables=1, threads=1, seed=1)
            # Asked for its layout, it must not make a good checkpoint look old.
            with self.assertRaisesRegex(SimulatorError, "does not match this package"):
                layout_sha256()

    def test_every_table_plays_its_quota_to_the_end(self) -> None:
        tables, quota = 60, 3
        random = np.random.default_rng(4)
        lineups = [Lineup((0,) * 6), Lineup((0, 1, 1, 1, 1, 1))]
        # A training begins its tables at any point of a tournament, but not a measure.
        with Simulator(
            lineups, tables=tables, threads=2, seed=9, collect=True, quota=quota
        ) as simulator:
            ignored = np.zeros(tables, dtype=np.float32)
            while np.any(simulator.policy != IDLE):
                legal = simulator.features[:, -ACTION_COUNT:] != 0
                actions = (random.random(legal.shape) * legal).argmax(axis=1)
                simulator.step(actions.astype(np.uint8), ignored)
            tallies = simulator.tallies()
            self.assertEqual(simulator.illegal_actions, 0)
            alone = simulator.tally(tallies, 0, 0)
            hero, others = (simulator.tally(tallies, 1, code) for code in (0, 1))
        self.assertEqual(alone["tournaments"] / 6 + hero["tournaments"], tables * quota)
        self.assertEqual(others["tournaments"], 5 * hero["tournaments"])
        # Nobody is left out of the prizes: 390 + 210 in every tournament.
        self.assertEqual(alone["prize"], 600 * alone["tournaments"] / 6)
        self.assertEqual(hero["prize"] + others["prize"], 600 * hero["tournaments"])

    def test_a_table_may_begin_with_fewer_players(self) -> None:
        tables, quota, first = 40, 2, {}
        random = np.random.default_rng(5)
        for seats in range(2, 7):
            options = {"tables": tables, "threads": 2, "seed": 3, "collect": False, "quota": quota}
            with Simulator([Table(seats).one_among(LEARNER, 1)], **options) as simulator:
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                self.assertEqual(set(look.count("dealt_in", 5).tolist()), {seats - 2})
                self.assertEqual(set(look.seen("chip_share").tolist()), {int(255 / seats + 0.5)})
                first[seats] = look.seen("stack_log").tolist()
                ignored = np.zeros(tables, dtype=np.float32)
                while np.any(simulator.policy != IDLE):
                    self.assertLessEqual(set(simulator.policy.tolist()), {LEARNER, 1, IDLE})
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                self.assertEqual(simulator.illegal_actions, 0)
                tallies = simulator.tallies()
                hero, others = (simulator.tally(tallies, 0, code) for code in (LEARNER, 1))
            played = tables * quota
            self.assertEqual(hero["tournaments"], played)
            self.assertEqual(others["tournaments"], (seats - 1) * played)
            # The two best share all the entries, and the first one takes 65 % of them.
            for name, total in (("prize", 100 * seats), ("wins", 1), ("cashes", 2)):
                self.assertEqual(hero[name] + others[name], total * played)
            squares = (65 * seats) ** 2 + (35 * seats) ** 2
            self.assertEqual(hero["prize_squared"] + others["prize_squared"], squares * played)
        # Everybody begins with the same chips as always; between two, one has put its blind.
        for seats in range(3, 7):
            self.assertEqual(first[seats], first[6])
        self.assertLessEqual(set(first[2]), {first[6][0] - 1, first[6][0]})

    def test_whoever_learns_is_never_left_out_of_a_small_table(self) -> None:
        tables, random = 100, np.random.default_rng(6)
        options = {"threads": 1, "seed": 4, "quota": 1, "random_start": 1.0, "collect": False}
        for seats in (3, 5, 6):
            # With so many lineups, almost every table has its own.
            lineups = [Table(seats).one_among(LEARNER, 1)] * 1000
            with Simulator(lineups, tables=tables, **options) as simulator:
                ignored = np.zeros(tables, dtype=np.float32)
                while np.any(simulator.policy != IDLE):
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                tallies = simulator.tallies()
            hands = [
                [simulator.tally(tallies, table, code)["hands"] for code in (LEARNER, 1)]
                for table in range(len(lineups))
            ]
            hands = [each for each in hands if sum(each)]
            self.assertGreater(len(hands), 80)
            # With six, a tournament that starts halfway may have lost anybody already.
            self.assertEqual(all(its for its, _ in hands), seats < 6)

    def test_without_a_tournament_everybody_has_chips_in_every_hand(self) -> None:
        tables, quota, random = 30, 2, np.random.default_rng(8)
        options = {"tables": tables, "threads": 2, "seed": 3, "quota": quota, "collect": False}
        for seats, start in ((2, 0.0), (3, 0.0), (6, 0.0), (6, 1.0)):
            lineup = Table(seats, cash=True).one_among(LEARNER, 1)
            with Simulator([lineup], random_start=start, **options) as simulator:
                ignored = np.zeros(tables, dtype=np.float32)
                shares, stacks, remembered = set(), set(), set()
                while np.any(live := simulator.policy != IDLE):
                    look = people.Look(torch.from_numpy(simulator.features[live].copy()))
                    # Nobody is ever missing, and nothing says that the blinds go up.
                    self.assertEqual(set(look.count("dealt_in", 5).tolist()), {seats - 2})
                    self.assertEqual(set(look.seen("level_progress").tolist()), {0})
                    self.assertEqual(set(look.seen("on_the_bubble").tolist()), {0})
                    shares |= set(look.seen("chip_share").tolist())
                    stacks |= set(look.seen("stack_log").tolist())
                    remembered |= set(look.seen("rival_read", 7).tolist())
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                self.assertEqual(simulator.illegal_actions, 0)
                tallies = simulator.tallies()
                hero, others = (simulator.tally(tallies, 0, code) for code in (LEARNER, 1))
            sessions = tables * quota
            self.assertEqual(hero["hands"], 100 * sessions)
            self.assertEqual(others["hands"], (seats - 1) * 100 * sessions)
            # What one wins, another one loses: in what a hand is worth, and in what is paid.
            self.assertAlmostEqual(hero["gain"] + others["gain"], 0.0, places=6)
            # They remember every hand of the session, and nothing of the one before.
            self.assertEqual(max(remembered), int(255 * 99 / (99 + 15) + 0.5))
            self.assertEqual(min(remembered), 0)
            if start:
                self.assertGreater(len(shares), 100)
                # Up to 300 big blinds, before the blinds are paid.
                self.assertGreater(max(stacks), 230)
                self.assertLessEqual(max(stacks), int(255 * math.log(301) / math.log(451) + 0.5))
                self.assertEqual(hero["tournaments"], 0)
                continue
            self.assertEqual(shares, {int(255 / seats + 0.5)})
            self.assertEqual(hero["tournaments"], sessions)
            self.assertAlmostEqual(hero["prize"] + others["prize"], 100 * seats * sessions, places=6)
            self.assertEqual(hero["wins"] + others["wins"] + hero["cashes"], 0)
            # The same money, counted as it was paid and as it was worth before the last cards.
            row = evaluate.summarise(hero)
            margin = math.hypot(row["roi_ci95"], row["bb_per_100_ci95"] / 100)
            self.assertLess(abs(row["roi"] - row["bb_per_100"] / 100), 1.5 * margin)

    @staticmethod
    def in_blinds(blinds: float) -> int:
        """What a network sees of so many big blinds."""
        return int(255 * math.log(1 + blinds) / math.log(451) + 0.5)

    def test_with_an_ante_everybody_pays_it_before_the_blinds(self) -> None:
        tables, quota, random = 40, 2, np.random.default_rng(11)
        options = {"tables": tables, "threads": 2, "seed": 3, "quota": quota, "collect": False}
        ignored = np.zeros(tables, dtype=np.float32)
        for cash, ante in ((False, 0.0), (False, 0.15), (True, 0.15), (True, 1.0)):
            lineup = Table(cash=cash, ante=ante).one_among(LEARNER, 1)
            with Simulator([lineup], **options) as simulator:
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                # Whoever speaks first has put nothing else in, and nobody has bet the antes.
                put = set(look.seen("total_contribution_log").tolist())
                self.assertEqual(put, {self.in_blinds(ante)})
                self.assertEqual(set(look.seen("street_contribution_log").tolist()), {0})
                pot = set(look.seen("pot_log").tolist())
                self.assertEqual(pot, {self.in_blinds(1.5 + 6 * ante)})
                least = 255
                while np.any(live := simulator.policy != IDLE):
                    look = people.Look(torch.from_numpy(simulator.features[live].copy()))
                    least = min(least, int(look.seen("total_contribution_log").min()))
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                self.assertEqual(simulator.illegal_actions, 0)
                hero, others = (
                    simulator.tally(simulator.tallies(), 0, code) for code in (LEARNER, 1)
                )
            # So it is in every hand: in a tournament it goes up with the blinds, in whole chips.
            self.assertAlmostEqual(least, self.in_blinds(ante), delta=1)
            self.assertEqual(hero["tournaments"], tables * quota)
            if cash:
                self.assertAlmostEqual(hero["gain"] + others["gain"], 0.0, places=6)
            else:
                self.assertEqual(hero["prize"] + others["prize"], 600 * tables * quota)

    def test_whoever_is_left_with_the_blinds_takes_the_antes_too(self) -> None:
        options = {"tables": 30, "threads": 2, "seed": 3, "quota": 1, "collect": False}
        for ante in (0.0, 0.15, 1.0):
            lineup = Table(cash=True, ante=ante).one_among(LEARNER, 1)
            with Simulator([lineup], **options) as simulator:
                while np.any(simulator.policy != IDLE):
                    folds = np.zeros(simulator.tables, dtype=np.uint8)
                    simulator.step(folds, folds.astype(np.float32))
                self.assertEqual(simulator.illegal_actions, 0)
                hero, others = (
                    simulator.tally(simulator.tallies(), 0, code) for code in (LEARNER, 1)
                )
            squares = (5 * ante + 0.5) ** 2 + (ante + 0.5) ** 2 + 4 * ante**2
            self.assertAlmostEqual(
                hero["gain_squared"] + others["gain_squared"], hero["hands"] * squares, places=3
            )

    def test_some_tables_may_have_an_ante_only_for_practice(self) -> None:
        options = {"tables": 2000, "threads": 2, "seed": 5, "collect": False}
        usual, its_own = (Table(ante=ante).one_among(LEARNER, 1) for ante in (0.0, 0.5))

        def put(lineup: Lineup, share: float) -> np.ndarray:
            with Simulator([lineup], ante_share=share, **options) as simulator:
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                return look.seen("total_contribution_log").numpy()

        self.assertEqual(set(put(usual, 0.0)), {0})
        half = put(usual, 0.5)
        antes = half[half > 0]
        self.assertTrue(900 < len(antes) < 1100, len(antes))
        self.assertEqual((antes.min(), antes.max()), (self.in_blinds(0.1), self.in_blinds(1.0)))
        # A table that has one already does not get another.
        self.assertEqual(set(put(its_own, 0.5)), {self.in_blinds(0.5)})

    def test_a_network_may_be_shown_deep_hands_as_others(self) -> None:
        tables, random = 400, np.random.default_rng(5)
        ignored = np.zeros(tables, dtype=np.float32)
        lineup = Lineup((LEARNER, 1, LEARNER, 1), cash=True)
        options = {"tables": tables, "threads": 2, "seed": 8, "quota": 1, "collect": False}
        # Whoever acts here first has put in nothing, so this is all that it has.
        sixty, hundred, most = (self.in_blinds(count) for count in (60, 100, 300))
        for start, patched, seen in (
            (0.0, (), {hundred}),
            (0.0, (1,), {hundred, sixty}),
            (0.0, (LEARNER, 1), {sixty}),
            (1.0, (LEARNER, 1), None),
        ):
            with Simulator([lineup], random_start=start, deep_patch=patched, **options) as simulator:
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                stacks = look.seen("stack_log")
                if seen:
                    self.assertEqual(set(stacks.tolist()), seen)
                    for code in (LEARNER, 1):
                        here = stacks[torch.from_numpy(simulator.policy == code)]
                        expected = sixty if code in patched else hundred
                        self.assertEqual(set(here.tolist()), {expected})
                deepest = 0
                while np.any(live := simulator.policy != IDLE):
                    look = people.Look(torch.from_numpy(simulator.features[live].copy()))
                    deepest = max(deepest, int(look.seen("stack_log").max()))
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                # What it answers can always be done in the hand that is being played.
                self.assertEqual(simulator.illegal_actions, 0)
                hero, others = (
                    simulator.tally(simulator.tallies(), 0, code) for code in (LEARNER, 1)
                )
                self.assertAlmostEqual(hero["gain"] + others["gain"], 0.0, places=6)
            # It may have 300 big blinds, but it does not play for more than the 75 that are shown
            # as they are: whoever has more than everybody else still sees all of them.
            self.assertLessEqual(deepest, most if start else hundred)
        with Simulator([lineup], deep_patch=(1,), **options) as simulator:
            with self.assertRaisesRegex(SimulatorError, "as others cannot be set aside"):
                simulator.watch_rivers(1.0, seed=1)

    def test_a_network_may_be_shown_a_table_as_one_of_six(self) -> None:
        tables = 300
        ignored = np.zeros(tables, dtype=np.float32)
        options = {"tables": tables, "threads": 2, "seed": 8, "quota": 1, "collect": False}

        def out(players: int, full: tuple[int, ...], cash: bool = True) -> dict[int, set[int]]:
            """How many of the others have folded, as each network sees it when nobody has yet."""
            codes = (LEARNER, 1, LEARNER, 1, 1)[:players]
            with Simulator([Lineup(codes, cash=cash)], full_table=full, **options) as simulator:
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                dealt, live = (
                    torch.stack([look.flag(name, which=seat) for seat in range(5)])
                    for name in ("rival_dealt", "rival_live")
                )
                missing = (dealt & ~live).sum(0)
                seen = {
                    code: set(missing[torch.from_numpy(simulator.policy == code)].tolist())
                    for code in (LEARNER, 1)
                }
                random = np.random.default_rng(5)
                while full and cash and np.any(simulator.policy != IDLE):
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    actions = (random.random(legal.shape) * legal).argmax(axis=1)
                    simulator.step(actions.astype(np.uint8), ignored)
                self.assertEqual(simulator.illegal_actions, 0)
                hero, rest = (
                    simulator.tally(simulator.tallies(), 0, code) for code in (LEARNER, 1)
                )
                self.assertAlmostEqual(hero["gain"] + rest["gain"], 0.0, places=6)
            return seen

        for players in (3, 4, 5):
            with self.subTest(players=players):
                self.assertEqual(out(players, ()), {LEARNER: {0}, 1: {0}})
                self.assertEqual(out(players, (1,)), {LEARNER: {0}, 1: {6 - players}})
                # There are prizes there, and with six they would be others.
                self.assertEqual(out(players, (1,), cash=False), {LEARNER: {0}, 1: {0}})
        self.assertEqual(out(2, (LEARNER, 1)), {LEARNER: {0}, 1: {0}})
        lineup = Lineup((LEARNER, 1, 1), cash=True)
        with Simulator([lineup], full_table=(1,), **options) as simulator:
            with self.assertRaisesRegex(SimulatorError, "as others cannot be set aside"):
                simulator.watch_rivers(1.0, seed=1)
            with self.assertRaisesRegex(SimulatorError, "cannot be shown as one of a table"):
                simulator.set_lineups([dataclasses.replace(lineup, ante=0.5)])
        with self.assertRaisesRegex(SimulatorError, "cannot be shown as one of a table"):
            Simulator([lineup], full_table=(1,), ante_share=0.5, **options)

    def test_a_hand_with_an_ante_is_not_set_aside(self) -> None:
        options = {"tables": 1, "threads": 1, "seed": 1, "collect": False}
        usual, its_own = (Table(ante=ante).one_among(LEARNER, LEARNER) for ante in (0.0, 0.5))
        for lineup, share in ((its_own, 0.0), (usual, 0.5)):
            with Simulator([lineup], ante_share=share, **options) as simulator:
                with self.assertRaisesRegex(SimulatorError, "with an ante cannot be set aside"):
                    simulator.watch_rivers(1.0, seed=1)
        with Simulator([usual], **options) as simulator:
            simulator.watch_rivers(1.0, seed=1)
            with self.assertRaisesRegex(SimulatorError, "with an ante cannot be set aside"):
                simulator.set_lineups([its_own])
        with self.assertRaisesRegex(SimulatorError, "an ante must be"):
            Simulator([Lineup((LEARNER,) * 6, ante=-0.1)], **options)

    def test_nobody_plays_alone(self) -> None:
        for codes in ((LEARNER,), (LEARNER,) * 7):
            with self.assertRaisesRegex(ValueError, "from two to six"):
                Lineup(codes)
        for codes, problem in (((LEARNER, EMPTY), "alone"), ((LEARNER, -100), "unknown seat")):
            with self.assertRaisesRegex(SimulatorError, problem):
                Simulator([Lineup(codes)], tables=1, threads=1, seed=1)


class FoundTests(unittest.TestCase):
    """The big blinds per 100 hands that some best answers add up to."""

    FIELDS = ("best", "usual", "missing", "share", "line/a/0", "line/a/1", "made/0")

    def found(self, gains: list[float], weights: list[float], times: list[int], tables: int = 5):
        """Rivers in which each of the two would win so much more, each one drawn so often."""
        drawn = [index for index, count in enumerate(times) for _ in range(count)]
        lines = [index for index in drawn for _ in range(2)]
        gain = np.array([gains[index] for index in lines])
        values = np.zeros((len(lines), len(self.FIELDS)))
        values[:, 0], values[:, 1] = gain + 3.0, 3.0
        values[:, 4], values[:, 5], values[:, 6] = 0.25 * gain, 0.75 * gain, gain
        table = np.array([index % tables for index in lines], dtype=float)
        return river_module.Found(
            about={
                "draw": np.repeat(np.arange(len(drawn)), 2),
                "table": table,
                "weight": np.array([weights[index] for index in lines]),
                "dealt in": np.array([2.0 + index % 5 for index in lines]),
                "stack": np.array([12.0 * (1 + index) for index in lines]),
                "blind": np.array([2.0 if index % 5 else 10.0 for index in lines]),
            },
            entries=50.0,
            values={"way": values},
            fields=self.FIELDS,
            hands=np.full(tables, 1000 / tables),
            weights=np.bincount(np.arange(len(gains)) % tables, weights, minlength=tables),
            draws=np.bincount(np.array(drawn) % tables, minlength=tables).astype(float),
        )

    def test_ten_rivers_of_one_big_blind_each_in_a_thousand_hands_are_two_per_hundred(self) -> None:
        self.assertAlmostEqual(self.found([1.0] * 10, [1.0] * 10, [1] * 10).number("way"), 2.0)

    def test_a_river_that_is_drawn_more_often_does_not_count_more(self) -> None:
        gains, weights = [0.5, 2.0, 1.0, 4.0], [1.0, 3.0, 2.0, 4.0]
        found = self.found(gains, weights, [10, 30, 20, 40])
        self.assertAlmostEqual(found.number("way"), 100 * 2 * sum(gains) / 1000)
        parts = found.by_field("way", "line/")
        self.assertEqual(list(parts), ["a/0", "a/1"])
        self.assertAlmostEqual(parts["a/0"], 0.25 * found.number("way"))
        self.assertAlmostEqual(parts["a/1"], 0.75 * found.number("way"))
        for group, groups in found.groups().values():
            parts = found.by_group("way", group, groups)
            self.assertAlmostEqual(sum(parts.values()), found.number("way"))
        self.assertAlmostEqual(found.average("way", "usual"), 3.0)
        # A blind of the first river is worth 10 % of an entry, and those of the others, 2 %.
        money = found.total(found.money(found.gains("way")))
        self.assertAlmostEqual(money, 2 * (10 * gains[0] + 2 * sum(gains[1:])) / 50)

    def test_the_margin_is_that_of_other_tables(self) -> None:
        random = np.random.default_rng(2)
        numbers, margins = [], []
        for _ in range(60):
            gains = random.exponential(1.0, 400).tolist()
            found = self.found(gains, [1.0] * 400, [1] * 400, tables=100)
            numbers.append(found.number("way"))
            margins.append(found.margin("way"))
        self.assertAlmostEqual(np.mean(margins) / (1.96 * np.std(numbers)), 1.0, delta=0.3)
        self.assertEqual(found.margin("way", "way"), 0.0)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class RiverTests(unittest.TestCase):
    @staticmethod
    def player(seed: int):
        """Somebody who decides at random, but always the same in the same decision, and who
        calls often enough to get to the river."""
        random = torch.Generator().manual_seed(seed)
        weights = torch.randn(len(feature_names()), ACTION_COUNT, generator=random)

        def play(features: torch.Tensor) -> torch.Tensor:
            logits = features.float() @ weights / 1500
            logits[:, 1] += 3.0
            return logits.masked_fill(features[:, -ACTION_COUNT:] == 0, ILLEGAL_LOGIT)

        return play

    @staticmethod
    def network() -> tuple[Policy, NetworkSpec]:
        """A small one that has learned nothing, but to call often."""
        spec = NetworkSpec(len(feature_names()), 1, policy_width=8, policy_depth=1)
        policy = Policy(spec)
        with torch.no_grad():
            policy.tower[-1].bias[1] = 2.0
        return policy, spec

    @contextlib.contextmanager
    def tables(
        self, players, *, lineup=(0,) * 6, tables: int = 24, seed: int = 5, code: int = LEARNER,
        cash: bool = False, turns: bool = False,
    ):  # fmt: skip
        lineup = Lineup(lineup, cash=cash)
        with Simulator(
            [lineup], tables=tables, threads=2, seed=seed, collect=False, quota=1
        ) as simulator:
            simulator.watch_rivers(1.0, seed=seed, code=code, turns=turns)
            evaluate.play_out(simulator, players, seed=seed)
            yield simulator

    def test_the_games_go_on_as_if_nobody_watched(self) -> None:
        seen = []
        for watch in (False, True):
            random = np.random.default_rng(3)
            with Simulator(
                [Lineup((0, 1, 0, 1, 0, 1))], tables=30, threads=2, seed=8, collect=False, quota=2
            ) as simulator:
                if watch:
                    simulator.watch_rivers(0.5, seed=1, code=0)
                ignored, digest = np.zeros(30, dtype=np.float32), hashlib.sha256()
                while np.any(simulator.policy != IDLE):
                    digest.update(simulator.features.tobytes() + simulator.policy.tobytes())
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    simulator.step((random.random(legal.shape) * legal).argmax(axis=1).astype(np.uint8), ignored)
                tallies = simulator.tallies()
                hands = [simulator.tally(tallies, 0, code)["hands"] for code in (0, 1)]
                seen.append((digest.hexdigest(), tallies.tobytes()))
                rivers, watched = simulator.rivers(), [simulator.watched(code) for code in (0, 1)]
                with self.assertRaisesRegex(SimulatorError, "unknown seat code"):
                    simulator.watched(40)
        self.assertEqual(*seen)
        self.assertEqual([table[:, 0].sum() for table in watched], hands)
        # Half of the rivers of those players, and what is known of them.
        codes = np.stack((rivers["code/0"], rivers["code/1"]))
        self.assertTrue(np.all((codes == 0).any(axis=0)))
        self.assertTrue(np.all(np.isin(codes, (0, 1))))
        self.assertAlmostEqual(codes.shape[1] / watched[0][:, 1].sum(), 0.4, delta=0.15)
        self.assertTrue(np.all((rivers["dealt in"] >= 2) & (rivers["dealt in"] <= 6)))
        self.assertTrue(np.all(np.isin(rivers["real share"], (0.0, 0.5, 1.0))))
        self.assertTrue(np.all(np.isfinite(rivers["gain/0"]) & (rivers["behind/0"] > 0)))
        self.assertTrue(np.all(rivers["pot"] + rivers["behind/0"] >= 1.0))

    def test_the_turns_are_set_aside_like_the_rivers(self) -> None:
        with self.tables({0: self.player(1)}, turns=True) as simulator:
            turns, watched = simulator.rivers(), simulator.watched()
            with self.assertRaisesRegex(SimulatorError, "not so many rivers"):
                simulator.river(0)
            with simulator.turn(0, TurnSizes(bets=(5,), raises=(), rivers=(5,))) as turn:
                self.assertGreater(turn.nodes, 3)
                self.assertLess(turn.ends, turn.nodes)
                for player in range(2):
                    seems = np.clip(turns[f"strong/{player}"][0], reads.LEAST, reads.MOST)
                    self.assertAlmostEqual(turn.strong(player), seems)
                    self.assertTrue(reads.LEAST <= turn.strong(player, real=True) <= reads.MOST)
        # Both players of each one have the same code, and none is left out.
        self.assertEqual(2 * len(turns["pot"]), watched[:, 1].sum())
        self.assertTrue(np.all(np.isfinite(turns["gain/0"]) & (turns["behind/1"] > 0)))
        # What the cards are worth is told by all the rivers that may come.
        share = turns["real share"]
        self.assertTrue(np.all((share >= 0) & (share <= 1)))
        self.assertGreater(len(np.unique(share)), 8)
        np.testing.assert_allclose(share * 88, np.round(share * 88), atol=1e-6)
        with self.tables({0: self.player(1)}) as simulator:
            with self.assertRaisesRegex(SimulatorError, "not so many turns"):
                simulator.turn(0, TurnSizes())

    def test_working_out_the_turn_leaves_less_to_win(self) -> None:
        players = {0: self.player(1), 1: self.player(2)}
        plan, sizes = TurnPlan(rounds=100), TurnSizes(bets=(5,), raises=(), rivers=(5,))
        how = {"count": 8, "code": 1, "rare": 1e-6, "seed": 1, "threads": 2}
        with self.tables(players, lineup=(1, 0, 0, 0, 0, 0), code=1, turns=True) as simulator:
            found = turn_solve.work_out(simulator, players, plan, sizes, **how)
            copies = {0: players[0], 1: players[0]}
            copied = turn_solve.work_out(simulator, copies, plan, sizes, **how)
            with simulator.turn(0, sizes) as turn:
                with self.assertRaisesRegex(SimulatorError, "no such solution"):
                    turn.judge(plan, (0, 0), (0, None))
                with self.assertRaisesRegex(SimulatorError, "have to divide"):
                    turn.judge(dataclasses.replace(plan, rivers=7), (0, None), (0, None))
        text, output = turn_solve.report(found)
        self.assertEqual((found.draws.sum(), found.values.shape), (8, (8, len(turn_solve.FIELDS))))
        for against in (found, copied):
            left = against.of("sin acabar")
            self.assertLess((left / against.about["pot"]).max(), 0.03)
            # Nobody wins more than whoever knows what the bot does, and against a bot that
            # works it out not even that one wins as much.
            most, least = against.of("red, lo más"), against.of("calculando, lo más")
            self.assertTrue(np.all(most >= against.of("red") - left))
            self.assertTrue(np.all(least >= against.of("calculando") - left))
            self.assertGreater(against.total(most - least), 0.0)
        self.assertFalse(np.array_equal(found.of("calculando"), copied.of("calculando")))
        self.assertGreater(output["results"]["gains"]["bb_per_100"], 0.0)
        self.assertIn("el otro deja de ganar, si el bot calcula el turn: +", text)

    def test_a_network_learns_the_rivers_that_are_worked_out(self) -> None:
        network, spec = self.network()
        names = feature_names()
        plan = "x: known=0.6 copied=0/60 roughly=1 exit=0 iterations=40 plays=3-7 mixture=95/0/5 "
        plan += "strong=read among=normal+loca+loca"
        with tempfile.TemporaryDirectory() as name:
            checkpoint, folder = Path(name, "checkpoint.pt"), Path(name, "new")
            about = {"spec": spec.to_json(), "layout_sha256": layout_sha256(), "config": {}}
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            small = ("--plan", plan, "--each", 8, "--tournaments", 40, "--decisions", 400)
            small += ("--threads", 2, "--rival", f"copia={checkpoint}", "--strangers", "tipico")
            printed = call(river_lessons, checkpoint, folder, "--rivers", 24, *small)
            lessons = sorted((folder / "lessons").glob("*.npz"))
            before = [path.stat().st_mtime_ns for path in lessons]
            again = call(river_lessons, checkpoint, folder, "--rivers", 32, *small)
            self.assertEqual([path.stat().st_mtime_ns for path in lessons], before)
            learned = torch.load(folder / "checkpoint.pt", weights_only=True)
            features, does = turn_lessons.read(sorted((folder / "lessons").glob("*.npz")))
            measured = call(
                river_module, checkpoint, "--river-policy", folder / "checkpoint.pt",
                "--tournaments", 40, "--rivers", 4, "--threads", 2,
            )  # fmt: skip
        for who in ("él mismo", "copia", "desconocidos (tipico)"):
            self.assertIn(f"finales calculados; los últimos, contra {who}", printed)
        self.assertIn("la distancia al cálculo baja", again)
        self.assertEqual(learned["spec"], spec.to_json())
        self.assertIn("ciegas por cada 100 manos", measured)
        self.assertEqual((len(features), len(does)), (32 * 400,) * 2)
        self.assertTrue(torch.all(features[:, names.index("street[3]")] > 0))
        torch.testing.assert_close(does.sum(dim=-1), torch.ones(len(does)))
        self.assertTrue(torch.all((does == 0) | train_module.legal_mask(features)))
        # Of all the sizes the plan only has two, and the network plays where that would cost it.
        others = does[:, [action for action in range(2, 10) if action not in (3, 7)]]
        self.assertGreater((others.sum(dim=-1) == 0).float().mean(), 0.8)
        self.assertGreater((does[:, [3, 7]].sum(dim=-1) > 0).float().mean(), 0.1)

    def test_a_network_learns_the_turns_that_are_worked_out(self) -> None:
        torch.manual_seed(3)
        trained, spec = self.network()
        about = {
            "spec": spec.to_json(), "layout_sha256": layout_sha256(), "config": {}, "policy": {},
        }  # fmt: skip
        names = list(feature_names())
        with tempfile.TemporaryDirectory() as name:
            checkpoint, folder = Path(name, "checkpoint.pt"), Path(name, "learned")
            torch.save({**about, "average": trained.state_dict()}, checkpoint)
            small = ("--each", 6, "--tournaments", 12, "--rounds", 6, "--rivers", 12)
            small += ("--decisions", 400, "--threads", 2)
            printed = call(turn_lessons, checkpoint, folder, "--turns", 12, *small)
            first = [(path, path.stat().st_mtime_ns) for path in (folder / "lessons").iterdir()]
            again = call(turn_lessons, checkpoint, folder, "--turns", 18, *small)
            self.assertEqual(printed.count("turns calculados"), 2)
            self.assertEqual(again.count("turns calculados"), 1)
            self.assertTrue(all(path.stat().st_mtime_ns == when for path, when in first))
            lessons, output = sorted((folder / "lessons").iterdir()), Path(name, "turn.json")
            features, does = turn_lessons.read(lessons)
            quick = {"learning_rate": 0.03, "minibatch": 128}
            result = turn_lessons.teach(checkpoint, lessons, Path(name, "quick"), **quick)
            with self.assertRaisesRegex(SystemExit, "at least two files"):
                turn_lessons.teach(checkpoint, lessons[:1], Path(name, "none"))
            few = ("--rounds", 4, "--rivers", 24, "--tournaments", 12, "--turns", 3)
            call(turn_solve, checkpoint, "--turn-policy", folder / "checkpoint.pt", *few)
            measured = ("--tournaments", 12, "--turn-policy", folder / "checkpoint.pt")
            told = call(evaluate, checkpoint, *measured, "--json", output)
            player = json.loads(output.read_text(encoding="utf-8"))["player"]
        self.assertIn("el turn contra uno solo lo juega", told)
        self.assertIn("turn_checkpoint_sha256", player)
        self.assertEqual((len(features), len(does)), (18 * 400,) * 2)
        for name in ("street[2]", "live_opponents[0]"):
            self.assertTrue(torch.all(features[:, names.index(name)] > 0), name)
        torch.testing.assert_close(does.sum(dim=-1), torch.ones(len(does)))
        self.assertTrue(torch.all((does == 0) | train_module.legal_mask(features)))
        # The other one does things that are not in the plan, and those are answered too.
        bets = features[:, names.index("pot_odds[0]")].unique()
        self.assertGreater(len(bets), 6)
        # What it learns is also good for the turns that it has not seen.
        self.assertEqual(result["learned"], 12 * 400)
        self.assertLess(result["after"], 0.9 * result["before"])

    def test_whoever_seems_strong_is_copied_less_on_the_turn(self) -> None:
        def shares(read: float, **changes) -> tuple[float, ...]:
            copies = turn_solve.Copies(("normal", "loca"), 0.6, **changes)
            return copies.against(TurnPlan(), read).people

        np.testing.assert_allclose(shares(0.2), (0.24, 0.24))
        np.testing.assert_allclose(shares(0.9), (0.03, 0.03))
        np.testing.assert_allclose(shares(0.9, most=0.5), (0.15, 0.15))
        np.testing.assert_allclose(shares(0.2, strong=0.4), (0.18, 0.18))

    def test_the_command_says_what_the_turn_is_worth(self) -> None:
        network, spec = self.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "turn.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            small = ("--bets-with", "5", "--raises-with", "", "--rounds", 4, "--rivers", 24)
            small += ("--tournaments", 12, "--turns", 3, "--threads", 2)
            printed = call(turn_solve, checkpoint, "--json", output, *small)
            against = call(turn_solve, checkpoint, "--rival", checkpoint, *small)
            results = json.loads(output.read_text(encoding="utf-8"))
            with np.load(output.with_suffix(".npz")) as saved:
                self.assertEqual(saved["values"].shape, (6, len(saved["fields"])))
            copies = ("--among", "loca", "casi no se retira", "--strong", "read", "--most", 0.5)
            copies += ("--list", reads.WITH_REAL)
            for people in (("--person", "solo paga", *copies), ("--strangers", "tipico")):
                told = call(turn_solve, checkpoint, *people, "--json", output, *small)
                self.assertIn("3 turns sorteados de 12 torneos, en los que el bot gana", told)
                # Nobody knows how to win the most from them.
                there = json.loads(output.read_text(encoding="utf-8"))
                self.assertEqual((there["lines"], set(there["results"])), (3, {"loses", "gains"}))
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                call(turn_solve, checkpoint, "--strangers", "tipico", "--seats", 3)
        self.assertIn("3 turns sorteados de 12 torneos", printed)
        self.assertIn("3 turns sorteados de 12 torneos", against)
        # Against itself each of the two is once the opponent.
        self.assertEqual((results["drawn"], results["lines"]), (3, 6))
        self.assertEqual(results["options"]["raises_with"], [])
        for result in results["results"].values():
            parts = result["by_jugadores"]
            self.assertAlmostEqual(sum(parts.values()), result["bb_per_100"])

    def test_whoever_never_bets_nor_calls_on_the_river_gives_all_its_pots_away(self) -> None:
        names = list(feature_names())
        river = names.index("street[3]")

        def calls_until_the_river(features: torch.Tensor) -> torch.Tensor:
            logits = evaluate.never_bets(features)
            logits[features[:, river] == 0, 1] = 2 * ILLEGAL_LOGIT * -1.0
            return logits

        players = {0: calls_until_the_river, 1: evaluate.never_bets}
        for cash, lineup in ((False, (0,) * 6), (True, (0, 1, 1, 0, 1, 1))):
            with self.tables(players, lineup=lineup, cash=cash) as simulator:
                rivers = simulator.rivers()
                found = river_module.work_out(
                    simulator, {"way": players}, least=60, most=60, margin=0.0
                )
            self.assertGreater(len(rivers["pot"]), 200)
            self.assertEqual(found.draws.sum(), 60)
            best, usual, missing, share = (found.values["way"][:, column] for column in range(4))
            pots = np.bincount(found.about["draw"], best - usual)
            same = found.about["dealt in"][::2] == (6 if cash else 2)
            self.assertGreater(same.sum(), 59 if cash else 5)
            # With prizes for two, a chip is always worth the same when two are left. Without a
            # tournament it always is, and all six are there.
            np.testing.assert_allclose(pots[same], found.about["pot"][::2][same], rtol=1e-5)
            np.testing.assert_allclose(share[::2] + share[1::2], 1.0, atol=1e-6)
            self.assertEqual(missing.max(), 0.0)

    def test_two_ways_to_play_are_compared_in_the_same_rivers(self) -> None:
        network, _ = self.network()
        names = feature_names()
        with self.tables({0: network}) as simulator, torch.inference_mode():
            options = {"least": 24, "most": 24, "margin": 0.0, "seed": 3}
            asked = river_module.Asked(network)
            both = river_module.work_out(
                simulator,
                {"none": {0: asked}, "rule": {0: with_rule(asked, names, RULES[1])}},
                **options,
            )
            alone = river_module.work_out(
                simulator, {"rule": {0: with_rule(network, names, RULES[1])}}, **options
            )
            strict = river_module.work_out(simulator, {"none": {0: network}}, rare=-1.0, **options)
        np.testing.assert_allclose(both.values["rule"], alone.values["rule"], atol=2e-4)
        np.testing.assert_allclose(both.values["none"], strict.values["none"], atol=2e-3)
        self.assertGreater(np.abs(both.gains("rule") - both.gains("none")).max(), 0.01)
        self.assertLess(both.margin("rule", "none"), both.margin("rule"))

    def test_drawn_rivers_say_the_same_as_all_of_them(self) -> None:
        player = self.player(1)
        small = {"sizes": 1, "all_in": 2}
        with self.tables({0: player}, tables=60) as simulator:
            total, count = 0.0, len(simulator.rivers()["pot"])
            for index in range(count):
                with simulator.river(index, **small) as river:
                    while len((asked := river.ask(river_module.RARE))[1]):
                        rows, codes = torch.from_numpy(asked[0]), asked[1]
                        river.put(river_module.chances([{0: player}], rows, codes))
                    for answer in (river.answer(0), river.answer(1)):
                        total += answer[0] - answer[1]
            exact = 100 * total / simulator.watched()[:, 0].sum()
            found = river_module.work_out(
                simulator, {"way": {0: player}}, least=600, most=600, margin=0.0, **small
            )
        self.assertGreater(count, 20)
        # The tournaments are the same ones, so all that is left is the luck of the draw.
        gains = found.gains("way") / found.about["weight"]
        draws = np.bincount(found.about["draw"], gains)
        luck = found.factor() * draws.std() * len(draws) ** 0.5
        self.assertLess(luck, 0.05 * exact)
        self.assertLess(abs(found.number("way") - exact), 4 * luck)
        # Most of them came out several times, but each one only happened once.
        checks = river_module.check(found)
        self.assertLessEqual(checks["share"]["rivers"], count)
        self.assertEqual(checks["gain"]["rivers"], len(np.unique(found.about["river"])))

    def test_tournaments_without_rivers_are_refused(self) -> None:
        with Simulator(
            [Lineup((0,) * 6)], tables=2, threads=1, seed=1, collect=False, quota=1
        ) as simulator:
            simulator.watch_rivers(1.0, seed=1)
            with self.assertRaisesRegex(ValueError, "play more tournaments"):
                river_module.work_out(
                    simulator, {"way": {0: self.player(1)}}, least=1, most=1, margin=0.0
                )

    def test_only_one_player_is_measured_against_five_others(self) -> None:
        players = {0: self.player(1), 1: self.player(2)}
        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            rivers = simulator.rivers()
            found = river_module.work_out(simulator, {"way": players}, least=20, most=20, margin=0.0)
            hands = simulator.watched(0)[:, 0].sum()
        self.assertTrue(np.all(rivers["code/0"] + rivers["code/1"] == 1))
        self.assertEqual(len(found.about["draw"]), 20)
        self.assertEqual(found.hands.sum(), hands)
        self.assertTrue(np.all(found.gains("way") > -1e-6))

    def test_the_command_says_what_it_measures(self) -> None:
        network, spec = self.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "rivers.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            options = ["--tournaments", 12, "--rivers", 10, "--most", 10, "--threads", 1]
            printed = call(
                river_module, checkpoint, "--rule", "none", "--rule", RULES[0], *options,
                "--json", output,
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
            with np.load(output.with_suffix(".npz")) as kept:
                self.assertEqual(kept[f"values/{RULES[0]}"].shape, (20, len(kept["fields"])))
            alone = call(
                river_module, checkpoint, "--against", checkpoint, "--against-rule", RULES[0], *options
            )
            duels = call(river_module, checkpoint, "--seats", 2, "--cash", *options)
            # The tournaments begin with 75 big blinds, and end with much fewer.
            with torch.no_grad():
                network.tower[-1].bias[1] = 1.0
            torch.save({**about, "average": network.state_dict()}, output.with_name("short.pt"))
            numbers = []
            for short in (checkpoint, output.with_name("short.pt")):
                call(river_module, checkpoint, "--short-policy", short, *options, "--json", output)
                measured = json.loads(output.read_text(encoding="utf-8"))
                numbers.append(measured["results"][river_module.NO_RULE]["bb_per_100"])
        self.assertAlmostEqual(
            numbers[0], results["results"][river_module.NO_RULE]["bb_per_100"], places=4
        )
        self.assertNotAlmostEqual(numbers[1], numbers[0], places=1)
        self.assertIn(f"{RULES[0]}: ", printed)
        self.assertIn("frente a «sin regla»", printed)
        self.assertEqual(set(results["results"]), {river_module.NO_RULE, RULES[0]})
        for result in results["results"].values():
            for parts in ("by_line", "by_best_play", "by_line_and_play", "by_made_hand", "by_fichas"):
                self.assertAlmostEqual(sum(result[parts].values()), result["bb_per_100"], places=4)
        self.assertIn("ya gana", alone)
        self.assertIn("de 12 sesiones sin torneo de 2 sillas", duels)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class RiverSolveTests(unittest.TestCase):
    """The bot works out the river instead of asking its network."""

    SMALL = {"sizes": 1, "all_in": 2}
    PLANS = (
        recognise.Named("only the mixture", Plan(iterations=150, known=1.0, mixture=(1.0, 0.0, 0.0))),
        recognise.Named("safe", Plan(iterations=150, known=0.3, any=0.0, exit=0.0)),
    )
    player, tables = staticmethod(RiverTests.player), RiverTests.tables

    @staticmethod
    def column(lines, name: str) -> np.ndarray:
        return np.array([getattr(line, name) for line in lines])

    def test_less_can_be_won_from_whoever_works_out_the_river(self) -> None:
        player = self.player(1)
        with self.tables({0: player}) as simulator:
            as_it_is = river_module.work_out(
                simulator, {"way": {0: player}}, least=10, most=10, margin=0.0, **self.SMALL
            )
            found = river_solve.work_out(
                simulator, {0: player}, {}, self.PLANS, count=10, **self.SMALL
            )
        self.assertEqual(len(found.today), 20)
        # A line of the first one is about what the other one may win from it.
        today = self.column(found.today, "exposed")
        gains = as_it_is.gains("way").reshape(-1, 2)[:, ::-1].reshape(-1)
        np.testing.assert_allclose(today, gains, atol=1e-6)
        total = found.total(today)
        # And in prizes it is worth what it is worth to that other one.
        money = as_it_is.money(as_it_is.gains("way")).reshape(-1, 2)[:, ::-1].reshape(-1)
        np.testing.assert_allclose(found.money(today, theirs=True), money, atol=1e-6)
        _, output = river_solve.report(found, itself=True)
        self.assertAlmostEqual(
            output["network"]["best_answer"]["percent_of_entry"], as_it_is.total(money), places=5
        )
        self.assertGreater(np.abs(found.about["blind"] - found.about["their blind"]).max(), 1e-3)
        for name, lines in found.plans.items():
            with self.subTest(name):
                self.assertLess(found.total(self.column(lines, "exposed")), 0.35 * total)
                self.assertGreater(found.total(self.column(lines, "gain")), -0.02 * total)
        # The hands of the mixture are those that both bring, so almost nothing is left.
        only = found.plans["only the mixture"]
        self.assertLess(found.total(self.column(only, "exposed")), 0.03 * total)
        self.assertTrue(any(line.over for line in only))
        for line in found.plans["safe"]:
            self.assertFalse(line.over)
            self.assertEqual(line.guarded, (line.exposed, line.gain, line.both, line.lost))

    def test_what_somebody_loses_who_is_alone_with_five_bots(self) -> None:
        players = {0: self.player(1), 1: self.player(2)}
        with self.tables(players, lineup=(1, 0, 0, 0, 0, 0), tables=60, code=1) as simulator:
            rivers = simulator.rivers()
            found = river_solve.work_out(
                simulator, players, {}, self.PLANS, count=20, code=1, **self.SMALL
            )
            hands = simulator.tally(simulator.tallies(), 0, 1)["hands"]
        # In each river there is one of each, and what is measured is the bot.
        self.assertTrue(np.all(rivers["code/0"] + rivers["code/1"] == 1))
        self.assertEqual(len(found.today), 20)
        self.assertAlmostEqual(found.hands.sum(), hands)
        safe = found.plans["safe"]
        lost, gain = (self.column(safe, name) for name in ("lost", "gain"))
        # Between the last two, what one loses is what the other one gains. If there are more
        # left, it is not: with fewer chips at risk both do better, and the rest do worse.
        last = found.about["dealt in"] == 2
        self.assertTrue(0 < last.sum() < 20)
        np.testing.assert_allclose(lost[last], gain[last], atol=1e-6)
        self.assertGreater(np.abs(lost - gain)[~last].min(), 1e-3)

    def test_the_network_plays_where_some_pair_would_win_too_much(self) -> None:
        players = {0: self.player(1), 1: self.player(2)}
        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            found = river_solve.work_out(
                simulator, players, {"other": players[1]}, self.PLANS, count=10, **self.SMALL
            )
        self.assertEqual(len(found.today), 10)
        only, safe = found.plans.values()
        self.assertTrue(any(line.over for line in only))
        for line, today in zip(only, found.today):
            wanted = (line.exposed, line.gain, line.gain, line.lost)
            wanted = (today.exposed, 0.0, 0.0, 0.0) if line.over else wanted
            np.testing.assert_allclose(line.guarded, wanted, atol=1e-6)
        # The other one is a player like any other: it does not win more than it could.
        pots = found.about["pot"]
        self.assertLess((self.column(safe, "best") / pots).max(), river_solve.LIMIT)
        self.assertLess(self.column(safe, "best").sum(), 0.0)

    def test_who_is_copied_pays_for_its_mistakes(self) -> None:
        # It leaves the hand as soon as there is something to pay.
        network, quits = self.player(1), people.person("se rinde")
        players = {0: network, 1: quits}
        plan = Plan(iterations=100, known=0.0, exit=0.0)

        def copy(name: str, own: float, others: float, among=(), recognised=False, remembers=False):
            changed = dataclasses.replace(plan, copied=(own, others), recognised=recognised)
            return recognise.Named(name, changed, among, remembers)

        perfect = dataclasses.replace(plan, known=0.4, mixture=(0.0, 1.0, 0.0))
        plans = [
            recognise.Named("as well as it can", perfect, ("se rinde",)),
            copy("itself", 0.0, 0.4, ("se rinde",)),
            copy("one of many", 0.1, 0.3),
            copy("one of many that is recognised", 0.1, 0.3, recognised=True),
            copy("one of many that is remembered", 0.1, 0.3, remembers=True),
        ]
        known = {name: people.person(name) for name in ("solo paga", "tramposo")}
        usual = recognise.meet(network, {**known, "se rinde": quits}, tournaments=60, threads=1)
        self.assertEqual(list(usual), [recognise.BOT, "solo paga", "tramposo", "se rinde"])
        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            found = river_solve.work_out(
                simulator, players, {**known, "se rinde": quits}, plans, count=12, usual=usual,
                changes=True, **self.SMALL,
            )  # fmt: skip
            # Whoever is copied from a crowd is found in it, although nobody says who it is.
            crowd = {**known, "se rinde": quits}
            plans = [copy(name, 0.1, 0.3, (people.CROWD,), remembers=remembers)
                     for name, remembers in (("anyone", False), ("the nearest", True))]  # fmt: skip
            nearest = river_solve.work_out(
                simulator, players, {}, plans, count=12, crowd=crowd, usual=usual, nearest=2, **self.SMALL
            )
            with self.assertRaisesRegex(ValueError, "nobody to copy"):
                river_solve.work_out(
                    simulator, players, {}, [copy("itself", 0.1, 0.2)], count=1, **self.SMALL
                )
        for lines, name in zip(nearest.plans.values(), ("one of many", "one of many that is remembered")):
            self.assertAlmostEqual(
                nearest.total(self.column(lines, "gain")),
                found.total(self.column(found.plans[name], "gain")),
                delta=0.3 * found.total(self.column(found.plans["itself"], "gain")),
            )
        gains = {name: found.total(self.column(lines, "gain")) for name, lines in found.plans.items()}
        # Nobody wins more than the best answer does, in any river.
        there = self.column(found.today, "there")
        self.assertGreater(there.min(), -1e-6)
        for lines in found.plans.values():
            self.assertLess((self.column(lines, "gain") - there).max(), 0.02)
        self.assertGreater(gains["itself"], gains["as well as it can"])
        self.assertGreater(gains["itself"], gains["one of many"])
        self.assertGreater(gains["itself"], 0.0)
        self.assertNotEqual(gains["one of many"], gains["one of many that is recognised"])
        self.assertGreater(gains["one of many that is remembered"], gains["one of many"])
        # What each change of play adds is all that is gained.
        for name, lines in found.plans.items():
            added = np.array([line.changes[1].sum() for line in lines])
            np.testing.assert_allclose(added, self.column(lines, "gain"), atol=1e-3, err_msg=name)
        text, output = river_solve.why(found, found.plans["itself"])
        total = sum(change["bb_per_100"] for change in output["changes"])
        self.assertAlmostEqual(total, gains["itself"], places=2)
        # Against somebody who always leaves, there is nothing better than to bet.
        bets = output["habits"]["apuesta cuando nadie ha apostado"]
        self.assertGreater(sum(bets["now"]), sum(bets["before"]))
        self.assertIn("pasa → apuesta", " ".join(text))

    def test_whoever_seems_strong_is_known_and_the_rest_are_copied(self) -> None:
        network, quits = self.player(1), people.person("se rinde")
        players, known = {0: network, 1: quits}, {"se rinde": quits}
        plan = Plan(iterations=50, known=0.6, copied=(0.0, 0.6), exit=0.0, mixture=(0.95, 0.0, 0.05))

        def named(name: str, strong=None, among="se rinde", **changes) -> recognise.Named:
            changed = dataclasses.replace(plan, **changes)
            return recognise.Named(name, changed, (among,), strong=strong)

        plans = [
            named("nobody is strong", 0.0), named("only copies", known=0.0),
            named("half", 0.5), named("a part of each", known=0.3, copied=(0.0, 0.3)),
            named("everybody is strong", 1.0), named("copies nobody", copied=()),
            named("it reads", recognise.READ), named("half", 0.5),
            named("whoever it is", 0.0, recognise.HIMSELF), named("only copies", known=0.0),
            named("it reads less", recognise.READ)._replace(most=0.3), named("hardly", 0.3),
        ]  # fmt: skip
        # Two of them with the same name would be one.
        plans = [each._replace(name=f"{each.name} {place}") for place, each in enumerate(plans)]
        looks, strong_in_front = [], reads.strong_in_front

        def reads_half(look: people.Look, without, *_) -> torch.Tensor:
            looks.append(look)
            self.assertEqual((len(strong_in_front(look)), without), (1, ["normal"]))
            return torch.tensor([0.5])

        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            with mock.patch.object(reads, "strong_in_front", reads_half):
                found = river_solve.work_out(
                    simulator, players, known, plans, count=8, without=["normal"], **self.SMALL
                )
            # What they would bring is not exactly the same if they are not so well known.
            rough = [plans[1], plans[1]._replace(name="roughly", roughly=True)]
            two = river_solve.work_out(simulator, players, known, rough, count=8, **self.SMALL)
        self.assertEqual(len(looks), len(set(found.about["river"].tolist())))
        self.assertTrue(all(int(look.street) == people.RIVER for look in looks))
        gains = [self.column(lines, "gain") for lines in found.plans.values()]
        for one, other in zip(gains[::2], gains[1::2]):
            np.testing.assert_allclose(one, other, atol=1e-6)
        self.assertGreater(np.abs(gains[0] - gains[4]).max(), 1e-3)
        exact, rough = (self.column(lines, "gain") for lines in two.plans.values())
        np.testing.assert_allclose(exact, gains[1], atol=1e-6)
        self.assertGreater(np.abs(exact - rough).max(), 1e-3)

    def test_each_plan_reads_with_its_list_and_the_other_may_be_taken_for_somebody(self) -> None:
        network, quits = self.player(1), people.person("se rinde")
        plan = Plan(iterations=50, known=0.6, copied=(0.0, 0.6), exit=0.0, mixture=(0.95, 0.0, 0.05))
        # A real player who has been seen for sixty hands. Today he seems strong.
        read = (53, 20, 8, 199, 59, 159, 2, 204)
        seems = float(reads.strong(torch.tensor(read)))
        self.assertGreater(seems, 0.75)
        plans = [
            recognise.Named(name, plan, ("se rinde",), strong=strong, compared=compared)
            for name, strong, compared in (
                ("today", recognise.READ, reads.INVENTED), ("so strong", seems, reads.INVENTED),
                ("real", recognise.READ, reads.WITH_REAL), ("like people", reads.LEAST, reads.INVENTED),
            )
        ]  # fmt: skip
        players, known = {0: network, 1: quits}, {"se rinde": quits}
        with tempfile.TemporaryDirectory() as name:
            file = Path(name, "lecturas.json")
            file.write_text(json.dumps({"moments": [{"hands": 50, "players": [read]}]}), "utf-8")
            taken_for = reads.SeenPlayers(file)
        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            found = river_solve.work_out(
                simulator, players, known, plans, count=8, taken_for=taken_for, **self.SMALL
            )
            as_they_are = river_solve.work_out(
                simulator, players, known, plans[::2], count=8, **self.SMALL
            )
        with self.tables({0: network}, lineup=(0,) * 6, tables=60) as simulator:
            habits = [
                river_habits.work_out(simulator, network, count=8, plan=each, known=known, **self.SMALL).best
                for each in plans[::2]
            ]  # fmt: skip
        today, strong, real, weak = (self.column(lines, "gain") for lines in found.plans.values())
        np.testing.assert_allclose(today, strong, atol=1e-6)
        np.testing.assert_allclose(real, weak, atol=1e-6)
        self.assertGreater(np.abs(today - real).max(), 1e-3)
        # Whoever is there has not been seen for so long, and with it each list says another thing.
        for one, other in ([self.column(lines, "gain") for lines in as_they_are.plans.values()], habits):
            self.assertGreater(np.abs(one - other).max(), 1e-5)

    def test_only_the_rivers_against_whoever_seems_strong_are_worked_out(self) -> None:
        players = {0: self.player(1), 1: people.person("se rinde")}
        plans, small = [recognise.Named("it", Plan(iterations=30))], {"count": 12, **self.SMALL}
        said, strong_in_front = [], reads.strong_in_front

        def reads_it(look: people.Look, *how) -> torch.Tensor:
            said.append(strong_in_front(look, *how))
            return said[-1]

        with self.tables(players, lineup=(0, 1, 1, 1, 1, 1), tables=60) as simulator:
            rivers = simulator.rivers()
            seems = np.where(rivers["code/0"] == 0, rivers["strong/1"], rivers["strong/0"])
            limit = float(np.median(seems))
            some = seems > limit
            with mock.patch.object(reads, "strong_in_front", reads_it):
                read = [plans[0]._replace(among=("se rinde",), strong=recognise.READ)]
                found = river_solve.work_out(
                    simulator, players, {"se rinde": players[1]}, read, over=limit, **small
                )
            hands, entries = simulator.watched()[:, 0].sum(), simulator.everywhere(0)["tournaments"]
            with self.assertRaisesRegex(ValueError, "somebody else"):
                river_solve.seem_strong({**rivers, "code/1": rivers["code/0"]}, limit)
        self.assertTrue(5 < some.sum() < len(some))
        drawn = found.about["river"].astype(int)
        self.assertTrue(some[drawn].all())
        # What is known of each river from the beginning is what the bot reads in it.
        one_by_one = seems[list(dict.fromkeys(drawn.tolist()))]
        np.testing.assert_allclose(
            np.concatenate(said), one_by_one.clip(reads.LEAST, reads.MOST), atol=1e-9
        )
        # As if all of them were like those, which is to have played only so many hands.
        self.assertAlmostEqual(found.hands.sum(), hands * some.mean())
        self.assertAlmostEqual(found.entries, entries * some.mean())
        self.assertAlmostEqual(found.weights.sum(), river_module.weigh(rivers)[some].sum())

    def test_when_both_are_the_bot_each_one_reads_the_other(self) -> None:
        network, normal = self.player(1), people.person("normal")
        plan = Plan(iterations=50, known=0.6, copied=(0.0, 0.6), exit=0.0, mixture=(0.95, 0.0, 0.05))
        plans = [
            recognise.Named(name, plan, ("normal",), strong=strong, roughly=True)
            for name, strong in (("reads", recognise.READ), ("0", 0.2), ("1", 0.9))
        ]

        def by_place(look: people.Look, *_) -> torch.Tensor:
            """Who speaks first seems to be a strong player, and the other one does not."""
            slot = [bool(look.flag("rival_live", 0, slot)) for slot in range(5)].index(True)
            first = look.flag("rival_in_position", 0, slot)
            return torch.tensor([0.2 if first else 0.9], dtype=torch.float64)

        known = {"normal": normal}
        with self.tables({0: network}, lineup=(0,) * 6, tables=60) as simulator:
            with mock.patch.object(reads, "strong_in_front", by_place):
                found = river_solve.work_out(
                    simulator, {0: network}, known, plans, count=8, **self.SMALL
                )
                habits = [
                    river_habits.work_out(
                        simulator, network, count=8, plan=each, known=known, **self.SMALL
                    ).best
                    for each in plans
                ]
        first = found.about["speaks first"].astype(bool)
        self.assertEqual(len(first), 16)
        read, *fixed = (self.column(found.plans[name], "gain") for name in ("reads", "0", "1"))
        np.testing.assert_allclose(read, np.where(first, *fixed), atol=1e-9)
        self.assertGreater(np.abs(fixed[0] - fixed[1]).max(), 1e-3)
        # There a line is for whoever has the plan in front, which is the other one.
        np.testing.assert_allclose(habits[0], np.where(first, habits[2], habits[1]), atol=1e-9)
        self.assertGreater(np.abs(habits[1] - habits[2]).max(), 1e-3)

    def test_several_strangers_are_one_way_to_play(self) -> None:
        network, several = self.player(1), strangers.Strangers("flexible", 10, seed=3)
        players = {0: network} | {code: several.one(code - 1) for code in range(1, 11)}
        plans = [recognise.Named("copies", Plan(iterations=30, copied=(0.0, 0.3)), ("normal",))]
        known = {"normal": people.person("normal")}
        lineups = [Lineup((0, *range(first, first + 5))) for first in (1, 6)]
        with Simulator(
            lineups, tables=60, threads=2, seed=5, collect=False, quota=1, odd_sizes=0.5
        ) as simulator:
            simulator.watch_rivers(1.0, seed=5)
            evaluate.play_out(simulator, players, seed=5)
            found = river_solve.work_out(simulator, players, known, plans, count=12, **self.SMALL)
            rivers = simulator.rivers()
            tallies = simulator.tallies()
            entries = sum(simulator.tally(tallies, table, 0)["tournaments"] for table in (0, 1))
            codes = np.maximum(rivers["code/0"], rivers["code/1"])[found.about["river"].astype(int)]
            # The same as if each one of them was the only other that there is.
            weight, draws = river_solve.draw(rivers, 12, 1)
            for code in np.unique(codes).tolist():
                pair, here = {0: network, code: players[code]}, codes == code
                with mock.patch.object(river_solve, "draw", return_value=(weight, draws[here])):
                    alone = river_solve.work_out(
                        simulator, pair, known, plans, count=12, **self.SMALL
                    )
                for field in ("gain", "exposed"):
                    np.testing.assert_allclose(
                        self.column(alone.plans["copies"], field),
                        self.column(found.plans["copies"], field)[here],
                        atol=1e-6,
                    )
            with self.assertRaisesRegex(ValueError, "only one player"):
                himself = [plans[0]._replace(among=(recognise.HIMSELF,))]
                river_solve.work_out(simulator, players, known, himself, count=1, **self.SMALL)
        self.assertGreater(len(np.unique(codes)), 2)
        self.assertEqual((found.entries, entries), (60, 60))

    def test_somebody_is_like_whoever_does_the_same_as_often(self) -> None:
        numbers = np.array([[0.3, 0.6], [0.3, 0.1]])
        # Nobody has done anything yet, and then this one folds to one bet out of ten.
        np.testing.assert_allclose(recognise.alike(np.zeros((2, 2)), numbers), 1.0)
        likely = recognise.alike(np.array([[12.0, 40.0], [2.0, 20.0]]), numbers)
        self.assertEqual(likely[1], 1.0)
        self.assertLess(likely[0], 0.01)
        # However many times it is, nobody is ruled out for doing it a bit more often.
        likely = recognise.alike(np.array([[0.0, 0.0], [300.0, 2000.0]]), numbers)
        self.assertEqual(likely[1], 1.0)
        rivers = {"code/0": np.array([0, 1]), "code/1": np.array([1, 0])}
        for part, player, values in (
            ("did", 0, [1, 5]), ("could", 0, [10, 10]), ("did", 1, [6, 3]), ("could", 1, [10, 20])
        ):  # fmt: skip
            rivers[f"{part}/{player}/enters"] = np.array(values, dtype=float)
        self.assertEqual(recognise.all_of(rivers, 0).tolist(), [[4, 30]])
        self.assertEqual(recognise.all_of(rivers, 1).tolist(), [[11, 20]])

    def test_a_plan_says_what_it_misses(self) -> None:
        copies = Plan(known=0.1, copied=(0.1, 0.2))
        named = recognise.Named("copia", copies)
        usual = {recognise.BOT: [0.5] * 7, "normal": [0.4] * 7, "alguien 1": [0.3] * 7}
        everyone, drawn = ("normal", "otro"), ("alguien 1",)
        (plan,) = recognise.complete([named], everyone, drawn, usual)
        self.assertEqual(plan.among, ("normal", "otro", people.CROWD))
        self.assertEqual(recognise.complete([plan], everyone, drawn, usual), [plan])
        self.assertEqual(recognise.complete([named], ["otro"])[0].among, ("otro",))
        for wrong, plan, options in (
            ("nobody is called so", named._replace(among=("normal", "alguien 1")), (everyone, drawn)),
            ("nobody is called so", named._replace(among=(people.CROWD,)), (everyone,)),
            ("nobody to copy", named, ()),
            ("has to say how often", named, (everyone, drawn)),
            ("has to say how often", named._replace(remembers=True), (everyone,)),
            ("how often otro does", named._replace(remembers=True), (everyone, (), usual)),
            ("how often alguien 2 does", named, (everyone, ("alguien 1", "alguien 2"), usual)),
        ):
            with self.subTest(wrong), self.assertRaisesRegex(ValueError, wrong):
                recognise.complete([plan], *options)

    def test_the_command_says_what_the_bot_gains(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "plans.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            usual = Path(name, "new", "usual.json")
            met = call(
                recognise, checkpoint, "--person", "normal", "--crowd", 5, "--tournaments", 12,
                "--threads", 1, "--json", usual,
            )  # fmt: skip
            printed = call(
                river_solve, checkpoint, "--rival", f"otro={checkpoint}", "--known", f"otro={checkpoint}",
                "--person", "solo paga",
                "--known-person", "normal", "--crowd", 5, "--nearest", 2, "--usual", usual,
                "--plan", "corta: known=0.3 exit=0 least=0 iterations=20 plays=4-9 mixture=80/0/20",
                "--plan", "copia: known=0.1 copied=10/20 recognised=1 remembers=1 near=0.02 iterations=20"
                f" among=normal+{people.CROWD}",
                "--tournaments", 12, "--rivers", 4, "--rival-rivers", 3, "--sizes", 1, "--all-in", 2,
                "--why",
                "--threads", 1, "--json", output,
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
            alone = call(
                river_solve, checkpoint, "--rival", f"otro={checkpoint}", "--alone",
                "--plan", "corta: known=0.3 exit=0 iterations=20", "--tournaments", 12,
                "--rivers", 0, "--rival-rivers", 3, "--sizes", 1, "--all-in", 2, "--threads", 1,
            )  # fmt: skip
            duel = call(
                river_solve, checkpoint, "--rival", f"otro={checkpoint}", "--alone", "--seats", 2,
                "--plan", "corta: known=0.3 exit=0 iterations=20", "--tournaments", 12,
                "--rivers", 2, "--rival-rivers", 3, "--sizes", 1, "--all-in", 2, "--threads", 1,
            )  # fmt: skip
        self.assertIn("de 12 torneos de 2 sillas, en los que el bot gana", duel)
        self.assertIn("de 12 torneos de 2 sillas, en los que él, solo contra un bot, gana", duel)
        self.assertIn("en los que él, solo contra cinco bots, gana", alone)
        self.assertIn("y el otro pierde", alone)
        self.assertIn("contra otro: 3 finales sorteados de 12 torneos", printed)
        self.assertEqual(results["plans"]["corta"]["plays"], [4, 9])
        self.assertEqual(results["plans"]["corta"]["among"], ["otro", "normal", people.CROWD])
        self.assertEqual(results["plans"]["copia"]["among"], ["normal", people.CROWD])
        self.assertEqual([plan["remembers"] for plan in results["plans"].values()], [False, True])
        self.assertEqual([plan["near"] for plan in results["plans"].values()], [0.0, 0.02])
        self.assertRegex(met, "normal +[0-9]+.*\nalguien 1 +[0-9]+")
        self.assertIn("se retira cuando le apuestan: antes el", printed)
        self.assertEqual(set(results["against"]), {"él mismo", "otro", "solo paga"})
        for against in results["against"].values():
            self.assertEqual(list(against["plans"]), ["corta", "copia"])
            result = against["plans"]["corta"]
            for number in (against["network"]["best_answer"], result["exposed"], result["gain"]):
                for unit in ("bb_per_100", "percent_of_entry"):
                    parts = "by_players" if unit == "bb_per_100" else f"{unit}_by_players"
                    self.assertAlmostEqual(sum(number[parts].values()), number[unit])

    def test_the_command_reads_and_knows_who_is_there(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        common = "exit=0 least=0 iterations=20 plays=4-9 mixture=95/0/5 near=0.02 roughly=1"
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "plans.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            command = [
                river_solve, checkpoint, "--small-bet", "--tournaments", 24, "--rivers", 0,
                "--rival-rivers", 3, "--sizes", 1, "--all-in", 2, "--threads", 1, "--json", output,
            ]  # fmt: skip
            for person in ("normal", "loca", "casi no se retira", "tramposo"):
                command += ["--known-person", person]
            printed = call(
                *command, "--strangers", "flexible", "--rival", f"copias={checkpoint}", "--without", "rival-1",
                "--plan", f"nuevo: known=0.6 copied=0/60 strong=read {common}",
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
            call(
                *command, "--person", "solo paga",
                "--plan", f"techo: known=0 copied=0/60 among=el_de_verdad {common}",
            )  # fmt: skip
            most = json.loads(output.read_text(encoding="utf-8"))
            with self.assertRaises(SystemExit):
                call(*command, "--strangers", "flexible", "--alone")
        self.assertIn("contra 30 desconocidos (flexible): 3 finales sorteados de 24", printed)
        self.assertEqual(set(results["against"]), {"copias", "30 desconocidos (flexible)"})
        plan = results["plans"]["nuevo"]
        self.assertEqual((plan["strong"], plan["roughly"]), ("read", True))
        self.assertEqual(plan["among"], ["normal", "loca", "casi no se retira", "tramposo"])
        self.assertEqual(most["plans"]["techo"]["among"], ["el de verdad"])
        self.assertEqual(set(most["against"]), {"solo paga"})

    def test_a_plan_is_read_from_what_it_changes(self) -> None:
        name, plan, *rest = river_solve.read_plan(
            "la de hoy: known=0.35 exit=0 plays=2-9 mixture=95/0/5", Plan(iterations=7)
        )
        usual = reads.INVENTED
        self.assertEqual((name, *rest), ("la de hoy", (), False, None, reads.MOST, False, usual))
        self.assertEqual(
            plan, Plan(iterations=7, known=0.35, exit=0.0, plays=(2, 9), mixture=(0.95, 0.0, 0.05))
        )
        _, plan, *rest = river_solve.read_plan(
            "copia: known=0.2 copied=5/15 recognised=1 among=v1+se_rinde remembers=1", Plan()
        )
        self.assertEqual(plan, Plan(known=0.2, copied=(0.05, 0.15), recognised=True))
        self.assertEqual(rest, [("v1", "se rinde"), True, None, reads.MOST, False, usual])
        # Who seems strong is known and the others are copied, so each share may be a whole.
        text = "lee: known=0.6 copied=0/60 roughly=1 among=el_de_verdad strong="
        _, plan, *rest = river_solve.read_plan(text + "read", Plan())
        self.assertEqual(plan, Plan(known=0.6, copied=(0.0, 0.6)))
        self.assertEqual(rest, [(recognise.HIMSELF,), False, recognise.READ, reads.MOST, True, usual])
        self.assertEqual(river_solve.read_plan(text + "read most=0.5", Plan()).most, 0.5)
        self.assertEqual(river_solve.read_plan(text + "0.15", Plan()).strong, 0.15)
        for wrong in ("0.15 most=0.5", "read most=0.1", "read most=0.96"):
            with self.assertRaisesRegex(ValueError, "for more than"):
                river_solve.read_plan(text + wrong, Plan())
        self.assertEqual(river_solve.read_plan(text + "read list=real.v1", Plan()).compared, "real.v1")
        for wrong in ("0.15 list=real.v1", "read list=real.v2"):
            with self.assertRaisesRegex(ValueError, "is compared with"):
                river_solve.read_plan(text + wrong, Plan())
        with self.assertRaisesRegex(ValueError, "between 0 and 1"):
            river_solve.read_plan(text + "1.5", Plan())
        with self.assertRaisesRegex(ValueError, "three shares"):
            river_solve.read_plan("mal: mixture=60/30", Plan())
        for text in ("mal: known=0.5 copied=10/50", "mal: copied=10", "mal: copied=50/60 strong=1"):
            with self.assertRaisesRegex(ValueError, "two shares"):
                river_solve.read_plan(text, Plan())

    def test_the_app_is_told_a_plan_with_nobody_but_its_own_network(self) -> None:
        plan = Plan(iterations=7, known=0.35, exit=0.0, plays=(2, 9), mixture=(0.9, 0.0, 0.1))
        named = recognise.Named("la de hoy", plan)
        told, nobody = river_solve.for_the_app(named)
        self.assertIsNone(nobody)
        self.assertEqual((told["version"], told["own_hands"]), ("river_plan.v1", 0.9))
        fields = ("iterations", "known", "any", "least", "exit")
        self.assertEqual([told[name] for name in fields], [7, 0.35, 0.05, 0.0, 0.0])
        self.assertEqual(json.loads(json.dumps(told))["plays"], [2, 9])
        for wrong, problem in (
            ({"mixture": (0.6, 0.3, 0.1)}, "no hands but"),
            ({"near": 0.1}, "only a plan"),
            ({"iterations": 0}, "refuses"),
            ({"known": 1.5}, "refuses"),
            ({"plays": ()}, "refuses"),
            ({"plays": (1, 9)}, "refuses"),
            ({"any": -0.1}, "refuses"),
            ({"exit": math.inf}, "refuses"),
        ):
            with self.subTest(wrong), self.assertRaisesRegex(ValueError, problem):
                river_solve.for_the_app(named._replace(plan=Plan(**wrong)))

    def test_the_app_is_told_whom_a_plan_copies(self) -> None:
        plan = Plan(known=0.1, copied=(0.05, 0.2), near=0.02, recognised=True)
        named = recognise.Named("copia", plan, ("se rinde", people.CROWD, "normal"), remembers=True)
        names = (recognise.BOT, "normal", "alguien 3", "se rinde", "alguien 1", "tramposo")
        usual = {name: [0.1 + 0.1 * place] * 7 for place, name in enumerate(names)}
        told, there = river_solve.for_the_app(named, usual, nearest=5)
        self.assertEqual((told["version"], told["known"]), ("river_plan.v2", 0.1))
        self.assertEqual(told["copies"], {"own": 0.05, "others": 0.2, "nearest": 5, "near": 0.02})
        self.assertEqual(there["bot"], usual[recognise.BOT])
        self.assertEqual(there["known"], [{"name": name, "usual": usual[name]} for name in ("se rinde", "normal")])
        self.assertEqual([one["usual"] for one in there["crowd"]], [usual["alguien 3"], usual["alguien 1"]])
        self.assertEqual(there["crowd"][1]["numbers"], [float(value) for value in people.drawn(1)])
        nobody, only = river_solve.for_the_app(named._replace(among=("normal",)), usual)
        self.assertEqual((nobody["copies"]["nearest"], only["crowd"]), (recognise.NEAREST, []))
        for wrong, numbers, problem in (
            (named, None, "has to know"),
            (named, {name: usual[name] for name in names[:3]}, "how often se rinde"),
            (named._replace(among=("nadie",)), usual, "how often nadie"),
            (named._replace(remembers=False), usual, "believes more"),
            (named._replace(strong=0.5), usual, "how strong somebody seems"),
            (named._replace(roughly=True), usual, "copies roughly"),
            (named._replace(plan=dataclasses.replace(plan, recognised=False)), usual, "believes more"),
            (named._replace(plan=dataclasses.replace(plan, copied=(0.3, 0.7))), usual, "refuses"),
            (named._replace(plan=dataclasses.replace(plan, copied=(0.3, 0.0))), usual, "refuses"),
        ):
            with self.subTest(problem), self.assertRaisesRegex(ValueError, problem):
                river_solve.for_the_app(wrong, numbers)

    def test_the_app_is_told_to_read_who_is_in_front(self) -> None:
        plan = Plan(known=0.6, copied=(0.0, 0.6), near=0.02)
        named = recognise.Named("m", plan, ("normal", "loca"), strong=recognise.READ, roughly=True)
        told, nobody = river_solve.for_the_app(named)
        self.assertIsNone(nobody)
        self.assertEqual((told["version"], told["known"]), ("river_plan.v3", 0.6))
        read = {"others": 0.6, "people": ["normal", "loca"], "near": 0.02, "limit": 0.2}
        self.assertEqual(told["reads"], read)
        # Whoever is there several times counts several times, and the ceiling is only told if it is another one.
        several = ("normal", people.REAL, people.REAL)
        told, _ = river_solve.for_the_app(named._replace(among=several, most=0.5))
        self.assertEqual(told["reads"], read | {"people": list(several), "most": 0.5})
        told, _ = river_solve.for_the_app(named._replace(compared=reads.WITH_REAL))
        self.assertEqual(told["reads"], read | {"list": "real.v1"})
        for wrong, problem in (
            (named._replace(roughly=False), "copies roughly"),
            (named._replace(strong=0.15), "how strong somebody seems"),
            (named._replace(remembers=True), "copies some people"),
            (named._replace(among=("normal", people.CROWD)), "copies some people"),
            (named._replace(among=("nadie",)), "'nadie' is nobody"),
            (named._replace(plan=dataclasses.replace(plan, copied=(0.1, 0.5))), "copies some people"),
            (named._replace(plan=dataclasses.replace(plan, recognised=True)), "copies some people"),
            (named._replace(most=1.0), "refuses"),
            (named._replace(compared="real.v2"), "refuses"),
            (named._replace(plan=dataclasses.replace(plan, copied=(0.0, 1.1))), "refuses"),
            (named._replace(plan=Plan(known=0.6)), "has to copy somebody"),
            (named._replace(among=()), "has to copy somebody"),
        ):
            with self.subTest(problem), self.assertRaisesRegex(ValueError, problem):
                river_solve.for_the_app(wrong)

    def test_the_rivers_for_the_app_say_what_the_two_would_do(self) -> None:
        """The app is what compares them with its own: here nothing but their shape is looked at."""
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "cases.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            manifest = {
                "model_sha256": "ab",
                "training": {"checkpoint_sha256": hashlib.sha256(checkpoint.read_bytes()).hexdigest()},
            }
            Path(name, "bot.manifest.json").write_text(json.dumps(manifest))
            command = [checkpoint, Path(name, "bot"), output, "--tournaments", 8, "--threads", 1]
            text = "known=0.3 exit=0 plays=4-9 iterations=20"
            call(river_cases, *command, "--plan", text)
            cases = json.loads(output.read_text(encoding="utf-8"))
            usual = {name: [0.4] * 7 for name in (recognise.BOT, "normal", *people.crowd(3))}
            Path(name, "usual.json").write_text(json.dumps(usual), encoding="utf-8")
            call(
                river_cases, *command, "--usual", Path(name, "usual.json"), "--nearest", 2,
                "--person", "solo paga", "--person", "alguien 9",
                "--plan", f"{text} copied=5/15 recognised=1 remembers=1 among=normal+{people.CROWD}",
            )  # fmt: skip
            copied = json.loads(output.read_text(encoding="utf-8"))
            call(
                river_cases, *command, "--small-bet", "--person", "normal", "--person", "tramposo",
                "--plan", f"{text} copied=0/60 strong=read list=real.v1 roughly=1 among=normal+tramposo",
            )  # fmt: skip
            read = json.loads(output.read_text(encoding="utf-8"))
            manifest["training"]["checkpoint_sha256"] = "cd"
            Path(name, "bot.manifest.json").write_text(json.dumps(manifest))
            with self.assertRaisesRegex(SystemExit, "did not come from"):
                call(river_cases, *command)
        self.assertNotIn("people", cases)
        self.assertEqual([one["name"] for one in copied["people"]["known"]], ["normal"])
        self.assertEqual((len(copied["people"]["crowd"]), copied["plan"]["copies"]["nearest"]), (3, 2))
        self.assertEqual(read["plan"]["reads"]["people"], ["normal", "tramposo"])
        self.assertEqual(read["plan"]["reads"]["list"], "real.v1")
        self.assertEqual((read["small_bet"], "small_bet" in cases, "people" in read), (reads.SMALL_BET, False, False))
        for cases in (cases, copied, read):
            self.assertEqual((cases["model_sha256"], cases["plan"]["plays"]), ("ab", [4, 9]))
            self.assertEqual(len({case["seed"] for case in cases["tournaments"]}), 8)
            rivers = [river for case in cases["tournaments"] for river in case["rivers"]]
            self.assertGreater(len(rivers), 4)
            played = [found for _, _, found in rivers if found]
            self.assertTrue(played)
            for found in played:
                self.assertAlmostEqual(sum(found), 1.0, places=4)
                # Besides to fold, check or call, only what the plan lets it do.
                self.assertTrue(all(chance == 0.0 for chance in found[2:4] + found[5:9]))
            # The first to speak has nothing to fold to.
            self.assertTrue(all(not found or found[0] == 0.0 for _, me, found in rivers if me == 0))


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class RiverTableTests(unittest.TestCase):
    """One play for each kind of decision and each tenth of the hands."""

    player, tables = staticmethod(RiverTests.player), RiverTests.tables
    ME, NETWORK = 1, ((0, None), (0, None))

    @contextlib.contextmanager
    def rivers(self, count: int = 4):
        """Some of them, in which the networks have answered for every hand."""
        player = self.player(1)
        with self.tables({0: player}) as simulator, contextlib.ExitStack() as stack:
            opened = [stack.enter_context(simulator.river(index)) for index in range(count)]
            with river_module.ThreadPoolExecutor(2) as pool:
                river_module.ask(pool, opened, [{0: player}], -1.0)
            yield opened

    def test_a_table_wins_something_but_less_than_the_best_answer(self) -> None:
        with self.rivers() as rivers:
            for river in rivers:
                best, usual = river.compare(self.ME, *self.NETWORK)[:2]
                now = river.values(*self.NETWORK)[self.ME]
                cells = river.cells(self.ME, *self.NETWORK)
                self.assertEqual(cells.shape, (90, ACTION_COUNT))

                def gain(table: np.ndarray) -> float:
                    own = 0, river.follow(self.ME, table)
                    return river.values((0, None), own)[self.ME] - now

                self.assertAlmostEqual(gain(np.full(90, -1)), 0.0, places=5)
                _, tables = river_habits.choose(cells)
                self.assertEqual((tables["las 3 mejores"] >= 0).sum(), 3)
                whole = gain(tables["todas"])
                self.assertGreater(whole, 0.2 * (best - usual))
                self.assertLess(whole, best - usual + 1e-5)

    def test_a_table_has_a_play_for_each_cell(self) -> None:
        with self.rivers(1) as rivers, self.assertRaisesRegex(ValueError, "for each cell"):
            rivers[0].follow(self.ME, np.zeros(9))

    def test_what_is_not_there_is_an_error(self) -> None:
        with self.rivers(1) as (river,):
            for wrong in (
                lambda: river.follow(self.ME, np.full(90, -1), way=1),
                lambda: river.bets(0, (0, None), (1, None)),
                lambda: river.cells(0, (0, 5), (0, None)),
                lambda: river.take(river),
            ):
                with self.assertRaises(SimulatorError):
                    wrong()
            # And it is as good as before.
            self.assertGreater(river.bets(0, *self.NETWORK)[:, 0].sum(), 0.0)

    def test_the_first_bets_are_told_apart_by_size(self) -> None:
        with self.rivers() as rivers:
            for river in rivers:
                often, bluffs, sizes, needed = river.bets(0, *self.NETWORK).T
                self.assertTrue(0.0 < often.sum() < 1.0)
                self.assertTrue(np.all((bluffs >= 0) & (bluffs <= often + 1e-9)))
                there = sizes[sizes > 0]
                self.assertTrue(np.all(there[1:] > there[:-1]))
                # With prizes to win it takes more bluffs than with chips, and never fewer.
                chips = there / (1 + 2 * there)
                self.assertTrue(np.all(needed[sizes > 0] > chips - 1e-6))
                self.assertTrue(np.all(needed[sizes > 0] < 1.0))


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class PeopleTests(unittest.TestCase):
    """Players that are made up."""

    @staticmethod
    def decision(**inputs) -> torch.Tensor:
        """The inputs of one decision, all zero but for these: the place of each one, or
        several of them, or a pair with the place and the value."""
        names, row = list(feature_names()), torch.zeros(1, len(feature_names()), dtype=torch.uint8)
        for name, wanted in inputs.items():
            place, value = wanted if isinstance(wanted, tuple) else (wanted, 255)
            for index in place if isinstance(place, list) else [place]:
                row[0, names.index(f"{name}[{index}]")] = value
        return row

    def test_a_pair_of_the_board_is_not_a_pair_of_ones_own(self) -> None:
        two, three, five, seven, nine, jack, queen, king, ace = 0, 1, 3, 5, 7, 9, 10, 11, 12

        def own(board, hand, made, strength, kind=None, suited=3) -> bool:
            high, low = max(hand), min(hand)
            inputs = {
                "street": 3, "board_ranks": sorted(set(board)), "board_main_suit": suited,
                "board_paired_ranks": [rank for rank in set(board) if board.count(rank) > 1],
                "hole_high": high, "hole_low": low, "made_hand": made, "strength": (0, strength),
            }  # fmt: skip
            inputs |= {"hole_pair": 0} if high == low else {}
            inputs |= {} if kind is None else {"pair_kind": kind}
            return bool(people.Look(self.decision(**inputs)).own)

        dry, pair, pairs = (
            [two, five, nine, jack, king],
            [two, five, nine, king, king],
            [two, five, five, king, king],
        )
        self.assertTrue(own(dry, (ace, king), 1, 200, kind=1))
        self.assertFalse(own(dry, (ace, queen), 0, 90, kind=7))
        self.assertFalse(own(pair, (ace, queen), 1, 100, kind=6))
        self.assertTrue(own(pair, (ace, nine), 2, 180))
        self.assertTrue(own(pair, (three, three), 2, 120))
        self.assertFalse(own(pairs, (ace, queen), 2, 100))
        self.assertFalse(own(pairs, (three, three), 2, 60))
        self.assertTrue(own(pairs, (seven, seven), 2, 150))
        self.assertTrue(own([two, five, five, king, nine][:4] + [king], (ace, five), 6, 230))
        self.assertTrue(own([nine, five, five, king, king], (nine, two), 2, 150))
        self.assertFalse(own([two, seven, seven, king, king], (five, two), 2, 60))
        # A straight or a flush that is on the board is of everybody.
        straight = [three, two + 2, five, five + 1, seven]
        self.assertFalse(own(straight, (ace, king), 4, 120))
        self.assertTrue(own(straight, (seven + 1, king), 4, 240))
        self.assertFalse(own(dry, (three, seven), 5, 110, suited=5))
        self.assertTrue(own(dry, (ace, seven), 5, 250, suited=5))

    def test_amounts_are_read_back_from_the_inputs(self) -> None:
        for size in (0.33, 0.5, 0.75, 1.0, 1.5, 2.0):
            odds = round(255 * size / (1 + 2 * size))
            look = people.Look(self.decision(pot_odds=(0, odds), street=3))
            self.assertAlmostEqual(float(look.bet), size, delta=0.03 + 0.05 * size)
        look = people.Look(self.decision(stack=([4, 5], 127), stack_to_pot=([3, 4], 127)))
        self.assertAlmostEqual(float(look.stack), 7.5, delta=0.05)
        self.assertAlmostEqual(float(look.behind), 1.6, delta=0.05)

    def test_whoever_is_not_well_known_did_a_kind_of_thing(self) -> None:
        does = {0: 0.20, 1: 0.50, 3: 0.10, 5: 0.10, 6: 0.05, 9: 0.05}
        chances = torch.zeros(1, ACTION_COUNT)
        chances[0, list(does)] = torch.tensor(list(does.values()))

        def player(features: torch.Tensor) -> torch.Tensor:
            return chances.log().masked_fill(chances == 0, ILLEGAL_LOGIT).expand(len(features), -1)

        before, river = (
            people.roughly(player)(self.decision(street=street, legal=list(does)))[0].exp()
            for street in (people.RIVER - 1, people.RIVER)
        )
        rough = {0: 0.205, 1: 0.475, 3: 0.25 / 3, 5: 0.25 / 3, 6: 0.25 / 3, 9: 0.07}
        for action in range(ACTION_COUNT):
            self.assertAlmostEqual(float(before[action]), rough.get(action, 0.0), places=5)
            self.assertAlmostEqual(float(river[action]), does.get(action, 0.0), places=5)

    def test_those_who_are_only_copied(self) -> None:
        self.assertFalse(people.PEOPLE.keys() & people.TO_COPY.keys())
        late, soon = ({"rival_read": (7, read)} for read in (200, 0))
        options = {
            "legal": [list(range(ACTION_COUNT))], "street": [0, 1, 2, 3], "raises_this_street": [0, 1],
            "strength": [(0, value) for value in (40, 140, 230)], "hero_has_initiative": [[], [0]],
            "preflop_strength": [([0, 5, 8], value) for value in (60, 115, 200)], "stack": [3, 8],
        }  # fmt: skip
        for values in itertools.product(*options.values()):
            inputs = dict(zip(options, values))
            if inputs["raises_this_street"]:
                inputs |= {"to_call_log": (0, 60), "pot_odds": (0, 64)}
            row, first = self.decision(**inputs, **late), self.decision(**inputs, **soon)
            wild = people.person("loca")(first).exp()
            torch.testing.assert_close(wild, people.person("cambia")(row).exp(), msg=str(inputs))
        faced = {"raises_this_street": 1, "to_call_log": (0, 60), "pot_odds": (0, 64), "stack": 8}
        row = self.decision(street=1, legal=list(range(ACTION_COUNT)), **faced)
        usual, hardly = (float(people.person(name)(row).exp()[0, 0]) for name in ("normal", "casi no se retira"))
        self.assertAlmostEqual(usual, people.GIVES_UP[1], places=5)
        self.assertAlmostEqual(hardly, usual / 3, places=5)

    def test_real_people_play_the_river_by_a_table(self) -> None:
        def answers(name: str, street: int = people.RIVER, bet: float = 0.0, **inputs) -> list[float]:
            faced = {"to_call_log": (0, 60), "pot_odds": (0, round(255 * bet / (1 + 2 * bet)))} if bet else {}
            faced |= {"raises_this_street": 1} if bet else {}
            row = {"street": street, "legal": list(range(1 - bool(bet), ACTION_COUNT)), "stack": 8} | faced | inputs
            return people.person(name)(self.decision(**row)).exp()[0].tolist()

        little, much, again = {2: 0.266, 3: 0.158, 4: 0.377, 5: 0.199}, {6: 0.645, 7: 0.355}, {6: 0.75, 2: 0.25}
        nothing, some, fair, good, best = ({"strength": (0, value)} for value in (50, 120, 153, 200, 240))
        # Checks, bets little and bets much; and folds, calls and raises. Of each 1,000 times.
        for often, kinds, inputs in (
            ((602, 315, 83), ({1: 1.0}, little, much), nothing),
            ((288, 648, 65), ({1: 1.0}, little, much), {"strength": (0, 170), "hero_has_initiative": 0}),
            ((243, 699, 58), ({0: 1.0}, {1: 1.0}, again), some | {"bet": 0.3}),
            ((144, 818, 38), ({0: 1.0}, {1: 1.0}, again), fair | {"bet": 0.5}),
            ((64, 429, 507), ({0: 1.0}, {1: 1.0}, again), good | {"bet": 1.0}),
            ((16, 379, 605), ({0: 1.0}, {1: 1.0}, again), best | {"bet": 0.5, "raises_this_street": 2}),
        ):
            expected = np.zeros(ACTION_COUNT)
            for share, kind in zip(often, kinds):
                for action, part in kind.items():
                    expected[action] += share * part / sum(often)
            np.testing.assert_allclose(answers(people.REAL, **inputs), expected, atol=1e-5, err_msg=str(inputs))
        # A size that it cannot bet is the nearest smaller one.
        short = answers(people.REAL, bet=1.0, legal=[0, 1, 2, 3, 9], **good)
        np.testing.assert_allclose(short, np.array([64, 429, 507 / 4, 507 * 3 / 4, *(0,) * 6]) / 1000, atol=1e-5)
        # Nobody knows how they play before that: in each decision, as any of four.
        likely = ("normal", "loca", "casi no se retira", "tramposo")
        for inputs in ({"street": 0}, {"street": 1, "bet": 0.5}, {"street": 2, **best}):
            mean = np.mean([answers(name, **inputs) for name in likely], axis=0)
            np.testing.assert_allclose(answers(people.REAL, **inputs), mean, atol=1e-5)
        # And anybody else can play the river like them.
        for name in ("solo paga", "alguien 3"):
            for street, same in ((2, name), (3, people.REAL)):
                inputs = {"street": street, "bet": 0.5, **fair}
                self.assertEqual(answers(name + people.UNTIL_THE_TURN, **inputs), answers(same, **inputs))
                self.assertNotEqual(answers(name, **inputs), answers(people.REAL, **inputs))
        # Or like somebody whose table comes in a file. That one is not in the bot.
        table = json.loads(people.people_tables())[people.REAL]
        table["to_a_bet"][1] = [[0, 1, 0]] * 8
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(people._BESIDES):
            file = Path(folder, "tablas.json")
            file.write_text(json.dumps({"todo lo paga": table}), "utf-8")
            self.assertEqual(people.more_tables(str(file)), file)
            middle, large = {"street": 3, "bet": 0.5, **fair}, {"street": 3, "bet": 1.0, **fair}
            for name in ("todo lo paga", "tramposo hasta el turn y todo lo paga"):
                self.assertEqual(answers(name, **middle), [0, 1, *(0,) * 8])
                self.assertEqual(answers(name, **large), answers(people.REAL, **large))
            before = {"street": 1, "bet": 0.5}
            self.assertEqual(answers(name, **before), answers("tramposo", **before))
            self.assertNotEqual(answers(people.REAL, **middle), [0, 1, *(0,) * 8])
        for name in ("todo lo paga", "tramposo hasta el turno", "tramposo hasta el turn y nadie"):
            self.assertRaises(ValueError, people.person, name)

    def test_a_size_that_is_not_legal_is_the_nearest_smaller_one(self) -> None:
        def size(legal: list[int], wanted: int) -> int:
            return int(people.Look(self.decision(legal=legal)).size(wanted))

        self.assertEqual(size([0, 1, 2, 3, 4, 9], 6), 4)
        self.assertEqual(size([0, 1, 2, 3, 4, 9], 9), 9)
        self.assertEqual(size([0, 1, 5, 9], 4), 5)
        self.assertEqual(size([0, 1], 9), 1)

    def test_nothing_does_not_pay_what_is_dear_and_anything_pays_what_is_cheap(self) -> None:
        def answers(name: str, bet: float, street: int, calls: bool = False, **inputs) -> float:
            """How often it does not fold, or how often it only calls."""
            legal = list(range(ACTION_COUNT))
            row = self.decision(**{
                "street": street, "raises_this_street": 1, "legal": legal, "stack": 8,
                "to_call_log": (0, 60), "pot_odds": (0, round(255 * bet / (1 + 2 * bet))),
            } | inputs)  # fmt: skip
            chances = people.person(name)(row).exp()[0]
            return float(chances[people.CALL] if calls else 1 - chances[0])

        wild = {"rival_read": (7, 200)}
        for street, small, big in ((1, 0.38, 0.20), (2, 0.22, 0.08), (3, 0.10, 0.02)):
            self.assertAlmostEqual(answers("normal", 0.5, street), small, places=5)
            self.assertAlmostEqual(answers("normal", 1.0, street), big, places=5)
            dear = {"call_share_of_stack": (0, 130)}
            self.assertAlmostEqual(answers("normal", 0.5, street, **dear), big, places=5)
            # The wild one folds half as often, but not to those.
            self.assertAlmostEqual(answers("cambia", 0.5, street, **wild), (1 + small) / 2, places=5)
            self.assertAlmostEqual(answers("cambia", 1.0, street, **wild), big, places=5)
        for name in people.crowd(20):
            self.assertLess(answers(name, 1.0, 3), 0.051)
        # The worst hand before the flop, to a price of 10 % of the pot and to one of 20 %.
        for name in ("normal", "solo paga", "tramposo", "cambia", "alguien 1"):
            for more in ({}, {"stack": 1}):
                self.assertEqual(answers(name, 0.125, 0, calls=True, **wild, **more), 1.0)
                self.assertEqual(answers(name, 1 / 3, 0, calls=True, **wild, **more), 0.0)
                raised = {"hero_raised": 0, **wild, **more}
                self.assertEqual(answers(name, 1 / 3, 0, calls=True, **raised), 1.0)
        # Later that one goes all in with few chips, and does not leave a third of them there.
        fair = wild | {"preflop_strength": ([0, 5, 8], 100)}
        self.assertAlmostEqual(answers("cambia", 1.0, 0, stack=3, **fair), 1.0)
        self.assertEqual(answers("cambia", 1.0, 0, stack=3, calls=True, **fair), 0.0)
        many = wild | {"raises_this_street": 2}
        for put, calls in ((20.0, 1.0), (10.0, 0.0)):
            put = (0, round(255 * np.log1p(put) / np.log(451.0)))
            self.assertEqual(answers("cambia", 1.0, 0, True, total_contribution_log=put, **many), calls)

    def test_everybody_plays_whole_tournaments(self) -> None:
        played = {}
        for name in (*people.PEOPLE, *EXAM, *people.crowd(4)):
            chances = []

            def watched(features: torch.Tensor, player=people.person(name)) -> torch.Tensor:
                logits = player(features)
                chances.append(logits.exp().sum(dim=-1))
                self.assertTrue(bool((logits[features[:, -ACTION_COUNT:] == 0] < -1e6).all()))
                return logits

            played[name] = evaluate.play(
                {0: watched}, {"alone": Lineup((0,) * 6)}, tournaments=48, tables=48, threads=2, odd_sizes=0.5
            )["alone"]
            np.testing.assert_allclose(torch.cat(chances), 1.0, atol=1e-5)
        with self.assertRaisesRegex(ValueError, "is nobody"):
            people.person("nadie")
        # Those drawn at random have little to do with each other.
        entered = [played[name]["entered"] for name in people.crowd(4)]
        self.assertGreater(max(entered) - min(entered), 0.2)
        # What each one is known for.
        normal = played["normal"]
        self.assertAlmostEqual(normal["entered"], 0.42, delta=0.05)
        self.assertAlmostEqual(normal["raised"], 0.20, delta=0.04)
        for name in ("normal", "normal 2"):
            self.assertAlmostEqual(played[name]["fold_to_bet"], 0.43, delta=0.05)
        self.assertGreater(played["se rinde"]["fold_to_bet"], normal["fold_to_bet"] + 0.03)
        self.assertLess(played["no suelta una pareja"]["fold_to_bet"], normal["fold_to_bet"] - 0.03)
        for name in ("solo paga", "tramposo"):
            self.assertLess(played[name]["raised"], 0.08)
        self.assertAlmostEqual(played["solo paga"]["entered"], normal["entered"], delta=0.06)
        self.assertGreater(played["cambia"]["raised"], normal["raised"] + 0.03)
        self.assertGreater(played["líder que aprieta"]["raised"], normal["raised"] + 0.02)

    def test_the_app_copies_the_same_people(self) -> None:
        library, answers = ctypes.CDLL(str(find_library())), {}

        def by_the_app(
            name: str, features: np.ndarray, numbers: tuple | None = None, roughly: bool = False
        ) -> np.ndarray:
            chances = np.zeros((len(features), ACTION_COUNT), dtype=np.float32)
            inputs, outputs = (each.ctypes.data_as(ctypes.c_void_p) for each in (features, chances))
            drawn = numbers and (ctypes.c_double * len(numbers))(*numbers)
            rows = ctypes.c_uint64(len(features))
            answers[name] = library.person_answers(
                name.encode(), drawn, ctypes.c_uint8(roughly), inputs, rows, outputs
            )
            return chances

        seen = []

        def watched(features: torch.Tensor, player=people.person("farolero")) -> torch.Tensor:
            seen.append(features.numpy().copy())
            return player(features)

        players = {0: watched, 1: people.person("tramposo"), 2: people.person("alguien 3")}
        evaluate.play(
            players, {"mixed": Lineup((0, 1, 0, 2, 0, 0))}, tournaments=32, tables=32, threads=2, odd_sizes=0.5
        )
        features = np.concatenate(seen)
        self.assertGreater(len(features), 3_000)
        known = ("normal", "se rinde", "solo paga", "farolero", "cambia")
        known += (*people.TO_COPY, "tramposo")
        crowd = {f"alguien {seed}": people.drawn(seed) for seed in range(1, 25)}
        for name in (*known, *crowd):
            for roughly in (False, True)[: 1 + (name in known)]:
                who = people.roughly(people.person(name)) if roughly else people.person(name)
                by_python = who(torch.from_numpy(features)).softmax(dim=-1).numpy()
                by_app = by_the_app(name, features, crowd.get(name), roughly)
                np.testing.assert_allclose(by_app, by_python, atol=1e-5, err_msg=name)
        self.assertEqual(set(answers.values()), {0})
        # Those that no plan may ask the app for.
        by_the_app("no suelta una pareja", features)
        by_the_app("imposible", features, crowd["alguien 1"]._replace(size=1))
        self.assertEqual([answers["no suelta una pareja"], answers["imposible"]], [-1, -1])
        # And it reads each opponent in the same way, and makes the small bet in the same places.
        strong = np.zeros((len(features), people.OPPONENTS))
        small = np.zeros(len(features), dtype=np.uint8)
        inputs, *outputs = (each.ctypes.data_as(ctypes.c_void_p) for each in (features, strong, small))
        look, said = people.Look(torch.from_numpy(features)), []
        for number, with_whom in enumerate(reads.LISTS):
            library.sim_reads(inputs, ctypes.c_uint64(len(features)), ctypes.c_uint8(number), *outputs)
            by_python = reads.strong(reads.seen_of_each(look), people=with_whom).numpy()
            np.testing.assert_allclose(strong, by_python, atol=1e-9, err_msg=with_whom)
            said.append(strong.copy())
        self.assertGreater(np.abs(said[0] - said[1]).max(), 0.1)
        worth = reads.worth_a_small_bet(look).numpy()
        self.assertGreater(worth.sum(), 20)
        np.testing.assert_array_equal(small > 0, worth)

    def test_who_forgets_plays_as_in_the_first_hand(self) -> None:
        seen, names = {}, list(feature_names())
        memory = [index for index, name in enumerate(names) if name.startswith("rival_read[")]

        def remembers(features: torch.Tensor) -> torch.Tensor:
            seen["inputs"] = features
            return evaluate.never_bets(features)

        forgets = people.forgetful(remembers)
        with Simulator([Lineup((0,) * 6)], tables=8, threads=1, seed=3, collect=False) as simulator:
            features = torch.from_numpy(simulator.features).clone()
            forgets(features)
            torch.testing.assert_close(seen["inputs"], features)
        # Later there is something to forget, but not about those who are out.
        features[:, memory] = 200
        gone = [index for index, name in enumerate(names) if name == "rival_dealt[0]"][2]
        features[:, gone] = 0
        forgets(features)
        self.assertEqual(seen["inputs"][0, memory[:8]].tolist(), list(people.UNKNOWN))
        self.assertEqual(seen["inputs"][0, memory[16:24]].tolist(), [0] * 8)
        self.assertEqual(int(features[0, memory[0]]), 200)
        # Nor before the street from which it forgets.
        people.forgetful(remembers, people.RIVER)(features)
        torch.testing.assert_close(seen["inputs"], features)
        features[:4, [names.index("street[0]"), names.index("street[3]")]] = torch.tensor([0, 255]).byte()
        people.forgetful(remembers, people.RIVER)(features)
        self.assertEqual(seen["inputs"][3, memory[:8]].tolist(), list(people.UNKNOWN))
        torch.testing.assert_close(seen["inputs"][4:], features[4:])
        # It may also remember something else of everybody.
        kept = people.remembering(range(8))(features)
        self.assertEqual(kept[0, memory[:8]].tolist(), list(range(8)))
        self.assertEqual(kept[0, memory[16:24]].tolist(), [0] * 8)
        others = [index for index in range(len(names)) if index not in memory]
        torch.testing.assert_close(kept[:, others], features[:, others])


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class ReadsTests(unittest.TestCase):
    """Who seems to be a strong player, and the small bet to those who do not."""

    UNKNOWN = (77, 51, 38, 153, 89, 115, 20, 0)
    FOLDS = (126, 61, 16, 138, 82, 100, 5, 146)
    STRONG = (110, 45, 34, 146, 91, 79, 30, 185)
    KNOWN = (
        (UNKNOWN, 0.300, True),
        (FOLDS, 0.026, True),
        ((126, 61, 16, 138, 82, 53, 5, 146), 0.095, False),
        ((88, 51, 23, 165, 79, 123, 8, 185), 0.502, False),
        ((76, 51, 35, 175, 76, 120, 15, 146), 0.852, False),
        (STRONG, 0.983, False),
    )

    @staticmethod
    def decision(*opponents: tuple[int, ...], **inputs) -> torch.Tensor:
        """The flop with nothing special, where nobody has bet yet, against some opponents with
        what is remembered of each one."""
        row = PeopleTests.decision(**{
            "street": 1, "live_opponents": len(opponents) - 1, "strength": (0, 127),
            "legal": list(range(ACTION_COUNT)), "pot_log": (0, 100),
        } | inputs)  # fmt: skip
        for slot, read in enumerate(opponents):
            about = {"rival_live": [255], "rival_dealt": [255], "rival_read": read}
            for name, values in about.items():
                for index, value in enumerate(values):
                    row[0, people._places()[f"{name}[{index}]"][slot]] = value
        return row

    def bets(self, *opponents: tuple[int, ...], **inputs) -> bool:
        look = people.Look(self.decision(*opponents, **inputs))
        return bool(reads.worth_a_small_bet(look))

    def test_what_is_remembered_says_how_strong_somebody_seems(self) -> None:
        for read, expected, worth_it in self.KNOWN:
            with self.subTest(read):
                self.assertAlmostEqual(float(reads.strong(torch.tensor(read))), expected, places=3)
                self.assertEqual(self.bets(read), worth_it)
        # Nobody has been seen for so long that it cannot be counted.
        many = torch.tensor([(*read[:7], 255) for read, *_ in self.KNOWN])
        self.assertTrue(((reads.strong(many) >= 0) & (reads.strong(many) <= 1)).all())

    def test_real_people_do_not_seem_strong_if_somebody_is_compared_with_them(self) -> None:
        """The table of ``docs/encargo-lectura-con-gente-real.md``, and the same of ``reads.rs``."""
        for read, *expected in (
            (self.UNKNOWN, 0.3000, 0.3000),
            ((61, 35, 23, 168, 87, 118, 8, 102), 0.4151, 0.2589),
            ((53, 20, 8, 199, 59, 159, 2, 204), 0.7628, 0.0101),
            ((45, 35, 29, 179, 45, 120, 8, 102), 0.7249, 0.1800),
            ((46, 32, 14, 187, 71, 174, 2, 204), 0.9971, 0.0422),
            ((124, 19, 19, 119, 100, 150, 8, 102), 0.0137, 0.0097),
            ((84, 20, 17, 164, 53, 152, 6, 204), 0.0550, 0.0414),
            ((61, 35, 19, 98, 129, 132, 8, 102), 0.1522, 0.1465),
            ((65, 43, 48, 143, 51, 146, 10, 204), 0.9952, 0.7291),
            ((81, 59, 49, 163, 67, 133, 37, 159), 0.9816, 0.8336),
            ((104, 36, 43, 128, 61, 63, 33, 204), 0.9998, 0.9646),
            ((94, 59, 37, 179, 97, 69, 2, 232), 1.0000, 0.9207),
            ((137, 129, 46, 169, 151, 148, 8, 185), 0.0000, 0.0738),
            ((93, 7, 10, 176, 83, 139, 14, 185), 0.0000, 0.0043),
        ):
            for people_too, seems in zip(reads.LISTS, expected):
                with self.subTest(read, people=people_too):
                    found = float(reads.strong(torch.tensor(read), people=people_too))
                    self.assertAlmostEqual(found, seems, delta=6e-5)
        many = torch.tensor([(*read[:7], 255) for read, *_ in self.KNOWN])
        always = reads.strong(many, people=reads.WITH_REAL)
        self.assertTrue(((always >= 0) & (always <= 1)).all())
        self.assertAlmostEqual(sum(reads.KINDS_OF_REAL.values()) + 5 * reads.EACH_INVENTED, 1.0)
        with self.assertRaisesRegex(ValueError, "there is no list 'real.v2'"):
            reads.strong(many, people="real.v2")

    def test_a_rival_may_be_read_as_somebody_who_was_really_seen(self) -> None:
        moments = [
            {"hands": hands, "players": [[hands, number, 0, 0, 0, 0, 0, 200] for number in range(40)]}
            for hands in (10, 75)
        ]
        with tempfile.TemporaryDirectory() as name:
            file = Path(name, "lecturas.json")
            file.write_text(json.dumps({"moments": moments}), "utf-8")
            taken_for, others = reads.SeenPlayers(file, seed=3), reads.SeenPlayers(file, seed=4)
            for wrong in ([], [{"hands": 10, "players": []}], [{"hands": 10, "players": [[1, 2]]}]):
                file.write_text(json.dumps({"moments": wrong}), "utf-8")
                with self.assertRaisesRegex(ValueError, "does not have eight bytes"):
                    reads.SeenPlayers(file)
        # Whoever is there has been seen for 0, 10, 40, 60 hands and for ever.
        seen = torch.tensor([(*self.UNKNOWN[:7], known) for known in (0, 102, 185, 204, 255)])
        there = [taken_for.of(river)(seen) for river in range(60)]
        self.assertTrue(all(who[:, 0].tolist() == [10, 10, 10, 75, 75] for who in there))
        self.assertTrue(all(len(who[:, 1].unique()) == 1 for who in there))
        who = [int(who[0, 1]) for who in there]
        self.assertGreater(len({*who}), 20)
        self.assertEqual(who, [int(taken_for.of(river)(seen)[0, 1]) for river in range(60)])
        self.assertNotEqual(who, [int(others.of(river)(seen)[0, 1]) for river in range(60)])

    def test_it_can_be_compared_with_fewer(self) -> None:
        for with_whom, limit in zip(reads.LISTS, (0.95, 0.80)):
            seems = reads.strong(torch.tensor(self.STRONG), people=with_whom)
            self.assertGreater(seems, limit)
            alone = reads.strong(
                torch.tensor(self.STRONG), without=("rival-autojuego-largo",), people=with_whom
            )
            self.assertLess(alone, limit)
            with self.assertRaisesRegex(ValueError, "nobody is compared with alguien"):
                reads.strong(torch.tensor(self.STRONG), without=("alguien",), people=with_whom)

    def test_only_whoever_is_surely_like_people_is_forgotten(self) -> None:
        seen = []

        def remembers(features: torch.Tensor) -> torch.Tensor:
            seen.append(people.Look(features))
            return evaluate.never_bets(features)

        rows = torch.cat([self.decision(self.FOLDS, self.STRONG), self.decision(self.UNKNOWN, self.FOLDS)])
        surely = reads.surely_people(people.Look(rows))
        self.assertEqual(surely[:, :2].tolist(), [[True, False], [False, True]])
        reads.forgetting_people(remembers)(rows)
        (look,) = seen
        found = reads.seen_of_each(look)[:, :2].tolist()
        self.assertEqual(found, [[list(self.UNKNOWN), list(self.STRONG)], [list(self.UNKNOWN)] * 2])
        # The rest of what it sees is the same, and so is what the others see.
        apart = (look.features != rows).any(dim=0).nonzero()[:, 0].tolist()
        names = feature_names()
        self.assertTrue(apart and all(names[place].startswith("rival_read[") for place in apart))
        # Somebody may be there only because of one of those that it is compared with.
        with self.assertRaisesRegex(ValueError, "nobody is compared with alguien"):
            reads.forgetting_people(remembers, without=("alguien",))(rows)

    def test_another_network_plays_while_only_people_are_left(self) -> None:
        rows = torch.cat([
            self.decision(self.FOLDS, self.FOLDS), self.decision(self.FOLDS, self.STRONG),
            self.decision(self.UNKNOWN, self.FOLDS), self.decision(self.STRONG, self.FOLDS),
        ])  # fmt: skip
        # In the last one the strong player has folded.
        rows[3, people._places()["rival_live[0]"][0]] = 0
        expected = [True, False, False, True]
        self.assertEqual(reads.only_people_left(people.Look(rows)).tolist(), expected)
        self.assertEqual(cross_table.place("people", feature_names())(rows).tolist(), expected)

        def always(number: float) -> Player:
            return lambda features: torch.full((len(features), ACTION_COUNT), number)

        player = reads.against_people(always(0.0), always(1.0))
        self.assertEqual(player(rows)[:, 0].tolist(), [1.0, 0.0, 0.0, 1.0])
        # Somebody may be there only because of one of those that it is compared with.
        for look_at in (
            lambda without: reads.against_people(always(0.0), always(1.0), without)(rows),
            lambda without: cross_table.place("people", feature_names(), without)(rows),
        ):
            look_at(("rival-autojuego-largo",))
            with self.assertRaisesRegex(ValueError, "nobody is compared with alguien"):
                look_at(("alguien",))

    def test_who_is_in_front_in_the_river_is_never_surely_anything(self) -> None:
        for read, expected in ((self.FOLDS, 0.15), (self.UNKNOWN, 0.30), (self.STRONG, 0.95)):
            look = people.Look(self.decision(read, street=3))
            self.assertAlmostEqual(float(reads.strong_in_front(look)), expected, places=3)
        # Those who are not in the hand any more do not count.
        row = self.decision(self.FOLDS, self.STRONG, street=3, live_opponents=0)
        row[0, people._places()["rival_live[0]"][0]] = 0
        self.assertAlmostEqual(float(reads.strong_in_front(people.Look(row))), 0.95, places=3)
        with self.assertRaisesRegex(ValueError, "more than one opponent"):
            reads.strong_in_front(people.Look(self.decision(self.FOLDS, self.STRONG)))

    def test_the_small_bet_is_for_bad_hands_and_people_who_fold(self) -> None:
        self.assertTrue(self.bets(self.FOLDS))
        self.assertTrue(self.bets(self.FOLDS, street=2))
        for no in (
            {"street": 0}, {"street": 3}, {"strength": (0, 166)}, {"legal": [1, 3, 4, 9]},
            {"raises_this_street": 1, "to_call_log": (0, 60)},
        ):  # fmt: skip
            with self.subTest(no):
                self.assertFalse(self.bets(self.FOLDS, **no))
        # With two opponents both have to be like that, and the pot cannot be small.
        self.assertTrue(self.bets(self.FOLDS, self.UNKNOWN))
        self.assertFalse(self.bets(self.FOLDS, self.UNKNOWN, pot_log=(0, 99)))
        self.assertTrue(self.bets(self.FOLDS, pot_log=(0, 20)))
        self.assertFalse(self.bets(self.FOLDS, self.STRONG))
        self.assertFalse(self.bets(self.FOLDS, self.FOLDS, self.UNKNOWN))
        # Somebody who is not in the hand any more does not matter.
        gone = self.decision(self.FOLDS, self.STRONG, live_opponents=0)
        gone[0, people._places()["rival_live[0]"][1]] = 0
        self.assertTrue(reads.worth_a_small_bet(people.Look(gone)))

    def test_the_player_with_the_small_bet_makes_it_instead_of_checking(self) -> None:
        random = np.random.default_rng(4)
        logits = torch.from_numpy(random.normal(size=(200, ACTION_COUNT))).float()
        rows = self.decision(self.FOLDS).repeat(200, 1)
        legal = torch.from_numpy(random.integers(0, 2, (200, ACTION_COUNT)))
        legal[:, people.CALL] = 1
        rows[:, -ACTION_COUNT:] = legal.to(torch.uint8)
        rows[:50, people._places()["strength[0]"][0]] = 200
        logits[legal == 0] = ILLEGAL_LOGIT
        before = logits.softmax(dim=-1)
        after = reads.small_bet(lambda features: logits)(rows).softmax(dim=-1)
        changed = (rows[:, -ACTION_COUNT + people.SMALLEST] > 0) & (torch.arange(200) >= 50)
        self.assertGreater(int(changed.sum()), 50)
        torch.testing.assert_close(after[~changed], before[~changed])
        moved = before[changed].clone()
        moved[:, people.SMALLEST] += moved[:, people.CALL]
        moved[:, people.CALL] = 0
        torch.testing.assert_close(after[changed], moved)
        self.assertEqual(float(after[legal == 0].sum()), 0.0)

    def test_somebody_may_make_the_small_bet_in_a_match(self) -> None:
        def nobody_likes_bets(features: torch.Tensor) -> torch.Tensor:
            """After the flop, it checks, or it answers to a bet with a raise or not at all."""
            look, rows = people.Look(features), torch.arange(len(features))
            logits = torch.full((len(rows), ACTION_COUNT), ILLEGAL_LOGIT)
            logits[:, people.CALL] = 0.0
            bet = (look.street >= people.FLOP) & ~look.free & look.legal[:, FOLD]
            logits[bet, people.CALL] = ILLEGAL_LOGIT
            logits[rows[bet], look.size(people.HALF)[bet]] = 0.0
            logits[bet, FOLD] = 0.0
            return logits

        checks = []

        def seen(simulator: Simulator, actions: np.ndarray) -> None:
            features = torch.from_numpy(simulator.features)
            where = reads.worth_a_small_bet(people.Look(features)).numpy()
            stopped = simulator.punished >= reads.RAISES_TO_STOP
            for row in np.flatnonzero(where & (simulator.policy != IDLE)):
                who = (int(simulator.policy[row]), bool(stopped[row]))
                checks.append((*who, bool(actions[row] == people.CALL)))

        evaluate.play(
            {0: nobody_likes_bets, 1: nobody_likes_bets}, {"": Lineup((0, 0, 1, 1, EMPTY, EMPTY))},
            tournaments=64, threads=2, change=seen, small_bets=(1,),
        )  # fmt: skip
        for makes_it, stopped in itertools.product((False, True), repeat=2):
            there = [check for *who, check in checks if who == [int(makes_it), stopped]]
            if makes_it or not stopped:
                self.assertGreater(len(there), 20)
            self.assertEqual(all(there), stopped or not makes_it)
            self.assertEqual(any(there), bool(there) and (stopped or not makes_it))


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class StrangersTests(unittest.TestCase):
    """People that nobody has used to decide anything."""

    @staticmethod
    def turn(**known) -> strangers.Turn:
        """One decision before the flop with 40 blinds, but for what is ``known``."""
        usual = {
            "street": 0, "raises": 0, "free": False, "stack": 40.0, "dear": False, "worse": 0.6,
            "beats": 0.0, "several": False, "leads": False, "draw": False, "own": False,
            "bet": 0.0, "raised": False, "his_bets": 0.0, "his_raises": 0.0,
        } | known  # fmt: skip
        return strangers.Turn(**{name: torch.tensor([value]) for name, value in usual.items()})

    def assert_does(self, chances: torch.Tensor, *expected: float) -> None:
        np.testing.assert_allclose(chances[0].numpy(), expected, atol=0.0006)

    def test_the_average_one_does_what_it_should(self) -> None:
        dials = torch.zeros(1, strangers.DIALS, dtype=torch.float64)
        folds_more = dials.clone()
        # It gives up, what it has matters less to it and the price matters more.
        folds_more[0, [2, 7, 8]] = torch.tensor([1.0, -1.0, 1.0], dtype=torch.float64)
        pair = {"street": 1, "raises": 1, "own": True, "beats": 0.55, "bet": 0.25}
        for known, who, expected in (
            ({}, dials, (0.056, 0.892, 0.049, 0, 0.002)),
            ({"raises": 1, "bet": 1.5}, dials, (0.314, 0.684, 0, 0, 0.002)),
            (
                {"street": 1, "free": True, "leads": True, "beats": 0.5},
                dials,
                (0, 0.656, 0.256, 0.088, 0),
            ),
            (pair, dials, (0.071, 0.925, 0, 0.004, 0)),
            (
                {"street": 3, "raises": 1, "beats": 0.3, "bet": 1.0},
                folds_more,
                (0.935, 0.031, 0, 0.033, 0),
            ),
        ):
            with self.subTest(known):
                self.assert_does(strangers.flexible(self.turn(**known), who), *expected)
        # Whoever does not like small bets gives up half as often to one, and raises twice.
        does = strangers.does_not_like_small_bets
        self.assert_does(does(self.turn(**pair), dials), 0.0355, 0.9565, 0, 0.008, 0)
        for other in ({"street": 3}, {"raises": 2}, {"bet": 0.4}):
            turn = self.turn(**pair | other)
            torch.testing.assert_close(does(turn, dials), strangers.flexible(turn, dials))

    def test_a_typical_one_plays_by_the_book(self) -> None:
        dials = torch.zeros(1, len(strangers.SPREADS), dtype=torch.float64)
        folds_more = dials.clone()
        # It gives up, and the price matters to it half as much again.
        folds_more[0, [2, 5]] = torch.tensor([1.0, 2 * math.log(1.5)], dtype=torch.float64)
        flop, river = {"street": 1, "raises": 1, "bet": 0.25}, {"street": 3, "raises": 1, "bet": 1.0}
        for known, who, expected in (
            ({}, dials, (0, 1, 0, 0, 0)),
            ({"raises": 1, "bet": 1.5}, dials, (0, 1, 0, 0, 0)),
            ({"worse": 0.7}, dials, (0, 0, 1, 0, 0)),
            ({"raises": 1, "bet": 1.5, "worse": 0.95}, dials, (0, 0, 0, 1, 0)),
            ({"raises": 2, "bet": 1.5, "worse": 0.95}, dials, (0, 1, 0, 0, 0)),
            ({"stack": 8.0, "worse": 0.7}, dials, (1, 0, 0, 0, 0)),
            ({"stack": 8.0, "worse": 0.8}, dials, (0, 0, 0, 0, 1)),
            (
                {"street": 1, "free": True, "leads": True, "beats": 0.5},
                dials,
                (0, 0.65, 0.35, 0, 0),
            ),
            (flop | {"own": True, "beats": 0.55}, dials, (0.053, 0.947, 0, 0, 0)),
            (flop | {"beats": 0.9}, dials, (0, 0.5, 0, 0.5, 0)),
            (flop | {"beats": 0.9, "raised": True}, dials, (0, 1, 0, 0, 0)),
            (river | {"beats": 0.3}, folds_more, (0.969, 0.031, 0, 0, 0)),
        ):
            with self.subTest(known):
                self.assert_does(strangers.typical(self.turn(**known), who), *expected)

    def test_an_alert_one_believes_less_who_bets_all_the_time(self) -> None:
        dials = torch.zeros(1, strangers.DIALS + 1, dtype=torch.float64)
        blind, sharp = dials.clone(), dials.clone()
        blind[0, -1], sharp[0, -1] = -40.0, 40.0
        flop = {"street": 1, "raises": 1, "bet": 0.5, "beats": 0.3}
        start = {"raises": 1, "bet": 1.0, "worse": 0.6}
        for known, much in ((flop, "his_bets"), (start, "his_raises")):
            usual = strangers.flexible(self.turn(**known), dials[:, :-1])
            for his in (-1.0, 0.0, 1.0):
                turn = self.turn(**known, **{much: his})
                torch.testing.assert_close(strangers.alert(turn, blind), usual)
                some, more = strangers.alert(turn, dials), strangers.alert(turn, sharp)
                if his == 0:
                    torch.testing.assert_close(more, usual)
                    continue
                # It folds less to who bets a lot and raises him more; to who does not, the other way.
                for less, much_less in ((usual, some), (some, more)):
                    self.assertGreater(his * float(less[0, 0] - much_less[0, 0]), 0.0)
                    raises = (much_less - less)[0, 2:].sum()
                    self.assertGreater(his * float(raises), 0.0)
            # When nobody has bet, it is one of the others.
            free = self.turn(**known | {"raises": 0, "free": True}, **{much: 1.0})
            torch.testing.assert_close(strangers.alert(free, sharp), strangers.flexible(free, dials[:, :-1]))
        # One unit is that much in logarithms of odds, but for those of good hands that it raises.
        turns = [self.turn(**flop, his_bets=his) for his in (0.0, 1.0)]
        folds = [strangers.alert(turn, sharp)[0] for turn in turns]
        before, after = (torch.logit((one[0] - 0.008) / (0.98 * (1 - one[3]))) for one in folds)
        self.assertAlmostEqual(float(before - after), 1.0, delta=0.05)

    def test_who_has_bet_is_remembered(self) -> None:
        def asked(**inputs) -> strangers.Turn:
            return strangers.Turn.of(people.Look(ReadsTests.decision(ReadsTests.FOLDS, **inputs)))

        turn = asked()
        self.assertEqual((float(turn.his_bets[0]), float(turn.his_raises[0])), (0.0, 0.0))
        names = [name.split("[")[0] for name in feature_names()]
        place = names.index("rival_last_aggressor")
        # The inputs of each opponent go together, one opponent after another.
        apart = names.index("rival_last_aggressor", place + 1) - place
        features = ReadsTests.decision(ReadsTests.FOLDS, raises_this_street=1)
        read = list(feature_names()).index("rival_read[0]")
        features[0, place + 2 * apart] = 255
        features[0, read + 2 * apart + 4], features[0, read + 2 * apart + 1] = 191, 26
        features[0, read + 4], features[0, read + 1] = 3, 250
        turn = strangers.Turn.of(people.Look(features))
        odds = [math.log(byte / (255 - byte)) for byte in (191, 89, 26, 51)]
        self.assertAlmostEqual(float(turn.his_bets[0]), odds[0] - odds[1])
        self.assertAlmostEqual(float(turn.his_raises[0]), odds[2] - odds[3])

    def test_a_number_is_always_the_same_one_and_plays_what_is_legal(self) -> None:
        for kind in ("flexible", "tipico", "atento"):
            with self.subTest(kind):
                self.assert_numbers(kind)

    def assert_numbers(self, kind: str) -> None:
        few, many = (strangers.Strangers(kind, count, seed=5) for count in (4, 50))
        features = torch.cat([
            ReadsTests.decision(ReadsTests.FOLDS, street=street, legal=legal)
            for street in range(4) for legal in ([1, 2, 5, 9], [0, 1, 2, 4, 6, 9], [0, 1])
        ])  # fmt: skip
        who = torch.arange(len(features)) % 4
        answers = few.answer(features, who)
        torch.testing.assert_close(answers, many.answer(features, who))
        torch.testing.assert_close(answers[who == 3], few.one(3)(features)[who == 3])
        self.assertFalse(torch.equal(few.one(1)(features), few.one(2)(features)))
        chances = answers.exp()
        torch.testing.assert_close(chances.sum(dim=-1), torch.ones(len(features)))
        self.assertTrue((chances[features[:, -ACTION_COUNT:] == 0] == 0).all())

    def test_whoever_punishes_raises_the_smallest_bet_of_the_one_that_is_measured(self) -> None:
        small = {"to_call_log": (0, 40), "pot_odds": (0, round(255 * 0.2 / 1.4))}
        bet = ReadsTests.decision(ReadsTests.FOLDS, raises_this_street=1, **small)
        first = ReadsTests.decision(ReadsTests.FOLDS, street=0, raises_this_street=1, **small)
        features, theirs = torch.cat((bet, bet, first)), torch.tensor([True, False, True])
        who = torch.zeros(3, dtype=torch.long)
        chances = strangers.Strangers("castigador", 1, 1).answer(features, who, theirs).exp()
        self.assertEqual(float(chances[0, people.POT]), 1.0)
        usual = strangers.Strangers("flexible", 1, 1).answer(features, who, theirs).exp()
        torch.testing.assert_close(chances[1:], usual[1:])
        # A network that does it to everybody, and only then.
        logits = torch.zeros(1, ACTION_COUNT)
        raises = strangers.raises_small_bets(lambda features: logits.expand(len(features), -1))
        self.assertEqual(float(raises(bet).softmax(dim=-1)[0, people.POT]), 1.0)
        large = ReadsTests.decision(
            ReadsTests.FOLDS, raises_this_street=1, to_call_log=(0, 90), pot_odds=(0, 64)
        )
        for other in (first, large, ReadsTests.decision(ReadsTests.FOLDS)):
            torch.testing.assert_close(raises(other), logits)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class AgainstPeopleTests(unittest.TestCase):
    """The bot alone with people that are made up."""

    @classmethod
    def setUpClass(cls) -> None:
        torch.manual_seed(7)
        cls.network, cls.spec = RiverTests.network()
        cls.match, cls.hands, cls.found = against_people.play_people(
            cls.network, ("cambia",), tournaments=64, count=6, threads=1, seed=2
        )

    def test_the_hands_say_where_they_come_from(self) -> None:
        hands = self.hands
        self.assertEqual(self.match["tournaments"], 64)
        first = hands.seen == 0
        self.assertEqual(set(hands.dealt[first]), {6})
        # 1,500 chips are one entry, and 75 big blinds of the first level.
        np.testing.assert_allclose(hands.blind[first], 1 / 75, rtol=0.03)
        # From the second level on it is worth more.
        self.assertGreater(hands.blind[hands.seen >= 12].mean(), 1.3 / 75)
        self.assertTrue(np.all(hands.blind >= 0))
        self.assertTrue(np.all((hands.opponents < hands.dealt) & (hands.pot >= 0)))
        self.assertTrue(np.all((hands.opponents > 0) == (hands.pot > 0)))
        self.assertGreater((hands.seen >= 25).sum(), 5)
        # All the money comes from some hand; what is left are those that nobody disputed.
        won = float((hands.gain * hands.blind).sum()) / 64
        self.assertAlmostEqual(won, self.match["roi"], delta=0.35)
        # It begins with 75 big blinds, and the table has 450 of them.
        np.testing.assert_allclose(hands.stack[first], 75, rtol=0.03)
        self.assertLess(hands.stack.max(), 460)
        # The inputs with the most detail end at 200.
        log = lambda chips: (0, round(255 * np.log1p(chips) / np.log(451.0)))  # noqa: E731
        big = PeopleTests.decision(stack=11, stack_log=log(320), total_contribution_log=log(20))
        self.assertAlmostEqual(began_with(people.Look(big))[0], 340, delta=5)

    def test_every_river_can_be_drawn_and_memory_does_not_change_the_hands(self) -> None:
        """There are many more tournaments than rivers to work out."""
        players = {0: self.network, 1: people.person("cambia")}
        with Simulator(
            [Lineup((0, 1, 1, 1, 1, 1))], tables=64, threads=1, seed=2, odd_sizes=people.ODD_SIZES, quota=1
        ) as simulator:
            simulator.watch_rivers(1.0, seed=5)
            evaluate.play_out(simulator, players, seed=2)
            weights = river_module.weigh(simulator.rivers())
        self.assertGreater(len(weights), 60)
        self.assertAlmostEqual(self.found.weights.sum() / weights.sum(), 1.0)
        at = self.found.fields.index("share")
        with_it, without = (values[:, at] for values in self.found.values.values())
        np.testing.assert_allclose(with_it, without, atol=1e-6)

    def test_the_parts_add_up(self) -> None:
        text, output = against_people.report("cambia", self.match, self.hands, self.found)
        self.assertIn("cambia: gana", text)
        self.assertIn("sin memoria, deja sin ganar", text)
        whole = 100 * float((self.hands.gain * self.hands.blind).sum()) / 64
        for parts in (output["by_players"], output["by_hand"], by_stack(self.hands, 64)):
            self.assertAlmostEqual(sum(part["percent_of_entry"] for part in parts.values()), whole)
            self.assertEqual(sum(part["hands"] for part in parts.values()), len(self.hands.gain))
        # What is left are the hands without decisions, and they only bring luck.
        self.assertAlmostEqual(whole, 100 * self.match["roi"], delta=1.5 * output["without_deciding_ci95"])
        self.assertTrue(0 < output["rivers"]["with_three_or_more"] < 1)
        self.assertEqual(set(output["river"]), {"con su memoria", "sin memoria"})

    def test_the_command_seats_one_of_each_and_whoever_never_bets(self) -> None:
        about = {"spec": self.spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "people.json")
            torch.save({**about, "average": self.network.state_dict()}, checkpoint)
            printed = call(
                against_people, checkpoint, "--floor", "--person", against_people.MIXED_TABLE,
                "--tournaments", 32, "--threads", 1, "--json", output,
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))["against"][against_people.MIXED_TABLE]
        self.assertIn("mesa mezclada: gana", printed)
        self.assertEqual(results["match"]["tournaments"], 32)
        self.assertEqual(results["match"]["raised"], 0.0)
        self.assertNotIn("river", results)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class AbsentPlayersTests(unittest.TestCase):
    @staticmethod
    def raises(features: torch.Tensor) -> torch.Tensor:
        """Whatever it has, as little as it can, but only one time out of two."""
        legal = features[:, -ACTION_COUNT:] != 0
        logits = torch.full(legal.shape, ILLEGAL_LOGIT)
        logits[torch.arange(len(legal)), people.Look(features).size(2)] = 0.0
        logits[legal[:, FOLD], FOLD] = 0.0
        return logits

    def test_whoever_leaves_is_absent_a_dozen_hands_later(self) -> None:
        options = {"tournaments": 96, "threads": 2, "seed": 1, "absent": (5, 1)}
        found = absent_players.count(self.raises, self.raises, after=25, **options)
        alone, mixed = (rows for rows, _ in found.values())
        self.assertGreater(len(alone), 300)
        self.assertAlmostEqual((alone[:, 0] > 1).mean(), 0.5, delta=0.1)
        self.assertGreater(len(np.unique(alone[:, 1])), 3)
        # The copies enter half of their hands, so the only one that is left is who has gone.
        self.assertGreater(len(mixed), 5)
        self.assertEqual(set(mixed[:, 1]), {1.0})
        text = absent_players.report(found)
        self.assertIn("en total: sube el", text)
        self.assertIn("se van 1: gana", text)
        # Whoever was never there is absent for more hands, and copies never are.
        options["absent"] = (5, 0)
        never, nobody = absent_players.count(self.raises, self.raises, after=0, **options).values()
        self.assertGreater(len(never[0]), len(alone))
        self.assertEqual(len(nobody[0]), 0)

    def test_whoever_leaves_may_sit_anywhere(self) -> None:
        for absent, ways in enumerate((1, 5, 10, 10, 5, 1)):
            tables = {lineup.codes for lineup in absent_players.seatings(absent)}
            self.assertEqual(len(tables), ways)
            for first, *others in tables:
                self.assertEqual((first, len(others)), (LEARNER, 5))
                self.assertEqual(others.count(absent_players.LEAVES), absent)
                self.assertEqual(others.count(absent_players.STAYS), 5 - absent)

    def test_what_the_rule_wins_is_measured_with_the_same_luck(self) -> None:
        options = {"tournaments": 512, "threads": 2, "seed": 1, "after": 0, "absent": (4,)}

        def count(*rule: int) -> dict[int, absent_players.Found]:
            return absent_players.count(self.raises, self.raises, rule=rule, **options)

        alone, again, one = count(), count(), count(LEARNER)
        every = count(LEARNER, absent_players.STAYS)
        np.testing.assert_array_equal(alone[4][1], again[4][1])
        self.assertEqual(absent_players.more(again[4][1], alone[4][1]), (0.0, 0.0))
        played = alone[4][1][:, 0]
        self.assertEqual(played.sum(), 512)
        for other in (one, every):
            np.testing.assert_array_equal(other[4][1][:, 0], played)
        self.assertFalse(np.array_equal(one[4][1], every[4][1]))
        mean, margin = absent_players.more(one[4][1], alone[4][1])
        self.assertGreater(mean, margin)
        self.assertIn(" puntos (±", absent_players.report(one, alone))

    def test_the_luck_of_a_hand_does_not_depend_on_the_ones_before(self) -> None:
        lineup, tables = Lineup((LEARNER,) * 6), np.arange(64)
        draws: list[dict[tuple[int, int], np.ndarray]] = []
        for action in (FOLD, 1):
            found, asked = {}, np.zeros(64, dtype=int)
            with Simulator([lineup], tables=64, threads=1, seed=5, quota=1) as simulator:
                luck, dealt = absent_players.Luck(64), simulator.hands()
                for _ in range(60):
                    if np.any(simulator.policy == IDLE):
                        break
                    hands = simulator.hands()
                    asked, dealt = np.where(hands == dealt, asked + 1, 0), hands
                    for table, draw in enumerate(luck(simulator, tables).numpy()):
                        found[table, hands[table], asked[table]] = draw
                    legal = simulator.features[:, -ACTION_COUNT:] != 0
                    plays = np.where(legal[:, action], action, 1)
                    simulator.step(plays.astype(np.uint8), np.zeros(64, dtype=np.float32))
            draws.append(found)
        both = sorted(set(draws[0]) & set(draws[1]))
        self.assertGreater(len(both), 64)
        for place in both:
            np.testing.assert_array_equal(draws[0][place], draws[1][place])
        everything = np.concatenate(list(draws[0].values()))
        self.assertEqual(len(np.unique(everything)), len(everything))
        # The mean and the spread of the noise that chooses with the chances of a network.
        self.assertAlmostEqual(everything.mean(), 0.577, delta=0.05)
        self.assertAlmostEqual(everything.std(), 1.283, delta=0.05)

    def test_the_rule_takes_their_blinds_and_changes_nothing_else(self) -> None:
        changed = []

        def change(simulator: Simulator, actions: np.ndarray) -> None:
            before = actions.copy()
            absent_rule.takes_the_blinds(simulator, actions)
            there = simulator.blinds != absent_rule.NO_RAISE
            mine = simulator.policy == LEARNER
            np.testing.assert_array_equal(actions[~(there & mine)], before[~(there & mine)])
            # The smallest raise that it can make, or all that it has.
            look = people.Look(torch.from_numpy(simulator.features[there]))
            smallest = look.size(2).numpy()
            np.testing.assert_array_equal(simulator.blinds[there], smallest)
            self.assertLessEqual(set(smallest), {2, 9})
            self.assertTrue(bool((look.street == 0).all()))
            np.testing.assert_array_equal(actions[there & mine], simulator.blinds[there & mine])
            changed.append(before[there & mine] != actions[there & mine])

        table = {"": absent_players.seatings(5)[0]}
        gone = absent_players.leaves(self.raises, 0)
        networks = {LEARNER: self.raises, absent_players.LEAVES: gone}
        options = {"tournaments": 48, "threads": 1, "seed": 1}
        before = evaluate.play(networks, table, **options)[""]
        after = evaluate.play(networks, table, change=change, **options)[""]
        self.assertGreater(after["bb_per_100"], before["bb_per_100"])
        self.assertAlmostEqual(np.concatenate(changed).mean(), 0.5, delta=0.1)

    def test_what_the_rule_decides_says_nothing_of_the_cards_in_the_river(self) -> None:
        """One of those who were not there comes back and calls everything."""
        gone = evaluate.never_bets

        def comes_back(features: torch.Tensor) -> torch.Tensor:
            late = people.Look(features).seen("rival_read", 7) >= round(255 * 20 / 35)
            called = torch.full_like(gone(features), ILLEGAL_LOGIT)
            called[:, people.CALL] = 0.0
            return torch.where(late[:, None], called, gone(features))

        lineup = Lineup((LEARNER, 1, *(2,) * 4))
        rows = []
        for rule in (False, True):
            with Simulator([lineup], tables=32, threads=1, seed=1, collect=False, quota=1) as simulator:
                simulator.watch_rivers(1.0, seed=1, absent_rule=rule)
                evaluate.play_out(
                    simulator,
                    {LEARNER: self.raises, 1: comes_back, 2: gone},
                    seed=1,
                    change=absent_rule.takes_the_blinds,
                )
                each = []
                for index in range(len(simulator.rivers()["table"])):
                    with simulator.river(index) as river:
                        each.append(river.rows)
                rows.append(np.array(each))
        # The raise that was not of the network is one decision less, and before the flop there
        # are 169 hands to ask about.
        less = rows[0] - rows[1]
        self.assertEqual(set(less), {0, 169})
        self.assertGreater((less > 0).sum(), 10)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class OldFriendsTests(unittest.TestCase):
    """What it would be worth to remember people from one night to the next."""

    OPTIONS = {"tournaments": 96, "threads": 2, "seed": 5}

    @staticmethod
    def knows_them(features: torch.Tensor) -> torch.Tensor:
        """It goes all in with anything if it seems that nobody enters, and if not, never."""
        look = people.Look(features)
        logits = evaluate.never_bets(features).float()
        logits[look.legal[:, -1] & (look.seen("rival_read", 0) < 60), -1] = 50.0
        return logits

    def test_only_what_it_remembers_changes(self) -> None:
        own = old_friends.play(self.knows_them, "se rinde", None, **self.OPTIONS)
        self.assertEqual(own[:, same_people.TALLY_FIELDS.index("tournaments")].sum(), 96)
        again = old_friends.play(self.knows_them, "se rinde", None, **self.OPTIONS)
        np.testing.assert_array_equal(own, again)
        self.assertEqual(old_friends.more(again, own), (0.0, 0.0))
        found = {}
        for enters in (40, 200):
            memory = people.remembering((enters, *people.UNKNOWN[1:]))
            other = old_friends.play(self.knows_them, "se rinde", memory, **self.OPTIONS)
            found[enters], _ = old_friends.more(other)
        # Somebody who seems to enter always is never raised, and then it only loses its blinds.
        self.assertLess(found[200], 0)
        self.assertGreater(found[40], found[200])
        self.assertNotEqual(old_friends.more(own)[0], found[40])

    def test_what_it_remembers_is_that_of_a_long_tournament(self) -> None:
        reads = old_friends.usual(evaluate.never_bets, "solo paga", **self.OPTIONS)
        self.assertEqual(len(reads), 8)
        self.assertGreaterEqual(reads[7], round(255 * old_friends.LONG / (old_friends.LONG + 15)))
        # That one hardly ever raises, and enters often.
        self.assertLess(reads[1], people.UNKNOWN[1])
        self.assertGreater(reads[0], people.UNKNOWN[0])
        with mock.patch.object(old_friends, "LONG", 5000), self.assertRaises(ValueError):
            old_friends.usual(evaluate.never_bets, "solo paga", **self.OPTIONS)

    def test_the_command_says_what_each_memory_wins(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name, mock.patch.object(old_friends, "LONG", 5):
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "friends.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            printed = call(
                old_friends, checkpoint, "--person", "normal", "--person", "cambia",
                "--tournaments", 16, "--threads", 1, "--json", output,
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
        for title in ("normal", "cambia", "la media", "de otras noches"):
            self.assertIn(title, printed)
        self.assertEqual(set(results["against"]), set(results["reads"]), {"normal", "cambia"})
        self.assertEqual(len(results["reads"]["cambia"]), 8)


class SamePeopleTests(unittest.TestCase):
    """Two bots against the same people."""

    OPTIONS = {"tournaments": 96, "threads": 2, "seed": 5}

    def test_the_same_bot_wins_the_same(self) -> None:
        never = same_people.alone(evaluate.never_bets)
        for who in (("normal", "se rinde", "solo paga"), "flexible"):
            with self.subTest(who):
                once, again = (same_people.play(never, who, **self.OPTIONS) for _ in range(2))
                np.testing.assert_array_equal(once, again)
                self.assertEqual(once[:, same_people.TALLY_FIELDS.index("tournaments")].sum(), 96)
                self.assertEqual(same_people.more(again, once), (0.0, 0.0))
                other = same_people.play(never, who, **self.OPTIONS | {"seed": 6})
                self.assertFalse(np.array_equal(once, other))

    def test_each_stranger_is_always_at_the_same_seat(self) -> None:
        answer, asked = strangers.Strangers.answer, set()

        def seen(them, features, who):
            asked.update(who.tolist())
            self.assertEqual((them.kind, len(them._dials)), ("tipico", 5 * 32))
            return answer(them, features, who)

        options = self.OPTIONS | {"tournaments": 32}
        with mock.patch.object(strangers.Strangers, "answer", seen):
            same_people.play(same_people.alone(evaluate.never_bets), "tipico", **options)
        self.assertEqual(asked, set(range(5 * 32)))

    def test_a_rival_may_be_alone_among_five_of_the_bot(self) -> None:
        def jams(features: torch.Tensor) -> torch.Tensor:
            logits, able = evaluate.never_bets(features), people.Look(features).legal[:, -1]
            logits[able] = torch.tensor([-1.0e9] * (ACTION_COUNT - 1) + [0.0])
            return logits

        # Nobody goes with it, so it takes all the blinds of five that never bet.
        won = same_people.play(same_people.alone(evaluate.never_bets), jams, **self.OPTIONS)
        self.assertGreater(won[:, same_people.TALLY_FIELDS.index("wins")].sum(), 80)
        same = same_people.play(same_people.alone(evaluate.never_bets), evaluate.never_bets, **self.OPTIONS)
        self.assertGreater(same_people.more(won, same)[0], 50)

    def test_the_margin_is_that_of_the_same_tournaments(self) -> None:
        hands, gain = (same_people.TALLY_FIELDS.index(name) for name in ("hands", "gain"))
        before, after = np.zeros((2, 4, len(same_people.TALLY_FIELDS)))
        before[:, hands] = after[:, hands] = 100
        before[:, gain] = 10, -10, 30, -30
        after[:, gain] = before[:, gain] + (1, 3, 1, 3)
        self.assertEqual(same_people.more(before)[0], 0.0)
        mean, margin = same_people.more(after, before)
        self.assertAlmostEqual(mean, 2.0)
        self.assertAlmostEqual(margin, 196 * math.sqrt(4 * (1 / 400) ** 2))
        self.assertGreater(same_people.more(before)[1], margin)
        mean, margin = same_people.together([(1.0, 3.0), (3.0, 4.0)])
        self.assertEqual((mean, margin), (2.0, 2.5))

        # And of a tournament, what is left after paying the entry.
        tournaments, prize = (same_people.TALLY_FIELDS.index(name) for name in ("tournaments", "prize"))
        before[:, tournaments] = after[:, tournaments] = 10
        before[:, prize], after[:, prize] = 1500, 1600
        self.assertEqual(same_people.more(before, None, same_people.ENTRIES), (50.0, 0.0))
        self.assertEqual(same_people.more(after, before, same_people.ENTRIES), (10.0, 0.0))

    def test_the_command_compares_them(self) -> None:
        about = {"layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            paths = [Path(name, title) for title in ("uno.pt", "otro.pt")]
            for seed, path in enumerate(paths):
                torch.manual_seed(seed)
                network, spec = RiverTests.network()
                torch.save({**about, "spec": spec.to_json(), "average": network.state_dict()}, path)
            output = Path(name, "same.json")
            sizes = ("--tournaments", 32, "--threads", 1, "--json", output)
            printed = call(same_people, paths[0], "--other", f"nueva={paths[1]}", "--small-bet", *sizes)
            results = json.loads(output.read_text(encoding="utf-8"))
            both = f"{paths[0]}@people:{paths[1]}"
            with mock.patch.object(same_people, "seat", wraps=cross_table.seat) as seated:
                call(
                    same_people, paths[0], "--other", f"con otra={both}", "--group", "las nueve",
                    "--without", "promedio", *sizes,
                )  # fmt: skip
            mixed = json.loads(output.read_text(encoding="utf-8"))
            call(
                same_people, paths[0], "--forget-people", "--rivals-only", "--rival", f"otro={paths[1]}",
                "--without", "promedio", *sizes,
            )  # fmt: skip
            alone = json.loads(output.read_text(encoding="utf-8"))
            with self.assertRaises(SystemExit):
                call(same_people, paths[0], "--other", f"la de siempre={paths[1]}")
        groups = list(same_people.PEOPLE_BY_GROUP)
        for title in (*groups, *same_people.MEASURES, "nueva", "la media de los 3 primeros"):
            self.assertIn(title, printed)
        self.assertEqual(list(results["against"]), groups)
        self.assertEqual(len(results["sha256"]), 2)
        for measures in results["against"].values():
            self.assertTrue(all(list(found) == ["la de siempre", "nueva"] for found in measures.values()))
        self.assertEqual([given.args[2] for given in seated.call_args_list], [["promedio"]] * 2)
        self.assertEqual(list(map(len, mixed["sha256"].values())), [1, 2])
        self.assertEqual(list(mixed["against"]["las nueve"][same_people.BLINDS]), ["la de siempre", "con otra"])
        self.assertEqual((alone["against"], list(alone["rivals"])), ({}, ["otro"]))
        for found in alone["rivals"]["otro"].values():
            self.assertEqual(list(found), ["la de siempre", "la de siempre, sin recordar a la gente"])


class CoinTricksTests(unittest.TestCase):
    """A trick against the network that everybody else has."""

    NAMES = list(coin_tricks.TRICKS)

    def test_whoever_steals_from_those_who_fold_wins_the_blinds(self) -> None:
        def folds(features: torch.Tensor) -> torch.Tensor:
            """With more than three it often goes all in, so that three are left in time."""
            legal = features[:, -ACTION_COUNT:] != 0
            logits = torch.full(legal.shape, ILLEGAL_LOGIT)
            logits[torch.arange(len(legal)), (~legal[:, FOLD]).long()] = 0.0
            many = people.Look(features).count("dealt_in", 5) > 1
            logits[legal[:, -1] & many, -1] = 0.0
            return logits

        played = coin_tricks.play(folds, tournaments=256, tables=256, threads=2, seed=3)
        rows = played.coins
        steals = rows[rows[:, 0] == 1]
        self.assertEqual(set(steals[:, 2]), {3.0})
        self.assertGreater(len(steals), 100)
        self.assertLess(len(rows), played.hands)
        self.assertAlmostEqual((rows[:, 1] == 1).mean(), 0.5, delta=1.5 / len(rows) ** 0.5)
        # Nobody answers, so it is always the two blinds and the antes. But with three left and
        # two prizes, what is won is worth less than what one has.
        gain, margin = coin_tricks.difference(steals, "gain")
        self.assertAlmostEqual(gain, 1.1, delta=0.5)
        self.assertLess(margin, 0.2)
        money, margin = coin_tricks.difference(steals, "money")
        self.assertGreater(money, margin)

    def test_the_command_says_what_each_trick_wins(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "tricks.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            printed = call(
                coin_tricks, checkpoint, "--tournaments", 48, "--threads", 1, "--json", output
            )
            results = json.loads(output.read_text(encoding="utf-8"))
            with mock.patch.object(coin_tricks, "play", wraps=coin_tricks.play) as play:
                call(
                    coin_tricks, checkpoint, "--tournaments", 8, "--threads", 1,
                    "--absent", 0, "--rival", checkpoint,
                )  # fmt: skip
            company = play.call_args.args[2]
            self.assertIsInstance(company.players[coin_tricks.STAYS], Policy)
        self.assertEqual(list(results["tricks"]), self.NAMES)
        for name, result in results["tricks"].items():
            self.assertIn(f"{name}: ", printed)
            self.assertLess(result["coins"], results["hands"])
        self.assertGreater(results["tricks"][self.NAMES[0]]["coins"], 0)

    def test_the_blinds_of_those_who_are_not_there_are_for_whoever_raises(self) -> None:
        def folds(features: torch.Tensor) -> torch.Tensor:
            return evaluate.never_bets(features)

        trick, sizes = coin_tricks.OF_THE_ABSENT, {"tables": 64, "threads": 1, "seed": 3}
        for options in ((), (people.person("se rinde"), 25)):
            with self.subTest(options):
                company = coin_tricks.with_absent(folds, 5, *options)
                rows = coin_tricks.play(folds, trick, company, tournaments=64, **sizes).coins
                gain, margin = coin_tricks.difference(rows, "gain")
                # The blinds and the antes, and what it had put in of them itself.
                self.assertGreater(gain, 1.0)
                self.assertLess(margin, 0.4)

    def test_the_small_bet_is_over_when_somebody_has_raised_one(self) -> None:
        look = people.Look(ReadsTests.decision(ReadsTests.FOLDS).repeat(3, 1))
        checks, zeros = torch.full((3,), people.CALL), torch.zeros(3, dtype=torch.long)
        turn = coin_tricks.Turn(look, checks, checks, zeros, punished=torch.arange(3))
        for cut, expected in (
            (0, [True, True, True]), (1, [True, False, False]), (2, [True, True, False]),
        ):  # fmt: skip
            (trick,) = coin_tricks.of_the_small_bet(cut).values()
            where, plays = trick(turn)
            self.assertEqual(where.tolist(), expected)
            self.assertEqual(plays.tolist(), [people.SMALLEST] * 3)
        where, _ = trick(turn._replace(wanted=torch.full((3,), people.HALF)))
        self.assertFalse(where.any())

        def calls(features: torch.Tensor) -> torch.Tensor:
            logits = torch.full((len(features), ACTION_COUNT), ILLEGAL_LOGIT)
            logits[:, people.CALL] = 0.0
            return logits

        def heads(cut: int) -> int:
            """How many small bets there are in 64 tournaments of three, against two who raise
            every one of them."""
            company = coin_tricks.Company(
                [Lineup((LEARNER, 1, 2, EMPTY, EMPTY, EMPTY))],
                strangers=strangers.Strangers("castigador", 5 * 64, 2),
                odd_sizes=people.ODD_SIZES,
            )
            tricks, sizes = coin_tricks.of_the_small_bet(cut), {"threads": 1, "seed": 3}
            played = coin_tricks.play(calls, tricks, company, tournaments=64, **sizes)
            self.assertLess(played.like_people, played.opponents)
            self.assertGreater(played.like_people, played.opponents / 3)
            return int(played.coins[:, 1].sum())

        self.assertLessEqual(heads(1), 64)
        self.assertGreater(heads(0), 64)

    def test_the_command_seats_everybody_that_it_knows(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "bet.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            command = (coin_tricks, checkpoint, "--tournaments", 16, "--threads", 1)
            for others in (
                ["--people"], ["--styles"], ["--raisers"], ["--rival", f"otra={checkpoint}"],
                ["--strangers", "pesimista", "--cut", 0, "--without", "loca"],
            ):  # fmt: skip
                with self.subTest(others):
                    printed = call(*command, "--small-bet", *others, "--json", output)
                    results = json.loads(output.read_text(encoding="utf-8"))
                    self.assertIn(f"gente el {100 * results['like_people']:.1f} %", printed)
                    (trick,) = results["tricks"].values()
                    self.assertAlmostEqual(
                        trick["bb_per_100"], trick["times_per_100_hands"] * trick["big_blinds"]
                    )
            for wrong in (
                ["--small-bet", "--absent", 1], ["--cut", 2], ["--absent", 1, "--styles"],
            ):  # fmt: skip
                with self.subTest(wrong), self.assertRaises(SystemExit):
                    call(*command, *wrong)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class RiverHabitsTests(unittest.TestCase):
    """Somebody who plays like the bot but for a habit."""

    SMALL = {"sizes": 1, "all_in": 2}
    player, tables = staticmethod(RiverTests.player), RiverTests.tables

    def test_a_habit_only_changes_the_river(self) -> None:
        bot = self.player(1)
        names, rows = list(feature_names()), []

        def noted(features: torch.Tensor) -> torch.Tensor:
            rows.append(features.clone())
            return bot(features)

        with self.tables({0: noted}, tables=60):
            features = torch.cat(rows)
        usual, look = bot(features), people.Look(features)
        for name, habit in river_habits.HABITS.items():
            with self.subTest(name):
                logits = river_habits.with_habit(bot, habit)(features)
                changed = (logits != usual).any(dim=-1)
                if name.startswith(river_habits.FOR_DEEP) and not changed.any():
                    continue
                self.assertTrue(changed.any())
                self.assertTrue(bool((features[changed, names.index("street[3]")] > 0).all()))
                plays = logits[changed].argmax(dim=-1)
                self.assertTrue(bool(look.legal[changed].gather(1, plays[:, None]).all()))
                np.testing.assert_allclose(logits[changed].exp().sum(dim=-1), 1.0)

    def test_the_habits_that_ask_for_more_are_about_the_decisions_that_they_say(self) -> None:
        every = {"street": 3, "live_opponents": 0, "legal": list(range(ACTION_COUNT))}
        odds, queen, ace = round(255 * 0.5 / 2), 10, 12

        def plays(name: str, **inputs) -> int | None:
            habit = next(habit for title, habit in river_habits.HABITS.items() if title.startswith(name))
            bot = lambda features: torch.zeros(len(features), ACTION_COUNT)  # noqa: E731
            logits = river_habits.with_habit(bot, habit)(PeopleTests.decision(**every | inputs))
            return None if (logits == 0).all() else int(logits.argmax())

        checked = {"still_to_act": 0, "raises_this_street": 0}
        self.assertEqual(plays("8.", **checked, made_hand=0, hole_high=queen), 8)
        self.assertEqual(plays("8.", **checked, made_hand=4, hole_high=ace), 8)
        self.assertIsNone(plays("8.", **checked, made_hand=0, hole_high=ace))
        self.assertIsNone(plays("8.", **checked | {"still_to_act": 1}, made_hand=0, hole_high=queen))
        bet = {"to_call_log": (0, 40), "pot_odds": (0, odds), "raises_this_street": 1, "made_hand": 0}
        self.assertEqual(plays("9.", **bet), 5)
        self.assertIsNone(plays("9.", **bet | {"made_hand": 1}))
        self.assertIsNone(plays("9.", **bet | {"pot_odds": (0, round(255 * 0.75 / 2.5))}))
        # It folds when its raise is raised, and not when its own bet is.
        with mock.patch.object(people.Look, "raised", torch.tensor([True])):
            self.assertIsNone(plays("9.", **bet | {"raises_this_street": 2}))
            self.assertEqual(plays("9.", **bet | {"raises_this_street": 3}), FOLD)
        first = {"still_to_act": 1, "raises_this_street": 0, "raises_turn": 0, "made_hand": 0}
        self.assertEqual(plays("10.", **first, stack_to_pot=5), 9)
        self.assertIsNone(plays("10.", **first, stack_to_pot=7))
        self.assertIsNone(plays("10.", **first | {"raises_turn": 1}, stack_to_pot=5))

    def test_everything_is_less_than_the_best_answer(self) -> None:
        bot = self.player(1)
        with self.tables({0: bot}) as simulator:
            found = river_habits.work_out(simulator, bot, count=16, deep=0.5, **self.SMALL)
            plain = river_module.work_out(
                simulator, {"way": {0: bot}}, least=16, most=16, margin=0.0, rare=-1.0, **self.SMALL
            )
            plan = recognise.Named("plan", Plan(iterations=60, known=0.5, exit=0.0))
            copying = plan._replace(plan=dataclasses.replace(
                plan.plan, known=0.1, copied=(0.2, 0.2), recognised=1
            ))  # fmt: skip
            other = {"otro": self.player(2)}
            usual = {recognise.BOT: [0.3] * 7, "otro": [0.7] * 7}
            against, copies, remembers = (
                river_habits.work_out(
                    simulator, bot, count=16, plan=plan, known=other, usual=usual, **self.SMALL
                )
                for plan in (plan, copying, copying._replace(remembers=True))
            )
        np.testing.assert_allclose(found.best, plain.gains("way"), atol=1e-6)
        whole = found.total(found.best)
        for gains in (*found.habits.values(), *found.tables.values()):
            self.assertLess(found.total(gains), whole)
        self.assertGreater(max(np.abs(gains).max() for gains in found.habits.values()), 0.01)
        # The table is only tried where it was not chosen.
        second = found.about["table"] % 2 == 1
        self.assertTrue(0 < second.sum() < len(second))
        self.assertTrue(np.all(found.tables["todas"][~second] == 0.0))
        half = found.half()
        self.assertEqual(len(half.best), second.sum())
        self.assertGreater(half.total(half.tables["todas"]), 0.0)
        self.assertLess(against.total(against.best), 0.6 * whole)
        # To copy somebody leaves more to win, and to believe in somebody else changes it.
        self.assertGreater(copies.total(copies.best), against.total(against.best))
        self.assertFalse(np.allclose(copies.best, remembers.best))
        text, output = river_habits.report(found)
        self.assertIn("la mejor respuesta", text)
        self.assertEqual(set(output["habits"]), set(river_habits.HABITS))
        self.assertAlmostEqual(output["best"]["bb_per_100"], whole)
        self.assertAlmostEqual(output["for_deep"]["10. todo con nada si nadie apostó en el turn"]["bb_per_100"],
                               2 * found.total(found.habits["10. todo con nada si nadie apostó en el turn"]
                                               * (found.about["stack"] >= river_habits.DEEP)))  # fmt: skip

    def test_the_command_says_what_the_habits_give(self) -> None:
        network, spec = RiverTests.network()
        about = {"spec": spec.to_json(), "layout_sha256": layout_sha256()}
        with tempfile.TemporaryDirectory() as name:
            checkpoint, output = Path(name, "checkpoint.pt"), Path(name, "new", "habits.json")
            torch.save({**about, "average": network.state_dict()}, checkpoint)
            options = ["--tournaments", 16, "--rivers", 8, "--sizes", 1, "--all-in", 2, "--threads", 1]
            printed = call(river_habits, checkpoint, *options)
            self.assertIn("con su red", printed)
            usual = Path(name, "usual.json")
            usual.write_text(json.dumps({recognise.BOT: [0.5] * 7, "otro": [0.4] * 7}), "utf-8")
            printed = call(
                river_habits, checkpoint, *options, "--json", output, "--usual", usual,
                "--plan", "corta: known=0.3 copied=10/10 exit=0 iterations=20 remembers=1 among=otro",
                "--known", f"otro={checkpoint}", "--known-person", "normal",
            )  # fmt: skip
            results = json.loads(output.read_text(encoding="utf-8"))
        self.assertIn("calcula la última ronda (corta)", printed)
        self.assertEqual(results["plan"]["iterations"], 20)
        self.assertEqual([results["plan"][name] for name in ("among", "remembers")], [["otro"], True])
        self.assertEqual(set(results["tables"]), set(river_habits.TABLES))
        self.assertEqual(len(results["chosen"]), 90)


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class ToolTablesTests(unittest.TestCase):
    """One player who calls before the flop and bets two pots on the river, against five
    who never bet and fold to any bet, unless the river rule forbids it."""

    TWO_POTS, ENOUGH = 8, 209
    """The action that bets 200 % of the pot, and the byte of a hand that beats 82 %."""

    @classmethod
    def setUpClass(cls) -> None:
        names = list(feature_names())
        river, to_call = names.index("street[3]"), names.index("to_call_log[0]")

        def bettor(features: torch.Tensor) -> torch.Tensor:
            logits = torch.full((len(features), ACTION_COUNT), ILLEGAL_LOGIT)
            logits[:, 1] = 0.0
            bets = (features[:, river] > 0) & (features[:, to_call] == 0)
            bets &= features[:, -ACTION_COUNT + cls.TWO_POTS] != 0
            logits[bets, cls.TWO_POTS] = 1.0e6
            return logits

        cls.names, cls.bettor = names, staticmethod(bettor)

    def test_the_names_of_the_features_need_no_tables(self) -> None:
        with Simulator([Lineup((0,) * 6)], tables=1, threads=1, seed=1, collect=False) as simulator:
            self.assertEqual(feature_names(), simulator.feature_names)
            self.assertEqual(len(self.names), simulator.feature_count)

    def test_whoever_can_still_raise_does_not_call_with_everything(self) -> None:
        # Two players call 774 chips, one of his 774 and the other of his 775. The byte
        # that says how much of the stack that is cannot tell them apart.
        decisions = np.zeros((2, len(self.names)), dtype=np.uint8)
        decisions[:, self.names.index("call_share_of_stack[0]")] = round(255 * 774 / 775)
        decisions[:, self.names.index("legal[1]")] = 1
        decisions[1, self.names.index("legal[9]")] = 1
        shown = bot_habits.View(self.names)(decisions)
        self.assertEqual(shown["calls_all_in"], [True, False])

    def test_the_app_forbids_the_same_folds(self) -> None:
        library = ctypes.CDLL(str(find_library()))

        def by_the_app(features: np.ndarray) -> list[bool]:
            answers = np.empty(len(features), dtype=np.uint8)
            inputs, outputs = (each.ctypes.data_as(ctypes.c_void_p) for each in (features, answers))
            library.sim_forbids_fold(inputs, ctypes.c_uint64(len(features)), outputs)
            return (answers != 0).tolist()

        def by_python(features: np.ndarray) -> list[bool]:
            return masks(torch.from_numpy(features))[1].tolist()

        # Every price with every hand, whatever the other inputs say.
        masks, at = forbidden_folds(self.names, RULES[0]), self.names.index
        random = np.random.default_rng(8)
        features = random.integers(0, 256, (256 * 256, len(self.names)), dtype=np.uint8)
        features[:, at("pot_odds[0]")], features[:, at("strength[0]")] = np.divmod(
            np.arange(256 * 256), 256
        )
        for on in itertools.product((0, 1), repeat=3):
            for name, value in zip(("street[3]", "live_opponents[0]", "to_call_log[0]"), on):
                features[:, at(name)] = value
            answers = by_the_app(features)
            self.assertTrue(answers == by_python(features), on)
            self.assertEqual(any(answers), all(on))

        # And the decisions of whole tournaments, with bets of any size on the river.
        seen: list[np.ndarray] = []

        def bettor(features: torch.Tensor) -> torch.Tensor:
            logits = torch.from_numpy(random.random((len(features), ACTION_COUNT))).float()
            bets = (features[:, at("street[3]")] > 0) & (features[:, at("to_call_log[0]")] == 0)
            logits[:, 1] += 2.0
            logits[bets, 2:] += 3.0
            return logits.masked_fill(features[:, -ACTION_COUNT:] == 0, ILLEGAL_LOGIT)

        def answer(features: torch.Tensor) -> torch.Tensor:
            seen.append(features.numpy().copy())
            return evaluate.never_bets(features)

        evaluate.play(
            {0: bettor, 1: answer},
            {"river": Lineup((0, 1, 1, 1, 1, 1))},
            tournaments=200, tables=200, threads=1, seed=4,
        )  # fmt: skip
        features = np.concatenate(seen)
        answers = by_the_app(features)
        self.assertTrue(answers == by_python(features))
        self.assertGreater(sum(answers), 100)
        self.assertGreater(len(set(features[answers, at("pot_odds[0]")])), 10)

    def test_the_table_of_answers_is_of_those_who_play_with_the_rule(self) -> None:
        def told(features: torch.Tensor, no_fold: torch.Tensor) -> torch.Tensor:
            logits = evaluate.never_bets(features)
            logits[no_fold, FOLD] = ILLEGAL_LOGIT
            return logits

        folds = {}
        for rule in (False, True):
            others = with_rule(told, self.names, RULES[0]) if rule else evaluate.never_bets
            answers: list[tuple] = []
            bot_habits.first_level(
                [self.bettor, others],
                tournaments=40,
                hands=(1, bot_habits.HANDS_PER_LEVEL),
                depth=(50, 100),
                threads=1,
                seed=4,
                table=partial(river_answers.RiverTable, answers=answers),
            )
            table = np.array(answers, dtype=float)
            self.assertGreater(len(table), 100)
            # Every answer is of one of the five to a bet of two pots of the other one.
            self.assertTrue(np.all(table[:, 0] == 1) and np.all(table[:, 1] == 0))
            cost, _ = river_answers.bets_earned(table[:, 2:])
            np.testing.assert_allclose(cost, 2.0)
            good = np.rint(255 * table[:, 7]) >= self.ENOUGH
            self.assertTrue(10 < good.sum() < len(table) - 10)
            folds[rule] = table[:, 2] == 0
            self.assertTrue(np.array_equal(folds[rule], ~good if rule else np.ones_like(good)))

    def test_the_decisions_of_the_rule_are_found_at_real_tables(self) -> None:
        rows, played = river_rule_raises.note(
            evaluate.never_bets, self.bettor, tournaments=24, tables=24, threads=1, seed=4
        )
        beats, bet, forbidden, can_raise, fold, call, raises, more, all_in = rows.T
        self.assertGreater(len(rows), 100)
        # With few chips left the bet is smaller, and what a hand has to beat with it.
        two = bet == 2.0
        self.assertGreater(two.mean(), 0.8)
        self.assertTrue(np.all(bet >= 0.95))
        good = np.rint(255 * beats) >= self.ENOUGH
        self.assertTrue(np.array_equal(forbidden[two] > 0, good[two]))
        self.assertTrue(np.all(np.rint(255 * beats[forbidden > 0]) >= round(255 * 0.73)))
        self.assertTrue(10 < forbidden.sum() < len(rows) - 10)
        # They wanted to fold them all, and without the fold nothing is left but the call.
        self.assertTrue(np.all(fold == 1.0) and np.all(call == 0.0))
        self.assertTrue(np.all(raises == 0.0) and np.all(more == 0.0) and np.all(all_in == 0.0))
        self.assertEqual(played["tournaments"], 24)
        self.assertGreaterEqual(played["river_answers"], len(rows))
        self.assertEqual(played["river_raises"], 0.0)
        self.assertGreater(played["hands"], 5 * 24 * 12)

    def test_answers_to_bets_and_to_raises_are_told_apart(self) -> None:
        at = self.names.index
        shown: list[int] = []

        def bettor(features: torch.Tensor) -> torch.Tensor:
            logits = self.bettor(features)
            shown.extend(features[logits.argmax(dim=1) == self.TWO_POTS, at("strength[0]")].tolist())
            return logits

        def raiser(features: torch.Tensor) -> torch.Tensor:
            """Calls everything, but raises on the river whoever bets there."""
            logits = torch.full((len(features), ACTION_COUNT), ILLEGAL_LOGIT)
            logits[:, 1] = 0.0
            river = (features[:, at("street[3]")] > 0) & (features[:, at("to_call_log[0]")] > 0)
            legal = features[:, -ACTION_COUNT + 2 :] != 0
            logits[:, 2:][river[:, None] & legal] = 1.0e3
            return logits

        played = {"tournaments": 24, "tables": 24, "threads": 1, "seed": 4}
        rows, hands = river_bets_and_raises.note(evaluate.never_bets, bettor, **played)
        raises, odds, strength, held, fold, price, pot, needs = rows.T
        self.assertGreater(len(rows), 100)
        self.assertGreater(hands, 24 * 12)
        self.assertTrue(np.all(raises == 1) and np.all(fold == 1.0))
        # Most bets are of two pots, and then a bluff has to win two of every three.
        two = odds == round(255 * 2 / 5)
        self.assertGreater(two.mean(), 0.8)
        np.testing.assert_allclose(needs[two], 2 / 3, atol=0.03)
        np.testing.assert_allclose(price[two] / pot[two], 2 / 3, atol=0.03)
        # The other hand of every row is one of those that were bet, and none counts twice.
        self.assertFalse(Counter(held.astype(int).tolist()) - Counter(shown))
        self.assertGreater(len(set(held)), 20)

        rows, _ = river_bets_and_raises.note(bettor, raiser, **played)
        raises, odds, strength, held, fold, price, pot, needs = rows.T
        self.assertGreater(len(rows), 50)
        self.assertTrue(np.all(raises == 2) and np.all(fold == 0.0))
        # He bets two pots and she raises: what she risks is her whole raise, and the price
        # is only what is above his bet. The pot of before is a fifth of what is left.
        before = (pot - price) / 5
        cheap = price < 4 * before
        self.assertGreater(cheap.sum(), 30)
        np.testing.assert_allclose(needs[cheap], ((price + 2 * before) / pot)[cheap], atol=0.04)
        self.assertTrue(np.all(needs > price / pot))

    def test_what_the_rules_do_to_bets_and_raises_is_counted_by_hand(self) -> None:
        # A bet of a pot and another of half a pot: what they cost and what they can win.
        rows = np.array(
            [
                [1, 85, 230, 100, 0.5, 10.0, 20.0, 1 / 2],
                [1, 85, 100, 200, 0.8, 10.0, 20.0, 1 / 2],
                [1, 64, 170, 200, 0.4, 5.0, 15.0, 1 / 3],
                [1, 64, 170, 170, 0.0, 5.0, 15.0, 1 / 3],
            ]
        )
        row = river_bets_and_raises.summary(rows, hands=200.0)
        self.assertAlmostEqual(row["per_100_hands"], 2.0)
        self.assertAlmostEqual(row["folds"], 1.7 / 4)
        # The first rule is only about the bet of a pot, and only with the best hand.
        self.assertAlmostEqual(row[RULES[0]], 1.2 / 4)
        self.assertAlmostEqual(row[RULES[1]], 0.8 / 4)
        self.assertAlmostEqual(row["short_of_needs"], (5 / 3 - 0.8) / 4)
        # It calls with the first, which wins 20, and with the third, which loses 5.
        self.assertAlmostEqual(row["earned"], (0.5 * 20 - 0.4 * 5) / 0.9)
        self.assertAlmostEqual(row["earned_per_100_hands"], 100 * 8 / 200)
        tie = river_bets_and_raises.summary(
            np.array([[2, 64, 170, 170, 1.0, 5.0, 15.0, 0.5]] * 2), hands=100.0
        )
        self.assertAlmostEqual(tie["earned"], 5.0)
        self.assertAlmostEqual(tie["earned_margin"], 0.0)
        many = np.repeat(rows, 20, axis=0)
        printed = river_bets_and_raises.report(np.concatenate((many, many + np.eye(8)[0])), 1000.0)
        self.assertIn("160 answers, 1,000 hands of who bets", printed)
        bets, raises = printed.split("answers to raises")
        for part in (bets, raises):
            self.assertRegex(part, r"less than 0\.95 +40 +4\.000 +20\.0 +20\.0 +0\.0 +33\.3")
            self.assertRegex(part, r"0\.95 or more +40 +4\.000 +65\.0 +40\.0 +40\.0 +50\.0")


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class TrainerTests(unittest.TestCase):
    CONFIG = TrainConfig(
        tables=64,
        threads=1,
        rows_per_iteration=2048,
        minibatch=128,
        critic_minibatch=256,
        policy_width=16,
        policy_depth=1,
        critic_width=16,
        critic_depth=1,
    )

    def train(self, directory: Path, config: TrainConfig, *, resume: bool = False) -> Trainer:
        trainer = Trainer(config, directory, resume=resume)
        with contextlib.redirect_stdout(io.StringIO()):
            trainer.run(0.005)
        self.assertGreater(trainer.progress.iteration, 0)
        return trainer

    def test_a_short_run_does_not_publish_its_random_start(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            fresh = Trainer(self.CONFIG, directory / "fresh", resume=False)
            start = fresh.policy.tower[0].weight.detach().clone()
            trained = self.train(directory / "run", self.CONFIG)
        policy, average = (
            network.tower[0].weight.detach() for network in (trained.policy, trained.average)
        )
        self.assertLess(
            float((average - policy).norm()), 0.5 * float((average - start).norm())
        )

    def test_a_resumed_run_goes_on_with_new_cards(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            first = Trainer(self.CONFIG, directory, resume=False)
            cards = first.simulator.features.copy()
            done = self.train(directory, self.CONFIG).progress.iteration
            changed = dataclasses.replace(self.CONFIG, critic_learning_rate=1e-5)
            again = Trainer(changed, directory, resume=True)
            self.assertEqual(again.progress.iteration, done)
            self.assertFalse(np.array_equal(again.simulator.features, cards))
            again = self.train(directory, changed, resume=True)
        self.assertGreater(again.progress.iteration, done)
        self.assertEqual(again.critic_optimizer.param_groups[0]["lr"], 1e-5)

    def test_a_rival_starts_from_a_target_that_plays_as_it_is(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            target = self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG,
                against=str(directory / "target" / "checkpoint.pt"),
                target_minimum_probability=0.02,
            )
            with mock.patch.object(train_module, "Simulator", wraps=Simulator) as simulator:
                rival = Trainer(config, directory / "rival", resume=False)
            # Nobody changes the sizes that the target chooses.
            self.assertEqual(simulator.call_args.kwargs["odd_sizes"], 0.0)
            self.assertTrue(self.same(rival.policy, target.average))
            # And it does not begin by unlearning what the target knows.
            rows = rival.collect()
            self.assertEqual(rival.learn(rows)["entropy_weight"], config.final_entropy)
            self.assertEqual(rival.config.entropy, config.final_entropy)

            # It keeps facing the same target when both runs go on.
            self.train(directory / "rival", config)
            self.train(directory / "target", self.CONFIG, resume=True)
            again = Trainer(config, directory / "rival", resume=True)
            again._refresh_rivals()
            for five in (rival, again):
                self.assertEqual(five.policy.minimum_probability, 0.0)
                for network in five.rivals.values():
                    self.assertTrue(self.same(network, target.average))
                    self.assertEqual(network.minimum_probability, 0.02)
            self.assertFalse(self.same(again.average, target.average))

    def test_the_network_may_learn_without_tournaments(self) -> None:
        config = dataclasses.replace(self.CONFIG, cash=True, random_start=1.0, ante_share=0.5)
        tables = list(train_module.training_lineups(config).values())
        self.assertTrue(all(table.cash and LEARNER in table.codes for table in tables))
        for seats, share in ((6, 0.15), (5, 0.15), (4, 0.25), (3, 0.25), (2, 0.20)):
            sized = [table for table in tables if len(table.codes) == seats]
            parts = {"alone": 0.0, "past": 0.0, "people": 0.0}
            for table in sized:
                others = set(table.codes) - {LEARNER}
                past = others and others <= set(train_module.SNAPSHOT_SLOTS)
                parts["alone" if not others else "past" if past else "people"] += table.weight
            for part, expected in (("alone", 0.6), ("past", 0.2), ("people", 0.2)):
                self.assertAlmostEqual(parts[part], expected * share)
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            with mock.patch.object(train_module, "Simulator", wraps=Simulator) as made:
                trainer = Trainer(config, directory / "run", resume=False)
            self.assertEqual(made.call_args.kwargs["ante_share"], 0.5)
            with contextlib.redirect_stdout(io.StringIO()):
                trainer.run(until_rows=5 * config.rows_per_iteration)
            last = json.loads((directory / "run" / "metrics.jsonl").read_text().splitlines()[-1])
            gains = {name for name in last if name.startswith("gain_")}
            self.assertEqual(len(gains), len(tables) - 5)
            self.assertIn("gain_past_4_cash", gains)

            # And the average of its versions is of how they play there.
            version = directory / "version.pt"
            torch.save(trainer.average.state_dict(), version)
            with (
                mock.patch.object(distill, "Simulator", wraps=Simulator) as made,
                contextlib.redirect_stdout(io.StringIO()),
            ):
                distil(
                    directory / "run" / "checkpoint.pt", [version], directory / "average",
                    decisions=20_000, minibatch=256, tables=64, threads=1,
                )
            (lineups,), options = made.call_args
            self.assertEqual((options["random_start"], options["ante_share"]), (1.0, 0.5))
            self.assertTrue(all(lineup.cash for lineup in lineups))
            for seats, share in train_module.CASH_TABLES.items():
                sized = [lineup for lineup in lineups if len(lineup.codes) == seats]
                self.assertAlmostEqual(sum(lineup.weight for lineup in sized), share)
                # The six that sit at a time play as much as each other.
                played = [code for lineup in sized for code in lineup.codes]
                self.assertEqual({played.count(code) for code in range(6)}, {seats})

    def test_only_the_versions_that_know_the_ante_sit_where_there_is_one(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            trainer = self.train(directory / "run", self.CONFIG)
            start = directory / "run" / "checkpoint.pt"
            versions = [directory / f"{number}.pt" for number in range(3)]
            for file in versions:
                torch.save(trainer.average.state_dict(), file)

            def average(output: str, **options: object) -> tuple[mock.Mock, list[Path], dict]:
                with (
                    mock.patch.object(distill, "Simulator", wraps=Simulator) as made,
                    mock.patch.object(torch, "load", wraps=torch.load) as load,
                    contextlib.redirect_stdout(io.StringIO()),
                ):
                    distil(
                        start, versions, directory / output,
                        decisions=2_000, minibatch=256, tables=64, threads=1, **options,
                    )
                seen = [call.args[0] for call in load.call_args_list if call.args[0] in versions]
                run = json.loads((directory / output / "run.json").read_text(encoding="utf-8"))
                return made, seen, run["config"]

            # Like the run it comes from, which had no ante, or as many tables as it is told.
            for options, share in (({}, 0.0), ({"ante_share": 0.5}, 0.5)):
                made, seen, config = average(f"all_{share}", **options)
                self.assertEqual(made.call_args.kwargs["ante_share"], share)
                self.assertEqual([lineup.ante for lineup in made.call_args.args[0]], [0.0])
                self.assertEqual({seen.count(file) for file in versions}, {2})
                self.assertEqual(config["ante_share"], share)

            # Two of the three know the ante: they have those tables to themselves.
            made, seen, config = average("some", ante_share=0.4, ante_versions=2)
            self.assertEqual(made.call_args.kwargs["ante_share"], 0.0)
            self.assertEqual(config["ante_share"], 0.4)
            plain, *others = made.call_args.args[0]
            self.assertEqual((plain.codes, plain.ante), (tuple(range(6)), 0.0))
            self.assertAlmostEqual(plain.weight, 0.6)
            self.assertAlmostEqual(sum(lineup.weight for lineup in others), 0.4)
            self.assertEqual({lineup.codes for lineup in others}, {tuple(range(6, 12))})
            self.assertTrue(all(0.1 < lineup.ante < 1.0 for lineup in others))
            self.assertEqual({seen[:6].count(file) for file in versions}, {2})
            self.assertEqual([seen[6:].count(file) for file in versions], [0, 3, 3])
            with self.assertRaises(ValueError):
                average("too_many", ante_share=0.5, ante_versions=4)

            # Without tournaments, each of the twelve plays as much as the others of its six.
            tables = distill.seated(True, 6, 0.5, 0.3)
            self.assertAlmostEqual(sum(lineup.weight for lineup in tables), 0.5)
            self.assertTrue(all(lineup.cash and lineup.ante == 0.3 for lineup in tables))
            self.assertEqual({code for lineup in tables for code in lineup.codes}, set(range(6, 12)))

    def test_an_average_can_practise_with_people_too(self) -> None:
        tables = distill.among_strangers(0.5)
        self.assertAlmostEqual(sum(table.weight for table in tables), 0.5)
        shares = {}
        for table in tables:
            versions = [code for code in table.codes if code < 6]
            self.assertEqual(set(table.codes) - set(versions), set(range(12, 18 - len(versions))))
            shares[len(versions)] = shares.get(len(versions), 0.0) + table.weight
        self.assertAlmostEqual(shares[1], 0.2)
        self.assertAlmostEqual(shares[3], 0.3)
        played = [code for table in tables for code in table.codes if code < 6]
        self.assertEqual({played.count(code) for code in range(6)}, {4})

        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            trainer = self.train(directory / "run", self.CONFIG)
            version, start = directory / "version.pt", directory / "run" / "checkpoint.pt"
            torch.save(trainer.average.state_dict(), version)
            settings = {"decisions": 20_000, "minibatch": 256, "tables": 64, "threads": 1}
            answer, theirs, learned = strangers.Strangers.answer, [], []

            def answers(some, features, who):
                table, place = who.numpy() // 5, who.numpy() % 5
                self.assertTrue(((table < 64) & (place < 5)).all())
                theirs.append(len(who))
                return answer(some, features, who)

            def order(rows: int, *_, **__):
                learned.append(rows)
                return torch.arange(rows)

            with (
                mock.patch.object(strangers.Strangers, "answer", answers),
                mock.patch.object(torch, "randperm", order),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                distil(
                    start, [version], directory / "average", strangers="flexible",
                    strangers_share=0.5, **settings,
                )
            # Nothing is learned from what people do: about a third of all.
            self.assertGreater(sum(theirs), 20_000 // 5)
            self.assertEqual(sum(learned) + sum(theirs), 313 * 64)
            run = json.loads((directory / "average" / "run.json").read_text(encoding="utf-8"))
            self.assertEqual((run["config"]["strangers"], run["config"]["strangers_share"]), ("flexible", 0.5))
            for wrong in ({"strangers": "flexible"}, {"strangers_share": 0.5}):
                with self.assertRaisesRegex(ValueError, "have a share of the tables"):
                    distil(start, [version], directory / "no", **wrong, **settings)

    def test_a_rival_may_learn_at_smaller_tables(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG, against=str(directory / "target" / "checkpoint.pt"), seats="2,3"
            )
            cash = train_module.training_lineups(dataclasses.replace(config, cash=True))
            self.assertEqual(list(cash), ["target_2_cash", "target_3_cash"])
            self.assertTrue(all(lineup.cash for lineup in cash.values()))
            trainer = Trainer(config, directory / "rival", resume=False)
            self.assertEqual(
                {name: lineup.codes for name, lineup in trainer.lineups.items()},
                {"target_2": (LEARNER, 1), "target_3": (LEARNER, 1, 1)},
            )
            with contextlib.redirect_stdout(io.StringIO()):
                trainer.run(until_rows=5 * config.rows_per_iteration)
            log = (directory / "rival" / "metrics.jsonl").read_text(encoding="utf-8")
            last = json.loads(log.splitlines()[-1])
        self.assertEqual({key for key in last if "target" in key}, {"gain_target_2", "gain_target_3"})
        hands = {key: part["hands"] for key, part in last["by_players"].items()}
        self.assertGreater(min(hands["2"], hands["3"]), 0)
        self.assertEqual(hands["4"] + hands["5"] + hands["6"], 0)

    def test_in_a_league_the_saved_rivals_have_tables_of_their_own(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            other = self.train(directory / "other", self.CONFIG)
            files = [directory / f"{number}.pt" for number in range(3)]
            for file in files:
                torch.save(Policy(other.spec).state_dict(), file)
            files.append(other.checkpoint_path)
            config = dataclasses.replace(self.CONFIG, league=",".join(map(str, files)))

            tables = train_module.training_lineups(config).values()
            self.assertAlmostEqual(sum(table.weight for table in tables), 1.0)
            for seats, share in ((1, 0.15), (3, 0.10)):
                here = [t for t in tables if sum(code in LEAGUE_SLOTS for code in t.codes) == seats]
                self.assertAlmostEqual(sum(table.weight for table in here), share)
                self.assertTrue(all(t.codes.count(LEARNER) == 6 - seats for t in here))

            trainer = Trainer(config, directory / "league", resume=False)
            saved = {str(file): torch.load(file, weights_only=True) for file in files}
            saved[str(files[3])] = saved[str(files[3])]["average"]
            for _ in range(7):
                self.assertEqual(len(set(trainer.league_seats.values())), 3)
                for slot, file in trainer.league_seats.items():
                    playing, its = trainer.league[slot].state_dict(), saved[file]
                    self.assertTrue(all(torch.equal(playing[key], its[key]) for key in playing))
                    self.assertIs(trainer.players[slot], trainer.league[slot])
                trainer._refresh_rivals()
            # Eight turns of three among four rivals.
            self.assertEqual(set(trainer.league_turns.values()), {6})
            sat = set(trainer.league_seats.values())
            with contextlib.redirect_stdout(io.StringIO()):
                trainer.run(until_rows=5 * config.rows_per_iteration)
            log = (directory / "league" / "metrics.jsonl").read_text(encoding="utf-8")
            last = json.loads(log.splitlines()[-1])
            self.assertEqual(set(last["league"]), sat)
            self.assertLessEqual({"gain_past", "gain_rival_1", "gain_rivals"}, set(last))
            files[0].unlink()
            with self.assertRaises(FileNotFoundError):
                Trainer(config, directory / "league", resume=True)

    def test_what_a_rival_of_the_league_wins_is_the_mean_of_its_hands(self) -> None:
        trainer = mock.Mock(lineups=["self", "rival_1", "rivals", "rival_3"])
        trainer.league_seats = {4: "a.pt", 5: "b.pt", 6: "c.pt"}
        trainer.simulator.tally = lambda hands, index, slot: {"gain": slot, "hands": hands[index]}
        won = Trainer._league_results(trainer, [100, 8, 100, 0])
        self.assertEqual(won, {"a.pt": 0.5, "c.pt": 6.0})

    def test_it_can_learn_from_the_same_strangers_all_along(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            target = self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG, against=str(directory / "target" / "checkpoint.pt"), strangers="flexible"
            )
            with mock.patch.object(train_module, "Simulator", wraps=Simulator) as simulator:
                learner = Trainer(config, directory / "learner", resume=False)
            # People bet any size, and it begins as the policy that it is given.
            self.assertEqual(simulator.call_args.kwargs["odd_sizes"], people.ODD_SIZES)
            self.assertTrue(self.same(learner.policy, target.average))
            self.assertEqual(set(learner.players), {LEARNER})
            answer, asked = learner.strangers.answer, []

            def answers(features, who):
                table, place = who.numpy() // 5, who.numpy() % 5
                np.testing.assert_array_equal(learner.simulator.policy[table], place + 1)
                np.testing.assert_array_equal(learner.simulator.features[table], features.numpy())
                asked.extend(who.tolist())
                return answer(features, who)

            with mock.patch.object(learner.strangers, "answer", answers):
                rows = learner.collect()
            # All of them play, and it only learns from what it does itself.
            self.assertEqual(set(asked), set(range(5 * config.tables)))
            self.assertGreater(len(asked), len(rows))
            with contextlib.redirect_stdout(io.StringIO()):
                learner.run(until_rows=5 * config.rows_per_iteration)
            log = (directory / "learner" / "metrics.jsonl").read_text(encoding="utf-8")
            self.assertIn("gain_target", json.loads(log.splitlines()[-1]))
            again = Trainer(config, directory / "learner", resume=True)
        self.assertTrue(torch.equal(again.strangers._dials, learner.strangers._dials))
        self.assertFalse(self.same(again.average, target.average))

    def test_strangers_can_sit_at_a_part_of_the_tables_of_self_play(self) -> None:
        config = dataclasses.replace(self.CONFIG, strangers="flexible", strangers_share=0.5)
        usual = train_module.training_lineups(self.CONFIG)
        tables = train_module.training_lineups(config)
        self.assertAlmostEqual(sum(table.weight for table in tables.values()), 1.0)
        for name, table in usual.items():
            self.assertAlmostEqual(tables.pop(name).weight, table.weight / 2)
        for table, seats, weight in zip(tables.values(), (5, 3), (0.2, 0.3)):
            self.assertAlmostEqual(table.weight, weight)
            self.assertEqual(table.codes.count(LEARNER), 6 - seats)
            self.assertEqual(sum(code in train_module.STRANGER_SLOTS for code in table.codes), seats)
        with tempfile.TemporaryDirectory() as name:
            learner = Trainer(config, Path(name), resume=False)
            self.assertEqual(set(learner.players), {LEARNER, *train_module.SNAPSHOT_SLOTS})
            answer, asked = learner.strangers.answer, []

            def answers(features, who):
                table, place = who.numpy() // 5, who.numpy() % 5
                np.testing.assert_array_equal(learner.simulator.policy[table], place + 7)
                np.testing.assert_array_equal(learner.simulator.features[table], features.numpy())
                asked.append(np.isin(learner.simulator.policy, train_module.STRANGER_SLOTS).sum())
                self.assertEqual(len(who), asked[-1])
                return answer(features, who)

            with mock.patch.object(learner.strangers, "answer", answers):
                learner.collect()
            # Now and then all of those who play are of the other tables.
            self.assertGreater(sum(asked), 100)
            self.assertEqual(learner.simulator.illegal_actions, 0)
            with contextlib.redirect_stdout(io.StringIO()):
                learner.run(until_rows=5 * config.rows_per_iteration)
            log = (Path(name) / "metrics.jsonl").read_text(encoding="utf-8")
            last = json.loads(log.splitlines()[-1])
            self.assertLessEqual({"gain_past", "gain_people_5", "gain_people_3"}, set(last))

    def test_every_copy_can_play_and_learn_with_the_river_rule(self) -> None:
        config = dataclasses.replace(
            self.CONFIG,
            river_rule=RULES[1],
            magnet=0.02,
            autocast=False,
            rows_per_iteration=8192,
            minibatch=512,
            epochs=1,
            max_gradient_norm=1.0e9,
        )
        with tempfile.TemporaryDirectory() as name:
            trainer = Trainer(config, Path(name), resume=False)
            names = trainer.simulator.feature_names
            # It has learned something, so its average is not what it plays.
            with contextlib.redirect_stdout(io.StringIO()):
                trainer.run(until_rows=2 * 8192)
            # The rule acts in few decisions of a policy this new: those, and a few others. The
            # hands of the first batch may have begun before the policy learned.
            trainer.collect()
            rows = trainer.collect()
            ruled = forbidden_folds(names, RULES[1])(torch.from_numpy(rows.features))[1].numpy()
            self.assertGreater(ruled.sum(), 5)
            kept = np.concatenate((np.flatnonzero(ruled), np.flatnonzero(~ruled)[:20]))
            rows = Rows(*(getattr(rows, column.name)[kept] for column in dataclasses.fields(Rows)))
            features = torch.from_numpy(rows.features)
            no_fold = forbidden_folds(names, RULES[1])(features)[1]
            self.assertEqual(int(no_fold.sum()), ruled.sum())
            self.assertFalse(np.any(rows.action[no_fold.numpy()] == FOLD))
            allowed = features[:, -ACTION_COUNT:] != 0
            allowed[no_fold, FOLD] = False
            action = torch.from_numpy(rows.action.astype(np.int64))[:, None]

            def chances(network: Policy) -> torch.Tensor:
                logits = network.tower(features.float() * INPUT_SCALE)
                return logits.masked_fill(~allowed, -torch.inf).softmax(dim=-1)

            with torch.no_grad():
                played = chances(trainer.policy).gather(1, action)[:, 0]
                np.testing.assert_allclose(played, np.exp(rows.log_probability), rtol=1e-5)
                np.testing.assert_allclose(
                    trainer._log_average(features).exp(), chances(trainer.average), atol=1e-6
                )
                for slot, network in trainer.rivals.items():
                    answers = trainer.players[slot](features)
                    self.assertTrue(torch.all(answers[no_fold, FOLD] == ILLEGAL_LOGIT))
                    np.testing.assert_allclose(
                        answers.softmax(dim=-1), chances(network), atol=1e-6
                    )

            # One step on all the decisions, against the same loss written out from the
            # probabilities: the policy is the one that played, so its ratios are one.
            weights = np.random.default_rng(3).normal(size=len(rows)).astype(np.float32)
            anchor = chances(trainer.average).detach()
            share = trainer._progress_share()
            entropy_weight = config.entropy * (config.final_entropy / config.entropy) ** share
            now = chances(trainer.policy)
            gain = now.gather(1, action)[:, 0] / played * torch.from_numpy(weights)
            surprise = torch.where(allowed, now.clamp_min(1e-30).log(), 0.0)
            entropy = -(now * surprise).sum(dim=-1)
            away = (now * (surprise - torch.where(allowed, anchor.clamp_min(1e-30).log(), 0.0))).sum(-1)
            loss = -gain.mean() - entropy_weight * entropy.mean() + config.magnet * away.mean()
            expected = torch.autograd.grad(loss, list(trainer.policy.parameters()))
            trainer.config = dataclasses.replace(config, minibatch=len(rows))
            metrics = trainer._improve_policy(rows, weights)
            self.assertEqual(metrics["clipped"], 0.0)
            self.assertLess(abs(metrics["kl"]), 1e-6)
            self.assertAlmostEqual(metrics["entropy"], entropy.mean().item(), places=5)
            for weight, slope in zip(trainer.policy.parameters(), expected):
                largest = float(slope.abs().max())
                np.testing.assert_allclose(weight.grad, slope, atol=1e-3 * largest + 1e-7)

    def test_a_target_can_play_with_the_river_rule(self) -> None:
        # The runs made when there was only one rule say no more than that.
        for old, rule in ((True, RULES[0]), (False, "")):
            self.assertEqual(TrainConfig(target_river_rule=old).target_river_rule, rule)
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG,
                against=str(directory / "target" / "checkpoint.pt"),
                target_river_rule=RULES[1],
            )
            rival = Trainer(config, directory / "rival", resume=False)
            names = list(rival.simulator.feature_names)
            # The river, one opponent who bet two pots, and a hand that beats 85 % of all.
            row = torch.zeros(1, len(names), dtype=torch.uint8)
            row[0, -ACTION_COUNT:] = 1
            for feature, value in {
                "street[3]": 255,
                "live_opponents[0]": 255,
                "to_call_log[0]": 90,
                "pot_odds[0]": round(255 * 2 / 5),
                "strength[0]": round(255 * 0.85),
            }.items():
                row[0, names.index(feature)] = value
            with torch.inference_mode():
                for slot, network in rival.rivals.items():
                    self.assertNotEqual(network(row)[0, FOLD].item(), ILLEGAL_LOGIT)
                    self.assertEqual(rival.players[slot](row)[0, FOLD].item(), ILLEGAL_LOGIT)
                # Whoever learns against it folds whatever it likes.
                self.assertNotEqual(rival.players[LEARNER](row)[0, FOLD].item(), ILLEGAL_LOGIT)
            trained = self.train(directory / "rival", config)
            self.assertGreater(trained.progress.iteration, 0)
            again = Trainer(config, directory / "rival", resume=True)
            self.assertEqual(again.config.target_river_rule, RULES[1])

    def test_a_target_can_make_the_small_bet(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG, against=str(directory / "target" / "checkpoint.pt"), target_small_bet=True
            )
            rival = Trainer(config, directory / "rival", resume=False)
            simulator, step, checks = rival.simulator, rival.simulator.step, []
            # At every other table somebody has already raised that bet twice.
            twice = np.arange(simulator.tables) % 2 == 1
            simulator.punished = (twice * reads.RAISES_TO_STOP).astype(np.uint8)

            def seen(actions, *rest):
                where = reads.worth_a_small_bet(people.Look(torch.from_numpy(simulator.features))).numpy()
                for target in (True, False):
                    these = where & ((simulator.policy > LEARNER) if target else (simulator.policy == LEARNER))
                    checks.extend((target, *pair) for pair in zip(twice[these], actions[these] == people.CALL))
                return step(actions, *rest)

            with mock.patch.object(simulator, "step", seen):
                for _ in range(4):
                    rival.collect()
        for target, stopped in itertools.product((True, False), repeat=2):
            there = [check for *who, check in checks if who == [target, stopped]]
            self.assertGreater(len(there), 20)
            # Nobody else makes it, not even the one that learns.
            self.assertEqual(any(there), stopped or not target)

    def test_a_target_can_see_deep_hands_as_others(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            against = str(directory / "target" / "checkpoint.pt")
            config = dataclasses.replace(
                self.CONFIG, against=against, cash=True, seats="2", random_start=1.0,
                target_deep_patch=True,
            )
            with mock.patch.object(train_module, "Simulator", wraps=Simulator) as made:
                rival = Trainer(config, directory / "rival", resume=False)
            self.assertEqual(made.call_args.kwargs["deep_patch"], train_module.SNAPSHOT_SLOTS)
            self.assertFalse(made.call_args.kwargs["full_table"])
            simulator = rival.simulator
            deep = {LEARNER: 0, 1: 0}
            for _ in range(3):
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                other = torch.stack([look.seen("rival_stack_log", which=seat) for seat in range(5)])
                in_play = look.seen("stack_log").minimum(other.amax(dim=0)).numpy()
                for code in deep:
                    here = in_play[simulator.policy == code]
                    self.assertGreater(len(here), 0)
                    deep[code] += int((here > SimulatorTests.in_blinds(75)).sum())
                rival.collect()
            # The one that learns sees all that it plays for, and the target, never so much.
            self.assertGreater(deep[LEARNER], 10)
            self.assertEqual(deep[1], 0)
            self.assertEqual(simulator.illegal_actions, 0)

            # Another network for the river would work out there what the program does not.
            for name in ("target_river_policy", "target_turn_policy"):
                with self.assertRaisesRegex(ValueError, "one network plays all the streets"):
                    dataclasses.replace(config, **{name: against})
            with self.assertRaisesRegex(ValueError, "nobody plays as the target"):
                dataclasses.replace(config, cash=False, seats="6", strangers="tipico")

    def test_a_target_can_see_its_table_as_one_of_six(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            against = str(directory / "target" / "checkpoint.pt")
            config = dataclasses.replace(
                self.CONFIG, against=against, cash=True, seats="2,3", random_start=1.0,
                target_full_table=True,
            )
            rival = Trainer(config, directory / "rival", resume=False)
            simulator, missing = rival.simulator, {LEARNER: set(), 1: set()}
            for _ in range(3):
                look = people.Look(torch.from_numpy(simulator.features.copy()))
                dealt = torch.stack([look.flag("rival_dealt", which=seat) for seat in range(5)])
                for code, seen in missing.items():
                    seen.update(dealt.sum(0)[torch.from_numpy(simulator.policy == code)].tolist())
                rival.collect()
            # One or two against whoever learns, and one or the five of a full table to the target.
            self.assertEqual(missing, {LEARNER: {1, 2}, 1: {1, 5}})
            self.assertEqual(simulator.illegal_actions, 0)

            for name in ("target_river_policy", "target_turn_policy"):
                with self.assertRaisesRegex(ValueError, "one network plays all the streets"):
                    dataclasses.replace(config, **{name: against})
            with self.assertRaisesRegex(ValueError, "nobody plays a tournament"):
                dataclasses.replace(config, cash=False)

    def test_a_target_can_have_another_network_for_people(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            bot, river, other = (
                self.train(directory / title, dataclasses.replace(self.CONFIG, seed=seed))
                for title, seed in (("bot", 1), ("river", 2), ("other", 3))
            )
            config = dataclasses.replace(
                self.CONFIG,
                against=str(directory / "bot" / "checkpoint.pt"),
                target_river_policy=str(directory / "river" / "checkpoint.pt"),
                target_people_policy=str(directory / "other" / "checkpoint.pt"),
            )
            rival = Trainer(config, directory / "rival", resume=False)
            self.assertTrue(self.same(rival.policy, bot.average))
            features = torch.from_numpy(rival.collect().features)
            rival.save_checkpoint()
            for title in ("bot", "river", "other"):
                self.train(directory / title, self.CONFIG, resume=True)
            again = Trainer(config, directory / "rival", resume=True)
            duels = river_duels(rival.simulator.feature_names)(features)
            # So soon nobody is surely like people, so here it is enough not to have been seen.
            with mock.patch.object(reads, "LEAST", 0.301), torch.inference_mode():
                only = reads.only_people_left(people.Look(features))
                for there in (duels, only & ~duels, ~only & ~duels):
                    self.assertTrue(there.any())
                for trainer, slot in itertools.product((rival, again), rival.rivals):
                    logits = trainer.players[slot](features)
                    for there, network in (
                        (duels, river), (only & ~duels, other), (~only & ~duels, bot)
                    ):  # fmt: skip
                        self.assertTrue(torch.equal(logits[there], network.average(features[there])))
            with self.assertRaisesRegex(ValueError, "has no rule for the river"):
                dataclasses.replace(config, target_river_rule=RULES[1])

    def test_a_target_can_have_another_network_for_the_river(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            bot, river, turn = (
                self.train(directory / title, dataclasses.replace(self.CONFIG, seed=seed))
                for title, seed in (("bot", 1), ("river", 2), ("turn", 3))
            )
            config = dataclasses.replace(
                self.CONFIG,
                against=str(directory / "bot" / "checkpoint.pt"),
                target_river_policy=str(directory / "river" / "checkpoint.pt"),
                target_turn_policy=str(directory / "turn" / "checkpoint.pt"),
                target_river_rule=RULES[1],
            )
            rival = Trainer(config, directory / "rival", resume=False)
            self.assertTrue(self.same(rival.policy, bot.average))
            features = torch.from_numpy(rival.collect().features)
            names = list(rival.simulator.feature_names)
            alone = features[:, names.index("live_opponents[0]")] > 0
            turns, duels = (
                alone & (features[:, names.index(f"street[{street}]")] > 0) for street in (2, 3)
            )
            others = ~(turns | duels)
            self.assertTrue(turns.any() and duels.any() and others.any())
            # It keeps facing the same three when the runs they come from go on.
            rival.save_checkpoint()
            for title in ("bot", "river", "turn"):
                self.train(directory / title, self.CONFIG, resume=True)
            again = Trainer(config, directory / "rival", resume=True)
            with torch.inference_mode():
                ruled = with_rule(river.average, names, RULES[1])
                for trainer, slot in itertools.product((rival, again), rival.rivals):
                    logits = trainer.players[slot](features)
                    self.assertTrue(torch.equal(logits[duels], ruled(features[duels])))
                    self.assertTrue(torch.equal(logits[turns], turn.average(features[turns])))
                    self.assertTrue(torch.equal(logits[others], bot.average(features[others])))

    def test_in_self_play_others_can_play_the_river_and_the_turn_and_teach_them(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            river = self.train(directory / "river", self.CONFIG)
            # One of them nearly always calls, and the other one hardly ever folds.
            turn = Policy(river.spec)
            with torch.no_grad():
                river.average.tower[-1].bias[people.CALL] += 4.0
                turn.tower[-1].bias[people.FOLD] -= 4.0
            river.save_checkpoint()
            torch.save(turn.state_dict(), directory / "turn.pt")
            config = dataclasses.replace(
                self.CONFIG,
                river_policy=str(directory / "river" / "checkpoint.pt"),
                turn_policy=str(directory / "turn.pt"),
            )
            trainer, twin = (Trainer(config, directory / title, resume=False) for title in "ab")
            rows = trainer.collect()
            features = torch.from_numpy(rows.features)
            names = list(trainer.simulator.feature_names)
            alone = features[:, names.index("live_opponents[0]")] > 0
            turns, duels = (
                alone & (features[:, names.index(f"street[{street}]")] > 0) for street in (2, 3)
            )
            others = ~(turns | duels)
            self.assertTrue(turns.any() and duels.any() and others.any())
            # All copies of the network play as they do there, and as themselves elsewhere.
            with torch.inference_mode():
                for slot, network in {LEARNER: trainer.policy, **trainer.rivals}.items():
                    logits = trainer.players[slot](features)
                    self.assertTrue(torch.equal(logits[duels], river.average(features[duels])))
                    self.assertTrue(torch.equal(logits[turns], turn(features[turns])))
                    self.assertTrue(torch.equal(logits[others], network(features[others])))
            # What was won where they played changes nothing in what it learns.
            weights = np.random.default_rng(1).normal(size=len(rows)).astype(np.float32)
            elsewhere = np.where((turns | duels).numpy(), 5.0 - weights, weights)
            trainer._improve_policy(rows, weights)
            twin.random = np.random.default_rng(config.seed)
            twin._improve_policy(rows, elsewhere.astype(np.float32))
            self.assertTrue(self.same(trainer.policy, twin.policy))
            # There it copies them, and it is the only thing that it does.
            quick = dataclasses.replace(config, learning_rate=3e-3, final_learning_rate=3e-3)
            pupil = Trainer(quick, directory / "pupil", resume=False)
            with contextlib.redirect_stdout(io.StringIO()):
                pupil.run(until_rows=20 * config.rows_per_iteration)
            log = (directory / "pupil" / "metrics.jsonl").read_text(encoding="utf-8")
            apart = [json.loads(line)["from_teachers"] for line in log.splitlines()]
            self.assertLess(np.mean(apart[-5:]), 0.6 * apart[0])

    def test_a_rival_logs_every_hand_that_it_decided_something_in(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG, against=str(directory / "target" / "checkpoint.pt")
            )
            rival = Trainer(config, directory / "rival", resume=False)
            hands = []
            collect = rival.collect

            def counted():
                rows = collect()
                hands.append((int(rows.last.sum()), float(rows.result[rows.last > 0].sum())))
                return rows

            with mock.patch.object(rival, "collect", counted):
                with contextlib.redirect_stdout(io.StringIO()):
                    rival.run(until_rows=5 * 2048 + 2048)
            log = (directory / "rival" / "metrics.jsonl").read_text().splitlines()
            told = [row for row in map(json.loads, log) if "by_players" in row]
            self.assertEqual([row["iteration"] for row in told], [5])
            for title in ("by_players", "by_stack"):
                groups = told[0][title].values()
                self.assertEqual(sum(row["hands"] for row in groups), sum(n for n, _ in hands[:5]))
                total = sum(row["hands"] * row["gain"] for row in groups)
                self.assertAlmostEqual(total, sum(gain for _, gain in hands[:5]), delta=1.0)

    @staticmethod
    def same(one: Policy, other: Policy) -> bool:
        return all(map(torch.equal, one.parameters(), other.parameters()))

    def test_an_interrupted_run_can_go_on(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            trainer = Trainer(self.CONFIG, directory, resume=False)

            def learn(rows):
                if trainer.progress.iteration == 2:
                    raise KeyboardInterrupt
                return Trainer.learn(trainer, rows)

            with mock.patch.object(trainer, "learn", learn):
                with contextlib.redirect_stdout(io.StringIO()):
                    trainer.run(1.0)
            again = Trainer(self.CONFIG, directory, resume=True)
            self.assertEqual(again.progress.iteration, 2)
            self.assertTrue(self.same(again.average, trainer.average))

    def test_an_interrupted_save_keeps_the_last_one(self) -> None:
        def save(_state, path):
            Path(path).write_bytes(b"half a file")
            raise KeyboardInterrupt

        with tempfile.TemporaryDirectory() as name:
            path = Path(name, "checkpoint.pt")
            Trainer._write({"iteration": 1}, path)
            with mock.patch.object(torch, "save", save), self.assertRaises(KeyboardInterrupt):
                Trainer._write({"iteration": 2}, path)
            self.assertEqual(Trainer._read(path), {"iteration": 1})

    def test_a_run_stops_at_a_total_of_decisions(self) -> None:
        with tempfile.TemporaryDirectory() as name, contextlib.redirect_stdout(io.StringIO()):
            Trainer(self.CONFIG, Path(name), resume=False).run(until_rows=1)
            again = Trainer(self.CONFIG, Path(name), resume=True)
            again.run(until_rows=again.progress.rows)
            self.assertEqual(again.progress.iteration, 1)
            again.run(until_rows=again.progress.rows + 1)
            self.assertEqual(again.progress.iteration, 2)

    def test_a_magnet_keeps_the_policy_near_its_average(self) -> None:
        distances = []
        for magnet in (0.0, 1000.0):
            with tempfile.TemporaryDirectory() as name:
                config = dataclasses.replace(
                    self.CONFIG, magnet=magnet, learning_rate=1e-3, average_decay=0.0
                )
                trainer = Trainer(config, Path(name), resume=False)
                rows = trainer.collect()
                before = trainer._log_average(torch.from_numpy(rows.features))
                trainer.learn(rows)
                after = trainer.policy(torch.from_numpy(rows.features)).log_softmax(dim=-1).detach()
                legal = train_module.legal_mask(torch.from_numpy(rows.features))
                distance = (after.exp() * (after - before)).masked_fill(~legal, 0.0)
                distances.append(float(distance.sum(dim=-1).mean()))
        self.assertLess(distances[1], 0.5 * distances[0])

    def test_the_average_of_versions_can_go_on_training(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            trained = self.train(directory / "run", self.CONFIG)
            versions = []
            for scale in (0.0, 1.0):
                state = {key: value * scale for key, value in trained.average.state_dict().items()}
                versions.append(directory / f"{scale}.pt")
                torch.save(state, versions[-1])
            for width in (None, 24):
                output = directory / f"average-{width}"
                with contextlib.redirect_stdout(io.StringIO()):
                    distil(
                        directory / "run" / "checkpoint.pt", versions, output, decisions=20_000,
                        width=width, minibatch=256, tables=64, threads=1,
                    )
                config = TrainConfig(**json.loads((output / "run.json").read_text(encoding="utf-8"))["config"])
                self.assertEqual(config.policy_width, width or 16)
                again = self.train(output, config, resume=True)
                self.assertGreater(again.progress.iteration, trained.progress.iteration)

    def test_every_version_of_an_average_plays_as_much(self) -> None:
        versions = [Path(f"{index}.pt") for index in range(25)]
        deck = dealt(versions, np.random.default_rng(1))
        drawn = [next(deck) for _ in range(6 * 58)]
        times = [drawn.count(version) for version in versions]
        self.assertLessEqual(max(times) - min(times), 1)
        self.assertNotEqual(drawn[:25], drawn[25:50])

    def test_the_average_can_learn_the_river_rule(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            # By decisions and not by time: what a busy machine leaves half learned may play so
            # that the rule has nothing to say in the end. And enough of them for it to say much.
            trained = Trainer(self.CONFIG, directory / "run", resume=False)
            with contextlib.redirect_stdout(io.StringIO()):
                trained.run(until_rows=1)
            version = directory / "version.pt"
            torch.save(trained.average.state_dict(), version)
            settings = {"decisions": 160_000, "minibatch": 256, "tables": 64, "threads": 1}
            start = directory / "run" / "checkpoint.pt"
            with self.assertRaisesRegex(ValueError, "without the rule"):
                distil(start, [version], directory / "no", river_bets=0.5, **settings)
            written = io.StringIO()
            with contextlib.redirect_stdout(written):
                distil(
                    start, [version], directory / "rule", river_rule=RULES[0], rule_weight=5.0,
                    river_bets=0.9, **settings,
                )
            last = json.loads(written.getvalue().splitlines()[-1])
            # Bets made for practice are answered, and nobody is made to do what is illegal.
            self.assertGreater(last["answers_to_big_bets"], 0.0)
            self.assertLessEqual(last["folds_against_the_rule"], 1.0)
            self.assertTrue((directory / "rule" / "checkpoint.pt").is_file())

    def test_options_that_would_be_ignored_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaisesRegex(SystemExit, "say when to stop"):
                call(train_module, "--run-directory", name)
            command = [train_module, "--minutes", 1, "--run-directory", name]
            with self.assertRaisesRegex(SystemExit, "no run to continue"):
                call(*command, "--resume")
            with self.assertRaisesRegex(SystemExit, "needs --against"):
                call(*command, "--target-minimum-probability", 0.02)
            with self.assertRaisesRegex(SystemExit, "--target-river-rule needs --against"):
                call(*command, "--target-river-rule", RULES[0])
            with self.assertRaisesRegex(SystemExit, "--target-river-policy needs --against"):
                call(*command, "--target-river-policy", "x.pt")
            for option in (("--seats", "2"), ("--target-small-bet",)):
                with self.assertRaisesRegex(SystemExit, f"{option[0]} needs --against"):
                    call(*command, *option)
            with self.assertRaisesRegex(SystemExit, "--river-rule is for self-play"):
                call(*command, "--against", "x.pt", "--river-rule", RULES[0])
            for option in ("--entropy", "--odd-sizes"):
                with self.assertRaisesRegex(SystemExit, "--against settles"):
                    call(*command, "--against", "x.pt", option, 0.1)
            Path(name, "checkpoint.pt").touch()
            Path(name, "run.json").write_text('{"config": {"against": "x.pt"}}')
            with self.assertRaisesRegex(SystemExit, "--against settles"):
                call(*command, "--resume", "--entropy", 0.1)
            with self.assertRaisesRegex(SystemExit, "already holds a run"):
                call(*command)
            for option in (("--against", "x.pt"), ("--cash",), ("--ante-share", 0.5)):
                with self.assertRaisesRegex(SystemExit, "keeps its target"):
                    call(*command, "--resume", *option)

    def test_settings_that_cannot_work_are_refused(self) -> None:
        for setting in ({"final_entropy": 0.0}, {"snapshot_limit": 2}, {"snapshot_every": 0}):
            with self.assertRaises(ValueError):
                TrainConfig(**setting)
        for seats in ("1", "2,7"):
            with self.assertRaisesRegex(ValueError, "begin with 2 to 6 players"):
                TrainConfig(against="x.pt", seats=seats)
        with self.assertRaisesRegex(ValueError, "the strangers are flexible"):
            TrainConfig(against="x.pt", strangers="nadie")
        for setting in ({"cash": True}, {"seats": "2,3"}, {"target_small_bet": True}):
            with self.assertRaisesRegex(ValueError, "nobody plays as the target"):
                TrainConfig(against="x.pt", strangers="flexible", **setting)
        for setting, wrong in (
            ({"strangers": "flexible"}, "a share of the tables, not all"),
            ({"strangers": "flexible", "strangers_share": 1.0}, "a share of the tables, not all"),
            ({"strangers": "flexible", "strangers_share": 0.5, "against": "x.pt"}, "at all the tables"),
            ({"strangers_share": 0.5}, "of which kind they are"),
        ):
            with self.assertRaisesRegex(ValueError, wrong):
                TrainConfig(**setting)
        with self.assertRaisesRegex(ValueError, "is for self-play"):
            TrainConfig(against="x.pt", league="a.pt,b.pt,c.pt")
        for street in ("river", "turn"):
            with self.assertRaisesRegex(ValueError, "not those of self-play"):
                TrainConfig(against="x.pt", **{f"{street}_policy": "a.pt"})
        with self.assertRaisesRegex(ValueError, "a rule or another network"):
            TrainConfig(river_rule=RULES[0], river_policy="a.pt")
        with self.assertRaisesRegex(ValueError, "at least 3 different rivals"):
            TrainConfig(league="a.pt,b.pt,a.pt")
        with self.assertRaisesRegex(ValueError, "a league play tournaments"):
            TrainConfig(league="a.pt,b.pt,c.pt", cash=True)


@unittest.skipIf(onnxruntime is None, "the export needs onnx and onnxruntime")
class ExportTests(unittest.TestCase):
    def test_onnx_runtime_is_told_to_report_nothing(self) -> None:
        environment = {k: v for k, v in os.environ.items() if k != "ORT_DISABLE_TELEMETRY"}
        program = "import os, pokerlab_training; print(os.environ['ORT_DISABLE_TELEMETRY'])"
        answer = subprocess.run(
            [sys.executable, "-c", program],
            cwd=TRAINING_ROOT,
            env=environment,
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(answer.stdout.strip(), "1")

    def test_graph_plays_like_the_network(self) -> None:
        from pokerlab_training.selfplay.export import build_graph, compare

        torch.manual_seed(2)
        policy, positions = Policy(SPEC).eval(), _positions(200)
        with torch.no_grad():
            policy.tower[-1].weight.mul_(50.0)
        model = build_graph(policy).SerializeToString(deterministic=True)
        self.assertEqual(model, build_graph(policy).SerializeToString(deterministic=True))
        parity = compare(policy, model, positions)
        self.assertTrue(parity["parity_passed"], parity)
        self.assertEqual(parity["positions"], len(positions))

        # The comparison has to notice weights that are only slightly different.
        with torch.no_grad():
            policy.tower[-1].bias[1] += 0.01
        self.assertFalse(compare(policy, model, positions)["parity_passed"])

    def test_graph_never_offers_an_illegal_action(self) -> None:
        from pokerlab_training.selfplay.export import build_graph

        positions = _positions(64)
        model = build_graph(Policy(SPEC)).SerializeToString()
        session = onnxruntime.InferenceSession(model, providers=["CPUExecutionProvider"])
        (logits,) = session.run(["logits"], {"features": positions})
        illegal = positions[:, -ACTION_COUNT:] == 0
        self.assertTrue(np.all(logits[illegal] == np.float32(ILLEGAL_LOGIT)))

    def test_the_manifest_asks_for_the_rules_only_if_told(self) -> None:
        from pokerlab_training.selfplay import export as module

        def first_decisions(_: Policy, simulator: Simulator, count: int) -> np.ndarray:
            return simulator.features[:count].copy()

        torch.manual_seed(5)
        spec = dataclasses.replace(SPEC, feature_count=len(feature_names()))
        state = {
            "spec": spec.to_json(),
            "average": Policy(spec).state_dict(),
            "layout_sha256": layout_sha256(),
            "progress": {"iteration": 1, "rows": 1, "seconds": 1.0},
            "config": {"seed": 1},
        }
        manifests, plan = {}, recognise.Named("app", Plan())
        copies = Plan(copied=(0.05, 0.2), recognised=True)
        copies = recognise.Named("app", copies, ("normal", people.CROWD), remembers=True)
        usual = {name: [0.4] * 7 for name in (recognise.BOT, "normal", *people.crowd(2))}
        read = Plan(copied=(0.0, 0.6))
        read = recognise.Named("app", read, ("normal",), strong=recognise.READ, roughly=True)
        with (
            tempfile.TemporaryDirectory() as folder,
            mock.patch.object(module, "real_positions", first_decisions),
        ):
            torch.save(state, Path(folder) / "checkpoint.pt")
            for name, rules in {
                "none": {},
                "river": {"river_rule": RULES[0]},
                "both": {"river_rule": RULES[0], "absent_rule": absent_rule.RULE},
                "plan": {"river_plan": plan},
                "copies": {"river_plan": copies, "usual": usual},
                "reads": {"river_plan": read, "small_bet": reads.SMALL_BET},
            }.items():
                path = module.export(
                    Path(folder) / "checkpoint.pt",
                    Path(folder) / name,
                    agent_id="tiny",
                    description="untrained",
                    positions=64,
                    **rules,
                )
                manifests[name] = json.loads(path.read_text(encoding="utf-8"))
                # The network is the same, and what nobody asks for is not even named.
                if "river_plan" in rules:
                    asked, known = river_solve.for_the_app(
                        rules["river_plan"], rules.pop("usual", None)
                    )
                    rules |= {"river_plan": asked}
                    if known:
                        content = path.with_name("tiny.people.json").read_bytes()
                        self.assertEqual(json.loads(content), known)
                        asked["copies"]["people_file"] = "tiny.people.json"
                        asked["copies"]["people_sha256"] = hashlib.sha256(content).hexdigest()
                self.assertEqual(manifests[name], manifests["none"] | rules)
                self.assertEqual(path.with_name("tiny.people.json").exists(), name == "copies")
            # The next bot is exported beside this one and takes its place.
            for name, lost in {
                "river": "--river-rule",
                "both": "--river-rule and --absent-rule",
                "plan": "--river-plan",
                "reads": "--small-bet and --river-plan",
            }.items():
                before = sorted(Path(folder, name).iterdir())
                with self.assertRaisesRegex(ValueError, f"plays with {lost}, and this one"):
                    module.export(
                        Path(folder) / "checkpoint.pt",
                        Path(folder) / name,
                        agent_id="tiny_v2",
                        description="untrained",
                        positions=64,
                    )
                self.assertEqual(sorted(Path(folder, name).iterdir()), before)
        rules = {"river_rule", "absent_rule", "small_bet", "river_plan"}
        self.assertFalse(rules & set(manifests["none"]))


if __name__ == "__main__":
    unittest.main()
