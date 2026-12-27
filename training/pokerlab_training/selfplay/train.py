"""Self-play training on CPU.

One iteration plays a few hundred thousand decisions with the current policy and
then improves it with clipped policy gradients:

* every seat of most tables is the current policy; the rest face past versions
  of it and a population of scripted players;
* a hand is rewarded with the change in prize equity it caused, in big blinds,
  averaged over the runouts still possible once the betting is over;
* the critic sees all cards, which removes most card luck from the advantages;
* an entropy bonus that fades keeps the self-play dynamics from cycling.

With ``--against`` the other seats belong to one finished policy instead.
What the learner then wins shows how much a rival who studied that policy, and
nothing else, can take from it. It starts as a copy of that policy, so it does
not go through the early exploration of an ordinary run again. The run keeps the
target as ``target.pt``, whatever happens to the original file afterwards. With
``--target-river-policy`` another policy plays the river against one opponent for
the target, and the run keeps it as ``target-river.pt``. ``--target-turn-policy`` does the same
on the turn, and with ``--target-people-policy`` another one plays before that while everybody who
is left is surely like people, by ``reads.py``. With ``--target-small-bet`` the target makes the
small bet of that file. With ``--seats 2,3`` half of the tables begin with two players and half
with three, instead of six, and with ``--cash`` they do not play tournaments: see ``Lineup`` in
``simulator``.

With ``--strangers flexible`` those seats belong to people of ``strangers.py``, always the same
five at each table, and the policy of ``--against`` is only what the learner begins as. What it
wins shows how much there is to win from people like them.

With ``--river-rule`` every copy of the network plays with that rule for the river, also
the one that learns: a fold that the bot's code would not let through is not there to be
chosen, nor to be learned from.

With ``--river-policy`` another policy plays the river against one opponent for every copy of the
network, past or present, as the code of a bot that works the river out does. There the one that
learns copies it, instead of learning from what it wins, so that before the river it plays as
somebody who will play it that well. ``--turn-policy`` does the same on the turn.

With ``--cash`` alone nobody plays tournaments in self-play either: the tables are those of
``CASH_TABLES``, of two to six players. ``--random-start 1`` gives them many chips more often than
not, which tournaments hardly ever do.

With ``--ante-share 0.5`` half of the tables play with an ante, of 0.1 to 1 big blinds a player: a
network that has never seen one takes it for the chips of somebody who has entered.

With ``--league a.pt,b.pt,c.pt`` a quarter of the tables of self-play are for those rivals, which
other runs saved and which do not learn: one of them with five learners, or three of them with
three. Three sit at a time, and all of them play as much. The log says what each one wins.

With ``--strangers flexible --strangers-share 0.5`` and no ``--against``, people like those sit at
half of the tables of self-play: five of them with one learner, or three with three. A network
remembers what everybody has done, so it can learn to play in one way against people and in
another one against those who play as well as it does.

Run it with ``python -m pokerlab_training.selfplay.train --help``.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import os
import shutil
import time
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any, TextIO

import numpy as np
import torch
from torch import Tensor, nn

from .network import (
    ACTION_COUNT,
    Critic,
    NetworkSpec,
    Policy,
    checked_minimum,
    half_precision,
    legal_mask,
    parameter_count,
)
from .people import ODD_SIZES
from .reads import against_people, bets_small
from .river_rule import RIVER, RULES, TURN, Player, forbidden_folds, river_duels, seated
from .simulator import (
    BASELINES,
    LEARNER,
    OTHER_INPUTS,
    RANDOM_STYLE,
    SEATS,
    Lineup,
    Rows,
    Simulator,
    Table,
)
from .strangers import KINDS, Strangers

SNAPSHOT_SLOTS = (1, 2, 3)
LEAGUE_SLOTS = (4, 5, 6)
LEAGUE_TABLES = {f"rival_{number}": slot for number, slot in enumerate(LEAGUE_SLOTS, 1)}
"""The tables where one rival of a league plays with five learners, and which one it is."""
STRANGER_SLOTS = (7, 8, 9, 10, 11)
"""The seat codes of the strangers in self-play. In a run against them they are those from 1."""
ALONE_AMONG_STRANGERS = 0.4
"""How many of the tables of self-play with strangers have only one learner."""
STACKS = {"up to 10": 10.0, "10 to 25": 25.0, "25 to 50": 50.0, "over 50": math.inf}
"""Groups of the big blinds that a player starts a hand with, and the most in each."""
LOG_STEP = math.log(451.0) / 255
"""Between two values of the inputs that end in ``_log``; see ``log_bb`` in Rust."""
ABOUT_TARGET = (
    "target_minimum_probability",
    "target_river_rule",
    "target_river_policy",
    "target_turn_policy",
    "target_people_policy",
    "target_small_bet",
    "target_deep_patch",
    "target_full_table",
    "seats",
)
"""What ``TrainConfig`` says of how the target plays, and of its tables."""
CASH_TABLES = {4: 0.25, 3: 0.25, 2: 0.20, 5: 0.15, 6: 0.15}
"""Which part of the tables of self-play without tournaments begins with each number of players:
more of those where whoever has only learned in tournaments plays the worst."""


class HandsByGroup:
    """What the learner wins per hand, by how many players are dealt in and by how many
    big blinds it starts the hand with.

    It only knows the hands in which the learner decided something, not those that the
    others gave it or in which the blind was its last chip.
    """

    def __init__(self, names: Sequence[str]) -> None:
        at = list(names).index
        self.players = ("2", "3", "4", "5", "6")
        self.dealt_in = [at(f"dealt_in[{index}]") for index in range(len(self.players))]
        self.chips = [at("stack_log[0]"), at("total_contribution_log[0]")]
        self.sums = {
            title: np.zeros((len(groups), 3))
            for title, groups in (("by_players", self.players), ("by_stack", STACKS))
        }

    def add(self, rows: Rows) -> None:
        ends = np.flatnonzero(rows.last)
        result = rows.result[ends].astype(float)
        dealt_in = rows.features[np.ix_(ends, self.dealt_in)].argmax(axis=1)
        chips = np.expm1(rows.features[np.ix_(ends, self.chips)] * LOG_STEP).sum(axis=1)
        stack = np.searchsorted(list(STACKS.values()), chips)
        for title, group in (("by_players", dealt_in), ("by_stack", stack)):
            sums = self.sums[title]
            for column, amount in enumerate((None, result, result**2)):
                sums[:, column] += np.bincount(group, amount, minlength=len(sums))

    def take(self) -> dict[str, dict[str, dict[str, float]]]:
        """Hands, big blinds won per hand and its 95 % half-width, since the last time."""
        output: dict[str, dict[str, dict[str, float]]] = {}
        for title, groups in (("by_players", self.players), ("by_stack", STACKS)):
            output[title] = {}
            for name, (hands, total, squares) in zip(groups, self.sums[title].tolist()):
                gain = total / max(hands, 1.0)
                variance = max(squares / max(hands, 1.0) - gain**2, 0.0)
                output[title][name] = {
                    "hands": int(hands),
                    "gain": round(gain, 4),
                    "ci95": round(1.96 * math.sqrt(variance / max(hands, 1.0)), 4),
                }
            self.sums[title][:] = 0.0
        return output


def hand_advantages(
    values: np.ndarray, result: np.ndarray, last: np.ndarray, trace: float
) -> np.ndarray:
    """GAE over each player's decisions within a hand; the only reward is the
    hand's result, paid after the last one.

    Rows of a seat are contiguous, so stepping back from the end of every hand
    at once replaces a loop over rows.
    """
    ends = np.flatnonzero(last)
    starts = np.append(0, ends[:-1] + 1)
    following = np.empty_like(values)
    following[:-1] = values[1:]
    following[ends] = result[ends]
    advantages = following - values
    for distance in range(1, int((ends - starts).max(initial=0)) + 1):
        position = ends - distance
        position = position[position >= starts]
        advantages[position] += trace * advantages[position + 1]
    return advantages


@dataclass(frozen=True)
class TrainConfig:
    seed: int = 20261224
    tables: int = 6144
    threads: int = 4
    rows_per_iteration: int = 262_144
    minibatch: int = 16_384
    epochs: int = 2
    critic_minibatch: int = 8_192
    learning_rate: float = 4.0e-4
    final_learning_rate: float = 4.0e-5
    critic_learning_rate: float = 5.0e-4
    entropy: float = 0.03
    final_entropy: float = 0.004
    magnet: float = 0.0
    """Weight, in the units of the entropy, of a penalty for leaving the running
    average. It damps the circles of self-play without rewarding bad actions."""
    clip: float = 0.2
    target_kl: float = 0.02
    trace: float = 0.9
    """GAE weight between a player's successive decisions in one hand."""
    group_power: float = 0.8
    """How far advantages are equalised between small and large pots."""
    max_gradient_norm: float = 1.0
    average_decay: float = 0.9995
    schedule_rows: float = 5.0e8
    """Learner decisions over which learning rate and entropy decay."""
    random_start: float = 0.25
    odd_sizes: float = 0.5
    ante_share: float = 0.0
    """Chance that a table plays with an ante, of 0.1 to 1 big blinds a player."""
    snapshot_every: int = 40
    snapshot_limit: int = 60
    policy_width: int = 512
    policy_depth: int = 3
    critic_width: int = 512
    critic_depth: int = 3
    autocast: bool = True
    river_rule: str = ""
    """In self-play, all copies of the network play with this rule of ``river_rule``."""
    river_policy: str = ""
    """In self-play, the file of a policy that plays the river against one opponent for all copies
    of the network, and that the one that learns copies there."""
    turn_policy: str = ""
    """The same on the turn."""
    league: str = ""
    """In self-play, the files of the rivals that have tables of their own, with commas: snapshots
    or checkpoints of other runs, whose averaged policy plays."""
    against: str = ""
    """Checkpoint whose averaged policy takes all the other seats."""
    target_minimum_probability: float = 0.0
    """What the manifest of the target says, if it was exported."""
    target_river_rule: str = ""
    """The target plays with this rule of ``river_rule``, as if its code had it."""
    target_river_policy: str = ""
    """Checkpoint whose averaged policy plays the river against one opponent for the target."""
    target_turn_policy: str = ""
    """The same on the turn."""
    target_people_policy: str = ""
    """The same while everybody who is left is surely like people, by ``reads.py``. Where the
    target has another network for the river or for the turn, that one still plays them."""
    target_small_bet: bool = False
    """The target makes the small bet of ``reads.py``, until it has been raised twice in the
    same tournament."""
    target_deep_patch: bool = False
    """The target sees deep hands as the program of the owner shows them to it: see
    ``crates/poker-sim/src/deep.rs``."""
    target_full_table: bool = False
    """The target sees a table of three to five as one of six where the first ones have folded: see
    ``crates/poker-sim/src/full.rs``. Only without tournaments."""
    seats: str = str(SEATS)
    """How many players the tables of ``against`` begin with. Several, such as ``2,3``, are as
    frequent as each other."""
    cash: bool = False
    """No table plays tournaments: the blinds are fixed and there are no prizes. In self-play they
    are those of ``CASH_TABLES``. With ``random_start`` 1, nobody brings the 100 big blinds of
    the results but what there is to practise, up to 300."""
    strangers: str = ""
    """Five people of this kind of ``strangers.py`` take the seats of the target, always the same
    ones at each table, and the learner only begins as ``against``. In self-play, without
    ``against``, they sit at a part of the tables."""
    strangers_share: float = 0.0
    """That part of the tables of self-play."""

    def __post_init__(self) -> None:
        if isinstance(self.target_river_rule, bool):
            # Runs from when there was one rule only said whether the target had it.
            rule = RULES[0] if self.target_river_rule else ""
            object.__setattr__(self, "target_river_rule", rule)
        if self.against:
            # The target has to bet exactly the sizes it chooses, but people do not. And a
            # rival that knows as much must not explore as if it knew nothing.
            object.__setattr__(self, "odd_sizes", ODD_SIZES if self.strangers else 0.0)
            object.__setattr__(self, "entropy", self.final_entropy)
        # They decay by a constant factor, which can approach zero but not hold it.
        for name in ("learning_rate", "final_learning_rate", "entropy", "final_entropy"):
            if getattr(self, name) <= 0.0:
                raise ValueError(f"{name} must be greater than zero")
        if self.snapshot_every < 1 or self.snapshot_limit < 3:
            raise ValueError("snapshot_every must be at least 1 and snapshot_limit at least 3")
        if self.league and self.against:
            raise ValueError("a league is for self-play, not for a rival of one policy")
        if self.league and self.cash:
            raise ValueError("the tables of a league play tournaments")
        if self.against and (self.river_policy or self.turn_policy):
            raise ValueError("the other networks of a target are not those of self-play")
        if self.target_deep_patch and (self.target_river_policy or self.target_turn_policy):
            # That program works out no river of a deep hand, and here it would.
            raise ValueError("with the patch of the deep hands, one network plays all the streets")
        if self.target_full_table and not self.cash:
            raise ValueError("a table is only filled where nobody plays a tournament")
        if self.target_full_table and (self.target_river_policy or self.target_turn_policy):
            raise ValueError("with a table that is filled, one network plays all the streets")
        if self.target_people_policy and self.target_river_rule:
            raise ValueError("a target with another network for people has no rule for the river")
        if self.river_rule and self.river_policy:
            raise ValueError("on the river there is a rule or another network, but not both")
        if self.league and len(set(self.league_files())) < len(LEAGUE_SLOTS):
            raise ValueError(f"a league needs at least {len(LEAGUE_SLOTS)} different rivals")
        if not set(self.players()) <= set(range(2, SEATS + 1)):
            raise ValueError(f"the tables begin with 2 to {SEATS} players, not with {self.seats}")
        if self.strangers:
            if self.strangers not in KINDS:
                raise ValueError(f"the strangers are {', '.join(KINDS)}, not {self.strangers}")
            usual = {item.name: item.default for item in fields(self)}
            if any(getattr(self, name) != usual[name] for name in ("cash", *ABOUT_TARGET)):
                raise ValueError("nobody plays as the target with strangers, nor at other tables")
            if self.against and self.strangers_share:
                raise ValueError("with --against there are strangers at all the tables")
            if not self.against and not 0.0 < self.strangers_share < 1.0:
                raise ValueError("in self-play the strangers have a share of the tables, not all")
        elif self.strangers_share:
            raise ValueError("--strangers says of which kind they are")

    def players(self) -> list[int]:
        """With how many players the tables of ``against`` may begin."""
        return [int(count) for count in self.seats.split(",")]

    def league_files(self) -> list[str]:
        return self.league.split(",") if self.league else []


