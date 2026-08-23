"""Measure the real vector collector, batched GRU and PPO update on one device.

This is a local throughput measurement, not a strength evaluation and not a
GPU-hours projection. Checkpoints and metrics remain under ``--data-root``.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
from time import perf_counter
from typing import Any, Mapping, Sequence


TRAINING_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = TRAINING_ROOT.parent
sys.path.insert(0, str(TRAINING_ROOT))

from pokerlab_training.engine_bridge import resolve_engine_driver  # noqa: E402
from pokerlab_training.trainer import TrainingSettings, run_training  # noqa: E402
from tools.benchmark_bridge import process_rss_bytes  # noqa: E402


SCHEMA_VERSION = "pokerlab_learner_benchmark.v1"


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _atomic_write(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(dict(payload), indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def build_report(
    *,
    settings: TrainingSettings,
    metrics: Sequence[Mapping[str, Any]],
    total_wall_seconds: float,
    final_model_hash: str,
    driver: Path,
    peak_rss_bytes: int | None = None,
) -> dict[str, Any]:
    if not metrics:
        raise ValueError("learner benchmark requires at least one completed update")
    learner = sum(int(item["rollout_decisions"]) for item in metrics)
    engine = sum(int(item["engine_actions"]) for item in metrics)
    rollout_wall = sum(float(item["rollout_wall_seconds"]) for item in metrics)
    optimization_wall = sum(float(item["optimization_wall_seconds"]) for item in metrics)
    forward_calls = sum(int(item["inference_forward_calls"]) for item in metrics)
    inference_rows = sum(int(item["inference_rows"]) for item in metrics)
    if learner < 1 or engine < learner or rollout_wall <= 0 or total_wall_seconds <= 0:
        raise ValueError("learner benchmark metrics are incomplete")
    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "scope": "real vector Rust collector plus batched recurrent policy inference and PPO updates",
        "artifact_status": "experimental",
        "strength_claim": None,
        "learner_transitions": learner,
        "engine_actions": engine,
        "wall_seconds": rollout_wall,
        "optimization_wall_seconds": optimization_wall,
        "total_invocation_wall_seconds": total_wall_seconds,
        "learner_transitions_per_second": learner / rollout_wall,
        "engine_actions_per_second": engine / rollout_wall,
        "device": settings.device,
        "model_sha256": final_model_hash,
        "batch_size": settings.batch_size,
        "recurrence": settings.recurrence,
        "environment_count": settings.environment_count,
        "engine_processes": settings.engine_processes,
        "updates": len(metrics),
        "rollout_steps_per_update": settings.rollout_steps,
        "inference_forward_calls": forward_calls,
        "inference_rows": inference_rows,
        "inference_batch_mean": inference_rows / forward_calls if forward_calls else 0.0,
        "python_peak_rss_mb": (
            peak_rss_bytes / (1024 * 1024) if peak_rss_bytes is not None else None
        ),
        "driver": {"path": str(driver), "sha256": _sha256_file(driver)},
        "harness": {"path": str(Path(__file__).resolve()), "sha256": _sha256_file(Path(__file__).resolve())},
        "run": {"run_id": settings.run_id, "data_root": str(settings.data_root.resolve())},
        "gpu_hours_projection": None,
        "note": "Local CPU throughput cannot be extrapolated to L4 training cost without an approved GPU pilot.",
    }


def _parser() -> argparse.ArgumentParser:
    default_data = "D:/PokerBotData" if os.name == "nt" else "/data"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path(os.environ.get("POKERLAB_DATA_ROOT", default_data)))
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--driver", type=Path)
    parser.add_argument("--seed", type=int, default=20_260_816)
    parser.add_argument("--updates", type=int, default=3)
    parser.add_argument("--rollout-steps", type=int, default=256)
    parser.add_argument("--ppo-epochs", type=int, default=1)
    parser.add_argument("--environment-count", type=int, default=8)
    parser.add_argument("--engine-processes", type=int, default=4)
    parser.add_argument("--recurrence", type=int, default=32)
    parser.add_argument("--batch-size", type=int, default=4096)
    parser.add_argument("--maximum-engine-actions", type=int, default=1_000_000)
    parser.add_argument("--torch-threads", type=int, default=max(1, (os.cpu_count() or 2) // 2))
    parser.add_argument("--device", default="cpu")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    driver = resolve_engine_driver(
        WORKSPACE_ROOT,
        explicit=arguments.driver,
        build_if_missing=False,
    )
    parts = tuple(part.casefold() for part in driver.parts)
    if not any(parts[index : index + 2] == ("target", "release") for index in range(len(parts) - 1)):
        raise ValueError("learner benchmark requires the release training driver")
    settings = TrainingSettings(
        phase="pilot",
        run_id=arguments.run_id,
        data_root=arguments.data_root,
        workspace_root=WORKSPACE_ROOT,
        seed=arguments.seed,
        updates=arguments.updates,
        rollout_steps=arguments.rollout_steps,
        ppo_epochs=arguments.ppo_epochs,
        maximum_engine_actions=arguments.maximum_engine_actions,
        environment_count=arguments.environment_count,
        engine_processes=arguments.engine_processes,
        recurrence=arguments.recurrence,
        batch_size=arguments.batch_size,
        torch_threads=arguments.torch_threads,
        device=arguments.device,
        engine_driver=driver,
        build_engine_driver=False,
    )
    if settings.run_root.exists():
        raise FileExistsError(f"benchmark run already exists: {settings.run_root}")
    started = perf_counter()
    summary = run_training(settings)
    total_wall = perf_counter() - started
    peak_rss = process_rss_bytes(os.getpid())
    metric_lines = (settings.run_root / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
    metrics = [json.loads(line) for line in metric_lines]
    report = build_report(
        settings=settings,
        metrics=metrics,
        total_wall_seconds=total_wall,
        final_model_hash=summary.final_model_hash,
        driver=driver,
        peak_rss_bytes=peak_rss,
    )
    _atomic_write(arguments.output.resolve(), report)
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
