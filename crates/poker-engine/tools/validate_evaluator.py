#!/usr/bin/env python3
"""Reproducibly compare poker-engine's seven-card evaluator with Treys.

The protocol is line-oriented rather than JSON and inputs are processed in
bounded batches, so `--hands 1000000` does not require retaining a million hands.
This script proves category agreement and ordering agreement for every distinct
hand value observed; it does not claim a run passed until it prints `PASS`.
"""

from __future__ import annotations

import argparse
import random
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, NamedTuple


RANKS = "23456789TJQKA"
SUITS = "cdhs"
DECK = tuple(f"{rank}{suit}" for rank in RANKS for suit in SUITS)


class Expected(NamedTuple):
    codes: tuple[str, ...]
    treys_score: int
    category: int


def load_treys() -> tuple[Any, Any]:
    try:
        from treys import Card as treys_card
        from treys import Evaluator as evaluator
    except ImportError as exc:  # pragma: no cover - environment-specific path
        raise SystemExit(
            "Treys is required for the independent oracle. Install it in the active "
            "Python environment with: python -m pip install treys"
        ) from exc
    return treys_card, evaluator


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hands", type=positive_int, default=1_000)
    parser.add_argument("--batch-size", type=positive_int, default=10_000)
    parser.add_argument("--seed", type=int, default=20_260_817)
    parser.add_argument(
        "--binary",
        type=Path,
        help="Path to an existing release eval_seven executable",
    )
    parser.add_argument(
        "--build",
        action="store_true",
        help="Rebuild the release binary even when it already exists",
    )
    return parser.parse_args()


def positive_int(value: str) -> int:
    parsed = int(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("value must be positive")
    return parsed


def locate_cargo() -> str:
    discovered = shutil.which("cargo")
    if discovered:
        return discovered
    fallback = Path.home() / ".cargo" / "bin" / ("cargo.exe" if sys.platform == "win32" else "cargo")
    if fallback.exists():
        return str(fallback)
    raise SystemExit("cargo was not found; pass --binary or install/configure Rust")


def resolve_binary(crate_root: Path, requested: Path | None, rebuild: bool) -> Path:
    suffix = ".exe" if sys.platform == "win32" else ""
    local_target = crate_root / "target"
    binary = requested or local_target / "release" / f"eval_seven{suffix}"
    binary = binary.expanduser().resolve()
    if rebuild or not binary.exists():
        command = [
            locate_cargo(),
            "build",
            "--release",
            "--bin",
            "eval_seven",
            "--target-dir",
            str(local_target),
        ]
        subprocess.run(command, cwd=crate_root, check=True)
    if not binary.is_file():
        raise SystemExit(f"release evaluator was not found at {binary}")
    return binary


def generate_batch(
    rng: random.Random, evaluator: Any, treys_card: Any, count: int
) -> tuple[str, list[Expected]]:
    lines: list[str] = []
    expected: list[Expected] = []
    for _ in range(count):
        codes = tuple(rng.sample(DECK, 7))
        cards = [treys_card.new(code) for code in codes]
        score = evaluator.evaluate(cards[:5], cards[5:])
        rank_class = evaluator.get_rank_class(score)
        # Treys splits royal flush (class 0) from straight flush (class 1),
        # while standard Hold'em and the Rust enum correctly use one category.
        # Remaining Treys classes are 2=quads ... 9=high card.
        category = 8 if rank_class <= 1 else 9 - rank_class
        lines.append(" ".join(codes))
        expected.append(Expected(codes, score, category))
    return "\n".join(lines) + "\n", expected


def parse_result(line: str) -> tuple[int, tuple[int, int, int, int, int]]:
    fields = line.split("\t")
    if not fields or fields[0] == "ERR":
        raise ValueError(line)
    if len(fields) != 3:
        raise ValueError(f"unexpected output: {line!r}")
    category = int(fields[0])
    kickers = tuple(int(value) for value in fields[2].split(","))
    if len(kickers) != 5 or any(not 0 <= value <= 12 for value in kickers):
        raise ValueError(f"invalid kicker vector: {line!r}")
    return category, kickers  # type: ignore[return-value]


def validate(args: argparse.Namespace) -> int:
    treys_card, evaluator_type = load_treys()
    crate_root = Path(__file__).resolve().parents[1]
    binary = resolve_binary(crate_root, args.binary, args.build)
    rng = random.Random(args.seed)
    evaluator = evaluator_type()
    # A Treys score and our category+kickers both identify one of the 7,462
    # canonical five-card ranks. Keeping only these maps bounds memory tightly.
    key_to_score: dict[tuple[int, ...], int] = {}
    score_to_key: dict[int, tuple[int, ...]] = {}
    failures: list[str] = []
    processed = 0
    started = time.perf_counter()

    while processed < args.hands:
        batch_count = min(args.batch_size, args.hands - processed)
        payload, expected = generate_batch(rng, evaluator, treys_card, batch_count)
        completed = subprocess.run(
            [str(binary)],
            input=payload,
            text=True,
            encoding="utf-8",
            capture_output=True,
            check=False,
        )
        if completed.returncode != 0:
            raise SystemExit(
                f"eval_seven exited with {completed.returncode}:\n{completed.stderr}"
            )
        output = completed.stdout.splitlines()
        if len(output) != batch_count:
            raise SystemExit(
                f"expected {batch_count} result lines, received {len(output)}"
            )

        for offset, (line, oracle) in enumerate(zip(output, expected, strict=True)):
            hand_number = processed + offset
            try:
                category, kickers = parse_result(line)
            except (TypeError, ValueError) as exc:
                failures.append(f"hand {hand_number} {oracle.codes}: {exc}")
                continue
            if category != oracle.category:
                failures.append(
                    f"hand {hand_number} {oracle.codes}: category {category}, "
                    f"Treys expects {oracle.category} (score {oracle.treys_score})"
                )
                continue
            key = (category, *kickers)
            prior_score = key_to_score.setdefault(key, oracle.treys_score)
            prior_key = score_to_key.setdefault(oracle.treys_score, key)
            if prior_score != oracle.treys_score:
                failures.append(
                    f"hand {hand_number}: Rust key {key} maps to Treys scores "
                    f"{prior_score} and {oracle.treys_score}"
                )
            if prior_key != key:
                failures.append(
                    f"hand {hand_number}: Treys score {oracle.treys_score} maps to "
                    f"Rust keys {prior_key} and {key}"
                )
            if len(failures) >= 20:
                break
        processed += batch_count
        if failures:
            break

    # Rust keys increase with strength; Treys scores decrease with strength.
    ordered = sorted(key_to_score.items())
    for (weak_key, weak_score), (strong_key, strong_score) in zip(ordered, ordered[1:]):
        if weak_score <= strong_score:
            failures.append(
                f"ordering mismatch: {weak_key} -> {weak_score}, then "
                f"{strong_key} -> {strong_score}"
            )
            if len(failures) >= 20:
                break

    elapsed = time.perf_counter() - started
    if failures:
        print("FAIL", file=sys.stderr)
        for failure in failures:
            print(f"  {failure}", file=sys.stderr)
        return 1
    rate = processed / elapsed if elapsed else float("inf")
    print(
        f"PASS hands={processed} distinct_ranks={len(key_to_score)} "
        f"seed={args.seed} elapsed={elapsed:.3f}s rate={rate:.0f}/s"
    )
    return 0


def main() -> int:
    return validate(parse_args())


if __name__ == "__main__":
    raise SystemExit(main())
