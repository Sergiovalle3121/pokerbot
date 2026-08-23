from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from dataclasses import dataclass
from pathlib import Path
from threading import Lock, RLock
from time import monotonic
from typing import Any, Callable, Mapping, Sequence, TypeVar
import json
import math
import os
import shutil
import subprocess

from .action_masking import ActionId, LegalActionSet
from .env_protocol import (
    DEFAULT_BASELINE_STYLES,
    EngineCommand,
    ResetRequest,
    validate_engine_batch,
)
from .schema import ActionRecord, FEATURE_SCHEMA_VERSION, MAX_PLAYERS, Observation, assert_no_private_leak

PROTOCOL_VERSION = "pokerlab_training_driver.v1"
VECTOR_FEATURE = "multi_env.v1"
BUCKET_TO_ACTION = {
    "fold": ActionId.FOLD,
    "check_call": ActionId.CHECK_CALL,
    "raise_min": ActionId.RAISE_MIN,
    "pot33": ActionId.POT_033,
    "pot50": ActionId.POT_050,
    "pot75": ActionId.POT_075,
    "pot100": ActionId.POT_100,
    "pot150": ActionId.POT_150,
    "pot200": ActionId.POT_200,
    "all_in": ActionId.ALL_IN,
}
STREET_TO_INDEX = {"preflop": 0, "flop": 1, "turn": 2, "river": 3, "complete": 3}
BASELINE_STYLES = DEFAULT_BASELINE_STYLES

_Result = TypeVar("_Result")


class VectorBridgeError(RuntimeError):
    """A vector worker failed after a command may have mutated engine state."""


@dataclass(frozen=True, slots=True)
class TerminalPlayer:
    seat: int
    place: int
    prize: int
    stack: int


@dataclass(frozen=True, slots=True)
class BridgeState:
    done: bool
    observation: Observation | None
    legal_actions: LegalActionSet | None
    hand_reset: bool
    terminal_players: tuple[TerminalPlayer, ...] = ()
    replay_hash: str | None = None


def _cargo_executable() -> str | None:
    discovered = shutil.which("cargo")
    if discovered:
        return discovered
    candidate = Path.home() / ".cargo" / "bin" / ("cargo.exe" if os.name == "nt" else "cargo")
    return str(candidate) if candidate.is_file() else None


def resolve_engine_driver(
    workspace_root: str | Path,
    *,
    explicit: str | Path | None = None,
    build_if_missing: bool = True,
) -> Path:
    root = Path(workspace_root).resolve()
    executable_name = "poker_training_driver.exe" if os.name == "nt" else "poker_training_driver"
    candidates = []
    configured = explicit or os.environ.get("POKERLAB_ENGINE_DRIVER")
    if configured:
        candidates.append(Path(configured).expanduser())
    candidates.extend((root / "target" / "release" / executable_name, root / "target" / "debug" / executable_name))
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved.is_file():
            return resolved
    if not build_if_missing:
        raise FileNotFoundError("poker_training_driver was not found; pass --engine-driver or enable building")
    cargo = _cargo_executable()
    if cargo is None:
        raise FileNotFoundError("Cargo is required to build the local Rust training driver")
    manifest = root / "crates" / "poker-engine" / "Cargo.toml"
    if not manifest.is_file():
        raise FileNotFoundError(f"poker-engine manifest not found: {manifest}")
    subprocess.run(
        [cargo, "build", "--manifest-path", str(manifest), "--bin", "poker_training_driver"],
        cwd=root,
        check=True,
        shell=False,
    )
    output = root / "target" / "debug" / executable_name
    if not output.is_file():
        raise FileNotFoundError(f"Cargo succeeded but did not create {output}")
    return output.resolve()


def _action_kind(value: Any) -> str:
    if isinstance(value, Mapping):
        return str(value.get("kind", ""))
    return str(value)


def _assert_no_private_leak_recursive(value: Any) -> None:
    if isinstance(value, Mapping):
        assert_no_private_leak(value)
        for nested in value.values():
            _assert_no_private_leak_recursive(nested)
    elif isinstance(value, (list, tuple)):
        for nested in value:
            _assert_no_private_leak_recursive(nested)


