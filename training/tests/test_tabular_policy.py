import unittest

from training.tools.train_tabular_policy import _hand_category, state_key


class TabularPolicyTests(unittest.TestCase):
    def test_preflop_key_is_stable(self):
        observation = {"hero_hole_cards": [12, 11], "board": [], "street": "preflop", "acting_seat": 2, "button": 5, "big_blind": 20, "to_call": 40, "players": [{"stack": 1000}] * 6}
        self.assertEqual(state_key(observation), "preflop|r14:13:1:0|s7|c2|p3")

    def test_postflop_category_uses_public_board(self):
        self.assertEqual(_hand_category([12, 25, 38, 51, 0]), 7)


if __name__ == "__main__":
    unittest.main()
