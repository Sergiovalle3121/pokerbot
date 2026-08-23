"""Benchmark reproducible del puente escalar y vectorial de PokerLab.

La medicion usa exactamente el mismo ejecutable ``release`` y el mismo corpus
de torneos completos para ambos brazos. El tiempo de pared incluye resets,
reciclaje de entornos, JSON y todos los round-trips de la carga medida; el
arranque del proceso y el warmup se registran fuera de esa ventana.

Este benchmark mide el techo del motor/IPC sin PyTorch. No es una medicion de
PPO ni permite proyectar horas-GPU. Un reporte end-to-end del learner puede
adjuntarse explicitamente con ``--learner-report`` cuando exista una medicion
real separada.

Ejemplo corto (no apto para afirmar aceleracion)::

    python training/tools/benchmark_bridge.py --pairs 1 --tournaments 12 \
        --warmup-tournaments 2 --processes 1 --batch-size 4 \
        --minimum-arm-seconds 0

Medicion formal::

    python training/tools/benchmark_bridge.py --pairs 7 --tournaments 256 \
        --warmup-tournaments 16 --processes 0 --batch-size 32 \
        --minimum-arm-seconds 10 --require-speedup --output RESULTADO.json
"""

from __future__ import annotations

import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import ctypes
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import queue
import random
import statistics
import subprocess
import sys
import threading
import time
from typing import Any, Mapping, Sequence


PROTOCOL_VERSION = "pokerlab_training_driver.v1"
MULTI_ENV_FEATURE = "multi_env.v1"
REPORT_SCHEMA_VERSION = "pokerlab_bridge_benchmark.v2"
LEARNER_REPORT_SCHEMA_VERSION = "pokerlab_learner_benchmark.v1"
STYLES = ("random", "nit", "tag", "lag", "calling_station", "shove")
DEFAULT_MASTER_SEED = 20_260_823
DEFAULT_SEED_STRIDE = 1_000_003
BOOTSTRAP_SEED = 0x504F_4B45_524C_4142


def process_rss_bytes(process_id: int) -> int | None:
    """Return peak resident memory without adding a psutil dependency."""
    if os.name == "nt":
        class ProcessMemoryCounters(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("page_fault_count", ctypes.c_ulong),
                ("peak_working_set_size", ctypes.c_size_t),
                ("working_set_size", ctypes.c_size_t),
                ("quota_peak_paged_pool_usage", ctypes.c_size_t),
                ("quota_paged_pool_usage", ctypes.c_size_t),
                ("quota_peak_non_paged_pool_usage", ctypes.c_size_t),
                ("quota_non_paged_pool_usage", ctypes.c_size_t),
                ("pagefile_usage", ctypes.c_size_t),
                ("peak_pagefile_usage", ctypes.c_size_t),
            ]

        handle = ctypes.windll.kernel32.OpenProcess(0x0400 | 0x0010, False, process_id)
        if not handle:
            return None
        try:
            counters = ProcessMemoryCounters()
            counters.cb = ctypes.sizeof(counters)
            if not ctypes.windll.psapi.GetProcessMemoryInfo(
                handle, ctypes.byref(counters), counters.cb
            ):
                return None
            return int(counters.peak_working_set_size)
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    status = Path(f"/proc/{process_id}/status")
    try:
        lines = status.read_text(encoding="utf-8").splitlines()
        for label in ("VmHWM:", "VmRSS:"):
            for line in lines:
                if line.startswith(label):
                    return int(line.split()[1]) * 1024
    except (FileNotFoundError, PermissionError, ValueError):
        return None
    return None


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def resolve_driver(explicit: str | None) -> Path:
    if explicit:
        candidate = Path(explicit).expanduser().resolve()
    else:
        suffix = ".exe" if os.name == "nt" else ""
        root = Path(__file__).resolve().parents[2]
        candidate = root / "target" / "release" / f"poker_training_driver{suffix}"
    if not candidate.is_file():
        raise FileNotFoundError(
            f"driver release no encontrado: {candidate}; compila exactamente "
            "`cargo build --release -p poker-engine --bin poker_training_driver`"
        )
    return candidate


def is_release_driver(path: Path) -> bool:
    parts = tuple(part.casefold() for part in path.resolve().parts)
    return any(parts[index : index + 2] == ("target", "release") for index in range(len(parts) - 1))


def seed_corpus(master_seed: int, count: int, *, stride: int = DEFAULT_SEED_STRIDE) -> tuple[int, ...]:
    if count < 1:
        raise ValueError("el corpus debe contener al menos un torneo")
    if not 0 <= master_seed < 2**64:
        raise ValueError("master_seed debe caber en u64")
    if stride <= 0 or stride % 2 == 0:
        raise ValueError("seed_stride debe ser positivo e impar")
    seeds = tuple((master_seed + index * stride) % 2**64 for index in range(count))
    if len(set(seeds)) != len(seeds):
        raise ValueError("el corpus genero semillas duplicadas")
    return seeds


