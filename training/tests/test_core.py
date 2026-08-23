from __future__ import annotations

from dataclasses import fields, replace
from pathlib import Path
import json
import math
import random
import sys
import unittest

TRAINING_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAINING_ROOT))

from pokerlab_training.action_masking import ActionId, BettingState, legal_actions, masked_probabilities
from pokerlab_training.baselines import BaselineContext, BaselineKind, choose_baseline_action
from pokerlab_training.features import PLAYER_NAMES, SCALAR_NAMES, encode_observation
from pokerlab_training.icm import icm_equities, icm_potential, shape_hand_reward, terminal_centered_reward
from pokerlab_training.inference import sample_masked_action
from pokerlab_training.league import League, LeagueMember, MemberKind
from pokerlab_training.manifest import AgentManifest, classify_evaluation, sha256_file
from pokerlab_training.reward_shaping import TournamentRewardShaper, public_boundary_stacks
from pokerlab_training.schema import FEATURE_SCHEMA_VERSION, Observation, TournamentConfig, assert_no_private_leak


def observation() -> Observation:
    return Observation(
        schema_version=FEATURE_SCHEMA_VERSION,
        tournament_id="test",
        hand_number=1,
        acting_seat=0,
        button_seat=5,
        hero_cards=(0, 13),
        board=(1, 15, 29),
        stacks=(1480, 1470, 1500, 1500, 1500, 1500),
        committed=(20, 30, 0, 0, 0, 0),
        active=(True,) * 6,
        all_in=(False,) * 6,
        pot=50,
        amount_to_call=10,
        min_raise_to=60,
        small_blind=10,
        big_blind=20,
        level_index=0,
        payouts=(390, 210),
    )


