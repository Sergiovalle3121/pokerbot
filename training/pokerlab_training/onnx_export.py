from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping
import json
import math

from .checkpoint_contract import (
    CHECKPOINT_SCHEMA,
    CONFIG_FILENAMES,
    LEAGUE_SCHEMA,
    PHASES,
    REWARD_OBJECTIVE,
    REWARD_SCALE,
    RUN_ID,
    model_state_sha256,
)
from .manifest import AgentManifest, sha256_file
from .model import RecurrentPokerPolicy, require_torch
from .schema import (
    ACTION_COUNT,
    ACTION_SCHEMA_VERSION,
    CARD_SLOTS,
    FEATURE_SCHEMA_VERSION,
    MAX_PLAYERS,
    PLAYER_FEATURES,
    SCALAR_FEATURES,
)

REQUIRED_CHECKPOINT_FILES = (
    "model.pt",
    "optimizer.pt",
    "state.json",
    "league.json",
    "agent.manifest.json",
)


@dataclass(frozen=True, slots=True)
class LoadedExportSource:
    model: RecurrentPokerPolicy
    verified_training_checkpoint: bool
    training_metadata: Mapping[str, Any]
    verification_metadata: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class ParityResult:
    max_logit_error: float
    max_value_error: float
    max_place_error: float
    max_hidden_error: float

    @property
    def maximum_error(self) -> float:
        return max(self.max_logit_error, self.max_value_error, self.max_place_error, self.max_hidden_error)


def _json_object(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"{label} is not valid UTF-8 JSON: {path}") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be a JSON object")
    return value


def _sha256(value: object, label: str) -> str:
    digest = str(value)
    if len(digest) != 64 or any(character not in "0123456789abcdef" for character in digest):
        raise ValueError(f"{label} must be a lowercase SHA-256 digest")
    return digest


def _integer(mapping: Mapping[str, Any], key: str, *, minimum: int = 0) -> int:
    value = mapping.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f"checkpoint {key} must be an integer >= {minimum}")
    return value


def _digest_map(value: object, label: str) -> dict[str, str]:
    if not isinstance(value, Mapping) or set(value) != set(CONFIG_FILENAMES):
        raise ValueError(f"{label} must bind exactly the certified training config files")
    return {name: _sha256(value[name], f"{label}.{name}") for name in CONFIG_FILENAMES}


def _load_policy(path: Path) -> RecurrentPokerPolicy:
    require_torch()
    import torch

    try:
        state_dict = torch.load(path, map_location="cpu", weights_only=True)
    except Exception as exc:
        raise ValueError(f"could not safely load PyTorch state_dict: {path}") from exc
    if not isinstance(state_dict, Mapping):
        raise ValueError("PyTorch source must contain a state_dict mapping, never a pickled model")
    model = RecurrentPokerPolicy()
    try:
        model.load_state_dict(state_dict, strict=True)
    except (RuntimeError, TypeError, ValueError) as exc:
        raise ValueError("PyTorch state_dict does not match RecurrentPokerPolicy") from exc
    return model


def _verify_optimizer(path: Path) -> None:
    require_torch()
    import torch

    try:
        optimizer = torch.load(path, map_location="cpu", weights_only=True)
    except Exception as exc:
        raise ValueError("checkpoint optimizer.pt could not be safely loaded") from exc
    if not isinstance(optimizer, Mapping):
        raise ValueError("checkpoint optimizer.pt must contain an optimizer state mapping")
    if not isinstance(optimizer.get("state"), Mapping) or not isinstance(optimizer.get("param_groups"), list):
        raise ValueError("checkpoint optimizer.pt has an invalid optimizer state contract")


