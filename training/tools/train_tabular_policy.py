"""Dependency-free Monte Carlo trainer for an auditable tabular poker policy.

This is a CPU fallback, not a replacement for the recurrent PPO candidate.  It
learns action values from terminal tournament prizes using only public features
and the hero's own cards exposed by the Rust information-set boundary.
"""
from __future__ import annotations

import argparse, hashlib, itertools, json, random, subprocess
from collections import defaultdict
from pathlib import Path

BUCKETS = ("fold", "check_call", "raise_min", "pot33", "pot50", "pot75", "pot100", "pot150", "pot200", "all_in")


def _five_category(cards: tuple[int, ...]) -> int:
    ranks = [card % 13 + 2 for card in cards]
    suits = [card // 13 for card in cards]
    counts = sorted((ranks.count(rank) for rank in set(ranks)), reverse=True)
    unique = set(ranks)
    if 14 in unique:
        unique.add(1)
    straight = any(set(range(high - 4, high + 1)) <= unique for high in range(5, 15))
    flush = len(set(suits)) == 1
    if straight and flush: return 8
    if counts[0] == 4: return 7
    if counts[:2] == [3, 2]: return 6
    if flush: return 5
    if straight: return 4
    if counts[0] == 3: return 3
    if counts[:2] == [2, 2]: return 2
    if counts[0] == 2: return 1
    return 0


def _hand_category(cards: list[int]) -> int:
    return max(_five_category(combo) for combo in itertools.combinations(cards, 5))


def state_key(o: dict) -> str:
    cards = [int(card) for card in o["hero_hole_cards"]]
    ranks = sorted(((card % 13) + 2 for card in cards), reverse=True)
    suited = int(cards[0] // 13 == cards[1] // 13)
    pair = int(ranks[0] == ranks[1])
    stack = o["players"][o["acting_seat"]]["stack"]
    bb = max(1, o["big_blind"])
    spr_bin = min(7, stack // (5 * bb))
    call_bin = min(5, o["to_call"] // bb)
    position = (o["acting_seat"] - o["button"]) % 6
    if o["street"] == "preflop":
        hand = f"r{ranks[0]}:{ranks[1]}:{suited}:{pair}"
    else:
        category = _hand_category(cards + [int(card) for card in o["board"]])
        hand = f"h{category}:r{ranks[0] // 3}:s{suited}"
    return f'{o["street"]}|{hand}|s{spr_bin}|c{call_bin}|p{position}'


def send(proc: subprocess.Popen, payload: dict) -> dict:
    assert proc.stdin and proc.stdout
    proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
    proc.stdin.flush()
    answer = json.loads(proc.stdout.readline())
    if not answer.get("ok"):
        raise RuntimeError(answer.get("error", "engine driver failed"))
    return answer


def _load_stats(resume: Path | None, seed: int) -> tuple[dict, dict, int]:
    sums: dict[tuple[str, int], float] = defaultdict(float)
    counts: dict[tuple[str, int], int] = defaultdict(int)
    if resume is None:
        return sums, counts, 0
    artifact = json.loads(resume.read_text())
    if artifact.get("seed") != seed or not artifact.get("trained"):
        raise ValueError("resume artifact must be trained and use the same seed")
    for key, entry in artifact["states"].items():
        action_stats = entry.get("action_stats")
        if action_stats is None:
            action_stats = {
                str(entry["action_id"]): {
                    "return_sum": entry["mean_return"] * entry["samples"],
                    "samples": entry["samples"],
                }
            }
        for action, stats in action_stats.items():
            item = (key, int(action))
            sums[item] = float(stats["return_sum"])
            counts[item] = int(stats["samples"])
    return sums, counts, int(artifact["tournaments"])


def train(
    driver: Path,
    tournaments: int,
    seed: int,
    epsilon: float,
    resume: Path | None = None,
) -> dict:
    sums, counts, completed = _load_stats(resume, seed)
    proc = subprocess.Popen(
        [str(driver)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    try:
        for episode in range(completed, completed + tournaments):
            rng = random.Random(seed ^ (episode * 0x9E3779B1))
            learner = episode % 6
            state = send(proc, {"op": "reset", "seed": seed + episode})
            visited: list[tuple[str, int]] = []
            while not state["done"]:
                observation = state["observation"]
                if observation["acting_seat"] != learner:
                    state = send(proc, {"op": "baseline_step"})
                    continue
                key = state_key(observation)
                legal = [
                    BUCKETS.index(action["bucket"])
                    for action in observation["legal_actions"]
                ]
                unseen = [action for action in legal if counts[(key, action)] == 0]
                if unseen or rng.random() < epsilon:
                    action = rng.choice(unseen or legal)
                else:
                    action = max(
                        legal,
                        key=lambda candidate: (
                            sums[(key, candidate)] / counts[(key, candidate)],
                            -candidate,
                        ),
                    )
                visited.append((key, action))
                state = send(proc, {"op": "step", "action_id": action})
            player = next(
                player for player in state["players"] if player["seat"] == learner
            )
            reward = (player["prize"] - 100) / 100.0
            for item in set(visited):
                sums[item] += reward
                counts[item] += 1
    finally:
        try:
            send(proc, {"op": "close"})
        except Exception:
            proc.kill()
        proc.wait(timeout=5)

    policy = {}
    for key in sorted({state for state, _ in counts}):
        seen = [action for action in range(len(BUCKETS)) if counts[(key, action)]]
        best = max(
            seen,
            key=lambda action: (sums[(key, action)] / counts[(key, action)], -action),
        )
        policy[key] = {
            "action_id": best,
            "bucket": BUCKETS[best],
            "samples": counts[(key, best)],
            "mean_return": sums[(key, best)] / counts[(key, best)],
            "action_stats": {
                str(action): {
                    "return_sum": sums[(key, action)],
                    "samples": counts[(key, action)],
                }
                for action in seen
            },
        }
    result = {
        "schema_version": "pokerlab_tabular_policy.v2",
        "trained": True,
        "artifact_status": "trained_candidate",
        "strength_label": "experimental",
        "algorithm": "first_visit_on_policy_monte_carlo_control",
        "seed": seed,
        "tournaments": completed + tournaments,
        "epsilon": epsilon,
        "resume": {
            "additional_tournaments": tournaments,
            "previous_tournaments": completed,
        },
        "states": policy,
    }
    canonical = json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
    result["policy_sha256"] = hashlib.sha256(canonical).hexdigest()
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--driver", type=Path, required=True)
    parser.add_argument("--tournaments", type=int, default=1000)
    parser.add_argument("--seed", type=int, default=20260826)
    parser.add_argument("--epsilon", type=float, default=0.15)
    parser.add_argument("--resume", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.tournaments < 1 or not 0 <= args.epsilon <= 1:
        parser.error("invalid training parameters")
    result = train(
        args.driver.resolve(),
        args.tournaments,
        args.seed,
        args.epsilon,
        args.resume.resolve() if args.resume else None,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(args.output.suffix + ".tmp")
    temporary.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
    temporary.replace(args.output)
    print(
        json.dumps(
            {key: result[key] for key in ("tournaments", "policy_sha256")},
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
