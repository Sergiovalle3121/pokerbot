#!/usr/bin/env python3
"""Parallel, reproducible front-end for validate_pokerkit.py."""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any


IDENTITY_FIELDS = (
    "pokerkit",
    "seed",
    "minimum_stack",
    "trace_definition",
    "representation_exclusions",
)
NON_ADDITIVE_FIELDS = {
    "status",
    "elapsed_seconds",
    "start_trace",
    "traces_requested",
    *IDENTITY_FIELDS,
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run disjoint PokerKit differential trace ranges in parallel."
    )
    parser.add_argument("--traces", type=int, default=100_000)
    parser.add_argument("--start-trace", type=int, default=0)
    parser.add_argument("--seed", type=int, default=20_260_817)
    parser.add_argument("--minimum-stack", type=int, default=1)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--chunk-size", type=int, default=1_000)
    parser.add_argument("--progress-every", type=int, default=10_000)
    parser.add_argument("--generator", type=Path)
    return parser.parse_args()


def run_chunk(
    validator: Path,
    start_trace: int,
    traces: int,
    seed: int,
    minimum_stack: int,
    generator: Path | None,
) -> dict[str, Any]:
    command = [
        sys.executable,
        str(validator),
        "--traces",
        str(traces),
        "--start-trace",
        str(start_trace),
        "--seed",
        str(seed),
        "--minimum-stack",
        str(minimum_stack),
        "--progress-every",
        "0",
    ]
    if generator is not None:
        command.extend(("--generator", str(generator)))
    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if completed.returncode != 0:
        return {
            "status": "FAIL",
            "start_trace": start_trace,
            "traces_requested": traces,
            "return_code": completed.returncode,
            "stdout": completed.stdout,
            "stderr": completed.stderr,
        }
    try:
        summary = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        return {
            "status": "FAIL",
            "start_trace": start_trace,
            "traces_requested": traces,
            "return_code": completed.returncode,
            "stdout": completed.stdout,
            "stderr": f"invalid child JSON: {error}; {completed.stderr}",
        }
    summary["traces_requested"] = traces
    return summary


def main() -> int:
    args = parse_args()
    if args.traces <= 0 or args.workers <= 0 or args.chunk_size <= 0:
        raise SystemExit("--traces, --workers, and --chunk-size must be positive")
    if args.start_trace < 0 or args.minimum_stack <= 0:
        raise SystemExit("--start-trace must be non-negative and stack positive")

    validator = Path(__file__).resolve().with_name("validate_pokerkit.py")
    chunks: list[tuple[int, int]] = []
    remaining = args.traces
    cursor = args.start_trace
    while remaining:
        size = min(remaining, args.chunk_size)
        chunks.append((cursor, size))
        cursor += size
        remaining -= size

    started = time.perf_counter()
    additive: Counter[str] = Counter()
    identity: dict[str, Any] | None = None
    completed_traces = 0
    next_progress = args.progress_every
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = {
            executor.submit(
                run_chunk,
                validator,
                start,
                size,
                args.seed,
                args.minimum_stack,
                args.generator,
            ): (start, size)
            for start, size in chunks
        }
        for future in concurrent.futures.as_completed(futures):
            summary = future.result()
            if summary.get("status") != "PASS":
                for pending in futures:
                    pending.cancel()
                print(json.dumps(summary, indent=2, sort_keys=True), file=sys.stderr)
                return 1
            current_identity = {field: summary[field] for field in IDENTITY_FIELDS}
            if identity is None:
                identity = current_identity
            elif current_identity != identity:
                raise RuntimeError("child summaries used different validation settings")
            for key, value in summary.items():
                if key not in NON_ADDITIVE_FIELDS and isinstance(value, int):
                    additive[key] += value
            completed_traces += int(summary["traces"])
            if args.progress_every > 0 and completed_traces >= next_progress:
                elapsed = time.perf_counter() - started
                print(
                    f"progress traces={completed_traces} "
                    f"actions={additive['actions']} elapsed_s={elapsed:.2f}",
                    file=sys.stderr,
                    flush=True,
                )
                while next_progress <= completed_traces:
                    next_progress += args.progress_every

    if completed_traces != args.traces:
        raise RuntimeError(
            f"parallel trace count {completed_traces} != requested {args.traces}"
        )
    assert identity is not None
    elapsed = time.perf_counter() - started
    output: dict[str, Any] = {
        "status": "PASS",
        **identity,
        **dict(sorted(additive.items())),
        "traces": completed_traces,
        "start_trace": args.start_trace,
        "end_trace_exclusive": args.start_trace + args.traces,
        "workers": args.workers,
        "chunks": len(chunks),
        "elapsed_seconds": round(elapsed, 3),
    }
    print(json.dumps(output, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
