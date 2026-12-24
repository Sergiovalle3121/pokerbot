#!/usr/bin/env python3
"""Measure single-decision ONNX Runtime CPU latency and process memory."""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import platform
import statistics
import time

import numpy as np

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
import onnxruntime as ort  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("--iterations", type=int, default=10_000)
    parser.add_argument("--warmup", type=int, default=100)
    parser.add_argument("--output", type=Path)
    return parser.parse_args()


def process_memory_bytes() -> tuple[int | None, int | None]:
    if os.name != "nt":
        try:
            import resource

            peak = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
            if platform.system() != "Darwin":
                peak *= 1024
            return None, peak
        except (ImportError, OSError):
            return None, None

    class ProcessMemoryCounters(ctypes.Structure):
        _fields_ = [
            ("cb", ctypes.c_ulong),
            ("PageFaultCount", ctypes.c_ulong),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
        ]

    counters = ProcessMemoryCounters()
    counters.cb = ctypes.sizeof(counters)
    get_current_process = ctypes.windll.kernel32.GetCurrentProcess
    get_current_process.restype = wintypes.HANDLE
    get_memory_info = ctypes.windll.psapi.GetProcessMemoryInfo
    get_memory_info.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
    get_memory_info.restype = wintypes.BOOL
    handle = get_current_process()
    if not get_memory_info(
        handle, ctypes.byref(counters), counters.cb
    ):
        return None, None
    return int(counters.WorkingSetSize), int(counters.PeakWorkingSetSize)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def percentile(values: list[float], quantile: float) -> float:
    return float(np.percentile(np.asarray(values, dtype=np.float64), quantile))


def main() -> int:
    args = parse_args()
    if args.iterations <= 0 or args.warmup < 0:
        raise SystemExit("iterations must be positive and warmup non-negative")

    session_options = ort.SessionOptions()
    session_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    session_options.intra_op_num_threads = max(1, min(6, os.cpu_count() or 1))
    session = ort.InferenceSession(
        str(args.model.resolve()),
        sess_options=session_options,
        providers=["CPUExecutionProvider"],
    )
    rng = np.random.default_rng(20_260_817)
    inputs = {
        "cards": rng.integers(0, 53, size=(1, 7), dtype=np.int64),
        "scalars": rng.normal(size=(1, 32)).astype(np.float32),
        "players": rng.normal(size=(1, 6, 8)).astype(np.float32),
        "legal_mask": np.asarray([[True, True, True, True, False, True, False, True, False, True]]),
        "hidden": np.zeros((1, 1, 256), dtype=np.float32),
        "hand_reset": np.asarray([True]),
    }

    for index in range(args.warmup):
        outputs = session.run(None, inputs)
        inputs["hidden"] = outputs[3]
        inputs["hand_reset"][0] = index % 50 == 49

    latencies_ms: list[float] = []
    started = time.perf_counter()
    for index in range(args.iterations):
        before = time.perf_counter_ns()
        outputs = session.run(None, inputs)
        latencies_ms.append((time.perf_counter_ns() - before) / 1_000_000.0)
        inputs["hidden"] = outputs[3]
        inputs["hand_reset"][0] = index % 50 == 49
    elapsed = time.perf_counter() - started

    current_memory, peak_memory = process_memory_bytes()
    manifest_path = args.model.with_suffix(".manifest.json")
    artifact_status = "unknown"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        artifact_status = str(manifest.get("artifact_status", "unknown"))

    result = {
        "schemaVersion": 1,
        "artifactStatus": artifact_status,
        "model": args.model.name,
        "modelSha256": sha256_file(args.model),
        "provider": session.get_providers()[0],
        "environment": {
            "platform": platform.platform(),
            "processor": platform.processor(),
            "logicalCpuCount": os.cpu_count(),
            "pythonVersion": platform.python_version(),
            "onnxRuntimeVersion": ort.__version__,
            "numpyVersion": np.__version__,
        },
        "iterations": args.iterations,
        "warmup": args.warmup,
        "latencyMs": {
            "mean": statistics.fmean(latencies_ms),
            "p50": percentile(latencies_ms, 50),
            "p95": percentile(latencies_ms, 95),
            "p99": percentile(latencies_ms, 99),
            "max": max(latencies_ms),
        },
        "throughputDecisionsPerSecond": args.iterations / elapsed,
        "workingSetBytes": current_memory,
        "peakWorkingSetBytes": peak_memory,
        "limits": {"p99Ms": 2_000, "internalP99TargetMs": 100, "peakWorkingSetBytes": 1_500_000_000},
    }
    result["passesRuntimeLimits"] = (
        result["latencyMs"]["p99"] < result["limits"]["p99Ms"]
        and result["peakWorkingSetBytes"] is not None
        and result["peakWorkingSetBytes"] < result["limits"]["peakWorkingSetBytes"]
    )
    encoded = json.dumps(result, indent=2, sort_keys=True)
    print(encoded)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
