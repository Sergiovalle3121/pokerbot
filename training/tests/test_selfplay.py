"""Self-play training and measuring.

The simulator tests need ``cargo build --release -p poker-sim`` and the variable
``POKERLAB_STRENGTH_TABLE``, which names the strength table; the first run writes
that file. Without them those tests are skipped.
"""

from __future__ import annotations

import contextlib
import dataclasses
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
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
from pokerlab_training.selfplay import evaluate, publish  # noqa: E402

try:
    import onnx  # noqa: F401
    import onnxruntime
except ImportError:
    onnxruntime = None

from pokerlab_training.selfplay import simulator as simulator_module  # noqa: E402
from pokerlab_training.selfplay import train as train_module  # noqa: E402
from pokerlab_training.selfplay.distill import distil  # noqa: E402
from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    ILLEGAL_LOGIT,
    Critic,
    NetworkSpec,
    Policy,
    half_precision,
)
from pokerlab_training.selfplay.publish import FIRST_PRIZE, measured  # noqa: E402
from pokerlab_training.selfplay.river_rule import FOLD, big_river_bets, with_rule  # noqa: E402
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    LEARNER,
    TABLE_ENVIRONMENT_VARIABLE,
    Lineup,
    Simulator,
    SimulatorError,
    find_library,
    layout_sha256,
)
from pokerlab_training.selfplay.train import (  # noqa: E402
    TrainConfig,
    Trainer,
    hand_advantages,
)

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


def call(module: object, *arguments: object) -> str:
    """Runs a command of the package as from a terminal; returns what it prints."""
    printed = io.StringIO()
    with mock.patch.object(sys, "argv", ["command", *map(str, arguments)]):
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(io.StringIO()):
            module.main()
    return printed.getvalue()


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


class RiverRuleTests(unittest.TestCase):
    NAMES = [f"street[{index}]" for index in range(4)] + [
        "live_opponents[0]",
        "live_opponents[1]",
        "to_call_log[0]",
        "pot_odds[0]",
        "strength[0]",
    ]

    def decision(self, **changes: int) -> list[int]:
        """The river, one opponent who bet two pots, and a hand that beats 85 % of all."""
        row = dict.fromkeys(self.NAMES, 0) | {
            "street[3]": 255,
            "live_opponents[0]": 255,
            "to_call_log[0]": 90,
            "pot_odds[0]": round(255 * 2 / 5),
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
        asked, forbidden = big_river_bets(self.NAMES)(features)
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
        logits = with_rule(lambda shown: torch.zeros(len(shown), ACTION_COUNT), self.NAMES)(
            features
        )
        self.assertEqual((logits[:, FOLD] == ILLEGAL_LOGIT).tolist(), forbidden.tolist())
        self.assertTrue(torch.all(logits[:, 1:] == 0.0))

    def test_one_limit_for_every_size_is_also_a_rule(self) -> None:
        rows = [
            self.decision(strength_0=round(255 * 0.61)),
            self.decision(strength_0=round(255 * 0.59)),
            self.decision(strength_0=255, pot_odds_0=round(255 / 3)),
        ]
        asked, forbidden = big_river_bets(self.NAMES, 0.6)(torch.tensor(rows, dtype=torch.uint8))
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
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            model = directory / "bot"
            model.with_suffix(".onnx").write_bytes(b"network")
            about = {
                "training": {"checkpoint_sha256": "ab", "weights": "average"},
                "minimum_probability": 0.03,
            }
            manifest = directory / "bot.manifest.json"
            manifest.write_text(json.dumps(about))
            digests = [
                hashlib.sha256(path.read_bytes()).hexdigest()
                for path in (model.with_suffix(".onnx"), manifest)
            ]
            self.write_protocol(directory / "bot-run", {"model": digests}, [390, 0, 210, 0, 0, 0])
            lag = {"policy_id": "lag"}
            self.write_protocol(directory / "lag-run", lag, [210, 0, 0, 0, 0, 0])

            bot = evaluate.describe("ab", "average", False, 0.03)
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
                evaluate.describe("cd", "average", False, 0.03),
                evaluate.describe("ab", "policy", False, 0.03),
                evaluate.describe("ab", "average", True, 0.03),
                evaluate.describe("ab", "average", False, 0.0),
            ]
            for player in others:
                content = {"player": player, "results": groups}
                (directory / "other.json").write_text(json.dumps(content))
                with self.subTest(player), self.assertRaises(SystemExit):
                    call(publish, *command, "--styles", directory / "other.json")

    def write_protocol(self, directory: Path, backend: dict[str, object], payouts: list[int]) -> None:
        """The smallest output of the evaluator: two blocks of seeds, six seats."""
        directory.mkdir()
        plan = {"master_seed": 1, "seed_blocks_per_lineup": 2, "candidate": {"backend": backend}}
        (directory / "plan.lock.json").write_text(json.dumps({"plan": plan}))
        report = {"promotion": {"label": "experimental"}}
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
            results = json.loads(output.read_text())
        self.assertEqual(results["player"], evaluate.describe(played, "policy", False, 0.03))
        self.assertEqual(results["results"], {"rivales": {"Copia": self.ROW, "Otra": self.ROW}})
        self.assertEqual(limits, [[0.03, 0.01]] * 2)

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
        with Simulator(
            lineups, tables=tables, threads=2, seed=9, collect=False, quota=quota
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

    def test_a_target_can_play_with_the_river_rule(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            self.train(directory / "target", self.CONFIG)
            config = dataclasses.replace(
                self.CONFIG,
                against=str(directory / "target" / "checkpoint.pt"),
                target_river_rule=True,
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
            self.assertTrue(again.config.target_river_rule)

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
                config = TrainConfig(**json.loads((output / "run.json").read_text())["config"])
                self.assertEqual(config.policy_width, width or 16)
                again = self.train(output, config, resume=True)
                self.assertGreater(again.progress.iteration, trained.progress.iteration)

    def test_the_average_can_learn_the_river_rule(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            trained = self.train(directory / "run", self.CONFIG)
            version = directory / "version.pt"
            torch.save(trained.average.state_dict(), version)
            settings = {"decisions": 40_000, "minibatch": 256, "tables": 64, "threads": 1}
            start = directory / "run" / "checkpoint.pt"
            with self.assertRaisesRegex(ValueError, "without the rule"):
                distil(start, [version], directory / "no", river_bets=0.5, **settings)
            written = io.StringIO()
            with contextlib.redirect_stdout(written):
                distil(
                    start, [version], directory / "rule", river_rule=True, rule_weight=5.0,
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
                call(*command, "--target-river-rule")
            for option in ("--entropy", "--odd-sizes"):
                with self.assertRaisesRegex(SystemExit, "--against settles"):
                    call(*command, "--against", "x.pt", option, 0.1)
            Path(name, "checkpoint.pt").touch()
            Path(name, "run.json").write_text('{"config": {"against": "x.pt"}}')
            with self.assertRaisesRegex(SystemExit, "--against settles"):
                call(*command, "--resume", "--entropy", 0.1)
            with self.assertRaisesRegex(SystemExit, "already holds a run"):
                call(*command)
            with self.assertRaisesRegex(SystemExit, "keeps its target"):
                call(*command, "--resume", "--against", "x.pt")

    def test_settings_that_cannot_work_are_refused(self) -> None:
        for setting in ({"final_entropy": 0.0}, {"snapshot_limit": 2}, {"snapshot_every": 0}):
            with self.assertRaises(ValueError):
                TrainConfig(**setting)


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


if __name__ == "__main__":
    unittest.main()
