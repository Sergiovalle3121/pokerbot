"""Evaluate a frozen tabular policy on unseen deterministic tournament seeds."""
from __future__ import annotations

import argparse
import json
import random
import statistics
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from training.tools.train_tabular_policy import BUCKETS, send, state_key


def evaluate(driver: Path, artifact_path: Path, tournaments: int, seed: int) -> dict:
    artifact = json.loads(artifact_path.read_text())
    policy = artifact["states"]
    prizes: list[int] = []
    finishes: list[int] = []
    learned = 0
    fallback = 0
    proc = subprocess.Popen(
        [str(driver)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1
    )
    try:
        for episode in range(tournaments):
            learner = episode % 6
            state = send(proc, {"op": "reset", "seed": seed + episode})
            while not state["done"]:
                observation = state["observation"]
                if observation["acting_seat"] != learner:
                    state = send(proc, {"op": "baseline_step"})
                    continue
                legal = {item["bucket"] for item in observation["legal_actions"]}
                entry = policy.get(state_key(observation))
                bucket = entry["bucket"] if entry and entry["bucket"] in legal else "check_call"
                if bucket not in legal:
                    bucket = next(iter(legal))
                learned += int(entry is not None and entry["bucket"] in legal)
                fallback += int(entry is None or entry["bucket"] not in legal)
                state = send(proc, {"op": "step", "action_id": BUCKETS.index(bucket)})
            player = next(item for item in state["players"] if item["seat"] == learner)
            prizes.append(player["prize"])
            finishes.append(player["place"])
    finally:
        try:
            send(proc, {"op": "close"})
        except Exception:
            proc.kill()
        proc.wait(timeout=5)
    mean_prize = statistics.fmean(prizes)
    bootstrap_rng = random.Random(seed ^ 0xB0057A9)
    bootstrap_roi = sorted(
        statistics.fmean(bootstrap_rng.choices(prizes, k=tournaments)) / 100.0 - 1.0
        for _ in range(10_000)
    )
    roi_ci95 = [bootstrap_roi[249], bootstrap_roi[9_749]]
    return {
        "schema_version": "pokerlab_tabular_holdout.v1",
        "artifact_policy_sha256": artifact["policy_sha256"],
        "seed_start": seed,
        "tournaments": tournaments,
        "mean_prize": mean_prize,
        "roi": mean_prize / 100.0 - 1.0,
        "roi_ci95": roi_ci95,
        "promotion_passed": roi_ci95[0] > 0.0,
        "first_place_rate": finishes.count(1) / tournaments,
        "cash_rate": sum(place <= 2 for place in finishes) / tournaments,
        "mean_finish": statistics.fmean(finishes),
        "learned_decisions": learned,
        "fallback_decisions": fallback,
        "strength_label": "experimental",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--driver", type=Path, required=True)
    parser.add_argument("--artifact", type=Path, required=True)
    parser.add_argument("--tournaments", type=int, default=1000)
    parser.add_argument("--seed", type=int, default=30260826)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.tournaments < 1:
        parser.error("tournaments must be positive")
    report = evaluate(
        args.driver.resolve(), args.artifact.resolve(), args.tournaments, args.seed
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