def _convert_observation(raw: Mapping[str, Any], tournament_id: str) -> tuple[Observation, LegalActionSet]:
    _assert_no_private_leak_recursive(raw)
    players = sorted(raw.get("players", ()), key=lambda item: int(item["seat"]))
    if len(players) != MAX_PLAYERS or [int(item["seat"]) for item in players] != list(range(MAX_PLAYERS)):
        raise ValueError("Rust driver observation must contain seats 0..5 exactly once")
    actor = int(raw["acting_seat"])
    legal_mask = [False] * len(ActionId)
    amounts = [0] * len(ActionId)
    actor_street_commitment = int(players[actor]["street_contribution"])
    for option in raw.get("legal_actions", ()):
        bucket = str(option.get("bucket", ""))
        try:
            action = BUCKET_TO_ACTION[bucket]
        except KeyError as exc:
            raise ValueError(f"unsupported Rust action bucket {bucket!r}") from exc
        if legal_mask[action]:
            raise ValueError(f"duplicate Rust action bucket {bucket!r}")
        legal_mask[action] = True
        amount = option.get("amount_to")
        amounts[action] = actor_street_commitment if amount is None else int(amount)
    legal = LegalActionSet(tuple(legal_mask), tuple(amounts))

    history: list[ActionRecord] = []
    for record in raw.get("action_history", ()):
        kind = _action_kind(record.get("action"))
        action = 0 if kind == "fold" else 1 if kind in {"check", "call"} else 2
        history.append(ActionRecord(
            street=STREET_TO_INDEX[str(record["street"])],
            seat=int(record["seat"]),
            action=action,
            amount=int(record.get("bet_to", 0)),
            pot_after=int(record.get("pot_after", 0)),
        ))
    active = tuple(str(item["state"]) != "eliminated" for item in players)
    all_in = tuple(str(item["state"]) == "all_in" for item in players)
    hand_number = int(raw["hand_number"])
    minimum_raise = raw.get("minimum_raise_to")
    observation = Observation(
        schema_version=FEATURE_SCHEMA_VERSION,
        tournament_id=tournament_id,
        hand_number=hand_number,
        acting_seat=actor,
        button_seat=int(raw["button"]),
        hero_cards=tuple(int(card) for card in raw["hero_hole_cards"]),
        board=tuple(int(card) for card in raw.get("board", ())),
        stacks=tuple(int(item["stack"]) for item in players),
        committed=tuple(int(item["total_contribution"]) for item in players),
        active=active,
        all_in=all_in,
        pot=int(raw["pot"]),
        amount_to_call=int(raw["to_call"]),
        min_raise_to=int(minimum_raise if minimum_raise is not None else raw["maximum_raise_to"]),
        small_blind=int(raw["small_blind"]),
        big_blind=int(raw["big_blind"]),
        level_index=(hand_number - 1) // 12,
        payouts=tuple(int(value) for value in raw["payouts"]),
        action_history=tuple(history),
    )
    return observation, legal


def _convert_state(response: Mapping[str, Any], tournament_id: str) -> BridgeState:
    _assert_no_private_leak_recursive(response)
    done = response.get("done")
    hand_reset = response.get("hand_reset")
    if not isinstance(done, bool) or not isinstance(hand_reset, bool):
        raise RuntimeError("Rust response returned non-boolean done or hand_reset")
    if done:
        if response.get("observation") is not None:
            raise RuntimeError("terminal Rust response exposed an observation")
        players = tuple(
            TerminalPlayer(
                int(item["seat"]),
                int(item["place"]),
                int(item["prize"]),
                int(item["stack"]),
            )
            for item in response.get("players", ())
        )
        if len(players) != MAX_PLAYERS:
            raise RuntimeError("terminal Rust response did not contain six placements")
        return BridgeState(
            True,
            None,
            None,
            hand_reset,
            players,
            response.get("replay_hash"),
        )
    raw = response.get("observation")
    if not isinstance(raw, dict):
        raise RuntimeError("non-terminal Rust response omitted its observation")
    if response.get("players") not in (None, []):
        raise RuntimeError("non-terminal Rust response contained terminal players")
    if response.get("replay_hash") is not None:
        raise RuntimeError("non-terminal Rust response contained a replay hash")
    observation, legal = _convert_observation(raw, tournament_id)
    return BridgeState(False, observation, legal, hand_reset)


