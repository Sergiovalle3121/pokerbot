"""Teaches a network to play the turn as the bot does when it works it out.

To work out a turn takes seconds, so nobody could be trained against a bot that does it. A
network that has learned what comes out answers at once: it is not as good, but what a rival
finds against it says how much there is left to win from the bot.

It plays tournaments among copies of a network, draws turns that two of them begin alone, and
works out each one for one of the two, with the sizes of the plan. The other one has any three
sizes to bet and any to raise, and sometimes goes all in for any number of pots, because a rival
will do all of that. From each turn come so many decisions with what to do there: see
``crates/poker-river/src/turn/lessons.rs``. A copy of the network learns them in one pass, since
in a second one it only learns those turns by heart.

What it has learned is only good for the turn against one opponent, with the hands that the
first network brings. See ``--target-turn-policy`` in ``train.py``.
"""

from __future__ import annotations

import argparse
import json
import math
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

from .evaluate import load_policy, play_out, shape
from .network import NetworkSpec, Policy, half_precision, legal_mask
from .river import RARE, chances, draw
from .river_rule import Player
from .simulator import LEARNER, Simulator, Table, TurnPlan, TurnSizes

EACH = 128
"""Turns that come from the same tournaments, and that are kept in one file."""
TOURNAMENTS = 192
DECISIONS = 200
"""How many are learned from each turn."""
SHARES = (0.9, 0.7)
"""How often the one who learns and the other one have the hands that the network would bring.
The rest of the time they have any two cards: that has to be learned too, or whoever gets there
with something else would find out what is not known."""
ANY_ALL_IN = 1 / 3
"""How often the other one goes all in for any number of pots."""
BETS = range(2, 9)
"""The sizes that a network may bet, without all its chips."""
TESTED = 0.05
"""Of the files, how many are only there to see how well it has learned."""


def strange(usual: TurnSizes, random: np.random.Generator) -> TurnSizes:
    """What the other one may do: any three sizes, and any one to raise."""
    return TurnSizes(
        bets=tuple(sorted(random.choice(BETS, 3, replace=False).tolist())),
        raises=(int(random.choice(BETS)),),
        rivers=usual.rivers,
        all_in=math.inf if random.random() < ANY_ALL_IN else usual.all_in,
    )


def gather(
    network: Player,
    path: Path,
    *,
    seed: int,
    plan: TurnPlan,
    sizes: TurnSizes = TurnSizes(),
    turns: int = EACH,
    decisions: int = DECISIONS,
    tournaments: int = TOURNAMENTS,
    threads: int = 4,
) -> None:
    """Writes the lessons of so many turns, all from the same tournaments."""
    players = {LEARNER: network}
    tables, each = shape(tournaments)
    with Simulator(
        [Table().one_among(LEARNER, LEARNER)],
        tables=tables,
        threads=threads,
        seed=seed,
        collect=False,
        quota=each,
    ) as simulator:
        simulator.watch_rivers(1.0, seed=seed, turns=True)
        play_out(simulator, players, seed=seed)
        _, draws = draw(simulator.rivers(), turns, seed)

        def learn(place: int) -> tuple[np.ndarray, np.ndarray]:
            random = np.random.default_rng((seed, place))
            me = int(random.integers(2))
            both = [sizes, strange(sizes, random)]
            with simulator.turn(int(draws[place]), *both[:: 1 - 2 * me]) as turn:
                while True:
                    features, codes = turn.ask(RARE, players=())
                    if len(codes) == 0:
                        break
                    turn.put(chances([players], torch.from_numpy(features), codes))
                chosen = int(random.integers(2**32))
                return turn.teach(me, plan, decisions, shares=SHARES, seed=chosen)

        with ThreadPoolExecutor(threads) as pool:
            lessons = list(pool.map(learn, range(turns)))
    features, does = (np.concatenate(parts) for parts in zip(*lessons))
    part = path.with_suffix(".part.npz")
    np.savez_compressed(part, features=features, chances=does)
    part.replace(path)


def read(paths: Sequence[Path]) -> tuple[Tensor, Tensor]:
    files = [np.load(path) for path in paths]
    return tuple(
        torch.from_numpy(np.concatenate([file[name] for file in files]))
        for name in ("features", "chances")
    )


