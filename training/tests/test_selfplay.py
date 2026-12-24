"""Self-play pieces that do not need the compiled simulator."""

from __future__ import annotations

from pathlib import Path
import sys
import unittest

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

from pokerlab_training.selfplay.network import (  # noqa: E402
    ACTION_COUNT,
    ILLEGAL_LOGIT,
    Critic,
    NetworkSpec,
    Policy,
)
from pokerlab_training.selfplay.train import hand_advantages  # noqa: E402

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