def _verify_league(
    league: Mapping[str, Any],
    *,
    run_root: Path | None,
) -> tuple[int, bool]:
    if league.get("schema_version") != LEAGUE_SCHEMA:
        raise ValueError("unsupported checkpoint league schema")
    members = league.get("members")
    config = league.get("config")
    matchups = league.get("matchups")
    if not isinstance(members, list) or not members:
        raise ValueError("checkpoint league must contain members")
    if not isinstance(config, Mapping) or not isinstance(matchups, list):
        raise ValueError("checkpoint league config or matchups are malformed")

    identifiers: set[str] = set()
    frozen_artifacts: list[tuple[str, str]] = []
    for raw in members:
        if not isinstance(raw, Mapping):
            raise ValueError("checkpoint league member must be an object")
        member_id = str(raw.get("member_id", ""))
        kind = str(raw.get("kind", ""))
        artifact = str(raw.get("artifact", ""))
        if not member_id or member_id in identifiers:
            raise ValueError("checkpoint league has an empty or duplicate member id")
        identifiers.add(member_id)
        if kind not in {"recent", "historical", "baseline", "attacker"}:
            raise ValueError(f"checkpoint league member {member_id!r} has an invalid kind")
        if kind == "baseline":
            if not artifact.startswith("baseline:"):
                raise ValueError("baseline league artifact must use the baseline: scheme")
            continue
        metadata = raw.get("metadata")
        if not isinstance(metadata, Mapping):
            raise ValueError("frozen league artifact is missing metadata")
        frozen_artifacts.append((artifact, _sha256(metadata.get("model_sha256"), "league model hash")))

    artifacts_verified = False
    if run_root is not None:
        root = run_root.resolve()
        for artifact, expected in frozen_artifacts:
            candidate = (root / artifact).resolve()
            if root not in candidate.parents or not candidate.is_file():
                raise ValueError(f"league artifact is missing or escapes the training run: {artifact}")
            if sha256_file(candidate) != expected:
                raise ValueError(f"league artifact hash mismatch: {artifact}")
        artifacts_verified = True
    return len(frozen_artifacts), artifacts_verified


