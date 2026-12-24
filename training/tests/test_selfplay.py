"""Self-play pieces that do not need the compiled simulator."""

from __future__ import annotations

import pytest

np = pytest.importorskip("numpy")
torch = pytest.importorskip("torch")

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


@pytest.mark.parametrize("trace", [0.0, 0.9, 1.0])
def test_hand_advantages_match_the_textbook_recursion(trace: float) -> None:
    random = np.random.default_rng(3)
    for _ in range(50):
        lengths = random.integers(1, 9, size=random.integers(1, 40))
        last = np.concatenate([np.eye(1, size, size - 1, dtype=np.uint8)[0] for size in lengths])
        result = np.repeat(random.normal(size=len(lengths)), lengths).astype(np.float32)
        values = random.normal(size=len(last)).astype(np.float32)
        expected = _slow_advantages(values, result, last, trace)
        np.testing.assert_allclose(
            hand_advantages(values, result, last, trace), expected, atol=1e-5
        )


def test_full_trace_recovers_result_minus_value() -> None:
    values = np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float32)
    result = np.array([7.0, 7.0, 7.0, -1.0], dtype=np.float32)
    last = np.array([0, 0, 1, 1], dtype=np.uint8)
    np.testing.assert_allclose(
        hand_advantages(values, result, last, 1.0), [6.0, 5.0, 4.0, -5.0]
    )


def test_policy_never_offers_an_illegal_action() -> None:
    torch.manual_seed(1)
    features = torch.randint(0, 256, (64, SPEC.feature_count), dtype=torch.uint8)
    features[:, -ACTION_COUNT:] = 255 * torch.randint(0, 2, (64, ACTION_COUNT), dtype=torch.uint8)
    features[:, -ACTION_COUNT + 1] = 255
    logits = Policy(SPEC)(features)
    legal = features[:, -ACTION_COUNT:] != 0
    assert torch.all(logits[~legal] == ILLEGAL_LOGIT)
    assert torch.all(logits.softmax(-1)[~legal] == 0.0)
    assert torch.all(logits[legal].abs() < 10.0)


def test_policy_cannot_see_the_critics_inputs() -> None:
    policy, critic = Policy(SPEC), Critic(SPEC)
    assert policy.tower[0].in_features == SPEC.feature_count
    assert critic.tower[0].in_features == SPEC.feature_count + SPEC.privileged_count