class RustEngineBridge:
    """One deterministic tournament process speaking JSONL to the Rust engine.

    This adapter is intentionally sequential. It proves the end-to-end contract
    against the real rules engine but is not the future vectorized rollout path.
    """

    def __init__(self, executable: str | Path) -> None:
        path = Path(executable).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        self._process = subprocess.Popen(
            [str(path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            shell=False,
            creationflags=creation_flags,
        )
        self._tournament_id = "uninitialized"

    def __enter__(self) -> "RustEngineBridge":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _request(self, payload: Mapping[str, Any]) -> Mapping[str, Any]:
        if self._process.stdin is None or self._process.stdout is None:
            raise RuntimeError("Rust engine bridge pipes are unavailable")
        self._process.stdin.write(json.dumps(dict(payload), separators=(",", ":")) + "\n")
        self._process.stdin.flush()
        line = self._process.stdout.readline()
        if not line:
            stderr = self._process.stderr.read() if self._process.stderr is not None else ""
            raise RuntimeError(
                f"Rust engine driver exited unexpectedly with code {self._process.poll()}: {stderr.strip()}"
            )
        response = json.loads(line)
        if not isinstance(response, dict) or response.get("protocol") != PROTOCOL_VERSION:
            raise RuntimeError("Rust engine driver returned an incompatible protocol response")
        if response.get("ok") is not True:
            raise RuntimeError(f"Rust engine driver rejected command: {response.get('error', 'unknown error')}")
        return response

    def _state(self, response: Mapping[str, Any]) -> BridgeState:
        return _convert_state(response, self._tournament_id)

    def reset(self, seed: int, baseline_styles: Sequence[str] = BASELINE_STYLES) -> BridgeState:
        if seed < 0 or seed >= 2**64:
            raise ValueError("Rust tournament seed must fit in u64")
        styles = tuple(str(style) for style in baseline_styles)
        if len(styles) != MAX_PLAYERS or any(style not in BASELINE_STYLES for style in styles):
            raise ValueError("baseline_styles must contain six supported Rust styles")
        self._tournament_id = f"rust-{seed}"
        return self._state(self._request({"op": "reset", "seed": seed, "baseline_styles": styles}))

    def step(self, action: int | ActionId) -> BridgeState:
        return self._state(self._request({"op": "step", "action_id": int(action)}))

    def baseline_step(self) -> BridgeState:
        return self._state(self._request({"op": "baseline_step"}))

    def close(self) -> None:
        if self._process.poll() is None:
            try:
                self._request({"op": "close"})
            except (BrokenPipeError, RuntimeError, json.JSONDecodeError):
                self._process.terminate()
        try:
            self._process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait(timeout=5)
        finally:
            for stream in (self._process.stdin, self._process.stdout, self._process.stderr):
                if stream is not None:
                    stream.close()


class _VectorDriverWorker:
    def __init__(self, executable: Path, worker_id: int) -> None:
        creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        self.worker_id = worker_id
        self._process = subprocess.Popen(
            [str(executable)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            shell=False,
            creationflags=creation_flags,
        )
        self._request_lock = Lock()
        self._tournament_ids: dict[int, str] = {}
        self._streams_closed = False

    def _request(self, payload: Mapping[str, Any]) -> Mapping[str, Any]:
        with self._request_lock:
            if self._process.poll() is not None:
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} is not running "
                    f"(exit code {self._process.returncode})"
                )
            if self._process.stdin is None or self._process.stdout is None:
                raise VectorBridgeError(f"Rust vector worker {self.worker_id} pipes are unavailable")
            self._process.stdin.write(json.dumps(dict(payload), separators=(",", ":")) + "\n")
            self._process.stdin.flush()
            line = self._process.stdout.readline()
            if not line:
                code = self._process.poll()
                if code is None:
                    self._process.kill()
                    code = self._process.wait(timeout=5)
                stderr = self._process.stderr.read() if self._process.stderr is not None else ""
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} exited unexpectedly "
                    f"with code {code}: {stderr.strip()}"
                )
            response = json.loads(line)
            if not isinstance(response, dict) or response.get("protocol") != PROTOCOL_VERSION:
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} returned an incompatible protocol response"
                )
            if response.get("ok") is not True:
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} rejected command: "
                    f"{response.get('error', 'unknown error')}"
                )
            return response

    def capabilities(self) -> tuple[int, int]:
        response = self._request({"op": "capabilities"})
        features = response.get("features")
        if not isinstance(features, list) or VECTOR_FEATURE not in features:
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} does not advertise {VECTOR_FEATURE}"
            )
        maximum = response.get("max_batch_size")
        if isinstance(maximum, bool) or not isinstance(maximum, int) or maximum < 1:
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} returned an invalid max_batch_size"
            )
        maximum_environments = response.get("max_environments")
        if (
            isinstance(maximum_environments, bool)
            or not isinstance(maximum_environments, int)
            or maximum_environments < 1
        ):
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} returned an invalid max_environments"
            )
        return maximum, maximum_environments

    def _parse_batch(
        self,
        response: Mapping[str, Any],
        expected_env_ids: tuple[int, ...],
        tournament_ids: Mapping[int, str],
    ) -> dict[int, BridgeState]:
        _assert_no_private_leak_recursive(response)
        if response.get("feature") != VECTOR_FEATURE:
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} omitted the {VECTOR_FEATURE} response marker"
            )
        if response.get("error") is not None:
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} returned an error on a successful batch"
            )
        raw_states = response.get("states")
        if not isinstance(raw_states, list):
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} omitted its batch states"
            )
        raw_ids: list[int] = []
        converted: dict[int, BridgeState] = {}
        for raw in raw_states:
            if not isinstance(raw, dict):
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} returned a non-object batch state"
                )
            env_id = raw.get("env_id")
            if isinstance(env_id, bool) or not isinstance(env_id, int):
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} returned an invalid env_id"
                )
            raw_ids.append(env_id)
            tournament_id = tournament_ids.get(env_id, self._tournament_ids.get(env_id))
            if tournament_id is None:
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} returned unknown environment {env_id}"
                )
            if env_id in converted:
                raise VectorBridgeError(
                    f"Rust vector worker {self.worker_id} returned duplicate environment {env_id}"
                )
            converted[env_id] = _convert_state(raw, tournament_id)
        if tuple(raw_ids) != expected_env_ids:
            raise VectorBridgeError(
                f"Rust vector worker {self.worker_id} returned environment ids "
                f"{tuple(raw_ids)}, expected {expected_env_ids}"
            )
        return converted

    def reset_many(self, resets: Mapping[int, ResetRequest]) -> dict[int, BridgeState]:
        env_ids = tuple(sorted(resets))
        tournament_ids = {env_id: f"rust-{resets[env_id].seed}" for env_id in env_ids}
        response = self._request({
            "op": "reset_many",
            "resets": [
                {
                    "env_id": env_id,
                    "seed": resets[env_id].seed,
                    "baseline_styles": list(resets[env_id].baseline_styles),
                }
                for env_id in env_ids
            ],
        })
        states = self._parse_batch(response, env_ids, tournament_ids)
        self._tournament_ids.update(tournament_ids)
        return states

    def step_many(self, commands: Mapping[int, EngineCommand]) -> dict[int, BridgeState]:
        env_ids = tuple(sorted(commands))
        steps = []
        for env_id in env_ids:
            command = commands[env_id]
            step: dict[str, Any] = {"env_id": env_id, "kind": command.kind}
            if command.action_id is not None:
                step["action_id"] = command.action_id
            steps.append(step)
        response = self._request({"op": "step_many", "steps": steps})
        return self._parse_batch(response, env_ids, {})

    def abort(self) -> None:
        if self._process.poll() is None:
            self._process.kill()
            try:
                self._process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass

    def close_streams(self) -> None:
        if self._streams_closed:
            return
        self._streams_closed = True
        for stream in (self._process.stdin, self._process.stdout, self._process.stderr):
            if stream is not None:
                stream.close()

    def close(self) -> None:
        try:
            if self._process.poll() is None:
                self._request({"op": "close"})
            self._process.wait(timeout=5)
        except (BrokenPipeError, RuntimeError, json.JSONDecodeError, subprocess.TimeoutExpired):
            self.abort()
        finally:
            self.close_streams()


