from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any, Mapping, Sequence
import hashlib
import json
import math
import os
import random
import shutil
from time import perf_counter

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
from .engine_bridge import (
    BASELINE_STYLES,
    BridgeState,
    EngineCommand,
    ResetRequest,
    VectorRustEngineBridge,
    resolve_engine_driver,
)
from .features import EncodedObservation, encode_observation
from .league import League, LeagueMember, MatchupRecord, MemberKind, PFSPConfig
from .manifest import AgentManifest
from .model import RecurrentPokerPolicy, require_torch
from .ppo import PPOConfig, ppo_loss
from .reward_shaping import TournamentRewardShaper


COLLECTOR_VERSION = "vector_v2"
SAMPLER_VERSION = "per_episode_seat_sha256_v1"


@dataclass(frozen=True, slots=True)
class TrainingSettings:
    phase: str
    run_id: str
    data_root: Path
    workspace_root: Path
    seed: int = 20_260_816
    updates: int = 1
    rollout_steps: int = 64
    ppo_epochs: int = 2
    learning_rate: float = 2.5e-4
    snapshot_interval_decisions: int = 10_000_000
    maximum_snapshots: int = 12
    maximum_engine_actions: int = 100_000
    environment_count: int = 4
    engine_processes: int = 2
    recurrence: int = 32
    batch_size: int = 4096
    device: str = "cpu"
    engine_driver: Path | None = None
    build_engine_driver: bool = True
    resume: Path | None = None
    torch_threads: int = 1
    config_root: Path | None = None

    def __post_init__(self) -> None:
        if self.phase not in PHASES:
            raise ValueError(f"unsupported training phase {self.phase!r}")
        if not RUN_ID.fullmatch(self.run_id):
            raise ValueError("run_id must be a safe lowercase identifier")
        if not 0 <= self.seed < 2**63:
            raise ValueError("seed must fit in a non-negative signed 64-bit integer")
        if self.updates < 1 or self.rollout_steps < 2 or self.ppo_epochs < 1:
            raise ValueError("updates and PPO epochs must be positive; rollout_steps must be at least two")
        if self.learning_rate <= 0 or not math.isfinite(self.learning_rate):
            raise ValueError("learning_rate must be finite and positive")
        if self.snapshot_interval_decisions < 1 or not 8 <= self.maximum_snapshots <= 12:
            raise ValueError("snapshot interval must be positive and maximum_snapshots must be in [8, 12]")
        if self.maximum_engine_actions < self.rollout_steps or self.torch_threads < 1:
            raise ValueError("engine action limit and torch thread count are too small")
        if not 1 <= self.environment_count <= 256:
            raise ValueError("environment_count must be in [1, 256]")
        if not 1 <= self.engine_processes <= self.environment_count:
            raise ValueError("engine_processes must be in [1, environment_count]")
        if self.recurrence < 1 or self.batch_size < self.recurrence:
            raise ValueError("batch_size must be at least one recurrent sequence")
        if self.batch_size % self.recurrence:
            raise ValueError("batch_size must be divisible by recurrence")

    @property
    def run_root(self) -> Path:
        return self.data_root.resolve() / "runs" / self.run_id


@dataclass(frozen=True, slots=True)
class TrainingSummary:
    run_id: str
    phase: str
    updates_before: int
    updates_after: int
    decisions_before: int
    decisions_after: int
    tournaments_started: int
    initial_model_hash: str
    final_model_hash: str
    weights_changed: bool
    latest_checkpoint: str
    latest_snapshot: str
    engine_driver: str
    device: str


@dataclass(slots=True)
class RolloutItem:
    encoded: EncodedObservation
    action: int
    old_log_probability: float
    old_value: float
    reward: float
    done: bool
    hand_reset: bool
    place_target: int = -1
    initial_hidden: tuple[float, ...] | None = None


@dataclass(frozen=True, slots=True)
class RolloutTrajectory:
    env_id: int
    items: tuple[RolloutItem, ...]
    bootstrap_value: float


@dataclass(frozen=True, slots=True)
class RolloutBatch:
    trajectories: tuple[RolloutTrajectory, ...]
    tournaments_started: int
    engine_actions: int
    completed_hand_boundaries: int
    inference_batch_sizes: tuple[int, ...] = ()

    @property
    def items(self) -> tuple[RolloutItem, ...]:
        return tuple(item for trajectory in self.trajectories for item in trajectory.items)

    @property
    def learner_decisions(self) -> int:
        return sum(len(trajectory.items) for trajectory in self.trajectories)


def _import_torch():
    require_torch()
    import torch

    return torch


def _model_hash(model: Any) -> str:
    return model_state_sha256(model)