def distance(network: Policy, features: Tensor, wanted: Tensor) -> Tensor:
    """How far from what is wanted the network is in each decision."""
    with half_precision():
        played = network(features).log_softmax(dim=-1)
    apart = torch.where(wanted > 0, wanted * (wanted.clamp_min(1e-9).log() - played), 0.0)
    return apart.masked_fill(~legal_mask(features), 0.0).sum(dim=-1)


@torch.inference_mode()
def mean_distance(network: Policy, features: Tensor, wanted: Tensor) -> float:
    parts = zip(features.split(8192), wanted.split(8192))
    return float(torch.cat([distance(network, *part) for part in parts]).mean())


def teach(
    start: Path,
    lessons: Sequence[Path],
    output: Path,
    *,
    learning_rate: float = 5e-4,
    minibatch: int = 1024,
    seed: int = 1,
) -> dict[str, float]:
    """Writes the run directory of a copy of a network that has learned those files, and says how
    far it was from what is wanted before and after, in some that it has not seen."""
    torch.manual_seed(seed)
    state = torch.load(start, map_location="cpu", weights_only=True)
    student = Policy(NetworkSpec(**state["spec"]))
    student.load_state_dict(state["average"])
    tested = max(1, round(TESTED * len(lessons)))
    if tested == len(lessons):
        raise SystemExit("there have to be at least two files of lessons")
    unseen = read(lessons[:tested])
    result = {"before": mean_distance(student, *unseen)}
    features, wanted = read(lessons[tested:])
    optimizer = torch.optim.Adam(student.parameters(), lr=learning_rate, eps=1e-5)
    batches = torch.randperm(len(features)).split(minibatch)
    for step, index in enumerate(batches):
        pace = 0.02 + 0.98 * math.cos(0.5 * math.pi * step / len(batches)) ** 2
        for group in optimizer.param_groups:
            group["lr"] = learning_rate * pace
        loss = distance(student, features[index], wanted[index]).mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
    result |= {"after": mean_distance(student, *unseen), "learned": len(features)}
    state["policy"] = state["average"] = student.state_dict()
    output.mkdir(parents=True, exist_ok=True)
    torch.save(state, output / "checkpoint.pt")
    run = {name: state[name] for name in ("config", "spec", "layout_sha256")}
    (output / "run.json").write_text(json.dumps(run, indent=2) + "\n")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("checkpoint", type=Path, help="the network of the bot")
    parser.add_argument("folder", type=Path, help="for the lessons, and for what has learned them")
    parser.add_argument("--turns", type=int, default=4608, help="how many to work out in all")
    parser.add_argument("--each", type=int, default=EACH, help="how many of them in each file")
    parser.add_argument("--tournaments", type=int, default=TOURNAMENTS, help="for each file")
    parser.add_argument("--rounds", type=int, default=50)
    parser.add_argument("--rivers", type=int, default=24, help="in each round")
    parser.add_argument("--decisions", type=int, default=DECISIONS, help="from each turn")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--threads", type=int, default=4)
    options = parser.parse_args()

    torch.set_num_threads(1)
    network, _ = load_policy(options.checkpoint)
    plan = TurnPlan(rounds=options.rounds, rivers=options.rivers)
    folder: Path = options.folder / "lessons"
    folder.mkdir(parents=True, exist_ok=True)
    count = math.ceil(options.turns / options.each)
    files = [folder / f"{number:04d}.npz" for number in range(count)]
    for number, path in enumerate(files):
        # What there was when it was stopped does not have to be worked out again.
        if not path.exists():
            gather(
                network,
                path,
                seed=options.seed * 10_000 + number,
                plan=plan,
                turns=options.each,
                decisions=options.decisions,
                tournaments=options.tournaments,
                threads=options.threads,
            )
            print(f"{(number + 1) * options.each} turns calculados", flush=True)
    torch.set_num_threads(options.threads)
    result = teach(options.checkpoint, files, options.folder, seed=options.seed)
    print(
        f"aprendidas {result['learned']} decisiones: en las que no vio, la distancia al cálculo "
        f"baja de {result['before']:.4f} a {result['after']:.4f}"
    )


if __name__ == "__main__":
    main()