def canonical_sha256(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def nearest_rank(values: Sequence[float], quantile: float) -> float:
    if not values:
        raise ValueError("no hay muestras para calcular percentiles")
    if not 0.0 <= quantile <= 1.0:
        raise ValueError("quantile fuera de rango")
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, math.ceil(quantile * len(ordered)) - 1))
    return ordered[index]


def latency_summary_seconds(values: Sequence[float]) -> dict[str, float | int | None]:
    if not values:
        return {"samples": 0, "mean_ms": None, "p50_ms": None, "p95_ms": None, "p99_ms": None}
    return {
        "samples": len(values),
        "mean_ms": statistics.fmean(values) * 1000.0,
        "p50_ms": nearest_rank(values, 0.50) * 1000.0,
        "p95_ms": nearest_rank(values, 0.95) * 1000.0,
        "p99_ms": nearest_rank(values, 0.99) * 1000.0,
    }


@dataclass(frozen=True, slots=True)
class TournamentFingerprint:
    seed: int
    replay_hash: str
    actions: int
    placements: tuple[tuple[int, int, int, int], ...]

    def canonical_payload(self) -> dict[str, Any]:
        return {
            "seed_u64": str(self.seed),
            "replay_hash": self.replay_hash,
            "actions": self.actions,
            "placements": [list(item) for item in self.placements],
        }


def fingerprints_sha256(fingerprints: Mapping[int, TournamentFingerprint]) -> str:
    return canonical_sha256(
        [fingerprints[seed].canonical_payload() for seed in sorted(fingerprints)]
    )


@dataclass(slots=True)
class ArmMeasurement:
    mode: str
    wall_seconds: float
    engine_actions: int
    fingerprints: dict[int, TournamentFingerprint]
    step_request_latencies: list[float]
    reset_request_latencies: list[float]
    process_count: int
    batch_size: int
    ipc_bytes_sent: int
    ipc_bytes_received: int
    peak_rss_bytes_total: int | None
    peak_rss_bytes_max_process: int | None

    @property
    def tournaments(self) -> int:
        return len(self.fingerprints)

    @property
    def engine_actions_per_second(self) -> float:
        return self.engine_actions / self.wall_seconds

    @property
    def tournaments_per_second(self) -> float:
        return self.tournaments / self.wall_seconds

    @property
    def fingerprint_sha256(self) -> str:
        return fingerprints_sha256(self.fingerprints)

    def report_payload(self) -> dict[str, Any]:
        mean_actions_per_step_request = (
            self.engine_actions / len(self.step_request_latencies)
            if self.step_request_latencies
            else 0.0
        )
        return {
            "mode": self.mode,
            "wall_seconds": self.wall_seconds,
            "engine_actions": self.engine_actions,
            "tournaments": self.tournaments,
            "engine_actions_per_second": self.engine_actions_per_second,
            "tournaments_per_second": self.tournaments_per_second,
            "process_count": self.process_count,
            "batch_size_per_process": self.batch_size,
            "mean_actions_per_step_request": mean_actions_per_step_request,
            "total_ipc_requests": len(self.step_request_latencies) + len(self.reset_request_latencies),
            "ipc_bytes_sent": self.ipc_bytes_sent,
            "ipc_bytes_received": self.ipc_bytes_received,
            "ipc_bytes_total": self.ipc_bytes_sent + self.ipc_bytes_received,
            "ipc_bytes_per_engine_action": (
                (self.ipc_bytes_sent + self.ipc_bytes_received) / self.engine_actions
                if self.engine_actions else 0.0
            ),
            "peak_rss_mb_total": (
                self.peak_rss_bytes_total / (1024 * 1024)
                if self.peak_rss_bytes_total is not None else None
            ),
            "peak_rss_mb_max_process": (
                self.peak_rss_bytes_max_process / (1024 * 1024)
                if self.peak_rss_bytes_max_process is not None else None
            ),
            "step_request_latency": latency_summary_seconds(self.step_request_latencies),
            "reset_request_latency": latency_summary_seconds(self.reset_request_latencies),
            "replay_workload_sha256": self.fingerprint_sha256,
        }