def training_lineups(config: TrainConfig) -> dict[str, Lineup]:
    """Mostly self-play, plus enough variety to meet unfamiliar opponents."""
    me, style = LEARNER, RANDOM_STYLE
    one, two, three = SNAPSHOT_SLOTS
    named = BASELINES
    if config.strangers and config.against:
        return {"target": Lineup((me, *range(1, SEATS)))}
    if config.against:
        tables = [Table(seats, config.cash) for seats in config.players()]
        return {table.named("target"): table.one_among(me, one) for table in tables}
    if config.cash:
        return cash_lineups()
    lineups = {
        "self": Lineup((me,) * 6, 0.56),
        "past": Lineup((me, one, me, two, me, three), 0.16),
        "styles_3": Lineup((me, me, me, style, style, style), 0.10),
        "styles_4": Lineup((me, style, style, me, style, style), 0.08),
        "baselines_a": Lineup(
            (me, named["tag"], named["calling_station"], me, named["lag"], named["shove_push_fold"]),
            0.05,
        ),
        "baselines_b": Lineup(
            (me, me, named["nit"], named["random"], me, named["calling_station"]), 0.05
        ),
    }
    if config.league:
        shares = {
            "self": 0.40,
            "past": 0.15,
            "styles_3": 0.07,
            "styles_4": 0.06,
            "baselines_a": 0.035,
            "baselines_b": 0.035,
        }
        lineups = {name: replace(lineups[name], weight=share) for name, share in shares.items()}
        for name, slot in LEAGUE_TABLES.items():
            lineups[name] = Lineup((me, me, me, me, me, slot), 0.05)
        first, second, third = LEAGUE_SLOTS
        lineups["rivals"] = Lineup((me, first, me, second, me, third), 0.10)
    if share := config.strangers_share:
        lineups = {
            name: replace(table, weight=(1.0 - share) * table.weight)
            for name, table in lineups.items()
        }
        alone, (first, second, third, *_) = share * ALONE_AMONG_STRANGERS, STRANGER_SLOTS
        lineups["people_5"] = Lineup((me, *STRANGER_SLOTS), alone)
        lineups["people_3"] = Lineup((me, first, me, second, me, third), share - alone)
    return lineups


