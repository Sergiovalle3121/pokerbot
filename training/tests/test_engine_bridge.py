from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import sys
import unittest

TRAINING_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = TRAINING_ROOT.parent
sys.path.insert(0, str(TRAINING_ROOT))

from pokerlab_training.action_masking import ActionId
from pokerlab_training.engine_bridge import (
    EngineCommand,
    ResetRequest,
    RustEngineBridge,
    VectorRustEngineBridge,
    resolve_engine_driver,
)
from pokerlab_training.icm import terminal_centered_reward
from pokerlab_training.reward_shaping import TournamentRewardShaper


class RustEngineBridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cargo = shutil.which("cargo") or (Path.home() / ".cargo" / "bin" / "cargo.exe")
        if not Path(cargo).is_file():
            raise unittest.SkipTest("Cargo is required for Rust bridge integration tests")
        cls.driver = resolve_engine_driver(WORKSPACE_ROOT, build_if_missing=True)

    def test_same_seed_returns_same_private_safe_infoset(self) -> None:
        with RustEngineBridge(self.driver) as first, RustEngineBridge(self.driver) as second:
            left = first.reset(44)
            right = second.reset(44)
            self.assertEqual(left.observation, right.observation)
            self.assertEqual(left.legal_actions, right.legal_actions)
            payload = left.observation.public_dict()
            self.assertNotIn("opponent_hole_cards", payload)
            self.assertNotIn("deck", payload)
            self.assertTrue(left.hand_reset)

    def test_exact_engine_legal_bucket_is_applied(self) -> None:
        with RustEngineBridge(self.driver) as bridge:
            state = bridge.reset(45)
            self.assertTrue(state.legal_actions.mask[ActionId.CHECK_CALL])
            following = bridge.step(ActionId.CHECK_CALL)
            self.assertFalse(following.done)
            self.assertIsNotNone(following.observation)
            illegal = next(
                (index for index, allowed in enumerate(following.legal_actions.mask) if not allowed),
                None,
            )
            if illegal is not None:
                with self.assertRaisesRegex(RuntimeError, "illegal"):
                    bridge.step(illegal)

    def test_container_and_cloud_startup_use_real_console_command(self) -> None:
        pyproject = (TRAINING_ROOT / "pyproject.toml").read_text(encoding="utf-8")
        dockerfile = (TRAINING_ROOT / "Dockerfile").read_text(encoding="utf-8")
        startup = (WORKSPACE_ROOT / "cloud" / "scripts" / "startup.sh").read_text(encoding="utf-8")
        self.assertIn('pokerlab-train = "pokerlab_training.cli:main"', pyproject)
        self.assertIn('CMD ["pokerlab-train", "--help"]', dockerfile)
        self.assertIn('pokerlab-train train-phase --phase "${PHASE}" --data-root /data', startup)
        self.assertIn("readonly SYNC_INTERVAL_SECONDS=300", startup)
        self.assertIn("periodic_sync()", startup)
        self.assertIn('gcloud storage rsync --recursive "${RUN_ROOT}" "${CHECKPOINT_URI}" &', startup)
        self.assertIn('docker "${docker_args[@]}" &', startup)
        self.assertIn("stop_periodic_sync", startup)
        self.assertIn("trap cleanup EXIT", startup)
        self.assertIn("if sync_once; then", startup)
        bash = shutil.which("bash")
        if bash is not None:
            probe = subprocess.run(
                [bash, "--version"], capture_output=True, check=False, shell=False
            )
            if probe.returncode == 0:
                subprocess.run(
                    [bash, "-n", str(WORKSPACE_ROOT / "cloud" / "scripts" / "startup.sh")],
                    check=True,
                    shell=False,
                )

    def test_baseline_driver_reaches_real_terminal_placements(self) -> None:
        with RustEngineBridge(self.driver) as bridge:
            state = bridge.reset(46)
            actions = 0
            while not state.done:
                state = bridge.baseline_step()
                actions += 1
                self.assertLess(actions, 10_000)
            self.assertEqual(sorted(player.place for player in state.terminal_players), list(range(1, 7)))
            self.assertEqual(sum(player.prize for player in state.terminal_players), 600)
            self.assertEqual(sum(player.stack for player in state.terminal_players), 9000)
            self.assertEqual(len(state.replay_hash), 64)

    def test_real_engine_hand_boundary_shaping_recovers_terminal_utility(self) -> None:
        accumulated = [0.0] * 6
        shaper = None
        with RustEngineBridge(self.driver) as bridge:
            state = bridge.reset(47)
            actions = 0
            while not state.done:
                self.assertIsNotNone(state.observation)
                if shaper is None:
                    shaper = TournamentRewardShaper.from_observation(state.observation)
                else:
                    for seat, reward in enumerate(shaper.advance(state.observation)):
                        accumulated[seat] += reward
                state = bridge.baseline_step()
                actions += 1
                self.assertLess(actions, 10_000)

        self.assertIsNotNone(shaper)
        stacks = [0.0] * 6
        prizes = [0.0] * 6
        for player in state.terminal_players:
            stacks[player.seat] = player.stack
            prizes[player.seat] = player.prize
        for seat, reward in enumerate(shaper.finish(stacks, prizes)):
            accumulated[seat] += reward
        expected = terminal_centered_reward(prizes, scale=100)
        for actual, target in zip(accumulated, expected):
            self.assertAlmostEqual(actual, target, places=10)

    def test_vector_pool_matches_scalar_replay_hashes_across_fixed_shards(self) -> None:
        seeds = (61, 62, 63, 64)
        scalar_hashes: dict[int, str] = {}
        for env_id, seed in enumerate(seeds):
            with RustEngineBridge(self.driver) as bridge:
                state = bridge.reset(seed)
                actions = 0
                while not state.done:
                    state = bridge.baseline_step()
                    actions += 1
                    self.assertLess(actions, 50_000)
                self.assertIsNotNone(state.replay_hash)
                scalar_hashes[env_id] = state.replay_hash

        with VectorRustEngineBridge(self.driver, 2, len(seeds)) as bridge:
            states = bridge.reset_many({
                env_id: ResetRequest(seed) for env_id, seed in enumerate(seeds)
            })
            actions = 0
            while any(not state.done for state in states.values()):
                live = {
                    env_id: EngineCommand.baseline()
                    for env_id, state in states.items()
                    if not state.done
                }
                states.update(bridge.step_many(live))
                actions += len(live)
                self.assertLess(actions, 200_000)
            self.assertEqual(
                {env_id: state.replay_hash for env_id, state in states.items()},
                scalar_hashes,
            )


if __name__ == "__main__":
    unittest.main()