class DriverProcess:
    """Un proceso JSONL con stdout y stderr drenados en segundo plano."""

    def __init__(self, driver: Path, *, timeout_seconds: float) -> None:
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        self._process = subprocess.Popen(
            [str(driver)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            shell=False,
            creationflags=flags,
        )
        self._timeout_seconds = timeout_seconds
        self._responses: queue.Queue[str | None] = queue.Queue()
        self._stderr_tail: deque[str] = deque(maxlen=50)
        self._lock = threading.Lock()
        self._bytes_sent = 0
        self._bytes_received = 0
        self._peak_rss_bytes = process_rss_bytes(self._process.pid)
        self._stdout_thread = threading.Thread(target=self._drain_stdout, daemon=True)
        self._stderr_thread = threading.Thread(target=self._drain_stderr, daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()

    def _drain_stdout(self) -> None:
        assert self._process.stdout is not None
        try:
            for line in self._process.stdout:
                self._responses.put(line)
        finally:
            self._responses.put(None)

    def _drain_stderr(self) -> None:
        assert self._process.stderr is not None
        for line in self._process.stderr:
            self._stderr_tail.append(line.rstrip())

    def _failure_context(self) -> str:
        tail = " | ".join(self._stderr_tail)
        return f"code={self._process.poll()}, stderr={tail or '<vacio>'}"

    def send(self, payload: Mapping[str, Any]) -> tuple[dict[str, Any], float]:
        with self._lock:
            if self._process.poll() is not None:
                raise RuntimeError(f"el driver ya termino: {self._failure_context()}")
            assert self._process.stdin is not None
            started = time.perf_counter()
            wire = json.dumps(dict(payload), ensure_ascii=False, separators=(",", ":")) + "\n"
            self._process.stdin.write(wire)
            self._process.stdin.flush()
            self._bytes_sent += len(wire)
            try:
                line = self._responses.get(timeout=self._timeout_seconds)
            except queue.Empty as exc:
                self._process.terminate()
                raise TimeoutError(
                    f"el driver no respondio en {self._timeout_seconds}s: {self._failure_context()}"
                ) from exc
            elapsed = time.perf_counter() - started
            if line is None:
                raise RuntimeError(f"el driver cerro stdout: {self._failure_context()}")
            self._bytes_received += len(line)
            try:
                response = json.loads(line)
            except json.JSONDecodeError as exc:
                raise RuntimeError(f"respuesta JSON invalida: {line[:500]!r}") from exc
            if not isinstance(response, dict) or response.get("protocol") != PROTOCOL_VERSION:
                raise RuntimeError("el driver devolvio un protocolo incompatible")
            if response.get("ok") is not True:
                raise RuntimeError(f"el driver rechazo el comando: {response.get('error', 'error desconocido')}")
            return response, elapsed

    def begin_measurement(self) -> None:
        self._bytes_sent = 0
        self._bytes_received = 0
        self._peak_rss_bytes = process_rss_bytes(self._process.pid)

    @property
    def traffic_bytes(self) -> tuple[int, int]:
        return self._bytes_sent, self._bytes_received

    @property
    def peak_rss_bytes(self) -> int | None:
        return process_rss_bytes(self._process.pid) or self._peak_rss_bytes

    def capabilities(self) -> tuple[tuple[str, ...], int]:
        response, _ = self.send({"op": "capabilities"})
        features = response.get("features")
        maximum = response.get("max_batch_size")
        if not isinstance(features, list) or not all(isinstance(item, str) for item in features):
            raise RuntimeError("capabilities omitio features")
        if not isinstance(maximum, int) or maximum < 1:
            raise RuntimeError("capabilities omitio max_batch_size")
        return tuple(features), maximum

    def close(self) -> None:
        if self._process.poll() is None:
            try:
                self.send({"op": "close"})
            except (BrokenPipeError, RuntimeError, TimeoutError):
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


def _terminal_fingerprint(seed: int, actions: int, state: Mapping[str, Any]) -> TournamentFingerprint:
    if state.get("done") is not True:
        raise ValueError("se intento cerrar un fingerprint no terminal")
    replay_hash = state.get("replay_hash")
    if (
        not isinstance(replay_hash, str)
        or len(replay_hash) != 64
        or any(character not in "0123456789abcdefABCDEF" for character in replay_hash)
    ):
        raise RuntimeError(f"seed {seed} termino sin replay_hash SHA-256")
    try:
        placements = tuple(
            sorted(
                (
                    int(player["seat"]),
                    int(player["place"]),
                    int(player["prize"]),
                    int(player["stack"]),
                )
                for player in state.get("players", ())
            )
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError(f"seed {seed} devolvio placements invalidos") from exc
    if (
        len(placements) != 6
        or tuple(item[0] for item in placements) != tuple(range(6))
        or sorted(item[1] for item in placements) != list(range(1, 7))
    ):
        raise RuntimeError(f"seed {seed} no devolvio los seis asientos terminales")
    return TournamentFingerprint(seed, replay_hash.lower(), actions, placements)


def _legacy_workload(
    bridge: DriverProcess,
    seeds: Sequence[int],
    *,
    maximum_actions_per_tournament: int,
) -> ArmMeasurement:
    bridge.begin_measurement()
    results: dict[int, TournamentFingerprint] = {}
    step_latencies: list[float] = []
    reset_latencies: list[float] = []
    engine_actions = 0
    started = time.perf_counter()
    for seed in seeds:
        state, reset_latency = bridge.send(
            {"op": "reset", "seed": seed, "baseline_styles": list(STYLES)}
        )
        reset_latencies.append(reset_latency)
        actions = 0
        while state.get("done") is not True:
            if actions >= maximum_actions_per_tournament:
                raise RuntimeError(f"seed {seed} excedio el limite de acciones")
            state, latency = bridge.send({"op": "baseline_step"})
            step_latencies.append(latency)
            actions += 1
            engine_actions += 1
        results[seed] = _terminal_fingerprint(seed, actions, state)
    elapsed = time.perf_counter() - started
    sent, received = bridge.traffic_bytes
    return ArmMeasurement(
        "legacy_scalar",
        elapsed,
        engine_actions,
        results,
        step_latencies,
        reset_latencies,
        1,
        1,
        sent,
        received,
        bridge.peak_rss_bytes,
        bridge.peak_rss_bytes,
    )


def run_legacy_arm(
    driver: Path,
    measurement_seeds: Sequence[int],
    warmup_seeds: Sequence[int],
    *,
    timeout_seconds: float,
    maximum_actions_per_tournament: int,
) -> ArmMeasurement:
    bridge = DriverProcess(driver, timeout_seconds=timeout_seconds)
    try:
        if warmup_seeds:
            _legacy_workload(
                bridge,
                warmup_seeds,
                maximum_actions_per_tournament=maximum_actions_per_tournament,
            )
        return _legacy_workload(
            bridge,
            measurement_seeds,
            maximum_actions_per_tournament=maximum_actions_per_tournament,
        )
    finally:
        bridge.close()


def _validated_vector_states(response: Mapping[str, Any], expected_ids: Sequence[int]) -> list[Mapping[str, Any]]:
    if response.get("feature") != MULTI_ENV_FEATURE:
        raise RuntimeError("la respuesta vectorial no declaro multi_env.v1")
    raw_states = response.get("states")
    if not isinstance(raw_states, list) or not all(isinstance(item, dict) for item in raw_states):
        raise RuntimeError("la respuesta vectorial omitio states")
    actual_ids = [int(item.get("env_id", -1)) for item in raw_states]
    canonical = sorted(int(value) for value in expected_ids)
    if actual_ids != canonical:
        raise RuntimeError(f"states no es canonico/completo: esperado {canonical}, recibido {actual_ids}")
    return raw_states


def _vector_shard_workload(
    bridge: DriverProcess,
    seeds: Sequence[int],
    *,
    batch_size: int,
    maximum_actions_per_tournament: int,
) -> tuple[dict[int, TournamentFingerprint], int, list[float], list[float]]:
    pending = deque(int(seed) for seed in seeds)
    free_slots = deque(range(batch_size))
    active: set[int] = set()
    seed_by_env: dict[int, int] = {}
    actions_by_env: dict[int, int] = {}
    results: dict[int, TournamentFingerprint] = {}
    engine_actions = 0
    step_latencies: list[float] = []
    reset_latencies: list[float] = []

    while pending or active:
        if pending and free_slots:
            resets: list[dict[str, Any]] = []
            while pending and free_slots:
                env_id = free_slots.popleft()
                seed = pending.popleft()
                seed_by_env[env_id] = seed
                actions_by_env[env_id] = 0
                resets.append(
                    {
                        "env_id": env_id,
                        "seed": seed,
                        "baseline_styles": list(STYLES),
                    }
                )
            response, latency = bridge.send({"op": "reset_many", "resets": resets})
            reset_latencies.append(latency)
            states = _validated_vector_states(response, [item["env_id"] for item in resets])
            for state in states:
                env_id = int(state["env_id"])
                if state.get("done") is True:
                    seed = seed_by_env.pop(env_id)
                    actions = actions_by_env.pop(env_id)
                    results[seed] = _terminal_fingerprint(seed, actions, state)
                    free_slots.append(env_id)
                else:
                    active.add(env_id)
            continue

        if not active:
            continue
        env_ids = sorted(active)
        for env_id in env_ids:
            if actions_by_env[env_id] >= maximum_actions_per_tournament:
                raise RuntimeError(f"seed {seed_by_env[env_id]} excedio el limite de acciones")
        steps = [{"env_id": env_id, "kind": "baseline"} for env_id in env_ids]
        response, latency = bridge.send({"op": "step_many", "steps": steps})
        step_latencies.append(latency)
        states = _validated_vector_states(response, env_ids)
        engine_actions += len(env_ids)
        for env_id in env_ids:
            actions_by_env[env_id] += 1
        for state in states:
            env_id = int(state["env_id"])
            if state.get("done") is True:
                active.remove(env_id)
                seed = seed_by_env.pop(env_id)
                actions = actions_by_env.pop(env_id)
                results[seed] = _terminal_fingerprint(seed, actions, state)
                free_slots.append(env_id)

    if len(results) != len(seeds):
        raise RuntimeError("el shard vectorial perdio o duplico torneos")
    return results, engine_actions, step_latencies, reset_latencies


def _partition(values: Sequence[int], count: int) -> list[tuple[int, ...]]:
    shards: list[list[int]] = [[] for _ in range(count)]
    for index, value in enumerate(values):
        shards[index % count].append(int(value))
    return [tuple(shard) for shard in shards]


def _run_vector_phase(
    executor: ThreadPoolExecutor,
    bridges: Sequence[DriverProcess],
    seeds: Sequence[int],
    *,
    batch_size: int,
    maximum_actions_per_tournament: int,
) -> tuple[dict[int, TournamentFingerprint], int, list[float], list[float]]:
    seed_shards = _partition(seeds, len(bridges))
    futures = [
        executor.submit(
            _vector_shard_workload,
            bridge,
            shard,
            batch_size=batch_size,
            maximum_actions_per_tournament=maximum_actions_per_tournament,
        )
        for bridge, shard in zip(bridges, seed_shards)
        if shard
    ]
    results: dict[int, TournamentFingerprint] = {}
    engine_actions = 0
    step_latencies: list[float] = []
    reset_latencies: list[float] = []
    for future in futures:
        shard_results, shard_actions, shard_steps, shard_resets = future.result()
        overlap = results.keys() & shard_results.keys()
        if overlap:
            raise RuntimeError(f"semillas duplicadas entre shards: {sorted(overlap)}")
        results.update(shard_results)
        engine_actions += shard_actions
        step_latencies.extend(shard_steps)
        reset_latencies.extend(shard_resets)
    return results, engine_actions, step_latencies, reset_latencies


def run_vector_arm(
    driver: Path,
    measurement_seeds: Sequence[int],
    warmup_seeds: Sequence[int],
    *,
    process_count: int,
    batch_size: int,
    timeout_seconds: float,
    maximum_actions_per_tournament: int,
) -> ArmMeasurement:
    bridges = [DriverProcess(driver, timeout_seconds=timeout_seconds) for _ in range(process_count)]
    try:
        for bridge in bridges:
            features, maximum = bridge.capabilities()
            if MULTI_ENV_FEATURE not in features:
                raise RuntimeError(f"el driver no anuncia {MULTI_ENV_FEATURE}")
            if batch_size > maximum:
                raise ValueError(f"batch_size {batch_size} excede max_batch_size {maximum}")
        with ThreadPoolExecutor(max_workers=process_count, thread_name_prefix="pokerlab-bench") as executor:
            if warmup_seeds:
                _run_vector_phase(
                    executor,
                    bridges,
                    warmup_seeds,
                    batch_size=batch_size,
                    maximum_actions_per_tournament=maximum_actions_per_tournament,
                )
            for bridge in bridges:
                bridge.begin_measurement()
            started = time.perf_counter()
            results, engine_actions, step_latencies, reset_latencies = _run_vector_phase(
                executor,
                bridges,
                measurement_seeds,
                batch_size=batch_size,
                maximum_actions_per_tournament=maximum_actions_per_tournament,
            )
            elapsed = time.perf_counter() - started
        traffic = [bridge.traffic_bytes for bridge in bridges]
        rss_values = [value for bridge in bridges if (value := bridge.peak_rss_bytes) is not None]
        return ArmMeasurement(
            "vector_batch",
            elapsed,
            engine_actions,
            results,
            step_latencies,
            reset_latencies,
            process_count,
            batch_size,
            sum(value[0] for value in traffic),
            sum(value[1] for value in traffic),
            sum(rss_values) if rss_values else None,
            max(rss_values) if rss_values else None,
        )
    finally:
        for bridge in bridges:
            bridge.close()


def fingerprint_mismatches(
    expected: Mapping[int, TournamentFingerprint],
    actual: Mapping[int, TournamentFingerprint],
    *,
    limit: int = 20,
) -> list[dict[str, Any]]:
    mismatches: list[dict[str, Any]] = []
    for seed in sorted(expected.keys() | actual.keys()):
        left = expected.get(seed)
        right = actual.get(seed)
        if left != right:
            mismatches.append(
                {
                    "seed_u64": str(seed),
                    "legacy": left.canonical_payload() if left else None,
                    "vector": right.canonical_payload() if right else None,
                }
            )
            if len(mismatches) >= limit:
                break
    return mismatches


def paired_speedup_summary(ratios: Sequence[float]) -> dict[str, Any]:
    if not ratios or any(not math.isfinite(value) or value <= 0.0 for value in ratios):
        raise ValueError("los ratios pareados deben ser positivos y finitos")
    logs = [math.log(value) for value in ratios]
    geometric_mean = math.exp(statistics.fmean(logs))
    median = statistics.median(ratios)
    if len(ratios) < 3:
        return {
            "pairs": len(ratios),
            "geometric_mean": geometric_mean,
            "median": median,
            "bootstrap_95": None,
            "status": "insufficient_repetitions",
        }
    rng = random.Random(BOOTSTRAP_SEED)
    bootstrapped = []
    for _ in range(20_000):
        sample = [logs[rng.randrange(len(logs))] for _ in logs]
        bootstrapped.append(math.exp(statistics.fmean(sample)))
    interval = [nearest_rank(bootstrapped, 0.025), nearest_rank(bootstrapped, 0.975)]
    if interval[0] > 1.0:
        status = "speedup_proven"
    elif interval[1] < 1.0:
        status = "regression_proven"
    else:
        status = "inconclusive"
    return {
        "pairs": len(ratios),
        "geometric_mean": geometric_mean,
        "median": median,
        "bootstrap_95": interval,
        "status": status,
    }


def load_learner_report(path: Path | None) -> dict[str, Any]:
    if path is None:
        return {
            "status": "not_measured",
            "scope": "requires a separate end-to-end rollout with real batched GRU inference",
            "required_schema_version": LEARNER_REPORT_SCHEMA_VERSION,
            "required_metrics": [
                "learner_transitions",
                "engine_actions",
                "wall_seconds",
                "device",
                "model_sha256",
                "batch_size",
            ],
            "gpu_hours_projection": None,
            "note": "bridge throughput is not learner throughput and must not be used as a GPU estimate",
        }
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("schema_version") != LEARNER_REPORT_SCHEMA_VERSION:
        raise ValueError(f"learner report debe usar {LEARNER_REPORT_SCHEMA_VERSION}")
    learner = int(payload["learner_transitions"])
    engine = int(payload["engine_actions"])
    wall = float(payload["wall_seconds"])
    if learner < 1 or engine < learner or not math.isfinite(wall) or wall <= 0.0:
        raise ValueError("learner report contiene contadores o tiempo invalidos")
    model_sha = str(payload["model_sha256"])
    if len(model_sha) != 64 or any(character not in "0123456789abcdefABCDEF" for character in model_sha):
        raise ValueError("learner report contiene model_sha256 invalido")
    return {
        "status": "measured",
        "schema_version": LEARNER_REPORT_SCHEMA_VERSION,
        "learner_transitions": learner,
        "engine_actions": engine,
        "wall_seconds": wall,
        "learner_transitions_per_second": learner / wall,
        "engine_actions_per_second": engine / wall,
        "device": str(payload["device"]),
        "model_sha256": model_sha.lower(),
        "batch_size": int(payload["batch_size"]),
        "gpu_hours_projection": None,
    }


def _git_metadata(root: Path) -> dict[str, Any]:
    def run(*arguments: str) -> str | None:
        try:
            completed = subprocess.run(
                ["git", *arguments],
                cwd=root,
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                shell=False,
            )
        except (FileNotFoundError, subprocess.CalledProcessError):
            return None
        return completed.stdout.strip()

    commit = run("rev-parse", "HEAD")
    status = run("status", "--porcelain")
    return {"commit": commit, "dirty": None if status is None else bool(status)}


def _atomic_write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--driver", default=None, help="poker_training_driver release exacto")
    parser.add_argument("--pairs", type=int, default=5, help="pares A/B alternados")
    parser.add_argument("--tournaments", type=int, default=128, help="torneos completos por brazo")
    parser.add_argument("--warmup-tournaments", type=int, default=8)
    parser.add_argument(
        "--processes",
        type=int,
        default=0,
        help="procesos vectoriales; 0 usa la mitad de CPUs logicas",
    )
    parser.add_argument("--batch-size", type=int, default=16, help="entornos por proceso")
    parser.add_argument("--seed", type=int, default=DEFAULT_MASTER_SEED)
    parser.add_argument("--seed-stride", type=int, default=DEFAULT_SEED_STRIDE)
    parser.add_argument(
        "--minimum-arm-seconds",
        "--seconds",
        dest="minimum_arm_seconds",
        type=float,
        default=5.0,
        help="duracion minima de validez; no recorta la carga fija",
    )
    parser.add_argument("--request-timeout-seconds", type=float, default=30.0)
    parser.add_argument("--maximum-actions-per-tournament", type=int, default=100_000)
    parser.add_argument("--learner-report", type=Path, default=None)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--allow-non-release", action="store_true")
    parser.add_argument("--require-speedup", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    return parser


def _validate_arguments(args: argparse.Namespace, process_count: int) -> None:
    if args.pairs < 1:
        raise ValueError("pairs debe ser al menos 1")
    if args.tournaments < 1 or args.warmup_tournaments < 0:
        raise ValueError("tournaments debe ser positivo y warmup no negativo")
    if process_count < 1 or args.batch_size < 1:
        raise ValueError("processes y batch-size deben ser positivos")
    if process_count > args.tournaments:
        raise ValueError("processes no puede exceder tournaments")
    if args.warmup_tournaments and process_count > args.warmup_tournaments:
        raise ValueError("warmup-tournaments debe cubrir al menos un torneo por proceso")
    if args.minimum_arm_seconds < 0.0 or args.request_timeout_seconds <= 0.0:
        raise ValueError("los limites de tiempo son invalidos")
    if args.maximum_actions_per_tournament < 1:
        raise ValueError("maximum-actions-per-tournament debe ser positivo")


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    logical_cpus = os.cpu_count() or 1
    process_count = args.processes or max(1, logical_cpus // 2)
    try:
        _validate_arguments(args, process_count)
        driver = resolve_driver(args.driver)
        release_driver = is_release_driver(driver)
        if not release_driver and not args.allow_non_release:
            raise ValueError("el benchmark formal exige un binario dentro de target/release")
        driver_sha256 = sha256_file(driver)
        workspace_root = Path(__file__).resolve().parents[2]
        measurement_seeds = seed_corpus(args.seed, args.tournaments, stride=args.seed_stride)
        warmup_master = args.seed ^ 0xA5A5_A5A5_A5A5_A5A5
        warmup_seeds = (
            seed_corpus(warmup_master, args.warmup_tournaments, stride=args.seed_stride)
            if args.warmup_tournaments
            else ()
        )
        if set(measurement_seeds) & set(warmup_seeds):
            raise ValueError("los corpus de warmup y medicion se solapan")

        arms_by_pair: list[dict[str, ArmMeasurement]] = []
        all_mismatches: list[dict[str, Any]] = []
        reference_fingerprints: Mapping[int, TournamentFingerprint] | None = None
        for pair_index in range(args.pairs):
            order = ("legacy_scalar", "vector_batch") if pair_index % 2 == 0 else (
                "vector_batch",
                "legacy_scalar",
            )
            if not args.quiet:
                print(f"par {pair_index + 1}/{args.pairs}: {' -> '.join(order)}", file=sys.stderr)
            pair: dict[str, ArmMeasurement] = {}
            for mode in order:
                if mode == "legacy_scalar":
                    measurement = run_legacy_arm(
                        driver,
                        measurement_seeds,
                        warmup_seeds,
                        timeout_seconds=args.request_timeout_seconds,
                        maximum_actions_per_tournament=args.maximum_actions_per_tournament,
                    )
                else:
                    measurement = run_vector_arm(
                        driver,
                        measurement_seeds,
                        warmup_seeds,
                        process_count=process_count,
                        batch_size=args.batch_size,
                        timeout_seconds=args.request_timeout_seconds,
                        maximum_actions_per_tournament=args.maximum_actions_per_tournament,
                    )
                pair[mode] = measurement
                if reference_fingerprints is None:
                    reference_fingerprints = measurement.fingerprints
                mismatch = fingerprint_mismatches(reference_fingerprints, measurement.fingerprints)
                if mismatch:
                    all_mismatches.extend(
                        {"pair": pair_index, "mode": mode, **item} for item in mismatch
                    )
            pair_mismatch = fingerprint_mismatches(
                pair["legacy_scalar"].fingerprints,
                pair["vector_batch"].fingerprints,
            )
            if pair_mismatch:
                all_mismatches.extend(
                    {"pair": pair_index, "mode": "paired", **item} for item in pair_mismatch
                )
            arms_by_pair.append(pair)

        ratios = [
            pair["vector_batch"].engine_actions_per_second
            / pair["legacy_scalar"].engine_actions_per_second
            for pair in arms_by_pair
        ]
        speedup = paired_speedup_summary(ratios)
        # La carga es fija e identica. El brazo escalar es la referencia para
        # asegurar una ventana suficientemente larga; exigir la misma duracion
        # al brazo acelerado castigaria precisamente una mejora grande.
        reference_duration_passed = all(
            pair["legacy_scalar"].wall_seconds >= args.minimum_arm_seconds
            for pair in arms_by_pair
        )
        correctness_passed = not all_mismatches
        measurement_valid = correctness_passed and reference_duration_passed and release_driver
        if not measurement_valid:
            performance_status = "invalid_measurement"
        else:
            performance_status = str(speedup["status"])

        driver_sha256_after = sha256_file(driver)
        if driver_sha256_after != driver_sha256:
            raise RuntimeError("el ejecutable del driver cambio durante el benchmark")
        workload_payload = {
            "seeds_u64": [str(seed) for seed in measurement_seeds],
            "baseline_styles": list(STYLES),
            "ruleset": "sng6_regular_65_35_v1",
        }
        report = {
            "schema_version": REPORT_SCHEMA_VERSION,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "harness": {
                "path": str(Path(__file__).resolve()),
                "sha256": sha256_file(Path(__file__).resolve()),
            },
            "methodology": {
                "comparison": "paired legacy_scalar vs vector_batch",
                "complete_tournaments": True,
                "same_workload_each_arm": True,
                "warmup_excluded": True,
                "process_startup_excluded": True,
                "measured_wall_includes": ["reset", "environment_recycling", "json", "ipc", "state_parsing"],
                "memory_metric": "OS peak resident set; vector total is the sum of per-worker peaks",
                "ipc_bytes_metric": "JSONL request plus response bytes divided by individual engine actions",
                "pair_order": "alternating A/B then B/A",
                "performance_gate": "paired bootstrap 95% lower bound > 1.0",
                "minimum_duration_applies_to": "legacy_scalar reference arm",
                "absolute_throughput_gate": None,
            },
            "driver": {
                "path": str(driver),
                "sha256": driver_sha256,
                "release_path": release_driver,
                "protocol": PROTOCOL_VERSION,
                "required_feature": MULTI_ENV_FEATURE,
            },
            "source": _git_metadata(workspace_root),
            "host": {
                "platform": platform.platform(),
                "processor": platform.processor(),
                "python": platform.python_version(),
                "logical_cpus": logical_cpus,
            },
            "topology": {
                "legacy_processes": 1,
                "legacy_batch_size": 1,
                "vector_processes": process_count,
                "vector_batch_size_per_process": args.batch_size,
                "maximum_parallel_environments": process_count * args.batch_size,
            },
            "workload": {
                "tournaments_per_arm": len(measurement_seeds),
                "warmup_tournaments_per_arm": len(warmup_seeds),
                "master_seed_u64": str(args.seed),
                "seed_stride": args.seed_stride,
                "sha256": canonical_sha256(workload_payload),
                "baseline_styles": list(STYLES),
            },
            "pairs": [
                {
                    "pair_index": index,
                    "order": ["legacy_scalar", "vector_batch"] if index % 2 == 0 else [
                        "vector_batch",
                        "legacy_scalar",
                    ],
                    "legacy_scalar": pair["legacy_scalar"].report_payload(),
                    "vector_batch": pair["vector_batch"].report_payload(),
                    "engine_action_speedup": ratios[index],
                }
                for index, pair in enumerate(arms_by_pair)
            ],
            "aggregate": {
                "legacy_engine_actions_per_second_median": statistics.median(
                    pair["legacy_scalar"].engine_actions_per_second for pair in arms_by_pair
                ),
                "vector_engine_actions_per_second_median": statistics.median(
                    pair["vector_batch"].engine_actions_per_second for pair in arms_by_pair
                ),
                "legacy_tournaments_per_second_median": statistics.median(
                    pair["legacy_scalar"].tournaments_per_second for pair in arms_by_pair
                ),
                "vector_tournaments_per_second_median": statistics.median(
                    pair["vector_batch"].tournaments_per_second for pair in arms_by_pair
                ),
                "paired_engine_action_speedup": speedup,
            },
            "determinism": {
                "passed": correctness_passed,
                "replay_workload_sha256": (
                    fingerprints_sha256(reference_fingerprints) if reference_fingerprints else None
                ),
                "mismatches": all_mismatches[:20],
            },
            "learner_end_to_end": load_learner_report(args.learner_report),
            "gate": {
                "correctness_passed": correctness_passed,
                "all_reference_arms_meet_minimum_duration": reference_duration_passed,
                "minimum_arm_seconds": args.minimum_arm_seconds,
                "release_binary_required": True,
                "measurement_valid": measurement_valid,
                "performance_status": performance_status,
                "speedup_required_by_invocation": bool(args.require_speedup),
            },
        }
        if args.output is not None:
            _atomic_write_json(args.output.resolve(), report)
        print(json.dumps(report, indent=2, ensure_ascii=False))
        if not measurement_valid:
            return 2
        if args.require_speedup and performance_status != "speedup_proven":
            return 3
        return 0
    except (FileNotFoundError, RuntimeError, TimeoutError, ValueError, KeyError) as exc:
        parser.error(str(exc))
    return 2


if __name__ == "__main__":
    sys.exit(main())
