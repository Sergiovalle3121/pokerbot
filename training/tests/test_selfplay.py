"""Self-play training and measuring.

The simulator tests need ``cargo build --release -p poker-sim`` and the strength
table named by ``POKERLAB_STRENGTH_TABLE``; they are skipped without them.
"""

from __future__ import annotations

import contextlib
import dataclasses
import io
import json
import os
from pathlib import Path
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

try:
    import onnx  # noqa: F401
    import onnxruntime
except ImportError:
    onnxruntime = None

from pokerlab_training.selfplay import simulator as simulator_module  # noqa: E402
from pokerlab_training.selfplay import train as train_module  # noqa: E402
from pokerlab_training.selfplay.evaluate import NEVER_BETS, describe, named_path  # noqa: E402
from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    ILLEGAL_LOGIT,
    Critic,
    NetworkSpec,
    Policy,
)
from pokerlab_training.selfplay.publish import (  # noqa: E402
    FIRST_PRIZE,
    measured,
    quick_results,
)
from pokerlab_training.selfplay.simulator import (  # noqa: E402
    IDLE,
    TABLE_ENVIRONMENT_VARIABLE,
    Lineup,
    Simulator,
    SimulatorError,
    find_library,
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


class NetworkTests(unittest.TestCase):
    def test_policy_never_offers_an_illegal_action(self) -> None:
        torch.manual_seed(1)
        features = torch.from_numpy(_positions(64))
        logits = Policy(SPEC)(features)
        legal = features[:, -ACTION_COUNT:] != 0
        self.assertTrue(torch.all(logits[~legal] == ILLEGAL_LOGIT))
        self.assertTrue(torch.all(logits.softmax(-1)[~legal] == 0.0))
        self.assertTrue(torch.all(logits[legal].abs() < 10.0))

    def test_policy_cannot_see_the_critics_inputs(self) -> None:
        policy, critic = Policy(SPEC), Critic(SPEC)
        self.assertEqual(policy.tower[0].in_features, SPEC.feature_count)
        self.assertEqual(
            critic.tower[0].in_features, SPEC.feature_count + SPEC.privileged_count
        )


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

    def test_results_of_another_player_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as name:
            checkpoint, results = Path(name, "checkpoint.pt"), Path(name, "results.json")
            checkpoint.write_bytes(b"weights")
            bot = describe(checkpoint, "average", False, 0.03)
            results.write_text(json.dumps({"player": bot, "results": {"estilos": {}}}))
            self.assertEqual(quick_results(results, bot), {"estilos": {}})

            others = [
                describe(Path(NEVER_BETS), "average", False, 0.03),
                describe(checkpoint, "policy", False, 0.03),
                describe(checkpoint, "average", True, 0.03),
                describe(checkpoint, "average", False, 0.0),
            ]
            checkpoint.write_bytes(b"other weights")
            others.append(describe(checkpoint, "average", False, 0.03))
            for other in others:
                with self.subTest(other), self.assertRaises(SystemExit):
                    quick_results(results, other)

    def test_rivals_of_different_runs_have_different_names(self) -> None:
        names = [
            named_path(text)[0]
            for text in ("runs/a/checkpoint.pt", "runs/b/checkpoint.pt", "runs/a/snapshots/000680.pt")
        ]
        self.assertEqual(names, ["a/checkpoint", "b/checkpoint", "a/000680"])
        self.assertEqual(named_path("Primera=a=b/x.pt"), ("Primera=a", Path("b/x.pt")))


def _simulator_is_ready() -> bool:
    try:
        find_library()
    except SimulatorError:
        return False
    return Path(os.environ.get(TABLE_ENVIRONMENT_VARIABLE, "")).is_file()


@unittest.skipUnless(_simulator_is_ready(), "the simulator is not built")
class SimulatorTests(unittest.TestCase):
    def test_a_library_with_other_arguments_is_refused(self) -> None:
        with mock.patch.object(simulator_module, "INTERFACE_VERSION", 0):
            with self.assertRaisesRegex(SimulatorError, "does not match this package"):
                Simulator([Lineup((0,) * 6)], tables=1, threads=1, seed=1)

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
                self.CONFIG, against=str(directory / "target" / "checkpoint.pt")
            )
            with mock.patch.object(train_module, "Simulator", wraps=Simulator) as simulator:
                rival = Trainer(config, directory / "rival", resume=False)
            # Nobody changes the sizes that the target chooses.
            self.assertEqual(simulator.call_args.kwargs["odd_sizes"], 0.0)
            for network in (rival.policy, *rival.rivals.values()):
                for mine, its in zip(network.parameters(), target.average.parameters()):
                    self.assertTrue(torch.equal(mine, its))
            # And it does not begin by unlearning what the target knows.
            rows = rival.collect()
            self.assertEqual(rival.learn(rows)["entropy_weight"], config.final_entropy)

    def test_rates_that_cannot_decay_are_refused(self) -> None:
        with self.assertRaises(ValueError):
            TrainConfig(final_entropy=0.0)


@unittest.skipIf(onnxruntime is None, "the export needs onnx and onnxruntime")
class ExportTests(unittest.TestCase):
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
