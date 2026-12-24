"""One network that plays the average of several versions of a run.

Self-play circles: each version closes the last leak and opens another. Here a
version drawn at random plays every seat, and one network learns the probabilities
of whoever is deciding. The positions come from that very play, so a version counts
where it really arrives. That is what averaging strategies means; averaging weights
is something else.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

from .network import ACTION_COUNT, NetworkSpec, Policy, half_precision, legal_mask
from .simulator import OTHER_INPUTS, Lineup, Simulator

SEATS = 6
BLOCK = 262_144
"""Positions played, then learned from once, in random order."""
SITTING = 8
"""Blocks before other versions sit down: changing in mid-hand blurs the average."""


def distil(
    start: Path,
    versions: list[Path],
    output: Path,
    *,
    decisions: float = 6e7,
    width: int | None = None,
    learning_rate: float = 5e-4,
    minibatch: int = 8192,
    tables: int = 6144,
    threads: int = 4,
    seed: int = 1,
) -> float:
    """Writes a run directory and returns the last mean distance to the versions."""
    torch.set_num_threads(threads)
    torch.manual_seed(seed)
    random = np.random.default_rng(seed)
    state = torch.load(start, map_location="cpu", weights_only=True)
    old = NetworkSpec(**state["spec"])
    spec = NetworkSpec(**{**state["spec"], "policy_width": width or old.policy_width})
    student = Policy(spec)
    if spec == old:
        student.load_state_dict(state["average"])
    optimizer = torch.optim.Adam(student.parameters(), lr=learning_rate, eps=1e-5)
    fresh_optimizer = optimizer.state_dict()
    seats = [Policy(old).eval() for _ in range(SEATS)]
    steps = -(-min(BLOCK, int(decisions)) // tables)
    blocks, began, mean = max(1, round(decisions / (steps * tables))), time.monotonic(), 0.0
    with Simulator(
        [Lineup(tuple(range(SEATS)))],
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        random_start=state["config"]["random_start"],
    ) as simulator:
        if state["layout_sha256"] != simulator.layout_sha256:
            raise SystemExit(f"{start} {OTHER_INPUTS}")
        shown = torch.from_numpy(simulator.features)
        actions = np.empty(tables, np.uint8)
        ignored = np.zeros(tables, np.float32)
        for block in range(blocks):
            if block % SITTING == 0:
                for network in seats:
                    chosen = versions[int(random.integers(len(versions)))]
                    network.load_state_dict(torch.load(chosen, weights_only=True))
            features = torch.empty((steps, *shown.shape), dtype=torch.uint8)
            wanted = torch.empty((steps, tables, ACTION_COUNT))
            with torch.inference_mode(), half_precision():
                for step in range(steps):
                    features[step] = shown
                    for seat, network in enumerate(seats):
                        here = torch.from_numpy(np.flatnonzero(simulator.policy == seat))
                        if len(here):
                            wanted[step, here] = network(shown[here]).log_softmax(dim=-1)
                    noise = torch.empty_like(wanted[step]).exponential_().log_()
                    actions[:] = (wanted[step] - noise).argmax(dim=-1).numpy()
                    simulator.step(actions, ignored)
            features, wanted = features.flatten(0, 1), wanted.flatten(0, 1)
            pace = 0.02 + 0.98 * math.cos(0.5 * math.pi * block / blocks) ** 2
            for group in optimizer.param_groups:
                group["lr"] = learning_rate * pace
            distances = []
            for index in torch.randperm(len(features)).split(minibatch):
                batch, target = features[index], wanted[index]
                with half_precision():
                    played = student(batch).log_softmax(dim=-1)
                distance = (target.exp() * (target - played)).masked_fill(~legal_mask(batch), 0.0)
                loss = distance.sum(dim=-1).mean()
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                optimizer.step()
                distances.append(float(loss.detach()))
            mean = float(np.mean(distances))
            if block % 10 == 9 or block == blocks - 1:
                line = {"decisions": (block + 1) * steps * tables, "distance": round(mean, 4)}
                print(json.dumps(line | {"seconds": round(time.monotonic() - began)}), flush=True)
        if simulator.illegal_actions:
            raise RuntimeError("a version chose an illegal action")
    state["spec"] = spec.to_json()
    state["config"]["policy_width"] = spec.policy_width
    state["policy"] = state["average"] = student.state_dict()
    state["policy_optimizer"] = fresh_optimizer
    output.mkdir(parents=True)
    torch.save(state, output / "checkpoint.pt")
    run = {name: state[name] for name in ("config", "spec", "layout_sha256")}
    (output / "run.json").write_text(json.dumps(run, indent=2) + "\n")
    return mean


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("start", type=Path, help="checkpoint with the critic and the first weights")
    parser.add_argument("versions", type=Path, nargs="+", help="snapshots, all counted alike")
    parser.add_argument("--output", type=Path, required=True, help="new run directory")
    parser.add_argument("--decisions", type=float, default=6e7)
    parser.add_argument("--width", type=int, help="of the new network; the old one by default")
    parser.add_argument("--threads", type=int, default=4)
    distil(**vars(parser.parse_args()))


if __name__ == "__main__":
    main()
