import json
import tempfile
import unittest
from pathlib import Path

from training.tools.train_tabular_policy import _hand_category, _load_stats, state_key


class TabularPolicyTests(unittest.TestCase):
    def test_preflop_key_is_stable(self):
        observation = {"hero_hole_cards": [12, 11], "board": [], "street": "preflop", "acting_seat": 2, "button": 5, "big_blind": 20, "to_call": 40, "players": [{"stack": 1000}] * 6}
        self.assertEqual(state_key(observation), "preflop|r14:13:1:0|s7|c2|p3")

    def test_postflop_category_uses_public_board(self):
        self.assertEqual(_hand_category([12, 25, 38, 51, 0]), 7)

    def test_legacy_artifact_can_resume_without_inventing_samples(self):
        artifact = {
            "trained": True,
            "seed": 7,
            "tournaments": 12,
            "states": {
                "state": {
                    "action_id": 2,
                    "mean_return": 0.5,
                    "samples": 4,
                }
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "policy.json"
            path.write_text(json.dumps(artifact))
            sums, counts, completed = _load_stats(path, 7)
        self.assertEqual(completed, 12)
        self.assertEqual(counts[("state", 2)], 4)
        self.assertEqual(sums[("state", 2)], 2.0)


if __name__ == "__main__":
    unittest.main()