class VectorRustEngineBridge:
    """Persistent, fail-closed pool of sharded Rust multi-environment drivers."""

    def __init__(
        self,
        executable: str | Path,
        process_count: int,
        environment_count: int,
        *,
        request_timeout_seconds: float = 30.0,
    ) -> None:
        path = Path(executable).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        if isinstance(environment_count, bool) or not isinstance(environment_count, int):
            raise ValueError("environment_count must be an integer")
        if isinstance(process_count, bool) or not isinstance(process_count, int):
            raise ValueError("process_count must be an integer")
        if environment_count < 1 or process_count < 1 or process_count > environment_count:
            raise ValueError("require 1 <= process_count <= environment_count")
        if not math.isfinite(request_timeout_seconds) or request_timeout_seconds <= 0:
            raise ValueError("request_timeout_seconds must be finite and positive")

        self._environment_count = environment_count
        self._process_count = process_count
        self._request_timeout_seconds = float(request_timeout_seconds)
        self._shards = tuple(
            tuple(env_id for env_id in range(environment_count) if env_id % process_count == worker_id)
            for worker_id in range(process_count)
        )
        self._workers: list[_VectorDriverWorker] = []
        self._states: dict[int, BridgeState] = {}
        self._lock = RLock()
        self._closed = False
        self._poisoned = False
        self._executor: ThreadPoolExecutor | None = None

        try:
            self._workers = [
                _VectorDriverWorker(path, worker_id) for worker_id in range(process_count)
            ]
            self._executor = ThreadPoolExecutor(
                max_workers=process_count,
                thread_name_prefix="pokerlab-vector-driver",
            )
            capabilities = self._call_workers(
                {worker_id: worker.capabilities for worker_id, worker in enumerate(self._workers)}
            )
            for worker_id, (maximum_batch, maximum_environments) in capabilities.items():
                shard_size = len(self._shards[worker_id])
                if maximum_batch < shard_size or maximum_environments < shard_size:
                    raise VectorBridgeError(
                        f"Rust vector worker {worker_id} supports batches of {maximum_batch} "
                        f"and {maximum_environments} environments but its fixed shard "
                        f"contains {shard_size}"
                    )
        except BaseException:
            self._fail_closed()
            raise

    def __enter__(self) -> "VectorRustEngineBridge":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    @property
    def environment_count(self) -> int:
        return self._environment_count

    @property
    def process_count(self) -> int:
        return self._process_count

    @property
    def shards(self) -> tuple[tuple[int, ...], ...]:
        return self._shards

    @property
    def closed(self) -> bool:
        return self._closed

    def _ensure_open(self) -> None:
        if self._poisoned:
            raise VectorBridgeError("Rust vector engine pool is poisoned after a worker failure")
        if self._closed:
            raise VectorBridgeError("Rust vector engine pool is closed")

    def _call_workers(self, calls: Mapping[int, Callable[[], _Result]]) -> dict[int, _Result]:
        executor = self._executor
        if executor is None:
            raise VectorBridgeError("Rust vector engine executor is unavailable")
        futures: dict[int, Future[_Result]] = {
            worker_id: executor.submit(call) for worker_id, call in calls.items()
        }
        deadline = monotonic() + self._request_timeout_seconds
        results: dict[int, _Result] = {}
        for worker_id in sorted(futures):
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise VectorBridgeError("Rust vector engine batch exceeded its request timeout")
            try:
                results[worker_id] = futures[worker_id].result(timeout=remaining)
            except FutureTimeoutError as exc:
                raise VectorBridgeError(
                    f"Rust vector worker {worker_id} exceeded its request timeout"
                ) from exc
        return results

    def _fail_closed(self) -> None:
        self._poisoned = True
        self._closed = True
        for worker in self._workers:
            worker.abort()
        if self._executor is not None:
            self._executor.shutdown(wait=True, cancel_futures=True)
            self._executor = None
        for worker in self._workers:
            worker.close_streams()
        self._states.clear()

    def _validate_env_ids(self, values: Mapping[int, Any]) -> tuple[int, ...]:
        if not values:
            raise ValueError("a vector engine batch cannot be empty")
        raw_env_ids = tuple(values)
        if any(isinstance(env_id, bool) or not isinstance(env_id, int) for env_id in raw_env_ids):
            raise ValueError("environment ids must be integers")
        env_ids = tuple(sorted(raw_env_ids))
        if any(env_id < 0 or env_id >= self.environment_count for env_id in env_ids):
            raise ValueError("environment id is outside the configured pool")
        return env_ids

    def _dispatch(
        self,
        values: Mapping[int, _Result],
        operation: Callable[[_VectorDriverWorker, Mapping[int, _Result]], dict[int, BridgeState]],
    ) -> dict[int, BridgeState]:
        expected_env_ids = self._validate_env_ids(values)
        grouped: dict[int, dict[int, _Result]] = {}
        for env_id in expected_env_ids:
            grouped.setdefault(env_id % self.process_count, {})[env_id] = values[env_id]
        calls = {
            worker_id: (
                lambda worker=self._workers[worker_id], shard=shard: operation(worker, shard)
            )
            for worker_id, shard in grouped.items()
        }
        try:
            worker_results = self._call_workers(calls)
            merged: dict[int, BridgeState] = {}
            for worker_id in sorted(worker_results):
                for env_id, state in worker_results[worker_id].items():
                    if env_id in merged:
                        raise VectorBridgeError(f"duplicate environment {env_id} while merging shards")
                    merged[env_id] = state
            canonical = dict(sorted(merged.items()))
            validate_engine_batch(self, canonical, expected_env_ids=expected_env_ids)
            return canonical
        except BaseException:
            self._fail_closed()
            raise

    @staticmethod
    def _coerce_reset(value: ResetRequest | tuple[int, Sequence[str]]) -> ResetRequest:
        if isinstance(value, ResetRequest):
            return value
        if not isinstance(value, tuple) or len(value) != 2:
            raise ValueError("reset values must be ResetRequest or (seed, baseline_styles)")
        seed, styles = value
        return ResetRequest(seed, tuple(styles))

    def reset_many(
        self,
        resets: Mapping[int, ResetRequest | tuple[int, Sequence[str]]],
    ) -> dict[int, BridgeState]:
        with self._lock:
            self._ensure_open()
            self._validate_env_ids(resets)
            canonical_resets = {env_id: self._coerce_reset(resets[env_id]) for env_id in sorted(resets)}
            states = self._dispatch(
                canonical_resets,
                lambda worker, shard: worker.reset_many(shard),
            )
            self._states.update(states)
            return states

    def step_many(self, commands: Mapping[int, EngineCommand]) -> dict[int, BridgeState]:
        with self._lock:
            self._ensure_open()
            env_ids = self._validate_env_ids(commands)
            canonical_commands: dict[int, EngineCommand] = {}
            for env_id in env_ids:
                command = commands[env_id]
                if not isinstance(command, EngineCommand):
                    raise ValueError("step values must be EngineCommand instances")
                state = self._states.get(env_id)
                if state is None:
                    raise ValueError(f"environment {env_id} must be reset before stepping")
                if state.done:
                    raise ValueError(f"environment {env_id} is terminal and must be reset")
                if command.action_id is not None:
                    assert state.legal_actions is not None
                    state.legal_actions.require(command.action_id)
                canonical_commands[env_id] = command
            states = self._dispatch(
                canonical_commands,
                lambda worker, shard: worker.step_many(shard),
            )
            self._states.update(states)
            return states

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            executor = self._executor
            if executor is None:
                self._fail_closed()
                return
            futures = [executor.submit(worker.close) for worker in self._workers]
            deadline = monotonic() + self._request_timeout_seconds
            try:
                for future in futures:
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise FutureTimeoutError()
                    future.result(timeout=remaining)
            except BaseException:
                for worker in self._workers:
                    worker.abort()
            finally:
                executor.shutdown(wait=True, cancel_futures=True)
                self._executor = None
                for worker in self._workers:
                    worker.close_streams()
                self._states.clear()
