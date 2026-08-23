from __future__ import annotations

from dataclasses import replace
from pathlib import Path
import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

TRAINING_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAINING_ROOT))

TORCH_AVAILABLE = importlib.util.find_spec("torch") is not None


@unittest.skipUnless(TORCH_AVAILABLE, "install the model extra to run PyTorch CPU tests")
class ModelTests(unittest.TestCase):
    def test_shapes_mask_reset_and_parameter_budget(self) -> None:
        import torch
        from pokerlab_training.model import RecurrentPokerPolicy

        torch.manual_seed(4)
        model = RecurrentPokerPolicy().cpu().eval()
        self.assertGreaterEqual(model.parameter_count, 1_000_000)
        self.assertLessEqual(model.parameter_count, 3_000_000)
        batch, steps = 3, 4
        cards = torch.randint(0, 53, (batch, steps, 7))
        scalars = torch.randn(batch, steps, 32)
        players = torch.randn(batch, steps, 6, 8)
        legal = torch.rand(batch, steps, 10) > 0.4
        legal[..., 1] = True
        reset = torch.zeros(batch, steps, dtype=torch.bool)
        reset[:, 0] = True
        with torch.inference_mode():
            output = model(cards, scalars, players, legal, hand_reset=reset)
        self.assertEqual(output.logits.shape, (batch, steps, 10))
        self.assertEqual(output.value.shape, (batch, steps))
        self.assertEqual(output.place_logits.shape, (batch, steps, 6))
        self.assertEqual(output.hidden.shape, (1, batch, 256))
        self.assertTrue(torch.all(output.logits[~legal] == -1.0e9))

    def test_batched_policy_matches_singletons_and_is_order_invariant(self) -> None:
        import torch
        from pokerlab_training.features import EncodedObservation
        from pokerlab_training.model import RecurrentPokerPolicy
        from pokerlab_training.trainer import _PolicyRow, _new_generator, _policy_step_batch

        torch.manual_seed(17)
        model = RecurrentPokerPolicy().cpu().eval()
        encoded = EncodedObservation(
            cards=(0, 13, 52, 52, 52, 52, 52),
            scalars=tuple(index / 32 for index in range(32)),
            players=tuple(tuple((seat + feature) / 20 for feature in range(8)) for seat in range(6)),
            legal_mask=(True, True, False, True, False, False, False, False, False, False),
        )

        def rows(order=(0, 1, 2)):
            result = []
            for env_id in order:
                hidden = model.initial_hidden(1).fill_(env_id / 10)
                result.append(_PolicyRow(
                    (env_id, env_id), encoded, hidden, env_id == 1,
                    _new_generator(torch, 1000 + env_id),
                ))
            return result

        batched = _policy_step_batch(model, rows(), torch.device("cpu"), torch)
        singleton = {}
        for row in rows():
            singleton.update(_policy_step_batch(model, (row,), torch.device("cpu"), torch))
        permuted = _policy_step_batch(model, rows((2, 0, 1)), torch.device("cpu"), torch)
        for key in sorted(batched):
            self.assertEqual(batched[key].action, singleton[key].action)
            self.assertEqual(batched[key].action, permuted[key].action)
            self.assertAlmostEqual(batched[key].log_probability, singleton[key].log_probability, places=5)
            self.assertAlmostEqual(batched[key].value, singleton[key].value, places=5)
            torch.testing.assert_close(batched[key].next_hidden, singleton[key].next_hidden)
            torch.testing.assert_close(batched[key].next_hidden, permuted[key].next_hidden)

    def test_gae_isolated_by_trajectory_and_padding_is_invalid(self) -> None:
        import torch
        from pokerlab_training.features import EncodedObservation
        from pokerlab_training.ppo import PPOConfig
        from pokerlab_training.trainer import RolloutBatch, RolloutItem, RolloutTrajectory, _advantages

        encoded = EncodedObservation(
            cards=(52,) * 7,
            scalars=(0.0,) * 32,
            players=tuple((0.0,) * 8 for _ in range(6)),
            legal_mask=(True,) + (False,) * 9,
        )
        item = lambda reward, done=False: RolloutItem(encoded, 0, 0.0, 0.0, reward, done, True)
        batch = RolloutBatch(
            trajectories=(
                RolloutTrajectory(0, (item(1.0), item(2.0)), 3.0),
                RolloutTrajectory(1, (item(10.0, True),), 99.0),
            ),
            tournaments_started=2,
            engine_actions=2,
            completed_hand_boundaries=0,
        )
        advantages, returns, valid = _advantages(batch, PPOConfig(), torch, torch.device("cpu"))
        self.assertEqual(tuple(advantages.shape), (2, 2))
        self.assertAlmostEqual(float(advantages[0, 1]), 5.0)
        self.assertAlmostEqual(float(advantages[0, 0]), 5.75)
        self.assertAlmostEqual(float(advantages[1, 0]), 10.0)
        self.assertEqual(float(advantages[1, 1]), 0.0)
        self.assertEqual(float(returns[1, 1]), 0.0)
        self.assertEqual(valid.tolist(), [[True, True], [True, False]])

    @unittest.skipUnless(
        importlib.util.find_spec("onnx") is not None and importlib.util.find_spec("onnxruntime") is not None,
        "install the export extra to run ONNX parity",
    )
    def test_onnx_cpu_parity(self) -> None:
        import torch
        from pokerlab_training.model import RecurrentPokerPolicy
        from pokerlab_training.onnx_export import check_onnx_parity, export_onnx_fp32

        torch.manual_seed(8)
        model = RecurrentPokerPolicy().cpu().eval()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "agent.onnx"
            manifest = export_onnx_fp32(model, path, agent_id="test")
            result = check_onnx_parity(model, path)
            self.assertEqual(len(manifest.model_sha256), 64)
            self.assertEqual(manifest.artifact_status, "untrained_smoke")
            self.assertIs(manifest.training["trained"], False)
            self.assertLess(result.maximum_error, 2e-4)

    def test_local_rust_ppo_smoke_updates_and_resumes(self) -> None:
        from pokerlab_training.engine_bridge import resolve_engine_driver
        from pokerlab_training.manifest import AgentManifest, sha256_file
        from pokerlab_training.onnx_export import (
            ParityResult,
            attach_parity_verification,
            export_onnx_fp32,
            load_export_source,
        )
        from pokerlab_training.trainer import TrainingSettings, run_training

        workspace = TRAINING_ROOT.parent
        try:
            driver = resolve_engine_driver(workspace, build_if_missing=True)
        except FileNotFoundError as exc:
            self.skipTest(str(exc))
        with tempfile.TemporaryDirectory() as directory:
            settings = TrainingSettings(
                phase="pilot",
                run_id="training-smoke",
                data_root=Path(directory),
                workspace_root=workspace,
                seed=91,
                updates=1,
                rollout_steps=2,
                ppo_epochs=1,
                maximum_engine_actions=5_000,
                environment_count=2,
                engine_processes=2,
                recurrence=2,
                batch_size=4,
                device="cpu",
                engine_driver=driver,
                build_engine_driver=False,
            )
            first = run_training(settings)
            self.assertTrue(first.weights_changed)
            self.assertEqual((first.updates_before, first.updates_after), (0, 1))
            checkpoint = Path(first.latest_checkpoint)
            self.assertTrue((checkpoint / "model.pt").is_file())
            self.assertTrue((checkpoint / "optimizer.pt").is_file())
            manifest = AgentManifest.from_json(checkpoint / "agent.manifest.json")
            self.assertEqual(manifest.model_sha256, sha256_file(checkpoint / "model.pt"))
            self.assertEqual(manifest.artifact_status, "experimental")
            verified = load_export_source(checkpoint)
            self.assertTrue(verified.verified_training_checkpoint)
            self.assertIs(verified.training_metadata["trained"], True)
            self.assertEqual(verified.training_metadata["run_id"], settings.run_id)
            self.assertEqual(verified.training_metadata["phase"], settings.phase)
            self.assertEqual(verified.training_metadata["updates_completed"], 1)
            self.assertEqual(verified.training_metadata["decisions_completed"], 2)
            self.assertTrue(verified.verification_metadata["source_config_files_verified"])
            self.assertTrue(verified.verification_metadata["source_league_artifacts_verified"])

            fake_onnx = Path(directory) / "trained-candidate.onnx"
            def write_fake_onnx(*args, **_kwargs):
                Path(args[2]).write_bytes(b"fake-onnx-for-manifest-contract")

            with patch("torch.onnx.export", side_effect=write_fake_onnx):
                candidate = export_onnx_fp32(verified, fake_onnx, agent_id="verified-candidate")
            candidate = attach_parity_verification(candidate, ParityResult(0.0, 0.0, 0.0, 0.0))
            candidate_manifest_path = Path(directory) / "trained-candidate.manifest.json"
            candidate.to_json(candidate_manifest_path)
            candidate = AgentManifest.from_json(candidate_manifest_path)
            self.assertEqual(candidate.artifact_status, "trained_candidate")
            self.assertIs(candidate.training["trained"], True)
            self.assertEqual(candidate.training["run_id"], settings.run_id)
            self.assertEqual(candidate.training["phase"], "pilot")
            self.assertEqual(candidate.training["updates_completed"], 1)
            self.assertEqual(candidate.training["decisions_completed"], 2)
            self.assertTrue(candidate.verification["training_checkpoint_verified"])
            self.assertTrue(candidate.verification["parity_passed"])
            for key in (
                "source_model_file_sha256",
                "source_state_model_sha256",
                "source_state_file_sha256",
                "source_optimizer_file_sha256",
                "source_league_file_sha256",
                "source_checkpoint_manifest_sha256",
            ):
                self.assertEqual(len(candidate.verification[key]), 64)

            loose_path = Path(directory) / "loose.pt"
            import torch
            torch.save(verified.model.state_dict(), loose_path)
            loose = load_export_source(loose_path)
            self.assertFalse(loose.verified_training_checkpoint)
            loose_onnx = Path(directory) / "loose.onnx"
            with patch("torch.onnx.export", side_effect=write_fake_onnx):
                loose_manifest = export_onnx_fp32(loose, loose_onnx, agent_id="loose-smoke")
            self.assertEqual(loose_manifest.artifact_status, "untrained_smoke")
            self.assertIs(loose_manifest.training["trained"], False)

            corrupted = Path(directory) / "corrupted-checkpoint"
            shutil.copytree(checkpoint, corrupted)
            with (corrupted / "model.pt").open("ab") as stream:
                stream.write(b"corruption")
            with self.assertRaisesRegex(ValueError, "file hash"):
                load_export_source(corrupted)

            mixed = Path(directory) / "mixed-checkpoint"
            shutil.copytree(checkpoint, mixed)
            mixed_state_path = mixed / "state.json"
            mixed_state = json.loads(mixed_state_path.read_text(encoding="utf-8"))
            mixed_state["decisions_completed"] += 1
            mixed_state_path.write_text(json.dumps(mixed_state), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "decisions_completed"):
                load_export_source(mixed)

            incomplete = Path(directory) / "incomplete-checkpoint"
            shutil.copytree(checkpoint, incomplete)
            (incomplete / "optimizer.pt").unlink()
            with self.assertRaisesRegex(ValueError, "incomplete"):
                load_export_source(incomplete)
            state = json.loads((checkpoint / "state.json").read_text(encoding="utf-8"))
            self.assertEqual(state["decisions_completed"], 2)
            self.assertEqual(
                state["resume_contract"]["reward_objective"],
                "centered_terminal_prize_plus_icm_hand_boundary_v1",
            )
            metrics = [
                json.loads(line)
                for line in (settings.run_root / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertIn("completed_hand_boundaries", metrics[-1])
            self.assertIn("rollout_reward_sum", metrics[-1])
            self.assertIn("inference_batch_mean", metrics[-1])
            self.assertEqual(metrics[-1]["rollout_decisions"], 2)
            league = json.loads((checkpoint / "league.json").read_text(encoding="utf-8"))
            kinds = [member["kind"] for member in league["members"]]
            self.assertEqual(kinds.count("baseline"), 6)
            self.assertEqual(kinds.count("recent"), 1)
            self.assertEqual(kinds.count("historical"), 0)

            resumed = run_training(replace(settings, resume=settings.run_root))
            self.assertTrue(resumed.weights_changed)
            self.assertEqual((resumed.updates_before, resumed.updates_after), (1, 2))
            self.assertEqual(resumed.decisions_after, 4)
            with self.assertRaisesRegex(ValueError, "checkpoint contract"):
                run_training(replace(settings, resume=settings.run_root, rollout_steps=3))
            replayed = run_training(replace(settings, run_id="training-smoke-replay"))
            self.assertEqual(first.final_model_hash, replayed.final_model_hash)
            single_process = run_training(replace(
                settings,
                run_id="training-smoke-single-process",
                engine_processes=1,
            ))
            self.assertEqual(first.final_model_hash, single_process.final_model_hash)
            continuous = run_training(replace(
                settings,
                run_id="training-smoke-continuous",
                updates=2,
            ))
            self.assertEqual(resumed.final_model_hash, continuous.final_model_hash)
            with self.assertRaisesRegex(ValueError, "checkpoint contract"):
                run_training(replace(
                    settings,
                    resume=settings.run_root,
                    environment_count=1,
                    engine_processes=1,
                ))


if __name__ == "__main__":
    unittest.main()