def _verify_training_checkpoint(directory: Path) -> LoadedExportSource:
    root = directory.resolve()
    missing = [name for name in REQUIRED_CHECKPOINT_FILES if not (root / name).is_file()]
    if missing:
        raise ValueError(f"training checkpoint is incomplete; missing: {', '.join(missing)}")

    state_path = root / "state.json"
    league_path = root / "league.json"
    checkpoint_manifest_path = root / "agent.manifest.json"
    model_path = root / "model.pt"
    optimizer_path = root / "optimizer.pt"
    state = _json_object(state_path, "checkpoint state")
    league = _json_object(league_path, "checkpoint league")
    checkpoint_manifest = AgentManifest.from_json(checkpoint_manifest_path)

    if state.get("schema_version") != CHECKPOINT_SCHEMA:
        raise ValueError("unsupported training checkpoint schema")
    run_id = str(state.get("run_id", ""))
    if not RUN_ID.fullmatch(run_id):
        raise ValueError("checkpoint run_id is invalid")
    phase = str(state.get("phase", ""))
    if phase not in PHASES:
        raise ValueError("checkpoint phase is invalid")
    seed = _integer(state, "seed")
    updates = _integer(state, "updates_completed", minimum=1)
    decisions = _integer(state, "decisions_completed", minimum=1)
    tournament_counter = _integer(state, "tournament_counter", minimum=1)
    for rng_field in ("python_rng_state", "torch_rng_state"):
        if not isinstance(state.get(rng_field), (list, tuple)) or not state[rng_field]:
            raise ValueError(f"checkpoint {rng_field} is missing or malformed")
    expected_state_model_hash = _sha256(state.get("model_hash"), "state model_hash")

    contract = state.get("resume_contract")
    if not isinstance(contract, Mapping):
        raise ValueError("checkpoint resume_contract must be an object")
    if contract.get("phase") != phase or contract.get("seed") != seed:
        raise ValueError("checkpoint resume contract phase/seed disagree with state")
    if contract.get("reward_objective") != REWARD_OBJECTIVE:
        raise ValueError("checkpoint reward objective is not the certified gamma-one objective")
    if contract.get("reward_gamma") != 1.0 or contract.get("reward_scale") != REWARD_SCALE:
        raise ValueError("checkpoint reward gamma/scale contract is invalid")
    _integer(contract, "rollout_steps", minimum=2)
    _integer(contract, "ppo_epochs", minimum=1)
    _integer(contract, "snapshot_interval_decisions", minimum=1)
    environments = _integer(contract, "environment_count", minimum=1)
    processes = _integer(contract, "engine_processes", minimum=1)
    if processes > environments:
        raise ValueError("checkpoint engine_processes exceeds environment_count")
    recurrence = _integer(contract, "recurrence", minimum=1)
    batch_size = _integer(contract, "batch_size", minimum=1)
    if batch_size < recurrence or batch_size % recurrence:
        raise ValueError("checkpoint recurrent batch contract is invalid")
    if contract.get("collector_version") != "vector_v2":
        raise ValueError("checkpoint collector version is unsupported")
    if contract.get("sampler_version") != "per_episode_seat_sha256_v1":
        raise ValueError("checkpoint sampler version is unsupported")
    snapshots = _integer(contract, "maximum_snapshots", minimum=8)
    if snapshots > 12:
        raise ValueError("checkpoint maximum_snapshots exceeds the certified range")
    _integer(contract, "torch_threads", minimum=1)
    learning_rate = contract.get("learning_rate")
    if isinstance(learning_rate, bool) or not isinstance(learning_rate, (int, float)):
        raise ValueError("checkpoint learning_rate must be numeric")
    if not math.isfinite(float(learning_rate)) or float(learning_rate) <= 0:
        raise ValueError("checkpoint learning_rate must be finite and positive")
    device = contract.get("device")
    if not isinstance(device, str) or not device:
        raise ValueError("checkpoint device must be a non-empty string")
    engine_driver_sha256 = _sha256(
        contract.get("engine_driver_sha256"), "resume_contract.engine_driver_sha256"
    )
    config_sha256 = _digest_map(contract.get("config_sha256"), "resume_contract.config_sha256")
    if _digest_map(state.get("config_sha256"), "state.config_sha256") != config_sha256:
        raise ValueError("checkpoint state and resume contract config hashes disagree")

    checkpoint_model_file_sha256 = sha256_file(model_path)
    if checkpoint_manifest.model_format != "pytorch":
        raise ValueError("checkpoint manifest must describe a PyTorch model")
    if (
        checkpoint_manifest.feature_schema_version != FEATURE_SCHEMA_VERSION
        or checkpoint_manifest.action_schema_version != ACTION_SCHEMA_VERSION
        or checkpoint_manifest.ruleset_id != "sng6_regular_65_35_v1"
    ):
        raise ValueError("checkpoint manifest feature/action/ruleset contract is incompatible")
    if checkpoint_manifest.model_file != "model.pt":
        raise ValueError("checkpoint manifest model_file must be model.pt")
    if checkpoint_manifest.model_sha256 != checkpoint_model_file_sha256:
        raise ValueError("checkpoint model.pt file hash disagrees with its manifest")
    if checkpoint_manifest.artifact_status != "experimental":
        raise ValueError("train-phase checkpoint manifest must remain experimental")
    if checkpoint_manifest.agent_id != f"{run_id}-update-{updates:08d}":
        raise ValueError("checkpoint manifest agent id disagrees with run/update")
    checkpoint_training = checkpoint_manifest.training
    expected_training = {
        "phase": phase,
        "seed": seed,
        "updates_completed": updates,
        "decisions_completed": decisions,
        "engine": "pokerlab_training_driver.v1+multi_env.v1",
        "collector": "vector_v2",
        "reward_objective": REWARD_OBJECTIVE,
        "reward_scale": REWARD_SCALE,
        "reward_gamma": 1.0,
    }
    for key, expected in expected_training.items():
        if checkpoint_training.get(key) != expected:
            raise ValueError(f"checkpoint manifest training.{key} disagrees with state/contract")
    if checkpoint_manifest.verification.get("state_model_hash") != expected_state_model_hash:
        raise ValueError("checkpoint manifest does not bind the state model hash")

    model = _load_policy(model_path)
    _verify_optimizer(optimizer_path)
    actual_state_model_hash = model_state_sha256(model)
    if actual_state_model_hash != expected_state_model_hash:
        raise ValueError("loaded model tensor hash disagrees with checkpoint state")
    if model.parameter_count != checkpoint_manifest.parameter_count:
        raise ValueError("checkpoint parameter count disagrees with the loaded policy")

    run_root = root.parent.parent if root.parent.name == "checkpoints" else None
    configs_verified = False
    if run_root is not None:
        config_root = run_root / "configs"
        for name, expected in config_sha256.items():
            config_path = config_root / name
            if not config_path.is_file() or sha256_file(config_path) != expected:
                raise ValueError(f"training run config is missing or has changed: {name}")
        configs_verified = True
    frozen_artifacts, league_artifacts_verified = _verify_league(league, run_root=run_root)

    training_metadata = {
        "trained": True,
        "source": "train_phase_checkpoint",
        "checkpoint_schema_version": CHECKPOINT_SCHEMA,
        "checkpoint_name": root.name,
        "run_id": run_id,
        "phase": phase,
        "seed": seed,
        "updates_completed": updates,
        "decisions_completed": decisions,
        "tournament_counter": tournament_counter,
        "reward_objective": REWARD_OBJECTIVE,
        "reward_scale": REWARD_SCALE,
        "reward_gamma": 1.0,
        "engine_driver_sha256": engine_driver_sha256,
        "config_sha256": config_sha256,
    }
    verification_metadata = {
        "training_checkpoint_verified": True,
        "source_model_file_sha256": checkpoint_model_file_sha256,
        "source_state_model_sha256": actual_state_model_hash,
        "source_state_file_sha256": sha256_file(state_path),
        "source_optimizer_file_sha256": sha256_file(optimizer_path),
        "source_league_file_sha256": sha256_file(league_path),
        "source_checkpoint_manifest_sha256": sha256_file(checkpoint_manifest_path),
        "source_config_files_verified": configs_verified,
        "source_league_artifacts": frozen_artifacts,
        "source_league_artifacts_verified": league_artifacts_verified,
    }
    return LoadedExportSource(model, True, training_metadata, verification_metadata)