def cash_lineups() -> dict[str, Lineup]:
    """The players of a tournament, at tables of every size where nobody plays one: of the tables of
    each size, six of ten are of the network alone, two have its past versions too, and another
    two, people of any style or always the same."""
    me, style = LEARNER, RANDOM_STYLE
    one, two, three = SNAPSHOT_SLOTS
    nit, tag, lag = BASELINES["nit"], BASELINES["tag"], BASELINES["lag"]
    pays, jams, anything = (
        BASELINES[name] for name in ("calling_station", "shove_push_fold", "random")
    )
    # A smaller table takes the first ones, so they alternate.
    tables = {
        "self": ((me,) * SEATS, 0.60),
        "past": ((me, one, me, two, me, three), 0.20),
        "styles_3": ((me, style, me, style, me, style), 0.07),
        "styles_4": ((me, style, style, me, style, style), 0.06),
        "baselines_a": ((me, pays, tag, me, lag, jams), 0.035),
        "baselines_b": ((me, nit, me, anything, me, pays), 0.035),
    }
    return {
        Table(seats, cash=True).named(name): Lineup(players[:seats], part * share, cash=True)
        for seats, share in CASH_TABLES.items()
        for name, (players, part) in tables.items()
    }


@dataclass
class Progress:
    iteration: int = 0
    rows: int = 0
    seconds: float = 0.0
    caution: float = 1.0
    """Multiplier on the learning rate that keeps policy steps near the target."""
    group_rms: list[float] = field(default_factory=list)


