from __future__ import annotations

from argparse import ArgumentParser
from dataclasses import asdict
from pathlib import Path
import json
import os
import tomllib

from .model import RecurrentPokerPolicy
from .onnx_export import (
    attach_parity_verification,
    check_onnx_parity,
    export_onnx_fp32,
    load_export_source,
)
from .schema import TournamentConfig
from .trainer import TrainingSettings, run_training

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
CONFIG_ROOT = next(
    (
        candidate
        for candidate in (Path(__file__).resolve().parent / "configs", PACKAGE_ROOT / "configs")
        if candidate.is_dir()
    ),
    PACKAGE_ROOT / "configs",
)
WORKSPACE_ROOT = Path(os.environ.get("POKERLAB_WORKSPACE_ROOT", PACKAGE_ROOT.parent)).resolve()


def _training_defaults() -> dict[str, object]:
    with (CONFIG_ROOT / "ppo_recurrent_v1.toml").open("rb") as stream:
        ppo = tomllib.load(stream)
    with (CONFIG_ROOT / "league_v1.toml").open("rb") as stream:
        league = tomllib.load(stream)
    return {
        "seed": int(ppo["run"]["seed"]),
        "rollout_steps": int(ppo["ppo"]["rollout"]),
        "ppo_epochs": int(ppo["ppo"]["epochs"]),
        "learning_rate": float(ppo["ppo"]["learning_rate"]),
        "recurrence": int(ppo["ppo"]["recurrence"]),
        "batch_size": int(ppo["ppo"]["batch_size"]),
        "maximum_snapshots": int(league["league"]["maximum_snapshots"]),
        "snapshot_interval_decisions": int(league["league"]["snapshot_interval_decisions"]),
    }


def _parser() -> ArgumentParser:
    defaults = _training_defaults()
    parser = ArgumentParser(description="PokerLab reproducible training utilities")
    commands = parser.add_subparsers(dest="command", required=True)
    validate = commands.add_parser("validate-config")
    validate.add_argument("path", type=Path)
    commands.add_parser("model-info")
    export = commands.add_parser("export-onnx")
    export.add_argument(
        "checkpoint",
        type=Path,
        help=(
            "complete train-phase checkpoint directory (eligible for trained_candidate) "
            "or standalone .pt state_dict (always untrained_smoke)"
        ),
    )
    export.add_argument("output", type=Path)
    export.add_argument("--agent-id", required=True)
    export.add_argument("--manifest", type=Path)
    train = commands.add_parser(
        "train-phase", help="run the vectorized local Rust/PPO trainer; safe small defaults"
    )
    train.add_argument("--phase", choices=("pilot", "main", "attackers", "evaluation"), required=True)
    train.add_argument(
        "--data-root", type=Path, default=Path(os.environ.get("POKERLAB_DATA_ROOT", "/data"))
    )
    train.add_argument("--run-id", default=os.environ.get("POKERLAB_RUN_ID"))
    train.add_argument("--seed", type=int, default=int(os.environ.get("POKERLAB_SEED", defaults["seed"])))
    train.add_argument("--updates", type=int, default=int(os.environ.get("POKERLAB_UPDATES", "1")))
    train.add_argument(
        "--rollout-steps",
        type=int,
        default=int(os.environ.get("POKERLAB_ROLLOUT_STEPS", defaults["rollout_steps"])),
    )
    train.add_argument("--ppo-epochs", type=int, default=int(defaults["ppo_epochs"]))
    train.add_argument("--learning-rate", type=float, default=float(defaults["learning_rate"]))
    train.add_argument(
        "--snapshot-interval-decisions",
        type=int,
        default=int(defaults["snapshot_interval_decisions"]),
    )
    train.add_argument("--maximum-snapshots", type=int, default=int(defaults["maximum_snapshots"]))
    train.add_argument("--maximum-engine-actions", type=int, default=100_000)
    train.add_argument("--environment-count", type=int, default=int(os.environ.get("POKERLAB_ENVS", "4")))
    train.add_argument(
        "--engine-processes",
        type=int,
        default=(int(os.environ["POKERLAB_ENGINE_PROCESSES"]) if os.environ.get("POKERLAB_ENGINE_PROCESSES") else None),
    )
    train.add_argument("--recurrence", type=int, default=int(defaults["recurrence"]))
    train.add_argument("--batch-size", type=int, default=int(defaults["batch_size"]))
    train.add_argument("--device", default=os.environ.get("POKERLAB_DEVICE", "cpu"))
    train.add_argument("--torch-threads", type=int, default=int(os.environ.get("POKERLAB_TORCH_THREADS", "1")))
    train.add_argument("--engine-driver", type=Path)
    train.add_argument("--no-build-engine-driver", action="store_true")
    train.add_argument(
        "--resume",
        type=Path,
        default=Path(os.environ["POKERLAB_RESUME_LOCAL"]) if os.environ.get("POKERLAB_RESUME_LOCAL") else None,
        help="local checkpoint directory or run root; stage cloud objects before invoking",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    if arguments.command == "validate-config":
        config = TournamentConfig.from_json(arguments.path)
        print(json.dumps({"valid": True, "config_id": config.config_id, "levels": len(config.blind_levels)}))
        return 0
    if arguments.command == "model-info":
        model = RecurrentPokerPolicy()
        print(json.dumps({"parameters": model.parameter_count, "hidden_size": model.spec.hidden_size}))
        return 0
    if arguments.command == "export-onnx":
        source = load_export_source(arguments.checkpoint)
        manifest = export_onnx_fp32(source, arguments.output, agent_id=arguments.agent_id)
        parity = check_onnx_parity(source.model, arguments.output)
        manifest = attach_parity_verification(manifest, parity)
        manifest.to_json(arguments.manifest or arguments.output.with_suffix(".manifest.json"))
        return 0
    if arguments.command == "train-phase":
        run_id = arguments.run_id or f"local-{arguments.phase}-{arguments.seed}"
        summary = run_training(TrainingSettings(
            phase=arguments.phase,
            run_id=run_id,
            data_root=arguments.data_root,
            workspace_root=WORKSPACE_ROOT,
            seed=arguments.seed,
            updates=arguments.updates,
            rollout_steps=arguments.rollout_steps,
            ppo_epochs=arguments.ppo_epochs,
            learning_rate=arguments.learning_rate,
            snapshot_interval_decisions=arguments.snapshot_interval_decisions,
            maximum_snapshots=arguments.maximum_snapshots,
            maximum_engine_actions=arguments.maximum_engine_actions,
            environment_count=arguments.environment_count,
            engine_processes=arguments.engine_processes or min(2, arguments.environment_count),
            recurrence=arguments.recurrence,
            batch_size=arguments.batch_size,
            device=arguments.device,
            engine_driver=arguments.engine_driver,
            build_engine_driver=not arguments.no_build_engine_driver,
            resume=arguments.resume,
            torch_threads=arguments.torch_threads,
            config_root=CONFIG_ROOT,
        ))
        print(json.dumps(asdict(summary), indent=2, sort_keys=True))
        return 0
    raise AssertionError("unreachable")


if __name__ == "__main__":
    raise SystemExit(main())
