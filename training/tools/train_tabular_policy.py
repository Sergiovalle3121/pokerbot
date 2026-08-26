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


def train(driver: Path, tournaments: int, seed: int, epsilon: float) -> dict:
    rng = random.Random(seed)
    sums: dict[tuple[str, int], float] = defaultdict(float)
    counts: dict[tuple[str, int], int] = defaultdict(int)
    proc = subprocess.Popen([str(driver)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    try:
        for episode in range(tournaments):
            learner = episode % 6
            state = send(proc, {"op": "reset", "seed": seed + episode})
            visited: list[tuple[str, int]] = []
            while not state["done"]:
                obs = state["observation"]
                if obs["acting_seat"] != learner:
                    state = send(proc, {"op": "baseline_step"})
                    continue
                key = state_key(obs)
                legal = [BUCKETS.index(a["bucket"]) for a in obs["legal_actions"]]
                unseen = [a for a in legal if counts[(key, a)] == 0]
                if unseen or rng.random() < epsilon:
                    action = rng.choice(unseen or legal)
                else:
                    action = max(legal, key=lambda a: (sums[(key, a)] / counts[(key, a)], -a))
                visited.append((key, action))
                state = send(proc, {"op": "step", "action_id": action})
            player = next(p for p in state["players"] if p["seat"] == learner)
            reward = (player["prize"] - 100) / 100.0
            for item in set(visited):
                sums[item] += reward
                counts[item] += 1
    finally:
        try: send(proc, {"op": "close"})
        except Exception: proc.kill()
        proc.wait(timeout=5)
    policy = {}
    for key in sorted({k for k, _ in counts}):
        seen = [a for a in range(10) if counts[(key, a)]]
        best = max(seen, key=lambda a: (sums[(key, a)] / counts[(key, a)], -a))
        policy[key] = {"action_id": best, "bucket": BUCKETS[best], "samples": counts[(key, best)], "mean_return": sums[(key, best)] / counts[(key, best)]}
    result = {"schema_version": "pokerlab_tabular_policy.v1", "trained": True, "artifact_status": "trained_candidate", "strength_label": "experimental", "algorithm": "on_policy_monte_carlo_control", "seed": seed, "tournaments": tournaments, "epsilon": epsilon, "states": policy}
    canonical = json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
    result["policy_sha256"] = hashlib.sha256(canonical).hexdigest()
    return result


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--driver", type=Path, required=True)
    p.add_argument("--tournaments", type=int, default=1000)
    p.add_argument("--seed", type=int, default=20260826)
    p.add_argument("--epsilon", type=float, default=0.15)
    p.add_argument("--output", type=Path, required=True)
    a = p.parse_args()
    if a.tournaments < 1 or not 0 <= a.epsilon <= 1: p.error("invalid training parameters")
    result = train(a.driver.resolve(), a.tournaments, a.seed, a.epsilon)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
    print(json.dumps({k: result[k] for k in ("tournaments", "policy_sha256")}, sort_keys=True))
    return 0

if __name__ == "__main__": raise SystemExit(main())