def load_export_source(source: str | Path) -> LoadedExportSource:
    """Load either a verified train-phase directory or an explicitly untrained .pt file."""
    path = Path(source).expanduser()
    if path.is_dir():
        return _verify_training_checkpoint(path)
    if not path.is_file() or path.suffix.lower() != ".pt":
        raise ValueError("export source must be a complete train-phase checkpoint directory or a .pt state_dict")
    model = _load_policy(path)
    return LoadedExportSource(
        model=model,
        verified_training_checkpoint=False,
        training_metadata={"trained": False, "source": "standalone_state_dict"},
        verification_metadata={
            "training_checkpoint_verified": False,
            "source_model_file_sha256": sha256_file(path),
            "source_state_model_sha256": model_state_sha256(model),
        },
    )


def _dummy_inputs(model: RecurrentPokerPolicy, batch_size: int = 3) -> tuple[Any, ...]:
    import torch

    generator = torch.Generator(device="cpu").manual_seed(20260816)
    cards = torch.randint(0, 53, (batch_size, CARD_SLOTS), generator=generator)
    scalars = torch.randn(batch_size, SCALAR_FEATURES, generator=generator)
    players = torch.randn(batch_size, MAX_PLAYERS, PLAYER_FEATURES, generator=generator)
    legal = torch.rand(batch_size, ACTION_COUNT, generator=generator) > 0.35
    legal[:, 1] = True
    hidden = model.initial_hidden(batch_size, device="cpu")
    reset = torch.tensor([True] + [False] * (batch_size - 1), dtype=torch.bool)
    return cards, scalars, players, legal, hidden, reset