def _write_json(path: Path, value: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(dict(value), indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def _append_metric(path: Path, value: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(dict(value), sort_keys=True, separators=(",", ":")) + "\n")
        stream.flush()


def _nearest_rank(values: Sequence[int], quantile: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, math.ceil(quantile * len(ordered)) - 1))
    return int(ordered[index])


def _state_as_tuple(value: Any) -> Any:
    if isinstance(value, list):
        return tuple(_state_as_tuple(item) for item in value)
    return value


def _league_payload(league: League, run_root: Path) -> dict[str, Any]:
    members = []
    for member in sorted(league.members.values(), key=lambda item: item.member_id):
        artifact = member.artifact
        if not artifact.startswith("baseline:"):
            artifact = str(Path(artifact).resolve().relative_to(run_root.resolve())).replace("\\", "/")
        members.append({
            "member_id": member.member_id,
            "kind": member.kind.value,
            "artifact": artifact,
            "generation": member.generation,
            "frozen": member.frozen,
            "metadata": dict(member.metadata),
        })
    matchups = [
        {
            "learner_id": learner,
            "opponent_id": opponent,
            "games": record.games,
            "score_sum": record.score_sum,
        }
        for (learner, opponent), record in sorted(league.matchups.items())
    ]
    return {
        "schema_version": LEAGUE_SCHEMA,
        "members": members,
        "matchups": matchups,
        "config": asdict(league.config),
    }


def _baseline_members() -> list[LeagueMember]:
    return [
        LeagueMember(
            member_id=f"baseline-{style}",
            kind=MemberKind.BASELINE,
            artifact=f"baseline:{style}",
            metadata={"source": "poker-engine", "policy": style},
        )
        for style in BASELINE_STYLES
    ]


def _league_from_payload(payload: Mapping[str, Any], source_root: Path, run_root: Path) -> League:
    if payload.get("schema_version") != LEAGUE_SCHEMA:
        raise ValueError("unsupported checkpoint league schema")
    config = PFSPConfig(**dict(payload.get("config", {})))
    members: list[LeagueMember] = []
    import_root = run_root / "snapshots"
    import_root.mkdir(parents=True, exist_ok=True)
    for raw in payload.get("members", ()):
        artifact = str(raw["artifact"])
        if not artifact.startswith("baseline:"):
            source = (source_root / artifact).resolve()
            if source_root.resolve() not in source.parents or not source.is_file():
                raise ValueError(f"checkpoint league artifact is missing or escapes its run: {source}")
            expected_hash = str(dict(raw.get("metadata", {})).get("model_sha256", ""))
            if len(expected_hash) != 64 or _sha256_file(source) != expected_hash:
                raise ValueError(f"checkpoint league artifact hash mismatch: {source}")
            if source_root.resolve() == run_root.resolve():
                artifact = str(source)
            else:
                destination = import_root / f"imported-{raw['member_id']}.pt"
                if not destination.exists():
                    shutil.copy2(source, destination)
                if _sha256_file(destination) != expected_hash:
                    raise ValueError(f"imported league artifact hash mismatch: {destination}")
                artifact = str(destination.resolve())
        members.append(LeagueMember(
            member_id=str(raw["member_id"]),
            kind=MemberKind(str(raw["kind"])),
            artifact=artifact,
            generation=int(raw.get("generation", 0)),
            frozen=bool(raw.get("frozen", True)),
            metadata={str(key): str(value) for key, value in dict(raw.get("metadata", {})).items()},
        ))
    league = League(members, config)
    for raw in payload.get("matchups", ()):
        league.matchups[(str(raw["learner_id"]), str(raw["opponent_id"]))] = MatchupRecord(
            games=int(raw["games"]), score_sum=float(raw["score_sum"])
        )
    return league


def _save_snapshot(model: Any, run_root: Path, generation: int, torch: Any) -> Path:
    snapshots = run_root / "snapshots"
    snapshots.mkdir(parents=True, exist_ok=True)
    destination = snapshots / f"snapshot-{generation:08d}.pt"
    if destination.exists():
        raise FileExistsError(f"immutable snapshot already exists: {destination}")
    temporary = destination.with_suffix(".pt.tmp")
    torch.save(model.state_dict(), temporary)
    os.replace(temporary, destination)
    return destination.resolve()


def _advance_league(league: League, snapshot: Path, generation: int, maximum: int) -> LeagueMember:
    for member_id, member in list(league.members.items()):
        if member.kind is MemberKind.RECENT:
            league.members[member_id] = replace(member, kind=MemberKind.HISTORICAL)
    recent = LeagueMember(
        member_id=f"snapshot-{generation:08d}",
        kind=MemberKind.RECENT,
        artifact=str(snapshot),
        generation=generation,
        metadata={"model_sha256": _sha256_file(snapshot)},
    )
    league.add(recent)
    snapshots = sorted(
        (member for member in league.members.values() if member.kind in {MemberKind.RECENT, MemberKind.HISTORICAL}),
        key=lambda item: item.generation,
    )
    while len(snapshots) > maximum:
        oldest = snapshots.pop(0)
        league.members.pop(oldest.member_id, None)
        for key in [key for key in league.matchups if oldest.member_id in key]:
            league.matchups.pop(key, None)
    return recent


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _resolve_resume(path: Path) -> Path:
    if str(path).startswith("gs://"):
        raise ValueError("train-phase resumes from a local mounted checkpoint; stage gs:// data before launch")
    resolved = path.expanduser().resolve()
    if resolved.is_file() and resolved.name == "latest.json":
        pointer = json.loads(resolved.read_text(encoding="utf-8"))
        base = resolved.parent.resolve()
        resolved = (base / str(pointer["checkpoint"])).resolve()
        if resolved != base and base not in resolved.parents:
            raise ValueError("resume latest.json escapes its run directory")
    elif resolved.is_dir() and (resolved / "latest.json").is_file():
        base = resolved.resolve()
        pointer = json.loads((base / "latest.json").read_text(encoding="utf-8"))
        resolved = (base / str(pointer["checkpoint"])).resolve()
        if resolved != base and base not in resolved.parents:
            raise ValueError("resume latest.json escapes its run directory")
    elif resolved.is_dir() and not (resolved / "state.json").is_file():
        pointers = sorted(resolved.rglob("latest.json"))
        if len(pointers) != 1:
            raise ValueError("staged resume directory must contain exactly one run latest.json")
        pointer = json.loads(pointers[0].read_text(encoding="utf-8"))
        base = pointers[0].parent.resolve()
        resolved = (base / str(pointer["checkpoint"])).resolve()
        if resolved != base and base not in resolved.parents:
            raise ValueError("staged latest.json escapes its run directory")
    if not resolved.is_dir() or not (resolved / "state.json").is_file():
        raise FileNotFoundError(f"resume checkpoint is incomplete: {resolved}")
    return resolved


def _checkpoint_source_root(checkpoint: Path) -> Path:
    if checkpoint.parent.name != "checkpoints":
        raise ValueError("checkpoint must be inside a run's checkpoints directory")
    return checkpoint.parent.parent.resolve()


def _config_contract(settings: TrainingSettings) -> dict[str, str]:
    source_root = (
        settings.config_root.resolve()
        if settings.config_root is not None
        else settings.workspace_root.resolve() / "training" / "configs"
    )
    contract: dict[str, str] = {}
    destination_root = settings.run_root / "configs"
    destination_root.mkdir(parents=True, exist_ok=True)
    for name in CONFIG_FILENAMES:
        source = source_root / name
        if not source.is_file():
            raise FileNotFoundError(f"training reproducibility config is missing: {source}")
        digest = _sha256_file(source)
        destination = destination_root / name
        if destination.exists():
            if _sha256_file(destination) != digest:
                raise ValueError(f"run config changed after creation: {destination}")
        else:
            shutil.copy2(source, destination)
        contract[name] = digest
    return contract


def _resume_contract(settings: TrainingSettings, driver: Path) -> dict[str, Any]:
    return {
        "phase": settings.phase,
        "seed": settings.seed,
        "rollout_steps": settings.rollout_steps,
        "ppo_epochs": settings.ppo_epochs,
        "learning_rate": settings.learning_rate,
        "snapshot_interval_decisions": settings.snapshot_interval_decisions,
        "maximum_snapshots": settings.maximum_snapshots,
        "collector_version": COLLECTOR_VERSION,
        "sampler_version": SAMPLER_VERSION,
        "environment_count": settings.environment_count,
        "engine_processes": settings.engine_processes,
        "recurrence": settings.recurrence,
        "batch_size": settings.batch_size,
        "device": settings.device,
        "torch_threads": settings.torch_threads,
        "reward_objective": REWARD_OBJECTIVE,
        "reward_scale": REWARD_SCALE,
        "reward_gamma": 1.0,
        "engine_driver_sha256": _sha256_file(driver),
        "config_sha256": _config_contract(settings),
    }


def _save_checkpoint(
    *,
    model: Any,
    optimizer: Any,
    league: League,
    settings: TrainingSettings,
    torch: Any,
    state: Mapping[str, Any],
) -> Path:
    checkpoints = settings.run_root / "checkpoints"
    checkpoints.mkdir(parents=True, exist_ok=True)
    generation = int(state["updates_completed"])
    destination = checkpoints / f"checkpoint-{generation:08d}"
    if destination.exists():
        raise FileExistsError(f"immutable checkpoint already exists: {destination}")
    temporary = checkpoints / f".checkpoint-{generation:08d}.tmp"
    temporary.mkdir(parents=False, exist_ok=False)
    torch.save(model.state_dict(), temporary / "model.pt")
    torch.save(optimizer.state_dict(), temporary / "optimizer.pt")
    (temporary / "state.json").write_text(
        json.dumps(dict(state), indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    (temporary / "league.json").write_text(
        json.dumps(_league_payload(league, settings.run_root), indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    AgentManifest(
        manifest_version="agent_manifest.v1",
        agent_id=f"{settings.run_id}-update-{generation:08d}",
        model_format="pytorch",
        model_sha256=_sha256_file(temporary / "model.pt"),
        model_file="model.pt",
        parameter_count=model.parameter_count,
        artifact_status="experimental",
        description="Vectorized Rust/PPO pilot checkpoint; no strength claim.",
        training={
            "phase": settings.phase,
            "seed": settings.seed,
            "updates_completed": generation,
            "decisions_completed": int(state["decisions_completed"]),
            "engine": "pokerlab_training_driver.v1+multi_env.v1",
            "collector": COLLECTOR_VERSION,
            "reward_objective": REWARD_OBJECTIVE,
            "reward_scale": REWARD_SCALE,
            "reward_gamma": 1.0,
        },
        verification={"state_model_hash": str(state["model_hash"])},
    ).to_json(temporary / "agent.manifest.json")
    os.replace(temporary, destination)
    _write_json(
        settings.run_root / "latest.json",
        {"schema_version": CHECKPOINT_SCHEMA, "checkpoint": str(destination.relative_to(settings.run_root)).replace("\\", "/")},
    )
    return destination.resolve()


def _tensor_inputs(encoded: EncodedObservation, device: Any, torch: Any) -> tuple[Any, ...]:
    cards = torch.tensor([encoded.cards], dtype=torch.long, device=device)
    scalars = torch.tensor([encoded.scalars], dtype=torch.float32, device=device)
    players = torch.tensor([encoded.players], dtype=torch.float32, device=device)
    legal = torch.tensor([encoded.legal_mask], dtype=torch.bool, device=device)
    return cards, scalars, players, legal


@dataclass(frozen=True, slots=True)
class _PolicyRow:
    key: tuple[int, int]
    encoded: EncodedObservation
    hidden: Any | None
    hand_reset: bool
    generator: Any | None


@dataclass(frozen=True, slots=True)
class _PolicyResult:
    action: int | None
    log_probability: float | None
    value: float
    next_hidden: Any


def _policy_step_batch(
    model: Any,
    rows: Sequence[_PolicyRow],
    device: Any,
    torch: Any,
    *,
    sample: bool = True,
) -> dict[tuple[int, int], _PolicyResult]:
    """Run one recurrent inference call while keeping sampling streams per row."""
    if not rows:
        return {}
    ordered = sorted(rows, key=lambda row: row.key)
    if len({row.key for row in ordered}) != len(ordered):
        raise ValueError("policy batches cannot contain duplicate row keys")
    cards = torch.tensor([row.encoded.cards for row in ordered], dtype=torch.long, device=device)
    scalars = torch.tensor([row.encoded.scalars for row in ordered], dtype=torch.float32, device=device)
    players = torch.tensor([row.encoded.players for row in ordered], dtype=torch.float32, device=device)
    legal = torch.tensor([row.encoded.legal_mask for row in ordered], dtype=torch.bool, device=device)
    resets = torch.tensor([row.hand_reset for row in ordered], dtype=torch.bool, device=device)
    hidden_rows = [
        row.hidden if row.hidden is not None else model.initial_hidden(1, device=device)
        for row in ordered
    ]
    hidden = torch.cat(hidden_rows, dim=1).to(device=device)
    with torch.inference_mode():
        logits, values, _, next_hidden = model.forward_step(
            cards, scalars, players, legal, hidden, resets
        )
        probabilities = torch.softmax(logits, dim=-1).cpu()
    results: dict[tuple[int, int], _PolicyResult] = {}
    for index, row in enumerate(ordered):
        action: int | None = None
        log_probability: float | None = None
        if sample:
            if row.generator is None:
                raise ValueError("sampled policy rows require an independent generator")
            action = int(torch.multinomial(probabilities[index], 1, generator=row.generator).item())
            log_probability = float(torch.log(probabilities[index, action].clamp_min(1e-12)).item())
        results[row.key] = _PolicyResult(
            action=action,
            log_probability=log_probability,
            value=float(values[index].detach().cpu().item()),
            next_hidden=next_hidden[:, index : index + 1].detach().clone(),
        )
    return results


def _policy_step(
    model: Any,
    encoded: EncodedObservation,
    hidden: Any | None,
    hand_reset: bool,
    generator: Any,
    device: Any,
    torch: Any,
) -> tuple[int, float, float, Any]:
    result = _policy_step_batch(
        model,
        (_PolicyRow((0, 0), encoded, hidden, hand_reset, generator),),
        device,
        torch,
    )[(0, 0)]
    assert result.action is not None and result.log_probability is not None
    return result.action, result.log_probability, result.value, result.next_hidden


def _hidden_tuple(hidden: Any | None, model: Any, device: Any) -> tuple[float, ...]:
    source = hidden if hidden is not None else model.initial_hidden(1, device=device)
    return tuple(float(value) for value in source[0, 0].detach().cpu().tolist())


def _stable_seed(master_seed: int, *parts: object) -> int:
    payload = "\x1f".join((str(master_seed), *(str(part) for part in parts))).encode("utf-8")
    return int.from_bytes(hashlib.sha256(payload).digest()[:8], "big") & ((1 << 63) - 1)


def _new_generator(torch: Any, seed: int) -> Any:
    generator = torch.Generator(device="cpu")
    generator.manual_seed(seed)
    return generator


def _load_frozen_policy(path: str, device: Any, torch: Any) -> Any:
    model = RecurrentPokerPolicy().to(device)
    state = torch.load(path, map_location=device, weights_only=True)
    model.load_state_dict(state)
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    return model


def _lineup(
    league: League,
    learner_seat: int,
    rng: random.Random,
) -> tuple[dict[int, LeagueMember], tuple[str, ...]]:
    opponents = league.sample_lineup("learner", 5, rng)
    assignments: dict[int, LeagueMember] = {}
    styles = ["random"] * 6
    for seat, member in zip((seat for seat in range(6) if seat != learner_seat), opponents):
        assignments[seat] = member
        if member.artifact.startswith("baseline:"):
            styles[seat] = member.artifact.split(":", 1)[1]
    return assignments, tuple(styles)


def _terminal_outcome(
    state: BridgeState,
    learner_seat: int,
) -> tuple[tuple[float, ...], tuple[float, ...], int]:
    stacks = [0.0] * 6
    prizes = [0.0] * 6
    place = None
    for player in state.terminal_players:
        stacks[player.seat] = float(player.stack)
        prizes[player.seat] = float(player.prize)
        if player.seat == learner_seat:
            place = player.place
    if place is None:
        raise RuntimeError("terminal response omitted learner placement")
    return tuple(stacks), tuple(prizes), place - 1


def _credit_rollout_reward(
    items: list[RolloutItem],
    reward: float,
    preferred_index: int | None,
    fallback_index: int | None,
) -> float:
    """Credit a hand-boundary reward or carry it until a learner transition exists."""
    index = preferred_index if preferred_index is not None else fallback_index
    if index is None:
        return reward
    items[index].reward += reward
    return 0.0


@dataclass(slots=True)
class _EnvSlot:
    env_id: int
    target_steps: int
    items: list[RolloutItem] = field(default_factory=list)
    state: BridgeState | None = None
    tournament_index: int = -1
    learner_seat: int = 0
    assignments: dict[int, LeagueMember] = field(default_factory=dict)
    reward_shaper: TournamentRewardShaper | None = None
    hidden_by_seat: dict[int, Any] = field(default_factory=dict)
    hand_by_seat: dict[int, int] = field(default_factory=dict)
    generators_by_seat: dict[int, Any] = field(default_factory=dict)
    episode_start: int = 0
    hand_last_learner_index: int | None = None
    episode_last_learner_index: int | None = None
    carried_reward: float = 0.0
    bootstrap_value: float = 0.0
    frozen: bool = False


def _configure_episode(
    slot: _EnvSlot,
    *,
    tournament_index: int,
    league: League,
    settings: TrainingSettings,
    rng: random.Random,
    torch: Any,
) -> ResetRequest:
    learner_seat = tournament_index % 6
    assignments, styles = _lineup(league, learner_seat, rng)
    slot.tournament_index = tournament_index
    slot.learner_seat = learner_seat
    slot.assignments = assignments
    slot.reward_shaper = None
    slot.hidden_by_seat.clear()
    slot.hand_by_seat.clear()
    slot.generators_by_seat = {
        seat: _new_generator(
            torch,
            _stable_seed(
                settings.seed,
                SAMPLER_VERSION,
                tournament_index,
                seat,
                "learner" if seat == learner_seat else assignments[seat].member_id,
            ),
        )
        for seat in range(6)
    }
    slot.episode_start = len(slot.items)
    slot.hand_last_learner_index = None
    slot.episode_last_learner_index = None
    slot.carried_reward = 0.0
    tournament_seed = (settings.seed + tournament_index * 1_000_003) % (2**64)
    return ResetRequest(tournament_seed, styles)


def _prepare_live_slot(slot: _EnvSlot) -> tuple[EncodedObservation, bool, int, int]:
    state = slot.state
    if state is None or state.done or state.observation is None or state.legal_actions is None:
        raise RuntimeError("cannot prepare a missing or terminal vector environment")
    observation = state.observation
    completed_boundaries = 0
    if slot.reward_shaper is None:
        slot.reward_shaper = TournamentRewardShaper.from_observation(
            observation, scale=REWARD_SCALE, gamma=1.0
        )
    else:
        previous_hand = slot.reward_shaper.hand_number
        shaped = slot.reward_shaper.advance(observation)
        if observation.hand_number != previous_hand:
            slot.carried_reward = _credit_rollout_reward(
                slot.items,
                slot.carried_reward + shaped[slot.learner_seat],
                slot.hand_last_learner_index,
                slot.episode_last_learner_index,
            )
            slot.hand_last_learner_index = None
            completed_boundaries = observation.hand_number - previous_hand
    seat = observation.acting_seat
    hand_reset = slot.hand_by_seat.get(seat) != observation.hand_number
    slot.hand_by_seat[seat] = observation.hand_number
    return encode_observation(observation, state.legal_actions), hand_reset, seat, completed_boundaries


def _finish_slot_episode(
    slot: _EnvSlot,
    league_records: list[tuple[int, int, int, str, float]],
) -> int:
    state = slot.state
    if state is None or not state.done:
        raise RuntimeError("cannot finish a live vector environment")
    if slot.reward_shaper is None:
        raise RuntimeError("terminal tournament never exposed a public observation")
    final_stacks, prizes, place_target = _terminal_outcome(state, slot.learner_seat)
    shaped = slot.reward_shaper.finish(final_stacks, prizes)
    if len(slot.items) > slot.episode_start:
        slot.carried_reward = _credit_rollout_reward(
            slot.items,
            slot.carried_reward + shaped[slot.learner_seat],
            slot.hand_last_learner_index,
            slot.episode_last_learner_index,
        )
        if slot.carried_reward != 0.0:
            raise AssertionError("terminal reward had no learner transition")
        assert slot.episode_last_learner_index is not None
        slot.items[slot.episode_last_learner_index].done = True
        slot.items[slot.episode_last_learner_index].place_target = place_target
    score = (5 - place_target) / 5.0
    for seat, member in sorted(slot.assignments.items()):
        league_records.append((slot.env_id, slot.tournament_index, seat, member.member_id, score))
    return 1


def _collect_rollout(
    *,
    model: Any,
    league: League,
    settings: TrainingSettings,
    driver: Path,
    rng: random.Random,
    tournament_counter: int,
    device: Any,
    torch: Any,
) -> RolloutBatch:
    model.eval()
    policy_cache: dict[str, Any] = {}
    engine_actions = 0
    tournaments_started = 0
    completed_hand_boundaries = 0
    inference_batch_sizes: list[int] = []
    active_environments = min(settings.environment_count, settings.rollout_steps)
    base, remainder = divmod(settings.rollout_steps, active_environments)
    slots = {
        env_id: _EnvSlot(env_id, base + (1 if env_id < remainder else 0))
        for env_id in range(active_environments)
    }
    next_tournament = tournament_counter
    league_records: list[tuple[int, int, int, str, float]] = []

    def reset_slots(bridge: VectorRustEngineBridge, env_ids: Sequence[int]) -> None:
        nonlocal next_tournament, tournaments_started
        resets: dict[int, ResetRequest] = {}
        for env_id in sorted(env_ids):
            resets[env_id] = _configure_episode(
                slots[env_id],
                tournament_index=next_tournament,
                league=league,
                settings=settings,
                rng=rng,
                torch=torch,
            )
            next_tournament += 1
            tournaments_started += 1
        states = bridge.reset_many(resets)
        for env_id, state in states.items():
            slots[env_id].state = state

    with VectorRustEngineBridge(
        driver,
        process_count=min(settings.engine_processes, active_environments),
        environment_count=active_environments,
    ) as bridge:
        reset_slots(bridge, tuple(slots))
        while not all(slot.frozen for slot in slots.values()):
            to_reset: list[int] = []
            for env_id in sorted(slots):
                slot = slots[env_id]
                if slot.frozen or slot.state is None or not slot.state.done:
                    continue
                completed_hand_boundaries += _finish_slot_episode(slot, league_records)
                if len(slot.items) >= slot.target_steps:
                    slot.bootstrap_value = 0.0
                    slot.frozen = True
                else:
                    to_reset.append(env_id)
            if to_reset:
                reset_slots(bridge, to_reset)

            learner_rows: list[_PolicyRow] = []
            bootstrap_rows: list[_PolicyRow] = []
            snapshot_rows: dict[str, list[_PolicyRow]] = {}
            commands: dict[int, EngineCommand] = {}
            learner_context: dict[int, tuple[EncodedObservation, bool, int, tuple[float, ...]]] = {}

            for env_id in sorted(slots):
                slot = slots[env_id]
                if slot.frozen:
                    continue
                encoded, hand_reset, seat, boundaries = _prepare_live_slot(slot)
                completed_hand_boundaries += boundaries
                hidden = slot.hidden_by_seat.get(seat)
                row = _PolicyRow(
                    (env_id, seat),
                    encoded,
                    hidden,
                    hand_reset,
                    slot.generators_by_seat[seat],
                )
                if seat == slot.learner_seat:
                    if len(slot.items) >= slot.target_steps:
                        bootstrap_rows.append(row)
                    else:
                        learner_rows.append(row)
                        learner_context[env_id] = (
                            encoded,
                            hand_reset,
                            seat,
                            _hidden_tuple(hidden, model, device),
                        )
                    continue
                member = slot.assignments[seat]
                if member.artifact.startswith("baseline:"):
                    commands[env_id] = EngineCommand.baseline()
                else:
                    snapshot_rows.setdefault(member.artifact, []).append(row)

            if bootstrap_rows:
                inference_batch_sizes.append(len(bootstrap_rows))
                bootstrap_results = _policy_step_batch(
                    model, bootstrap_rows, device, torch, sample=False
                )
                for row in bootstrap_rows:
                    slot = slots[row.key[0]]
                    slot.bootstrap_value = bootstrap_results[row.key].value
                    slot.frozen = True

            if learner_rows:
                inference_batch_sizes.append(len(learner_rows))
                learner_results = _policy_step_batch(model, learner_rows, device, torch)
                for row in sorted(learner_rows, key=lambda item: item.key):
                    env_id, seat = row.key
                    slot = slots[env_id]
                    result = learner_results[row.key]
                    assert result.action is not None and result.log_probability is not None
                    encoded, hand_reset, _, initial_hidden = learner_context[env_id]
                    slot.hidden_by_seat[seat] = result.next_hidden
                    slot.items.append(RolloutItem(
                        encoded=encoded,
                        action=result.action,
                        old_log_probability=result.log_probability,
                        old_value=result.value,
                        reward=slot.carried_reward,
                        done=False,
                        hand_reset=hand_reset,
                        initial_hidden=initial_hidden,
                    ))
                    slot.carried_reward = 0.0
                    slot.hand_last_learner_index = len(slot.items) - 1
                    slot.episode_last_learner_index = len(slot.items) - 1
                    commands[env_id] = EngineCommand.action(result.action)

            for artifact in sorted(snapshot_rows):
                opponent = policy_cache.get(artifact)
                if opponent is None:
                    opponent = _load_frozen_policy(artifact, device, torch)
                    policy_cache[artifact] = opponent
                rows = snapshot_rows[artifact]
                inference_batch_sizes.append(len(rows))
                results = _policy_step_batch(opponent, rows, device, torch)
                for row in sorted(rows, key=lambda item: item.key):
                    env_id, seat = row.key
                    result = results[row.key]
                    assert result.action is not None
                    slots[env_id].hidden_by_seat[seat] = result.next_hidden
                    commands[env_id] = EngineCommand.action(result.action)

            if commands:
                if engine_actions + len(commands) > settings.maximum_engine_actions:
                    raise RuntimeError("Rust rollout exceeded maximum_engine_actions")
                states = bridge.step_many(commands)
                engine_actions += len(commands)
                for env_id, state in states.items():
                    slots[env_id].state = state
            elif not all(slot.frozen for slot in slots.values()):
                raise AssertionError("vector collector made no progress")

    for _, _, _, member_id, score in sorted(league_records):
        league.record("learner", member_id, score)
    trajectories = tuple(
        RolloutTrajectory(slot.env_id, tuple(slot.items), slot.bootstrap_value)
        for slot in sorted(slots.values(), key=lambda item: item.env_id)
    )
    batch = RolloutBatch(
        trajectories=trajectories,
        tournaments_started=tournaments_started,
        engine_actions=engine_actions,
        completed_hand_boundaries=completed_hand_boundaries,
        inference_batch_sizes=tuple(inference_batch_sizes),
    )
    if batch.learner_decisions != settings.rollout_steps:
        raise AssertionError("vector collector returned the wrong learner transition count")
    return batch


def _trajectory_advantages(
    trajectory: RolloutTrajectory,
    config: PPOConfig,
) -> tuple[list[float], list[float]]:
    rewards = [item.reward for item in trajectory.items]
    values = [item.old_value for item in trajectory.items]
    dones = [item.done for item in trajectory.items]
    advantages = [0.0] * len(trajectory.items)
    gae = 0.0
    for index in range(len(trajectory.items) - 1, -1, -1):
        next_value = trajectory.bootstrap_value if index == len(trajectory.items) - 1 else values[index + 1]
        nonterminal = 0.0 if dones[index] else 1.0
        delta = rewards[index] + config.gamma * next_value * nonterminal - values[index]
        gae = delta + config.gamma * config.gae_lambda * nonterminal * gae
        advantages[index] = gae
    returns = [advantage + value for advantage, value in zip(advantages, values)]
    return advantages, returns


def _advantages(
    batch: RolloutBatch,
    config: PPOConfig,
    torch: Any,
    device: Any,
) -> tuple[Any, Any, Any]:
    """Return padded [environment,time] GAE tensors without crossing trajectories."""
    if not batch.trajectories:
        raise ValueError("a rollout batch must contain at least one trajectory")
    maximum = max(len(trajectory.items) for trajectory in batch.trajectories)
    advantage_rows: list[list[float]] = []
    return_rows: list[list[float]] = []
    valid_rows: list[list[bool]] = []
    for trajectory in batch.trajectories:
        advantages, returns = _trajectory_advantages(trajectory, config)
        padding = maximum - len(trajectory.items)
        advantage_rows.append(advantages + [0.0] * padding)
        return_rows.append(returns + [0.0] * padding)
        valid_rows.append([True] * len(trajectory.items) + [False] * padding)
    return (
        torch.tensor(advantage_rows, dtype=torch.float32, device=device),
        torch.tensor(return_rows, dtype=torch.float32, device=device),
        torch.tensor(valid_rows, dtype=torch.bool, device=device),
    )


@dataclass(frozen=True, slots=True)
class _RolloutChunk:
    items: tuple[RolloutItem, ...]
    advantages: tuple[float, ...]
    returns: tuple[float, ...]


def _optimize(
    model: Any,
    optimizer: Any,
    batch: RolloutBatch,
    epochs: int,
    config: PPOConfig,
    device: Any,
    torch: Any,
    *,
    recurrence: int = 32,
    batch_size: int = 4096,
) -> dict[str, float]:
    return _optimize_recurrent(
        model, optimizer, batch, epochs, config, device, torch,
        recurrence=recurrence, batch_size=batch_size,
    )


def _optimize_recurrent(
    model: Any,
    optimizer: Any,
    batch: RolloutBatch,
    epochs: int,
    config: PPOConfig,
    device: Any,
    torch: Any,
    *,
    recurrence: int,
    batch_size: int,
) -> dict[str, float]:
    chunks: list[_RolloutChunk] = []
    for trajectory in sorted(batch.trajectories, key=lambda item: item.env_id):
        advantages, returns = _trajectory_advantages(trajectory, config)
        for start in range(0, len(trajectory.items), recurrence):
            stop = min(start + recurrence, len(trajectory.items))
            chunks.append(_RolloutChunk(
                trajectory.items[start:stop],
                tuple(advantages[start:stop]),
                tuple(returns[start:stop]),
            ))
    if not chunks:
        raise ValueError("cannot optimize an empty rollout")
    chunks_per_minibatch = max(1, batch_size // recurrence)
    totals = {
        "loss_total": 0.0,
        "loss_policy": 0.0,
        "loss_value": 0.0,
        "entropy": 0.0,
        "approximate_kl": 0.0,
        "clip_fraction": 0.0,
        "gradient_norm": 0.0,
    }
    optimizer_steps = 0
    model.train()
    for _ in range(epochs):
        for offset in range(0, len(chunks), chunks_per_minibatch):
            selected = chunks[offset : offset + chunks_per_minibatch]
            padding_cards = (0,) * 7
            padding_scalars = (0.0,) * 32
            padding_players = tuple((0.0,) * 8 for _ in range(6))
            padding_legal = (True,) + (False,) * 9

            def padded_values(values: Sequence[Any], padding: Any) -> list[Any]:
                return list(values) + [padding] * (recurrence - len(values))

            cards = torch.tensor([
                padded_values([item.encoded.cards for item in chunk.items], padding_cards)
                for chunk in selected
            ], dtype=torch.long, device=device)
            scalars = torch.tensor([
                padded_values([item.encoded.scalars for item in chunk.items], padding_scalars)
                for chunk in selected
            ], dtype=torch.float32, device=device)
            players = torch.tensor([
                padded_values([item.encoded.players for item in chunk.items], padding_players)
                for chunk in selected
            ], dtype=torch.float32, device=device)
            legal = torch.tensor([
                padded_values([item.encoded.legal_mask for item in chunk.items], padding_legal)
                for chunk in selected
            ], dtype=torch.bool, device=device)
            resets = torch.tensor([
                padded_values([item.hand_reset for item in chunk.items], True)
                for chunk in selected
            ], dtype=torch.bool, device=device)
            actions = torch.tensor([
                padded_values([item.action for item in chunk.items], 0)
                for chunk in selected
            ], dtype=torch.long, device=device)
            old_log_probabilities = torch.tensor([
                padded_values([item.old_log_probability for item in chunk.items], 0.0)
                for chunk in selected
            ], dtype=torch.float32, device=device)
            old_values = torch.tensor([
                padded_values([item.old_value for item in chunk.items], 0.0)
                for chunk in selected
            ], dtype=torch.float32, device=device)
            place_targets = torch.tensor([
                padded_values([item.place_target for item in chunk.items], -1)
                for chunk in selected
            ], dtype=torch.long, device=device)
            advantages = torch.tensor([
                padded_values(chunk.advantages, 0.0) for chunk in selected
            ], dtype=torch.float32, device=device)
            returns = torch.tensor([
                padded_values(chunk.returns, 0.0) for chunk in selected
            ], dtype=torch.float32, device=device)
            valid = torch.tensor([
                [True] * len(chunk.items) + [False] * (recurrence - len(chunk.items))
                for chunk in selected
            ], dtype=torch.bool, device=device)
            hidden_rows = []
            for chunk in selected:
                initial = chunk.items[0].initial_hidden
                if initial is None:
                    hidden_rows.append([0.0] * model.spec.hidden_size)
                else:
                    hidden_rows.append(list(initial))
            hidden = torch.tensor(hidden_rows, dtype=torch.float32, device=device).unsqueeze(0)
            output = model(cards, scalars, players, legal, hidden=hidden, hand_reset=resets)
            loss = ppo_loss(
                logits=output.logits,
                values=output.value,
                actions=actions,
                old_log_probabilities=old_log_probabilities,
                old_values=old_values,
                advantages=advantages,
                returns=returns,
                valid=valid,
                place_logits=output.place_logits,
                place_targets=place_targets,
                config=config,
            )
            optimizer.zero_grad(set_to_none=True)
            loss.total.backward()
            gradient_norm = torch.nn.utils.clip_grad_norm_(model.parameters(), config.max_gradient_norm)
            optimizer.step()
            values = {
                "loss_total": float(loss.total.detach().cpu()),
                "loss_policy": float(loss.policy.detach().cpu()),
                "loss_value": float(loss.value.detach().cpu()),
                "entropy": float(loss.entropy.detach().cpu()),
                "approximate_kl": float(loss.approximate_kl.detach().cpu()),
                "clip_fraction": float(loss.clip_fraction.detach().cpu()),
                "gradient_norm": float(gradient_norm.detach().cpu()),
            }
            for name, value in values.items():
                totals[name] += value
            optimizer_steps += 1
    return {name: value / optimizer_steps for name, value in totals.items()}


def run_training(settings: TrainingSettings) -> TrainingSummary:
    torch = _import_torch()
    torch.set_num_threads(settings.torch_threads)
    torch.manual_seed(settings.seed)
    device = torch.device(settings.device)
    if device.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but torch.cuda.is_available() is false")
    settings.run_root.mkdir(parents=True, exist_ok=True)
    driver = resolve_engine_driver(
        settings.workspace_root,
        explicit=settings.engine_driver,
        build_if_missing=settings.build_engine_driver,
    )
    config_hashes = _config_contract(settings)
    model = RecurrentPokerPolicy().to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=settings.learning_rate)
    rng = random.Random(settings.seed)
    updates_completed = 0
    decisions_completed = 0
    tournament_counter = 0
    parent_checkpoint: str | None = None

    if settings.resume is not None:
        checkpoint = _resolve_resume(settings.resume)
        source_root = _checkpoint_source_root(checkpoint)
        state = json.loads((checkpoint / "state.json").read_text(encoding="utf-8"))
        if state.get("schema_version") != CHECKPOINT_SCHEMA:
            raise ValueError("unsupported training checkpoint schema")
        contract = _resume_contract(settings, driver)
        if state.get("resume_contract") != contract:
            raise ValueError("resume settings or Rust engine binary do not match the checkpoint contract")
        model.load_state_dict(torch.load(checkpoint / "model.pt", map_location=device, weights_only=True))
        if _model_hash(model) != state.get("model_hash"):
            raise ValueError("checkpoint model hash does not match state.json")
        optimizer.load_state_dict(torch.load(checkpoint / "optimizer.pt", map_location=device, weights_only=True))
        rng.setstate(_state_as_tuple(state["python_rng_state"]))
        torch.set_rng_state(torch.tensor(state["torch_rng_state"], dtype=torch.uint8))
        updates_completed = int(state["updates_completed"])
        decisions_completed = int(state["decisions_completed"])
        tournament_counter = int(state["tournament_counter"])
        league = _league_from_payload(
            json.loads((checkpoint / "league.json").read_text(encoding="utf-8")),
            source_root,
            settings.run_root,
        )
        parent_checkpoint = str(checkpoint)
    else:
        initial_snapshot = _save_snapshot(model, settings.run_root, 0, torch)
        league = League(_baseline_members())
        _advance_league(league, initial_snapshot, 0, settings.maximum_snapshots)

    updates_before = updates_completed
    decisions_before = decisions_completed
    invocation_initial_hash = _model_hash(model)
    latest_snapshot = next(
        member.artifact for member in league.members.values() if member.kind is MemberKind.RECENT
    )
    latest_checkpoint: Path | None = None
    tournaments_started_total = 0
    ppo_config = PPOConfig()

    for _ in range(settings.updates):
        rollout_started = perf_counter()
        batch = _collect_rollout(
            model=model,
            league=league,
            settings=settings,
            driver=driver,
            rng=rng,
            tournament_counter=tournament_counter,
            device=device,
            torch=torch,
        )
        rollout_seconds = perf_counter() - rollout_started
        tournament_counter += batch.tournaments_started
        tournaments_started_total += batch.tournaments_started
        optimize_started = perf_counter()
        metrics = _optimize(
            model,
            optimizer,
            batch,
            settings.ppo_epochs,
            ppo_config,
            device,
            torch,
            recurrence=settings.recurrence,
            batch_size=settings.batch_size,
        )
        optimize_seconds = perf_counter() - optimize_started
        updates_completed += 1
        decisions_at_update_start = decisions_completed
        decisions_completed += batch.learner_decisions
        crossed_snapshot_boundary = (
            decisions_at_update_start // settings.snapshot_interval_decisions
            < decisions_completed // settings.snapshot_interval_decisions
        )
        if crossed_snapshot_boundary:
            snapshot = _save_snapshot(model, settings.run_root, updates_completed, torch)
            _advance_league(league, snapshot, updates_completed, settings.maximum_snapshots)
            latest_snapshot = str(snapshot)
        final_hash = _model_hash(model)
        state = {
            "schema_version": CHECKPOINT_SCHEMA,
            "run_id": settings.run_id,
            "parent_checkpoint": parent_checkpoint,
            "phase": settings.phase,
            "seed": settings.seed,
            "updates_completed": updates_completed,
            "decisions_completed": decisions_completed,
            "tournament_counter": tournament_counter,
            "python_rng_state": rng.getstate(),
            "torch_rng_state": torch.get_rng_state().tolist(),
            "model_hash": final_hash,
            "engine_driver": str(driver),
            "resume_contract": _resume_contract(settings, driver),
            "config_sha256": config_hashes,
            "checkpoint_uri": os.environ.get("POKERLAB_CHECKPOINT_URI"),
        }
        latest_checkpoint = _save_checkpoint(
            model=model,
            optimizer=optimizer,
            league=league,
            settings=settings,
            torch=torch,
            state=state,
        )
        _append_metric(settings.run_root / "metrics.jsonl", {
            "update": updates_completed,
            "decisions": decisions_completed,
            "rollout_decisions": batch.learner_decisions,
            "engine_actions": batch.engine_actions,
            "engine_processes": settings.engine_processes,
            "environment_count": settings.environment_count,
            "inference_forward_calls": len(batch.inference_batch_sizes),
            "inference_rows": sum(batch.inference_batch_sizes),
            "inference_batch_mean": (
                sum(batch.inference_batch_sizes) / len(batch.inference_batch_sizes)
                if batch.inference_batch_sizes else 0.0
            ),
            "inference_batch_max": max(batch.inference_batch_sizes, default=0),
            "inference_batch_p99": _nearest_rank(batch.inference_batch_sizes, 0.99),
            "rollout_wall_seconds": rollout_seconds,
            "optimization_wall_seconds": optimize_seconds,
            "learner_decisions_per_second": batch.learner_decisions / max(rollout_seconds, 1e-12),
            "engine_actions_per_second": batch.engine_actions / max(rollout_seconds, 1e-12),
            "completed_hand_boundaries": batch.completed_hand_boundaries,
            "rollout_reward_sum": sum(item.reward for item in batch.items),
            "tournaments_started": batch.tournaments_started,
            "model_hash": final_hash,
            **metrics,
        })

    assert latest_checkpoint is not None
    final_hash = _model_hash(model)
    summary = TrainingSummary(
        run_id=settings.run_id,
        phase=settings.phase,
        updates_before=updates_before,
        updates_after=updates_completed,
        decisions_before=decisions_before,
        decisions_after=decisions_completed,
        tournaments_started=tournaments_started_total,
        initial_model_hash=invocation_initial_hash,
        final_model_hash=final_hash,
        weights_changed=invocation_initial_hash != final_hash,
        latest_checkpoint=str(latest_checkpoint),
        latest_snapshot=str(latest_snapshot),
        engine_driver=str(driver),
        device=str(device),
    )
    _write_json(settings.run_root / "last_summary.json", asdict(summary))
    if not summary.weights_changed:
        raise RuntimeError("PPO update completed without changing model weights")
    return summary
