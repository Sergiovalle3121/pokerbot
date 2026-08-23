from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest


TRAINING_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = TRAINING_ROOT.parent
sys.path.insert(0, str(TRAINING_ROOT))

from tools import benchmark_bridge as benchmark
from tools import benchmark_learner
from pokerlab_training.trainer import TrainingSettings


class BridgeBenchmarkHarnessTests(unittest.TestCase):
    def fingerprint(self, seed: int, *, actions: int = 12) -> benchmark.TournamentFingerprint:
        return benchmark.TournamentFingerprint(
            seed=seed,
            replay_hash=f"{seed:064x}",
            actions=actions,
            placements=tuple(
                (
                    seat,
                    seat + 1,
                    390 if seat == 0 else 210 if seat == 1 else 0,
                    9000 if seat == 0 else 0,
                )
                for seat in range(6)
            ),
        )

    def test_seed_corpus_is_reproducible_unique_and_u64_safe(self) -> None:
        first = benchmark.seed_corpus(2**64 - 2, 5, stride=1_000_003)
        second = benchmark.seed_corpus(2**64 - 2, 5, stride=1_000_003)
        self.assertEqual(first, second)
        self.assertEqual(len(first), len(set(first)))
        self.assertTrue(all(0 <= seed < 2**64 for seed in first))
        with self.assertRaisesRegex(ValueError, "impar"):
            benchmark.seed_corpus(1, 2, stride=2)

    def test_peak_rss_is_measured_without_an_optional_dependency(self) -> None:
        resident = benchmark.process_rss_bytes(os.getpid())
        self.assertIsNotNone(resident)
        self.assertGreater(resident, 0)

    def test_fingerprint_digest_ignores_mapping_insertion_order_but_detects_actions(self) -> None:
        one = self.fingerprint(1)
        two = self.fingerprint(2)
        left = {1: one, 2: two}
        right = {2: two, 1: one}
        self.assertEqual(benchmark.fingerprints_sha256(left), benchmark.fingerprints_sha256(right))
        changed = {1: self.fingerprint(1, actions=13), 2: two}
        self.assertNotEqual(benchmark.fingerprints_sha256(left), benchmark.fingerprints_sha256(changed))
        mismatches = benchmark.fingerprint_mismatches(left, changed)
        self.assertEqual([item["seed_u64"] for item in mismatches], ["1"])

    def test_speedup_gate_uses_paired_relative_bootstrap_without_absolute_rate(self) -> None:
        faster = benchmark.paired_speedup_summary([2.0, 2.1, 1.9, 2.05, 1.95])
        slower = benchmark.paired_speedup_summary([0.5, 0.55, 0.52, 0.48, 0.51])
        short = benchmark.paired_speedup_summary([3.0, 3.0])
        self.assertEqual(faster["status"], "speedup_proven")
        self.assertGreater(faster["bootstrap_95"][0], 1.0)
        self.assertEqual(slower["status"], "regression_proven")
        self.assertLess(slower["bootstrap_95"][1], 1.0)
        self.assertEqual(short["status"], "insufficient_repetitions")
        self.assertIsNone(short["bootstrap_95"])

    def test_vector_response_requires_canonical_complete_environment_ids(self) -> None:
        valid = {
            "feature": benchmark.MULTI_ENV_FEATURE,
            "states": [{"env_id": 2}, {"env_id": 7}],
        }
        states = benchmark._validated_vector_states(valid, [7, 2])
        self.assertEqual([state["env_id"] for state in states], [2, 7])
        invalid = {
            "feature": benchmark.MULTI_ENV_FEATURE,
            "states": [{"env_id": 7}, {"env_id": 2}],
        }
        with self.assertRaisesRegex(RuntimeError, "canonico"):
            benchmark._validated_vector_states(invalid, [2, 7])

    def test_learner_section_is_explicitly_unmeasured_or_derived_from_real_counts(self) -> None:
        absent = benchmark.load_learner_report(None)
        self.assertEqual(absent["status"], "not_measured")
        self.assertIsNone(absent["gpu_hours_projection"])

        payload = {
            "schema_version": benchmark.LEARNER_REPORT_SCHEMA_VERSION,
            "learner_transitions": 200,
            "engine_actions": 1000,
            "wall_seconds": 2.0,
            "device": "cpu",
            "model_sha256": "a" * 64,
            "batch_size": 32,
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "learner.json"
            path.write_text(json.dumps(payload), encoding="utf-8")
            measured = benchmark.load_learner_report(path)
        self.assertEqual(measured["status"], "measured")
        self.assertEqual(measured["learner_transitions_per_second"], 100.0)
        self.assertEqual(measured["engine_actions_per_second"], 500.0)
        self.assertIsNone(measured["gpu_hours_projection"])

    def test_learner_harness_uses_measured_rollout_and_optimization_times(self) -> None:
        settings = TrainingSettings(
            phase="pilot",
            run_id="learner-benchmark-test",
            data_root=Path("D:/PokerBotData"),
            workspace_root=WORKSPACE_ROOT,
            rollout_steps=64,
            environment_count=4,
            engine_processes=2,
        )
        metrics = [
            {
                "rollout_decisions": 64,
                "engine_actions": 320,
                "rollout_wall_seconds": 2.0,
                "optimization_wall_seconds": 0.5,
                "inference_forward_calls": 20,
                "inference_rows": 80,
            },
            {
                "rollout_decisions": 64,
                "engine_actions": 300,
                "rollout_wall_seconds": 1.8,
                "optimization_wall_seconds": 0.4,
                "inference_forward_calls": 18,
                "inference_rows": 72,
            },
        ]
        report = benchmark_learner.build_report(
            settings=settings,
            metrics=metrics,
            total_wall_seconds=5.0,
            final_model_hash="b" * 64,
            driver=Path(__file__),
            peak_rss_bytes=512 * 1024 * 1024,
        )
        self.assertEqual(report["learner_transitions"], 128)
        self.assertEqual(report["engine_actions"], 620)
        self.assertAlmostEqual(report["wall_seconds"], 3.8)
        self.assertAlmostEqual(report["optimization_wall_seconds"], 0.9)
        self.assertEqual(report["inference_batch_mean"], 4.0)
        self.assertEqual(report["python_peak_rss_mb"], 512.0)
        self.assertIsNone(report["gpu_hours_projection"])

    def test_test_all_keeps_heavy_work_on_d_and_performance_explicit(self) -> None:
        script = (WORKSPACE_ROOT / "scripts" / "test-all.ps1").read_text(encoding="utf-8")
        self.assertIn('[switch]$Performance', script)
        self.assertIn('$env:TMP = $tempRoot', script)
        self.assertIn('$env:TEMP = $tempRoot', script)
        self.assertIn('$cDrive.Free -lt 20GB', script)
        self.assertIn('test --release --workspace --all-targets', script)
        self.assertIn('clippy --release --workspace --all-targets', script)
        self.assertIn('--require-speedup', script)


if __name__ == "__main__":
    unittest.main()