def export_onnx_fp32(
    model_or_source: RecurrentPokerPolicy | LoadedExportSource,
    output_path: str | Path,
    *,
    agent_id: str,
) -> AgentManifest:
    require_torch()
    import torch

    if isinstance(model_or_source, LoadedExportSource):
        source = model_or_source
        model = source.model
        training_metadata = dict(source.training_metadata)
        verification_metadata = dict(source.verification_metadata)
        trained = source.verified_training_checkpoint
        if training_metadata.get("trained") is not trained:
            raise ValueError("export provenance trained flag is inconsistent")
    else:
        model = model_or_source
        trained = False
        training_metadata = {"trained": False, "source": "unverified_in_memory_model"}
        verification_metadata = {"training_checkpoint_verified": False}

    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    model = model.cpu().eval()
    inputs = _dummy_inputs(model)

    class StepWrapper(torch.nn.Module):
        def __init__(self, policy: RecurrentPokerPolicy) -> None:
            super().__init__()
            self.policy = policy

        def forward(self, cards: Any, scalars: Any, players: Any, legal: Any, hidden: Any, reset: Any) -> Any:
            return self.policy.forward_step(cards, scalars, players, legal, hidden, reset)

    wrapper = StepWrapper(model).eval()
    torch.onnx.export(
        wrapper,
        inputs,
        destination,
        input_names=("cards", "scalars", "players", "legal_mask", "hidden", "hand_reset"),
        output_names=("masked_logits", "value", "place_logits", "next_hidden"),
        dynamic_axes={
            "cards": {0: "batch"},
            "scalars": {0: "batch"},
            "players": {0: "batch"},
            "legal_mask": {0: "batch"},
            "hidden": {1: "batch"},
            "hand_reset": {0: "batch"},
            "masked_logits": {0: "batch"},
            "value": {0: "batch"},
            "place_logits": {0: "batch"},
            "next_hidden": {1: "batch"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    return AgentManifest(
        manifest_version="agent_manifest.v1",
        agent_id=agent_id,
        model_format="onnx-fp32",
        model_sha256=sha256_file(destination),
        model_file=destination.name,
        hidden_size=model.spec.hidden_size,
        stochastic_policy=True,
        quantized=False,
        parameter_count=model.parameter_count,
        artifact_status="trained_candidate" if trained else "untrained_smoke",
        description=(
            "PokerLab trained checkpoint candidate; strength requires a frozen evaluation report."
            if trained
            else "Unverified or standalone policy export for pipeline smoke testing; not a trained claim."
        ),
        training=training_metadata,
        verification=verification_metadata,
    )


def attach_parity_verification(manifest: AgentManifest, result: ParityResult) -> AgentManifest:
    from dataclasses import replace

    return replace(
        manifest,
        verification={
            **manifest.verification,
            "parity_passed": True,
            "onnx_opset": 17,
            "max_logit_error": result.max_logit_error,
            "max_value_error": result.max_value_error,
            "max_place_error": result.max_place_error,
            "max_hidden_error": result.max_hidden_error,
            "maximum_absolute_error": result.maximum_error,
        },
    )


def check_onnx_parity(
    model: RecurrentPokerPolicy,
    onnx_path: str | Path,
    *,
    absolute_tolerance: float = 2e-5,
    relative_tolerance: float = 2e-4,
) -> ParityResult:
    require_torch()
    try:
        import numpy as np
        import onnxruntime as ort
        import torch
    except ModuleNotFoundError as exc:
        raise RuntimeError("install the `export` extra for ONNX parity checks") from exc
    model = model.cpu().eval()
    inputs = _dummy_inputs(model)
    with torch.inference_mode():
        expected = model.forward_step(*inputs)
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    names = ("cards", "scalars", "players", "legal_mask", "hidden", "hand_reset")
    actual = session.run(None, {name: tensor.detach().cpu().numpy() for name, tensor in zip(names, inputs)})
    errors = []
    for expected_tensor, actual_array in zip(expected, actual):
        expected_array = expected_tensor.detach().cpu().numpy()
        np.testing.assert_allclose(actual_array, expected_array, atol=absolute_tolerance, rtol=relative_tolerance)
        errors.append(float(np.max(np.abs(actual_array - expected_array))))
    return ParityResult(*errors)
