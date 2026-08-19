from __future__ import annotations

from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Mapping, Sequence
import hashlib
import json
import math
import os
import random
import shutil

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
from .engine_bridge import BASELINE_STYLES, BridgeState, RustEngineBridge, resolve_engine_driver
from .features import EncodedObservation, encode_observation
from .league import League, LeagueMember, MatchupRecord, MemberKind, PFSPConfig
from .manifest import AgentManifest
from .model import RecurrentPokerPolicy, require_torch
from .ppo import PPOConfig, ppo_loss
from .reward_shaping import TournamentRewardShaper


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
    snapshot_interval_updates: int = 1
    maximum_snapshots: int = 12
    maximum_engine_actions: int = 100_000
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
        if self.snapshot_interval_updates < 1 or not 8 <= self.maximum_snapshots <= 12:
            raise ValueError("snapshot interval must be positive and maximum_snapshots must be in [8, 12]")
        if self.maximum_engine_actions < self.rollout_steps or self.torch_threads < 1:
            raise ValueError("engine action limit and torch thread count are too small")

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


@dataclass(frozen=True, slots=True)
class RolloutBatch:
    items: tuple[RolloutItem, ...]
    bootstrap_value: float
    tournaments_started: int
    engine_actions: int
    completed_hand_boundaries: int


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
        "snapshot_interval_updates": settings.snapshot_interval_updates,
        "maximum_snapshots": settings.maximum_snapshots,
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
        description="Sequential Rust/PPO pilot checkpoint; no strength claim.",
        training={
            "phase": settings.phase,
            "seed": settings.seed,
            "updates_completed": generation,
            "decisions_completed": int(state["decisions_completed"]),
            "engine": "pokerlab_training_driver.v1",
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


def _policy_step(
    model: Any,
    encoded: EncodedObservation,
    hidden: Any | None,
    hand_reset: bool,
    generator: Any,
    device: Any,
    torch: Any,
) -> tuple[int, float, float, Any]:
    if hidden is None:
        hidden = model.initial_hidden(1, device=device)
    cards, scalars, players, legal = _tensor_inputs(encoded, device, torch)
    reset = torch.tensor([hand_reset], dtype=torch.bool, device=device)
    with torch.inference_mode():
        logits, values, _, next_hidden = model.forward_step(cards, scalars, players, legal, hidden, reset)
        probabilities = torch.softmax(logits[0], dim=-1)
        action = int(torch.multinomial(probabilities.cpu(), 1, generator=generator).item())
        log_probability = float(torch.log(probabilities[action].clamp_min(1e-12)).item())
        value = float(values[0].item())
    return action, log_probability, value, next_hidden.detach()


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


def _collect_rollout(
    *,
    model: Any,
    league: League,
    settings: TrainingSettings,
    driver: Path,
    rng: random.Random,
    action_generator: Any,
    tournament_counter: int,
    device: Any,
    torch: Any,
) -> RolloutBatch:
    items: list[RolloutItem] = []
    model.eval()
    policy_cache: dict[str, Any] = {}
    engine_actions = 0
    tournaments_started = 0
    bootstrap_value = 0.0
    completed_hand_boundaries = 0

    with RustEngineBridge(driver) as bridge:
        while len(items) < settings.rollout_steps:
            learner_seat = tournament_counter % 6
            assignments, styles = _lineup(league, learner_seat, rng)
            tournament_seed = settings.seed + tournament_counter * 1_000_003
            state = bridge.reset(tournament_seed, styles)
            tournament_counter += 1
            tournaments_started += 1
            episode_start = len(items)
            hidden_by_seat: dict[int, Any] = {}
            hand_by_seat: dict[int, int] = {}
            reward_shaper: TournamentRewardShaper | None = None
            hand_last_learner_index: int | None = None
            episode_last_learner_index: int | None = None
            carried_reward = 0.0

            while True:
                if engine_actions >= settings.maximum_engine_actions:
                    raise RuntimeError("Rust rollout exceeded maximum_engine_actions")
                if state.done:
                    if reward_shaper is None:
                        raise RuntimeError("terminal tournament never exposed a public observation")
                    if len(items) > episode_start:
                        final_stacks, prizes, place_target = _terminal_outcome(state, learner_seat)
                        shaped = reward_shaper.finish(final_stacks, prizes)
                        carried_reward = _credit_rollout_reward(
                            items,
                            carried_reward + shaped[learner_seat],
                            hand_last_learner_index,
                            episode_last_learner_index,
                        )
                        if carried_reward != 0.0:
                            raise AssertionError("terminal reward had no learner transition")
                        assert episode_last_learner_index is not None
                        items[episode_last_learner_index].done = True
                        items[episode_last_learner_index].place_target = place_target
                        completed_hand_boundaries += 1
                        score = (5 - place_target) / 5.0
                        for member in assignments.values():
                            league.record("learner", member.member_id, score)
                    break
                assert state.observation is not None and state.legal_actions is not None
                observation = state.observation
                if reward_shaper is None:
                    reward_shaper = TournamentRewardShaper.from_observation(
                        observation, scale=REWARD_SCALE, gamma=1.0
                    )
                else:
                    previous_hand = reward_shaper.hand_number
                    shaped = reward_shaper.advance(observation)
                    if observation.hand_number != previous_hand:
                        carried_reward = _credit_rollout_reward(
                            items,
                            carried_reward + shaped[learner_seat],
                            hand_last_learner_index,
                            episode_last_learner_index,
                        )
                        hand_last_learner_index = None
                        completed_hand_boundaries += 1
                seat = observation.acting_seat
                reset = hand_by_seat.get(seat) != observation.hand_number
                hand_by_seat[seat] = observation.hand_number
                encoded = encode_observation(observation, state.legal_actions)
                if seat == learner_seat:
                    action, log_probability, value, hidden = _policy_step(
                        model, encoded, hidden_by_seat.get(seat), reset,
                        action_generator, device, torch,
                    )
                    hidden_by_seat[seat] = hidden
                    items.append(
                        RolloutItem(
                            encoded,
                            action,
                            log_probability,
                            value,
                            carried_reward,
                            False,
                            reset,
                        )
                    )
                    carried_reward = 0.0
                    hand_last_learner_index = len(items) - 1
                    episode_last_learner_index = len(items) - 1
                    state = bridge.step(action)
                    engine_actions += 1
                    if len(items) >= settings.rollout_steps:
                        while not state.done:
                            assert state.observation is not None and state.legal_actions is not None
                            next_observation = state.observation
                            assert reward_shaper is not None
                            previous_hand = reward_shaper.hand_number
                            shaped = reward_shaper.advance(next_observation)
                            if next_observation.hand_number != previous_hand:
                                carried_reward = _credit_rollout_reward(
                                    items,
                                    carried_reward + shaped[learner_seat],
                                    hand_last_learner_index,
                                    episode_last_learner_index,
                                )
                                hand_last_learner_index = None
                                completed_hand_boundaries += 1
                            next_seat = next_observation.acting_seat
                            next_reset = hand_by_seat.get(next_seat) != next_observation.hand_number
                            hand_by_seat[next_seat] = next_observation.hand_number
                            if next_seat == learner_seat:
                                next_encoded = encode_observation(next_observation, state.legal_actions)
                                _, _, bootstrap_value, _ = _policy_step(
                                    model, next_encoded, hidden_by_seat.get(next_seat), next_reset,
                                    action_generator, device, torch,
                                )
                                break
                            member = assignments[next_seat]
                            if member.artifact.startswith("baseline:"):
                                state = bridge.baseline_step()
                            else:
                                opponent = policy_cache.get(member.artifact)
                                if opponent is None:
                                    opponent = _load_frozen_policy(member.artifact, device, torch)
                                    policy_cache[member.artifact] = opponent
                                next_encoded = encode_observation(next_observation, state.legal_actions)
                                opponent_action, _, _, opponent_hidden = _policy_step(
                                    opponent, next_encoded, hidden_by_seat.get(next_seat), next_reset,
                                    action_generator, device, torch,
                                )
                                hidden_by_seat[next_seat] = opponent_hidden
                                state = bridge.step(opponent_action)
                            engine_actions += 1
                            if engine_actions >= settings.maximum_engine_actions:
                                raise RuntimeError("Rust rollout exceeded maximum_engine_actions")
                        if state.done:
                            assert reward_shaper is not None
                            final_stacks, prizes, place_target = _terminal_outcome(state, learner_seat)
                            shaped = reward_shaper.finish(final_stacks, prizes)
                            carried_reward = _credit_rollout_reward(
                                items,
                                carried_reward + shaped[learner_seat],
                                hand_last_learner_index,
                                episode_last_learner_index,
                            )
                            if carried_reward != 0.0:
                                raise AssertionError("terminal reward had no learner transition")
                            assert episode_last_learner_index is not None
                            items[episode_last_learner_index].done = True
                            items[episode_last_learner_index].place_target = place_target
                            completed_hand_boundaries += 1
                            score = (5 - place_target) / 5.0
                            for member in assignments.values():
                                league.record("learner", member.member_id, score)
                            bootstrap_value = 0.0
                        return RolloutBatch(
                            tuple(items),
                            bootstrap_value,
                            tournaments_started,
                            engine_actions,
                            completed_hand_boundaries,
                        )
                else:
                    member = assignments[seat]
                    if member.artifact.startswith("baseline:"):
                        state = bridge.baseline_step()
                    else:
                        opponent = policy_cache.get(member.artifact)
                        if opponent is None:
                            opponent = _load_frozen_policy(member.artifact, device, torch)
                            policy_cache[member.artifact] = opponent
                        action, _, _, hidden = _policy_step(
                            opponent, encoded, hidden_by_seat.get(seat), reset,
                            action_generator, device, torch,
                        )
                        hidden_by_seat[seat] = hidden
                        state = bridge.step(action)
                    engine_actions += 1
    raise AssertionError("rollout loop must return after collecting its target")


def _advantages(batch: RolloutBatch, config: PPOConfig, torch: Any, device: Any) -> tuple[Any, Any]:
    rewards = [item.reward for item in batch.items]
    values = [item.old_value for item in batch.items]
    dones = [item.done for item in batch.items]
    advantages = [0.0] * len(batch.items)
    gae = 0.0
    for index in range(len(batch.items) - 1, -1, -1):
        next_value = batch.bootstrap_value if index == len(batch.items) - 1 else values[index + 1]
        nonterminal = 0.0 if dones[index] else 1.0
        delta = rewards[index] + config.gamma * next_value * nonterminal - values[index]
        gae = delta + config.gamma * config.gae_lambda * nonterminal * gae
        advantages[index] = gae
    returns = [advantage + value for advantage, value in zip(advantages, values)]
    return (
        torch.tensor([advantages], dtype=torch.float32, device=device),
        torch.tensor([returns], dtype=torch.float32, device=device),
    )


def _optimize(
    model: Any,
    optimizer: Any,
    batch: RolloutBatch,
    epochs: int,
    config: PPOConfig,
    device: Any,
    torch: Any,
) -> dict[str, float]:
    cards = torch.tensor([[item.encoded.cards for item in batch.items]], dtype=torch.long, device=device)
    scalars = torch.tensor([[item.encoded.scalars for item in batch.items]], dtype=torch.float32, device=device)
    players = torch.tensor([[item.encoded.players for item in batch.items]], dtype=torch.float32, device=device)
    legal = torch.tensor([[item.encoded.legal_mask for item in batch.items]], dtype=torch.bool, device=device)
    resets = torch.tensor([[item.hand_reset for item in batch.items]], dtype=torch.bool, device=device)
    actions = torch.tensor([[item.action for item in batch.items]], dtype=torch.long, device=device)
    old_log_probabilities = torch.tensor(
        [[item.old_log_probability for item in batch.items]], dtype=torch.float32, device=device
    )
    old_values = torch.tensor([[item.old_value for item in batch.items]], dtype=torch.float32, device=device)
    valid = torch.ones_like(actions, dtype=torch.bool)
    place_targets = torch.tensor([[item.place_target for item in batch.items]], dtype=torch.long, device=device)
    advantages, returns = _advantages(batch, config, torch, device)
    metrics: dict[str, float] = {}
    model.train()
    for _ in range(epochs):
        output = model(cards, scalars, players, legal, hand_reset=resets)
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
        metrics = {
            "loss_total": float(loss.total.detach().cpu()),
            "loss_policy": float(loss.policy.detach().cpu()),
            "loss_value": float(loss.value.detach().cpu()),
            "entropy": float(loss.entropy.detach().cpu()),
            "approximate_kl": float(loss.approximate_kl.detach().cpu()),
            "clip_fraction": float(loss.clip_fraction.detach().cpu()),
            "gradient_norm": float(gradient_norm.detach().cpu()),
        }
    return metrics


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
    action_generator = torch.Generator(device="cpu")
    action_generator.manual_seed(settings.seed ^ 0xA5A5_5A5A)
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
        action_generator.set_state(torch.tensor(state["action_generator_state"], dtype=torch.uint8))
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
        batch = _collect_rollout(
            model=model,
            league=league,
            settings=settings,
            driver=driver,
            rng=rng,
            action_generator=action_generator,
            tournament_counter=tournament_counter,
            device=device,
            torch=torch,
        )
        tournament_counter += batch.tournaments_started
        tournaments_started_total += batch.tournaments_started
        metrics = _optimize(
            model, optimizer, batch, settings.ppo_epochs, ppo_config, device, torch
        )
        updates_completed += 1
        decisions_completed += len(batch.items)
        if updates_completed % settings.snapshot_interval_updates == 0:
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
            "action_generator_state": action_generator.get_state().tolist(),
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
            "rollout_decisions": len(batch.items),
            "engine_actions": batch.engine_actions,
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