class TournamentSchemaTests(unittest.TestCase):
    def test_certified_preset_and_level_boundaries(self) -> None:
        config = TournamentConfig.from_json(TRAINING_ROOT / "configs" / "sng6_regular_65_35_v1.json")
        self.assertEqual(config.level_for_hand(1).big_blind, 20)
        self.assertEqual(config.level_for_hand(12).big_blind, 20)
        self.assertEqual(config.level_for_hand(13).big_blind, 30)
        self.assertEqual(config.level_for_hand(169).big_blind, 16000)
        self.assertEqual(sum(config.payouts), config.entry_fee * config.seats)

    def test_observation_cannot_contain_opponent_cards(self) -> None:
        names = {item.name for item in fields(Observation)}
        self.assertFalse(names & {"opponent_cards", "all_hole_cards", "deck", "rng_state"})
        payload = observation().public_dict()
        assert_no_private_leak(payload)
        payload["deck_order"] = [1, 2, 3]
        with self.assertRaises(ValueError):
            assert_no_private_leak(payload)

    def test_fixed_feature_shapes_are_finite(self) -> None:
        state = BettingState(50, 20, 1480, 10, 60)
        encoded = encode_observation(observation(), legal_actions(state))
        self.assertEqual((len(encoded.cards), len(encoded.scalars), len(encoded.players)), (7, 32, 6))
        self.assertEqual(len(SCALAR_NAMES), 32)
        self.assertEqual(len(PLAYER_NAMES), 8)
        self.assertTrue(all(math.isfinite(value) for value in encoded.scalars))

    def test_features_are_invariant_to_suit_and_seat_permutations(self) -> None:
        base = observation()
        actions = legal_actions(BettingState(50, 20, 1480, 10, 60))
        encoded = encode_observation(base, actions)

        suit_permutation = (2, 0, 3, 1)
        permute_card = lambda card: suit_permutation[card // 13] * 13 + card % 13
        suited = replace(
            base,
            hero_cards=tuple(permute_card(card) for card in base.hero_cards),
            board=tuple(permute_card(card) for card in base.board),
        )
        self.assertEqual(encoded.cards, encode_observation(suited, actions).cards)

        shift = 2
        rotate = lambda values: tuple(values[(seat - shift) % 6] for seat in range(6))
        seated = replace(
            base,
            acting_seat=(base.acting_seat + shift) % 6,
            button_seat=(base.button_seat + shift) % 6,
            stacks=rotate(base.stacks),
            committed=rotate(base.committed),
            active=rotate(base.active),
            all_in=rotate(base.all_in),
        )
        rotated = encode_observation(seated, actions)
        self.assertEqual(encoded.players, rotated.players)
        self.assertEqual(encoded.scalars, rotated.scalars)

    def test_checked_in_agent_manifest_is_strictly_loadable_and_bound_to_model(self) -> None:
        model_path = TRAINING_ROOT.parent / "models" / "ppo_sng6_gru_untrained_smoke_v1.onnx"
        manifest = AgentManifest.from_json(model_path.with_suffix(".manifest.json"))
        self.assertEqual(manifest.model_sha256, sha256_file(model_path))
        self.assertEqual(manifest.artifact_status, "untrained_smoke")
        self.assertFalse(bool(manifest.training.get("trained")))

    def test_candidate_status_requires_explicit_trained_provenance(self) -> None:
        common = dict(
            manifest_version="agent_manifest.v1",
            agent_id="candidate",
            model_format="onnx-fp32",
            model_sha256="0" * 64,
        )
        with self.assertRaisesRegex(ValueError, "training.trained=true"):
            AgentManifest(**common, artifact_status="trained_candidate", training={})
        with self.assertRaisesRegex(ValueError, "verified training checkpoint"):
            AgentManifest(
                **common,
                artifact_status="trained_candidate",
                training={"trained": True},
            )
        with self.assertRaisesRegex(ValueError, "cannot claim"):
            AgentManifest(
                **common,
                artifact_status="untrained_smoke",
                training={"trained": True},
            )


class ActionMaskTests(unittest.TestCase):
    def test_pot_buckets_are_after_call_and_deduplicated(self) -> None:
        actions = legal_actions(BettingState(100, 0, 1000, 20, 60))
        self.assertTrue(actions.mask[ActionId.FOLD])
        self.assertEqual(actions.amounts[ActionId.CHECK_CALL], 20)
        self.assertTrue(actions.mask[ActionId.RAISE_MIN])
        self.assertEqual(actions.amounts[ActionId.RAISE_MIN], 60)
        # 0.33 * (100 + 20), rounded, duplicates the minimum raise and is removed.
        self.assertFalse(actions.mask[ActionId.POT_033])
        self.assertEqual(actions.amounts[ActionId.POT_050], 80)
        self.assertEqual(actions.amounts[ActionId.ALL_IN], 1000)
        legal_raise_amounts = [
            amount for index, amount in enumerate(actions.amounts) if actions.mask[index] and index >= ActionId.RAISE_MIN
        ]
        self.assertEqual(len(legal_raise_amounts), len(set(legal_raise_amounts)))

    def test_short_all_in_and_closed_action(self) -> None:
        short = legal_actions(BettingState(100, 0, 50, 20, 60))
        self.assertTrue(short.mask[ActionId.ALL_IN])
        self.assertEqual(short.amounts[ActionId.ALL_IN], 50)
        closed = legal_actions(BettingState(100, 0, 500, 20, 60, raising_reopened=False))
        self.assertEqual(sum(closed.mask), 2)
        self.assertTrue(closed.mask[ActionId.FOLD] and closed.mask[ActionId.CHECK_CALL])

    def test_rust_rounding_duplicate_precedence_and_callable_opponent_match(self) -> None:
        rounded = legal_actions(BettingState(100, 0, 500, 1, 20))
        self.assertEqual(rounded.amounts[ActionId.POT_033], 35)

        duplicate_all_in = legal_actions(BettingState(100, 0, 80, 20, 60))
        self.assertEqual(duplicate_all_in.amounts[ActionId.POT_050], 80)
        self.assertFalse(duplicate_all_in.mask[ActionId.ALL_IN])

        no_caller = legal_actions(
            BettingState(100, 0, 500, 20, 60, other_player_can_call=False)
        )
        self.assertEqual(sum(no_caller.mask), 2)
        self.assertTrue(no_caller.mask[ActionId.FOLD] and no_caller.mask[ActionId.CHECK_CALL])

    def test_masked_sampling_is_seed_reproducible_and_never_illegal(self) -> None:
        legal = legal_actions(BettingState(100, 0, 500, 20, 60)).mask
        logits = [0.1 * index for index in range(10)]
        rng1, rng2 = random.Random(42), random.Random(42)
        draws1 = [sample_masked_action(logits, legal, rng1)[0] for _ in range(30)]
        draws2 = [sample_masked_action(logits, legal, rng2)[0] for _ in range(30)]
        self.assertEqual(draws1, draws2)
        self.assertTrue(all(legal[action] for action in draws1))
        probabilities = masked_probabilities(logits, legal)
        self.assertAlmostEqual(sum(probabilities), 1.0)


class ICMTests(unittest.TestCase):
    def test_equal_stacks_equal_equity_and_zero_centered_potential(self) -> None:
        equities = icm_equities([1500] * 6, [390, 210])
        for value in equities:
            self.assertAlmostEqual(value, 100.0)
        for value in icm_potential([1500] * 6, [390, 210], scale=100):
            self.assertAlmostEqual(value, 0.0)

    def test_zero_stack_has_no_future_equity(self) -> None:
        equities = icm_equities([3000, 2000, 1000, 0, 0, 0], [390, 210])
        self.assertEqual(equities[3:], (0.0, 0.0, 0.0))
        self.assertAlmostEqual(sum(equities), 600.0)

    def test_gamma_one_shaping_telescopes(self) -> None:
        start = [1500] * 6
        middle = [2100, 1400, 1400, 1400, 1400, 1300]
        prize_vector = [390, 210, 0, 0, 0, 0]
        first = shape_hand_reward([0] * 6, start, middle, [390, 210], terminal=False, scale=100)
        terminal = terminal_centered_reward(prize_vector, scale=100)
        second = shape_hand_reward(terminal, middle, [9000, 0, 0, 0, 0, 0], [390, 210], terminal=True, scale=100)
        for combined, expected in zip((a + b for a, b in zip(first, second)), terminal):
            self.assertAlmostEqual(combined, expected)
        with self.assertRaises(ValueError):
            shape_hand_reward([0] * 6, start, middle, [390, 210], terminal=False, gamma=0.99)

    def test_stateful_public_hand_shaper_telescopes_to_terminal_utility(self) -> None:
        start = observation()
        middle = replace(
            start,
            hand_number=2,
            hero_cards=(4, 18),
            board=(),
            stacks=(2100, 1400, 1400, 1400, 1400, 1300),
            committed=(0, 0, 0, 0, 0, 0),
            pot=0,
            amount_to_call=0,
        )
        shaper = TournamentRewardShaper.from_observation(start, scale=100, gamma=1)
        shaped = list(shaper.advance(middle))
        final_stacks = (9000, 0, 0, 0, 0, 0)
        prizes = (390, 210, 0, 0, 0, 0)
        terminal = shaper.finish(final_stacks, prizes)
        recovered = tuple(left + right for left, right in zip(shaped, terminal))
        expected = terminal_centered_reward(prizes, scale=100)
        for actual, target in zip(recovered, expected):
            self.assertAlmostEqual(actual, target)
        self.assertTrue(shaper.finished)
        with self.assertRaises(RuntimeError):
            shaper.finish(final_stacks, prizes)

    def test_hand_shaping_is_card_invariant_and_retains_only_public_boundary_data(self) -> None:
        base = observation()
        private_variant = replace(base, hero_cards=(5, 19), board=(6, 20, 34))
        self.assertEqual(public_boundary_stacks(base), public_boundary_stacks(private_variant))
        left = TournamentRewardShaper.from_observation(base)
        right = TournamentRewardShaper.from_observation(private_variant)
        next_public = replace(
            base,
            hand_number=2,
            stacks=(1700, 1600, 1500, 1450, 1400, 1350),
            committed=(0, 0, 0, 0, 0, 0),
            pot=0,
            amount_to_call=0,
        )
        next_private_variant = replace(next_public, hero_cards=(7, 21), board=())
        self.assertEqual(left.advance(next_public), right.advance(next_private_variant))
        retained = {item.name for item in fields(TournamentRewardShaper)}
        self.assertEqual(
            retained,
            {"payouts", "scale", "gamma", "hand_number", "boundary_stacks", "chip_total", "finished"},
        )
        self.assertFalse(retained & {"hero_cards", "board", "hole_cards", "deck", "observation"})


class LeagueAndEvaluationTests(unittest.TestCase):
    def test_pfsp_buckets_and_hard_opponent_weighting(self) -> None:
        league = League(
            [
                LeagueMember("latest", MemberKind.RECENT, "latest.onnx"),
                LeagueMember("hard", MemberKind.HISTORICAL, "hard.onnx"),
                LeagueMember("easy", MemberKind.HISTORICAL, "easy.onnx"),
                LeagueMember("tag", MemberKind.BASELINE, "tag"),
            ]
        )
        self.assertEqual(league.bucket_probabilities(), {
            MemberKind.RECENT: 0.6,
            MemberKind.HISTORICAL: 0.3,
            MemberKind.BASELINE: 0.1,
        })
        for _ in range(10):
            league.record("learner", "hard", 0.1)
            league.record("learner", "easy", 0.9)
        rng = random.Random(7)
        historical = []
        for _ in range(2000):
            member = league.sample("learner", rng)
            if member.kind is MemberKind.HISTORICAL:
                historical.append(member.member_id)
        self.assertGreater(historical.count("hard"), historical.count("easy") * 10)

    def test_pfsp_sampling_is_independent_of_member_insertion_order(self) -> None:
        members = [
            LeagueMember("recent", MemberKind.RECENT, "recent.pt"),
            LeagueMember("old-b", MemberKind.HISTORICAL, "old-b.pt"),
            LeagueMember("old-a", MemberKind.HISTORICAL, "old-a.pt"),
            LeagueMember("tag", MemberKind.BASELINE, "baseline:tag"),
        ]
        forward = League(members)
        reverse = League(reversed(members))
        for league in (forward, reverse):
            league.record("learner", "old-a", 0.1)
            league.record("learner", "old-b", 0.8)
        left = forward.sample_lineup("learner", 30, random.Random(99))
        right = reverse.sample_lineup("learner", 30, random.Random(99))
        self.assertEqual(
            [member.member_id for member in left],
            [member.member_id for member in right],
        )

    def test_every_baseline_returns_legal_action(self) -> None:
        actions = legal_actions(BettingState(100, 0, 500, 20, 60))
        context = BaselineContext(actions, hand_strength=0.55, pot_odds=0.25, stack_big_blinds=12)
        for kind in BaselineKind:
            action = choose_baseline_action(kind, context, random.Random(1))
            self.assertTrue(actions.mask[action], kind)

    def test_strength_label_is_mechanical(self) -> None:
        common = dict(
            report_version="evaluation.v1",
            agent_id="candidate",
            ruleset_id="sng6_regular_65_35_v1",
            tournaments_per_lineup=100000,
            lineups=("random", "nit", "tag", "lag", "calling_station", "shove_push_fold", "mixed"),
            common_random_seeds=True,
            seat_rotation_complete=True,
            roi=0.03,
            roi_ci95=(0.01, 0.05),
            paired_delta_ci95=(0.005, 0.03),
            first_place_rate=0.2,
            cash_rate=0.36,
            mean_finish=3.1,
            worst_lineup_roi=-0.04,
            latency_p99_ms=90,
            memory_peak_mb=800,
        )
        self.assertEqual(classify_evaluation(**common).label, "strong")
        common["worst_lineup_roi"] = -0.051
        self.assertEqual(classify_evaluation(**common).label, "experimental")
        common["worst_lineup_roi"] = -0.04
        common["tournaments_per_lineup"] = 99_999
        self.assertEqual(classify_evaluation(**common).label, "experimental")


if __name__ == "__main__":
    unittest.main()
