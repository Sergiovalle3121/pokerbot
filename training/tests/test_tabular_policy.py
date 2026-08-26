import unittest

from training.tools.train_tabular_policy import state_key


class TabularPolicyTests(unittest.TestCase):
    def test_state_key_uses_information_set_and_is_stable(self):
        observation = {
            "hero_hole_cards": [12, 11],
            "street": "preflop",
            "acting_seat": 2,
            "button": 5,
            "big_blind": 20,
            "to_call": 40,
            "players": [{"stack": 1000}] * 6,
        }
        self.assertEqual(state_key(observation), "preflop|14:13:1:0|s7|c2|p3")


if __name__ == "__main__":
    unittest.main()
