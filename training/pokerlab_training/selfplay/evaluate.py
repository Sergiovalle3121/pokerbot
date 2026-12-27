"""Quick offline evaluation of a policy against fixed opponents.

This is the development yardstick. Promotion decisions still belong to the
frozen protocol in ``crates/poker-batch-eval``.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
from collections.abc import Callable, Collection, Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import Tensor

from .absent_rule import RULE, takes_the_blinds
from .network import (
    ILLEGAL_LOGIT,
    NetworkSpec,
    Policy,
    checked_minimum,
    half_precision,
    legal_mask,
)
from .reads import bets_small
from .river_rule import RULES, Player, seated
from .simulator import (
    BASELINES,
    IDLE,
    LEARNER,
    OTHER_INPUTS,
    SEATS,
    STYLES,
    Lineup,
    Rows,
    Simulator,
    Table,
    feature_names,
    layout_sha256,
)

ENTRY_FEE = 100.0
NEVER_BETS = "never-bets"


def never_bets(features: Tensor) -> Tensor:
    """Checks for free and folds to any bet.

    Reckless opponents knock each other out while it waits, so it makes money
    without playing. Any other result has to be read against this one.
    """
    legal = legal_mask(features)
    logits = torch.full(legal.shape, ILLEGAL_LOGIT)
    logits[:, 1] = 0.0
    logits[legal[:, 0], 0] = -ILLEGAL_LOGIT
    return logits


def load_policy(
    path: Path, *, weights: str = "average", minimum_probability: float = 0.0
) -> tuple[Policy, str]:
    """The policy and the SHA-256 of its file: a training checkpoint, or a
    snapshot, which holds nothing but weights and leaves the rest to its run."""
    # Read only once: a run that is still training replaces its checkpoint.
    data = path.read_bytes()
    state = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
    if "spec" in state:
        about, state = state, state[weights]
    elif weights == "average":
        about = json.loads((path.parent.parent / "run.json").read_text())
    else:
        raise ValueError(f"{path} is a snapshot, which holds only the averaged weights")
    if about["layout_sha256"] != layout_sha256():
        raise RuntimeError(f"{path} {OTHER_INPUTS}")
    policy = Policy(NetworkSpec(**about["spec"]))
    policy.load_state_dict(state)
    policy.minimum_probability = checked_minimum(minimum_probability)
    return policy.eval(), hashlib.sha256(data).hexdigest()


def frozen_protocol_lineups(table: Table = Table()) -> dict[str, Lineup]:
    """The seven opponent groups of the frozen plan."""
    mixed = ("nit", "tag", "lag", "calling_station", "shove_push_fold")
    return _lineups(table, BASELINES, "mixed", mixed)


def style_lineups(table: Table = Table()) -> dict[str, Lineup]:
    mixed = ("solid", "loose_aggressive", "rock", "sticky_caller", "maniac")
    return _lineups(table, STYLES, "mixed_styles", mixed)


def _lineups(
    table: Table, players: Mapping[str, int], title: str, mixed: Sequence[str]
) -> dict[str, Lineup]:
    """Alone among as many copies of each one as there is room for, and among five that are all
    different, if there is room for them."""
    lineups = {name: table.one_among(LEARNER, code) for name, code in players.items()}
    if table.seats == SEATS:
        others = (players[name] for name in mixed)
        lineups[title] = table.lineup((LEARNER, *others))
    return lineups


@torch.inference_mode()
def play_out(
    simulator: Simulator,
    networks: Mapping[int, Player],
    *,
    seed: int = 1,
    greedy: bool = False,
    rows: Callable[[Rows], None] | None = None,
    change: Callable[[Simulator, np.ndarray], None] | None = None,
    small_bets: Collection[int] = (),
) -> None:
    """Plays all the tournaments of a simulator with a quota, to the last one. If it collects
    the decisions of its learner, ``rows`` gets those of the hands that end. ``change`` may
    change the actions of every step before they are played. Whoever has a code of ``small_bets``
    makes the small bet of ``reads.py``."""
    noise = torch.Generator().manual_seed(seed)
    features = torch.from_numpy(simulator.features)
    actions = np.empty(simulator.tables, dtype=np.uint8)
    ignored = np.zeros(simulator.tables, dtype=np.float32)
    while np.any(simulator.policy != IDLE):
        for slot, network in networks.items():
            selected = np.flatnonzero(simulator.policy == slot)
            if len(selected) == 0:
                continue
            here = features[torch.from_numpy(selected)]
            with half_precision():
                logits = network(here)
            if slot in small_bets:
                logits = bets_small(here, logits, torch.from_numpy(simulator.punished[selected]))
            if not greedy:
                logits = logits - torch.empty_like(logits).exponential_(generator=noise).log_()
            actions[selected] = logits.argmax(dim=-1).numpy()
        if change is not None:
            change(simulator, actions)
        if simulator.step(actions, ignored) and rows is not None:
            rows(simulator.take_rows())
    if simulator.illegal_actions:
        raise RuntimeError("the policy chose an illegal action")


def shape(tournaments: int, tables: int = 3072) -> tuple[int, int]:
    """How many tables play about so many tournaments, and how many each of them plays."""
    each = math.ceil(tournaments / tables)
    return math.ceil(tournaments / each), each


def play(
    networks: Mapping[int, Player],
    lineups: Mapping[str, Lineup],
    *,
    tournaments: int,
    tables: int = 3072,
    threads: int = 4,
    seed: int = 1,
    odd_sizes: float = 0.0,
    greedy: bool = False,
    rows: Callable[[Rows], None] | None = None,
    change: Callable[[Simulator, np.ndarray], None] | None = None,
    small_bets: Collection[int] = (),
    deep_patch: Collection[int] = (),
    full_table: Collection[int] = (),
) -> dict[str, dict[str, float]]:
    """Results of seat code 0 in about ``tournaments`` per lineup.

    Every table plays the same number of tournaments to the end, so long ones
    are not left out. ``rows`` gets the decisions of seat code 0. With it, only the
    first tournament of each table is the same as without it. For ``change`` and ``small_bets``
    see ``play_out``, and for ``deep_patch`` and ``full_table``, ``Simulator``.
    """
    names = list(lineups)
    tables, each = shape(tournaments * len(names), tables)
    with Simulator(
        [lineups[name] for name in names],
        tables=tables,
        threads=threads,
        seed=seed,
        collect=rows is not None,
        odd_sizes=odd_sizes,
        deep_patch=deep_patch,
        full_table=full_table,
        quota=each,
    ) as simulator:
        play_out(
            simulator,
            networks,
            seed=seed,
            greedy=greedy,
            rows=rows,
            change=change,
            small_bets=small_bets,
        )
        tallies = simulator.tallies()
        return {
            name: summarise(simulator.tally(tallies, index, LEARNER))
            for index, name in enumerate(names)
        }


def summarise(tally: Mapping[str, float]) -> dict[str, float]:
    """Return on investment and prize equity per hand, with 95 % half-widths."""
    entries, hands = max(tally["tournaments"], 1.0), max(tally["hands"], 1.0)
    prize = tally["prize"] / entries
    prize_variance = max(tally["prize_squared"] / entries - prize**2, 0.0)
    gain = tally["gain"] / hands
    gain_variance = max(tally["gain_squared"] / hands - gain**2, 0.0)
    return {
        "tournaments": tally["tournaments"],
        "roi": prize / ENTRY_FEE - 1.0,
        "roi_ci95": 1.96 * math.sqrt(prize_variance / entries) / ENTRY_FEE,
        "wins": tally["wins"] / entries,
        "cashes": tally["cashes"] / entries,
        "bb_per_100": 100.0 * gain,
        "bb_per_100_ci95": 196.0 * math.sqrt(gain_variance / hands),
        "entered": tally["entered"] / hands,
        "raised": tally["raised"] / hands,
        "jammed": tally["jammed"] / hands,
        "bet_share": tally["later_bets"] / max(tally["later_actions"], 1.0),
        "fold_to_bet": tally["folded_to_bet"] / max(tally["faced_bet"], 1.0),
    }


def describe(
    checkpoint_sha256: str,
    weights: str,
    greedy: bool,
    minimum_probability: float,
    river_rule: str | None = None,
    river_sha256: str | None = None,
    absent_rule: str | None = None,
    turn_sha256: str | None = None,
) -> dict[str, Any]:
    """Says exactly who was measured; ``publish`` compares it with the model, which has one
    network, so it never takes the results of a player with another one for the river or the
    turn."""
    player = {
        "checkpoint_sha256": checkpoint_sha256,
        "weights": weights,
        "greedy": greedy,
        "minimum_probability": minimum_probability,
        "river_rule": river_rule,
    }
    others = {
        "river_checkpoint_sha256": river_sha256,
        "turn_checkpoint_sha256": turn_sha256,
        "absent_rule": absent_rule,
    }
    return player | {name: value for name, value in others.items() if value}


def named_path(text: str) -> tuple[str, Path]:
    """``NAME=PATH``, or a path that is named after its run and its file."""
    name, separator, path = text.partition("=")
    if separator and not Path(text).is_file():
        return name, Path(path)
    file = Path(text).resolve()
    run = file.parent.parent if file.parent.name == "snapshots" else file.parent
    return f"{run.name}/{file.stem}", Path(text)


def report(title: str, results: Mapping[str, Mapping[str, float]], played: str = "torneos") -> str:
    lines = [f"{title:24s} {played:>8s} {'ROI':>16s} {'1.º':>6s} {'BB/100':>16s} {'juega':>6s} {'sube':>6s}"]
    for name, row in results.items():
        lines.append(
            f"{name:24s} {row['tournaments']:8.0f} "
            f"{100 * row['roi']:+7.1f}% ±{100 * row['roi_ci95']:5.1f} "
            f"{100 * row['wins']:5.1f}% "
            f"{row['bb_per_100']:+8.1f} ±{row['bb_per_100_ci95']:5.1f} "
            f"{100 * row['entered']:5.1f}% {100 * row['raised']:5.1f}%"
        )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "policy", type=Path, help=f"checkpoint or snapshot, or the word {NEVER_BETS}"
    )
    parser.add_argument("--weights", choices=("average", "policy"), default="average")
    parser.add_argument("--tournaments", type=int, default=3000, help="per lineup")
    parser.add_argument(
        "--rival",
        type=named_path,
        action="append",
        default=[],
        metavar="[NAME=]PATH",
        help="policy to face: copies of it take all the other seats",
    )
    Table.options(parser)
    parser.add_argument("--groups", choices=("all", "protocol", "styles", "rivals"), default="all")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--greedy", action="store_true")
    parser.add_argument(
        "--minimum-probability", type=float, default=0.0, help="as in the manifest of the model"
    )
    parser.add_argument(
        "--rival-minimum-probability", type=float, default=0.0, help="the same for every --rival"
    )
    parser.add_argument(
        "--river-rule",
        choices=RULES,
        help="the policy plays with this rule of river_rule.py, as if its code had it",
    )
    parser.add_argument("--rival-river-rule", choices=RULES, help="the same for every --rival")
    parser.add_argument(
        "--absent-rule",
        choices=(RULE,),
        help="the policy plays with this rule of absent_rule.py, as if its code had it",
    )
    parser.add_argument(
        "--river-policy",
        type=Path,
        metavar="PATH",
        help="checkpoint or snapshot that plays the river against one opponent for the policy",
    )
    parser.add_argument("--turn-policy", type=Path, metavar="PATH", help="the same on the turn")
    parser.add_argument("--json", type=Path)
    arguments = parser.parse_args()
    rivals = dict(arguments.rival)
    if len(rivals) < len(arguments.rival):
        parser.error("two rivals have the same name; write them as NAME=PATH")
    if arguments.json and arguments.json.is_dir():
        parser.error(f"{arguments.json} is a directory; --json needs the name of a file")
    late = arguments.river_policy or arguments.turn_policy
    rules = arguments.river_rule or late or arguments.absent_rule
    if arguments.policy == Path(NEVER_BETS) and rules:
        parser.error(f"the rules and --river-policy need a policy, and {NEVER_BETS} is not one")
    if arguments.rival_river_rule and not rivals:
        parser.error("--rival-river-rule needs a --rival")

    # Whatever is missing should be noticed before playing for an hour.
    changed = arguments.river_rule or arguments.rival_river_rule or late
    names = feature_names() if changed else ()
    policy: Player = never_bets
    player: dict[str, Any] = {"name": NEVER_BETS}
    if arguments.policy != Path(NEVER_BETS):
        minimum, rule = arguments.minimum_probability, arguments.river_rule
        network, digest = load_policy(
            arguments.policy, weights=arguments.weights, minimum_probability=minimum
        )
        river, river_digest = None, None
        if arguments.river_policy:
            river, river_digest = load_policy(arguments.river_policy, minimum_probability=minimum)
            print(f"la última ronda contra uno solo la juega {arguments.river_policy}", flush=True)
        turn, turn_digest = None, None
        if arguments.turn_policy:
            turn, turn_digest = load_policy(arguments.turn_policy, minimum_probability=minimum)
            print(f"el turn contra uno solo lo juega {arguments.turn_policy}", flush=True)
        policy = seated(network, names, rule, river, turn)
        player = describe(
            digest,
            arguments.weights,
            arguments.greedy,
            minimum,
            rule,
            river_digest,
            arguments.absent_rule,
            turn_digest,
        )
    minimum, rule = arguments.rival_minimum_probability, arguments.rival_river_rule
    opponents = {
        name: seated(load_policy(path, minimum_probability=minimum)[0], names, rule)
        for name, path in rivals.items()
    }
    faced = {"minimum_probability": minimum, "river_rule": rule}
    for who, plays in (
        ("el jugador medido", arguments.river_rule),
        ("el jugador medido", arguments.absent_rule),
        ("cada rival", rule),
    ):
        if plays:
            print(f"{who} juega con la regla {plays}", flush=True)
    if arguments.json:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
    output: dict[str, dict[str, dict[str, float]]] = {}
    options = {
        "tournaments": arguments.tournaments,
        "seed": arguments.seed,
        "greedy": arguments.greedy,
        "change": takes_the_blinds if arguments.absent_rule else None,
    }
    table = Table.of(arguments)
    if arguments.groups in ("all", "protocol"):
        output["protocolo"] = play({0: policy}, frozen_protocol_lineups(table), **options)
    if arguments.groups in ("all", "styles"):
        output["estilos"] = play({0: policy}, style_lineups(table), **options)
    for name, opponent in opponents.items():
        lineups = {name: table.one_among(0, 1)}
        rows = play({0: policy, 1: opponent}, lineups, **options)
        output.setdefault("rivales", {}).update(rows)
    for title, results in output.items():
        print(report(title, results, "sesiones" if table.cash else "torneos"), flush=True)
    if arguments.json:
        measured = {"player": player, "seed": arguments.seed, "results": output, **table.about()}
        if rivals:
            measured["rivals"] = faced
        arguments.json.write_text(json.dumps(measured, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