class Trainer:
    def __init__(self, config: TrainConfig, run_directory: Path, *, resume: bool) -> None:
        self.config = config
        self.run_directory = run_directory
        self.snapshots = run_directory / "snapshots"
        self.snapshots.mkdir(parents=True, exist_ok=True)
        state = self._read(self.checkpoint_path) if resume else None
        # Every part of a resumed run deals cards that no earlier part has seen.
        seed = config.seed + (state["progress"]["iteration"] if state else 0)
        torch.manual_seed(seed)
        torch.set_num_threads(config.threads)
        torch.set_flush_denormal(True)
        self.random = np.random.default_rng(seed)
        self.lineups = training_lineups(config)
        self.simulator = Simulator(
            list(self.lineups.values()),
            tables=config.tables,
            threads=config.threads,
            seed=seed,
            random_start=config.random_start,
            odd_sizes=config.odd_sizes,
            ante_share=config.ante_share,
            deep_patch=SNAPSHOT_SLOTS if config.target_deep_patch else (),
            full_table=SNAPSHOT_SLOTS if config.target_full_table else (),
        )
        self.spec = NetworkSpec(
            self.simulator.feature_count,
            self.simulator.privileged_count,
            config.policy_width,
            config.policy_depth,
            config.critic_width,
            config.critic_depth,
        )
        self.policy = Policy(self.spec)
        self.critic = Critic(self.spec)
        self.average = Policy(self.spec)
        self.average.load_state_dict(self.policy.state_dict())
        self.rivals = {slot: Policy(self.spec) for slot in SNAPSHOT_SLOTS}
        self.policy_optimizer = torch.optim.Adam(
            self.policy.parameters(), lr=config.learning_rate, eps=1e-5
        )
        self.critic_optimizer = torch.optim.Adam(
            self.critic.parameters(), lr=config.critic_learning_rate, eps=1e-5
        )
        self.progress = Progress(group_rms=[0.0] * self.simulator.group_count)
        self.pool: list[Path] = sorted(self.snapshots.glob("*.pt"))
        names, rule = self.simulator.feature_names, config.river_rule
        self.forbidden = forbidden_folds(names, rule) if rule else None
        # On which street each of them plays for the network.
        late = {RIVER: config.river_policy, TURN: config.turn_policy}
        self.teachers = {street: self._saved_policy(name) for street, name in late.items() if name}
        others = [self.teachers.get(street) for street in late]
        self.players: dict[int, Player] = {
            slot: seated(network, names, rule, *others)
            for slot, network in {LEARNER: self.policy, **self.rivals}.items()
        }
        self.hands_by_group = HandsByGroup(names)
        # They are read now, so that a run does not find out hours later that one is missing.
        self.league_saved = {name: self._saved_average(name) for name in config.league_files()}
        self.league_turns = dict.fromkeys(self.league_saved, 0)
        self.league_seats: dict[int, str] = {}
        self.league = {slot: Policy(self.spec) for slot in LEAGUE_SLOTS if config.league}
        self.players |= self.league
        if config.against:
            self._seat_target(new=not resume)
        self.strangers: Strangers | None = None
        if config.strangers:
            # The same ones when the run goes on.
            count = (SEATS - 1) * config.tables
            self.strangers = Strangers(config.strangers, count, config.seed)
            if config.against:
                self.players = {LEARNER: self.players[LEARNER]}
        if state:
            self._restore(state)
        self._refresh_rivals()

    def _seat_target(self, *, new: bool) -> None:
        """Gives the target the other seats, and its weights to the learner to start from."""
        config, names = self.config, self.simulator.feature_names
        late = {
            self.target_river_path: config.target_river_policy,
            self.target_turn_path: config.target_turn_policy,
            self.target_people_path: config.target_people_policy,
        }
        if new:
            shutil.copyfile(config.against, self.target_path)
            for path, given in late.items():
                if given:
                    shutil.copyfile(given, path)
        target = self._read(self.target_path)
        self._check(target)
        self.critic.load_state_dict(target["critic"])
        for network in (self.policy, self.average, *self.rivals.values()):
            network.load_state_dict(target["average"])
        others: list[Policy | None] = []
        for path, given in late.items():
            others.append(Policy(self.spec) if given else None)
            if given:
                state = self._read(path)
                self._check(state)
                others[-1].load_state_dict(state["average"])
        for network in (*self.rivals.values(), *filter(None, others)):
            network.minimum_probability = checked_minimum(config.target_minimum_probability)
        river, turn, people = others
        for slot, rival in self.rivals.items():
            usual = against_people(rival, people) if people else rival
            self.players[slot] = seated(usual, names, config.target_river_rule, river, turn)

    # -- Persistence -------------------------------------------------------

    @property
    def checkpoint_path(self) -> Path:
        return self.run_directory / "checkpoint.pt"

    @property
    def target_path(self) -> Path:
        return self.run_directory / "target.pt"

    @property
    def target_river_path(self) -> Path:
        return self.run_directory / "target-river.pt"

    @property
    def target_turn_path(self) -> Path:
        return self.run_directory / "target-turn.pt"

    @property
    def target_people_path(self) -> Path:
        return self.run_directory / "target-people.pt"

    @staticmethod
    def _read(path: Path) -> dict[str, Any]:
        return torch.load(path, map_location="cpu", weights_only=True)

    def _saved_average(self, name: str) -> dict[str, Tensor]:
        """The averaged policy of a checkpoint, or of a snapshot, which holds nothing else."""
        state = self._read(Path(name))
        if "average" in state:
            self._check(state)
            state = state["average"]
        return state

    def _saved_policy(self, name: str) -> Policy:
        policy = Policy(self.spec)
        policy.load_state_dict(self._saved_average(name))
        return policy

    @staticmethod
    def _write(state: Mapping[str, Any], path: Path) -> None:
        """Whoever stops the run meanwhile never leaves half a file behind."""
        temporary = path.with_suffix(".partial")
        torch.save(state, temporary)
        os.replace(temporary, path)

    def _check(self, state: Mapping[str, Any]) -> None:
        if state["layout_sha256"] != self.simulator.layout_sha256:
            raise RuntimeError(f"the checkpoint {OTHER_INPUTS}")
        if state["spec"] != self.spec.to_json():
            raise RuntimeError("the checkpoint has a different network size")

    def _restore(self, state: Mapping[str, Any]) -> None:
        self._check(state)
        self.policy.load_state_dict(state["policy"])
        self.critic.load_state_dict(state["critic"])
        self.average.load_state_dict(state["average"])
        self.policy_optimizer.load_state_dict(state["policy_optimizer"])
        self.critic_optimizer.load_state_dict(state["critic_optimizer"])
        self.progress = Progress(**state["progress"])

    def save_checkpoint(self) -> None:
        state = {
            "layout_sha256": self.simulator.layout_sha256,
            "spec": self.spec.to_json(),
            "config": asdict(self.config),
            "policy": self.policy.state_dict(),
            "critic": self.critic.state_dict(),
            "average": self.average.state_dict(),
            "policy_optimizer": self.policy_optimizer.state_dict(),
            "critic_optimizer": self.critic_optimizer.state_dict(),
            "progress": asdict(self.progress),
        }
        self._write(state, self.checkpoint_path)

    def _save_snapshot(self) -> None:
        path = self.snapshots / f"{self.progress.iteration:06d}.pt"
        self._write(self.average.state_dict(), path)
        self.pool.append(path)
        if len(self.pool) > self.config.snapshot_limit:
            # Thin the older half so the pool still spans the whole run.
            victim = self.pool.pop(int(self.random.integers(1, len(self.pool) // 2)))
            victim.unlink(missing_ok=True)

    def _refresh_rivals(self) -> None:
        """Past versions, half recent and half from any point of the run; and of a league, the
        rivals that have sat the least."""
        if self.config.against:
            return
        turns = self.league_turns
        waiting = sorted(turns, key=lambda name: (turns[name], self.random.random()))
        for (slot, network), name in zip(self.league.items(), waiting):
            network.load_state_dict(self.league_saved[name])
            turns[name] += 1
            self.league_seats[slot] = name
        for slot, network in self.rivals.items():
            if not self.pool:
                network.load_state_dict(self.average.state_dict())
                continue
            recent = self.random.random() < 0.5
            low = max(0, len(self.pool) - 5) if recent else 0
            chosen = self.pool[int(self.random.integers(low, len(self.pool)))]
            network.load_state_dict(torch.load(chosen, map_location="cpu", weights_only=True))

    # -- Playing -------------------------------------------------------------

    def _autocast(self) -> torch.autocast:
        return half_precision(self.config.autocast)

    @torch.inference_mode()
    def collect(self) -> Rows:
        simulator = self.simulator
        features = torch.from_numpy(simulator.features)
        actions = np.empty(simulator.tables, dtype=np.uint8)
        log_probabilities = np.zeros(simulator.tables, dtype=np.float32)
        first = 1 if self.config.against else STRANGER_SLOTS[0]
        while simulator.ready_rows < self.config.rows_per_iteration:
            for slot, play in self.players.items():
                selected = np.flatnonzero(simulator.policy == slot)
                if len(selected) == 0:
                    continue
                here = features[torch.from_numpy(selected)]
                with self._autocast():
                    logits = play(here)
                    if self.config.target_small_bet and slot != LEARNER:
                        punished = torch.from_numpy(simulator.punished[selected])
                        logits = bets_small(here, logits, punished)
                choice = self._drawn(logits)
                actions[selected] = choice.numpy()
                if slot == LEARNER:
                    chosen = logits.log_softmax(dim=-1).gather(1, choice[:, None])[:, 0]
                    log_probabilities[selected] = chosen.numpy()
            if self.strangers:
                seat = simulator.policy.astype(np.int64) - first
                table = np.flatnonzero((seat >= 0) & (seat < SEATS - 1))
                who = (SEATS - 1) * table + seat[table]
                here = features[torch.from_numpy(table)]
                logits = self.strangers.answer(here, torch.from_numpy(who))
                actions[table] = self._drawn(logits).numpy()
            simulator.step(actions, log_probabilities)
        return simulator.take_rows()

    @staticmethod
    def _drawn(logits: Tensor) -> Tensor:
        """An action of each row, as often as it says."""
        return (logits - torch.empty_like(logits).exponential_().log_()).argmax(dim=-1)

    # -- Learning --------------------------------------------------------------

    def _progress_share(self) -> float:
        return min(1.0, self.progress.rows / self.config.schedule_rows)

    def _values(self, rows: Rows) -> np.ndarray:
        features, privileged = torch.from_numpy(rows.features), torch.from_numpy(rows.privileged)
        output = np.empty(len(rows), dtype=np.float32)
        with torch.inference_mode(), self._autocast():
            for start in range(0, len(rows), 32_768):
                part = slice(start, start + 32_768)
                output[part] = self.critic(features[part], privileged[part]).numpy()
        return output * rows.scale

    def _normalise(self, advantages: np.ndarray, groups: np.ndarray) -> np.ndarray:
        """Centres each decision group and brings all groups to a similar size.

        The group depends only on the public situation, so its mean is a valid
        baseline and removing it does not bias the gradient.
        """
        size = self.simulator.group_count
        count = np.bincount(groups, minlength=size)
        seen = count >= 256
        mean = np.bincount(groups, weights=advantages, minlength=size) / np.maximum(count, 1)
        centred = advantages - np.where(seen, mean, 0.0)[groups]
        measured = np.sqrt(
            np.bincount(groups, weights=centred**2, minlength=size) / np.maximum(count, 1)
        )
        rms = np.array(self.progress.group_rms)
        rms = np.where(seen, np.where(rms == 0.0, measured, 0.9 * rms + 0.1 * measured), rms)
        self.progress.group_rms = rms.tolist()
        overall = float(np.sqrt(np.mean(centred**2)))
        power = self.config.group_power
        scale = np.where(rms > 0.0, rms, overall) ** power * overall ** (1.0 - power)
        return np.clip(centred / scale[groups], -20.0, 20.0).astype(np.float32)

    def _minibatches(self, count: int, size: int) -> Iterator[Tensor]:
        order = torch.from_numpy(self.random.permutation(count))
        for start in range(0, count - size // 2, size):
            yield order[start : start + size]

    def learn(self, rows: Rows) -> dict[str, float]:
        values = self._values(rows)
        advantages = hand_advantages(values, rows.result, rows.last, self.config.trace)
        spread = max(float(np.var(rows.result)), 1e-9)
        metrics = {
            "explained": 1.0 - float(np.var(rows.result - values)) / spread,
            "advantage_mean": float(np.mean(advantages)),
            "advantage_rms": float(np.sqrt(np.mean(advantages**2))),
        }
        targets = ((advantages + values) / rows.scale).astype(np.float32)
        metrics |= self._improve_policy(rows, self._normalise(advantages, rows.group))
        metrics |= self._improve_critic(rows, targets)
        return metrics

    def _no_fold(self, features: Tensor) -> Tensor | None:
        """The folds that the rule took away when these decisions were played, if there is one."""
        return self.forbidden(features)[1] if self.forbidden else None

    def _log_average(self, features: Tensor) -> Tensor:
        """What the running average would play; it stays fixed for the iteration."""
        with torch.inference_mode(), self._autocast():
            parts = [
                self.average(part, self._no_fold(part)).log_softmax(dim=-1)
                for part in features.split(32_768)
            ]
        return torch.cat(parts).clone()

    def _taught(self, features: Tensor) -> tuple[Tensor, Tensor]:
        """Which of these decisions another network made for the one that learns, and the
        logarithm of how often it plays each action in every one of them."""
        names = self.simulator.feature_names
        there = {street: river_duels(names, street)(features) for street in self.teachers}
        answers = torch.zeros(len(features), ACTION_COUNT)
        with torch.inference_mode(), self._autocast():
            for street, teacher in self.teachers.items():
                for index in there[street].nonzero()[:, 0].split(32_768):
                    answers[index] = teacher(features[index]).log_softmax(dim=-1)
        taught = torch.stack(tuple(there.values())).any(dim=0)
        return taught, answers[taught].clone()

    def _distance(self, features: Tensor, answers: Tensor) -> Tensor:
        """How far the policy is, in these decisions, from what others play in them."""
        with self._autocast():
            log_policy = self.policy(features).log_softmax(dim=-1)
        distance = answers.exp() * (answers - log_policy)
        return distance.masked_fill(~legal_mask(features), 0.0).sum(-1).mean()

    def _improve_policy(self, rows: Rows, weights: np.ndarray) -> dict[str, float]:
        config, share = self.config, self._progress_share()
        learning_rate = config.learning_rate * self.progress.caution
        learning_rate *= (config.final_learning_rate / config.learning_rate) ** share
        entropy_weight = config.entropy * (config.final_entropy / config.entropy) ** share
        for group in self.policy_optimizer.param_groups:
            group["lr"] = learning_rate
        features = torch.from_numpy(rows.features)
        action = torch.from_numpy(rows.action.astype(np.int64))
        old_log_probability = torch.from_numpy(rows.log_probability)
        weight_of = torch.from_numpy(weights)
        lessons = 0
        if self.teachers:
            # What was won there says nothing of the network: it was another one that played.
            taught, answers = self._taught(features)
            lessons, lesson = len(answers), features[taught]
            features, action, old_log_probability, weight_of = (
                column[~taught] for column in (features, action, old_log_probability, weight_of)
            )
        anchor = self._log_average(features) if config.magnet > 0.0 else None

        planned = config.epochs * round(len(features) / config.minibatch)
        earlier = self.progress.iteration * planned
        totals = np.zeros(4)
        updates, kl, distances = 0, 0.0, 0.0
        for index in itertools.chain.from_iterable(
            self._minibatches(len(features), config.minibatch) for _ in range(config.epochs)
        ):
            batch = features[index]
            no_fold = self._no_fold(batch)
            illegal = ~legal_mask(batch, no_fold)
            with self._autocast():
                logits = self.policy(batch, no_fold)
            log_policy = logits.log_softmax(dim=-1)
            chosen = log_policy.gather(1, action[index][:, None])[:, 0]
            log_ratio = chosen - old_log_probability[index]
            ratio = log_ratio.exp()
            weight = weight_of[index]
            surrogate = torch.minimum(
                ratio * weight, ratio.clamp(1.0 - config.clip, 1.0 + config.clip) * weight
            ).mean()
            entropy = -(log_policy.exp() * log_policy).masked_fill(illegal, 0.0).sum(-1).mean()
            loss = -surrogate - entropy_weight * entropy
            if anchor is not None:
                distance = log_policy.exp() * (log_policy - anchor[index])
                distance = distance.masked_fill(illegal, 0.0).sum(-1).mean()
                loss = loss + config.magnet * distance
            if lessons:
                # Each of them counts as much as one of its own decisions.
                each = lessons / len(features)
                some = self.random.integers(lessons, size=math.ceil(each * len(index)))
                some = torch.from_numpy(some)
                distance = self._distance(lesson[some], answers[some])
                loss = loss + each * distance
                distances += float(distance.detach())
            self.policy_optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(self.policy.parameters(), config.max_gradient_norm)
            self.policy_optimizer.step()
            updates += 1
            # A young average forgets faster, so that the random weights every
            # run starts from do not linger in it.
            count = earlier + updates
            decay = min(config.average_decay, count / (count + 9.0))
            with torch.inference_mode():
                for mean, current in zip(self.average.parameters(), self.policy.parameters()):
                    mean.lerp_(current, 1.0 - decay)
                kl = float(((ratio - 1.0) - log_ratio).mean())
                clipped = float(((ratio - 1.0).abs() > config.clip).float().mean())
                totals += (float(surrogate), float(entropy), kl, clipped)
            if kl > 1.5 * config.target_kl:
                break
        # Too large a step wastes the rest of the batch; too small a one wastes
        # the batch altogether.
        if updates < 0.75 * planned:
            self.progress.caution = max(0.02, 0.85 * self.progress.caution)
        elif kl < 0.6 * config.target_kl:
            self.progress.caution = min(1.0, 1.05 * self.progress.caution)
        names = ("policy", "entropy", "kl", "clipped")
        apart = {"from_teachers": distances / updates} if self.teachers else {}
        return dict(zip(names, (totals / updates).tolist())) | {
            "policy_updates": updates / planned,
            "learning_rate": learning_rate,
            "entropy_weight": entropy_weight,
            **apart,
        }

    def _improve_critic(self, rows: Rows, targets: np.ndarray) -> dict[str, float]:
        config = self.config
        for group in self.critic_optimizer.param_groups:
            group["lr"] = config.critic_learning_rate
        features, privileged = torch.from_numpy(rows.features), torch.from_numpy(rows.privileged)
        target_of = torch.from_numpy(targets)
        total, updates = 0.0, 0
        for index in self._minibatches(len(rows), config.critic_minibatch):
            with self._autocast():
                predicted = self.critic(features[index], privileged[index])
            loss = nn.functional.huber_loss(predicted, target_of[index], delta=10.0)
            self.critic_optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(self.critic.parameters(), 5.0)
            self.critic_optimizer.step()
            total += float(loss.detach())
            updates += 1
        return {"critic": total / updates}

    # -- Reporting -------------------------------------------------------------

    def _results(self, tallies: np.ndarray) -> dict[str, float]:
        """Learner results per training lineup, all-in luck averaged out."""
        output: dict[str, float] = {}
        for index, name in enumerate(self.lineups):
            tally = self.simulator.tally(tallies, index, LEARNER)
            hands = max(tally["hands"], 1.0)
            if index == 0:
                output["entered"] = tally["entered"] / hands
                output["raised"] = tally["raised"] / hands
                output["jammed"] = tally["jammed"] / hands
                output["bet_share"] = tally["later_bets"] / max(tally["later_actions"], 1.0)
                output["fold_to_bet"] = tally["folded_to_bet"] / max(tally["faced_bet"], 1.0)
            if not name.startswith("self"):
                output[f"gain_{name}"] = tally["gain"] / hands
        return output

    def _league_results(self, tallies: np.ndarray) -> dict[str, float]:
        """What each rival that sat with five learners won from them, per hand."""
        output = {}
        for index, name in enumerate(self.lineups):
            if name in LEAGUE_TABLES:
                slot = LEAGUE_TABLES[name]
                tally = self.simulator.tally(tallies, index, slot)
                output[self.league_seats[slot]] = tally["gain"] / max(tally["hands"], 1.0)
        return output

    def run(self, minutes: float = math.inf, until_rows: float = math.inf) -> None:
        """Goes on until the time is up or the run has learned from that many decisions
        in all. Only the second means the same on a slower or busier machine."""
        started = time.monotonic()
        metadata = {
            "config": asdict(self.config),
            "spec": self.spec.to_json(),
            "layout_sha256": self.simulator.layout_sha256,
            "policy_parameters": parameter_count(self.policy),
            "critic_parameters": parameter_count(self.critic),
        }
        (self.run_directory / "run.json").write_text(json.dumps(metadata, indent=2) + "\n")
        self.simulator.tallies(reset=True)
        with (self.run_directory / "metrics.jsonl").open("a", buffering=1) as log:
            try:
                while (
                    time.monotonic() - started < minutes * 60.0 and self.progress.rows < until_rows
                ):
                    self._iterate(log)
            except KeyboardInterrupt:
                print("interrupted; saving the finished iterations", flush=True)
            self.save_checkpoint()
        share = self._progress_share()
        if share < 1.0 and not self.config.against:
            print(
                f"{share:.0%} of the schedule is done, so the policy still explores more than it "
                "should when it is published; continue with --resume",
                flush=True,
            )

    def _iterate(self, log: TextIO) -> None:
        begun = time.monotonic()
        rows = self.collect()
        if self.config.against:
            self.hands_by_group.add(rows)
        played = time.monotonic()
        metrics = self.learn(rows)
        finished = time.monotonic()
        if not math.isfinite(metrics["policy"]) or not math.isfinite(metrics["critic"]):
            raise RuntimeError(f"training diverged: {metrics}")
        if self.simulator.illegal_actions:
            raise RuntimeError("the policy chose an illegal action")
        progress = self.progress
        progress.iteration += 1
        progress.rows += len(rows)
        progress.seconds += finished - begun
        entry = {
            "iteration": progress.iteration,
            "rows": progress.rows,
            "seconds": round(progress.seconds, 1),
            "play_seconds": round(played - begun, 2),
            "learn_seconds": round(finished - played, 2),
            "rows_per_second": round(len(rows) / (finished - begun)),
            **{name: round(value, 6) for name, value in metrics.items()},
        }
        if progress.iteration % 5 == 0:
            tallies = self.simulator.tallies(reset=True)
            entry |= {name: round(value, 4) for name, value in self._results(tallies).items()}
            if self.config.league:
                won = self._league_results(tallies)
                entry["league"] = {name: round(value, 4) for name, value in won.items()}
            if self.config.against:
                entry |= self.hands_by_group.take()
        log.write(json.dumps(entry) + "\n")
        print(json.dumps(entry), flush=True)
        if progress.iteration % self.config.snapshot_every == 0:
            self._save_snapshot()
        if progress.iteration % 5 == 0:
            self._refresh_rivals()
        if progress.iteration % 20 == 0:
            self.save_checkpoint()


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--run-directory", type=Path, required=True)
    parser.add_argument("--minutes", type=float, default=math.inf)
    parser.add_argument(
        "--until-rows", type=float, default=math.inf, help="decisions of the whole run, in all"
    )
    parser.add_argument("--resume", action="store_true")
    for item in fields(TrainConfig):
        name = "--" + item.name.replace("_", "-")
        if isinstance(item.default, bool):
            parser.add_argument(name, action=argparse.BooleanOptionalAction, default=None)
        else:
            parser.add_argument(name, type=type(item.default), default=None)
    return parser


def main() -> None:
    arguments = vars(_parser().parse_args())
    run_directory: Path = arguments.pop("run_directory")
    minutes: float = arguments.pop("minutes")
    until_rows: float = arguments.pop("until_rows")
    if math.inf == minutes == until_rows:
        raise SystemExit("say when to stop: --minutes, --until-rows or both")
    resume: bool = arguments.pop("resume")
    given = {name: value for name, value in arguments.items() if value is not None}
    config: dict[str, Any] = {}
    started = (run_directory / "checkpoint.pt").exists()
    if resume:
        if not started:
            raise SystemExit(f"there is no run to continue in {run_directory}")
        if given.keys() & {"against", *ABOUT_TARGET}:
            raise SystemExit("a run keeps its target; start another one with --against")
        config = json.loads((run_directory / "run.json").read_text())["config"]
        tables = {"cash", "ante_share", "strangers", "strangers_share"}
        if config.get("against") and given.keys() & tables:
            raise SystemExit("a run keeps its target and its tables; start another one")
    elif started:
        raise SystemExit(f"{run_directory} already holds a run; pass --resume to continue it")
    config |= given
    if config.get("against"):
        if given.keys() & {"entropy", "odd_sizes"}:
            raise SystemExit("--against settles --entropy and --odd-sizes by itself")
        if config.get("river_rule"):
            raise SystemExit("--river-rule is for self-play; --target-river-rule, for a target")
    else:
        for name in ABOUT_TARGET:
            if name in given:
                raise SystemExit(f"--{name.replace('_', '-')} needs --against")
    trainer = Trainer(TrainConfig(**config), run_directory, resume=resume)
    trainer.run(minutes, until_rows)


if __name__ == "__main__":
    main()
