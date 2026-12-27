"""ctypes binding for the vectorised simulator (``crates/poker-sim``)."""

from __future__ import annotations

import ctypes
import os
from argparse import ArgumentParser, Namespace
from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, ClassVar, Self

import numpy as np

LIBRARY_ENVIRONMENT_VARIABLE = "POKERLAB_SIM_LIBRARY"
TABLE_ENVIRONMENT_VARIABLE = "POKERLAB_STRENGTH_TABLE"
INTERFACE_VERSION = 17
"""The same number as in ``crates/poker-sim/src/ffi.rs``."""
DEEDS = 6
"""What can be done on the river: fold, check, call, bet up to half a pot, bet more, raise."""
OTHER_INPUTS = (
    "was trained on other inputs than this simulator library computes. If the code is "
    "newer than the library, build it again with `cargo build --release -p poker-sim`"
)

LEARNER = 0
"""Seat code of the policy being trained; 1, 2, ... are frozen networks."""

BASELINES = {
    "random": -1,
    "nit": -2,
    "tag": -3,
    "lag": -4,
    "calling_station": -5,
    "shove_push_fold": -6,
}
STYLES = {
    "solid": -11,
    "loose_aggressive": -12,
    "rock": -13,
    "sticky_caller": -14,
    "maniac": -15,
    "short_stack_specialist": -16,
}
RANDOM_STYLE = -20
SEATS = 6
EMPTY = -127
"""A seat where nobody sits, at the tables that begin with fewer players."""
IDLE = -128
"""Shown instead of a seat code by a table that has played its quota."""

TALLY_FIELDS = (
    "tournaments",
    "prize",
    "prize_squared",
    "wins",
    "cashes",
    "hands",
    "gain",
    "gain_squared",
    "entered",
    "raised",
    "jammed",
    "later_actions",
    "later_bets",
    "faced_bet",
    "folded_to_bet",
    "decisions",
)
_CODE_OFFSET = 32


class SimulatorError(RuntimeError):
    pass


@dataclass(frozen=True)
class Lineup:
    """The seat codes of the players of a table, from two to six, dealt in a random rotation at
    every tournament. With fewer than six it begins with fewer players, each of them with the
    same chips and the same entry as always, and the prizes are the same part of the entries.

    With ``cash`` there are no tournaments but sessions of 100 hands: the blinds never go up,
    there are no prizes, and everybody begins each hand with 100 big blinds, or with what there is
    to practise, from 10 to 300, if the session has a random start. What it says of a tournament
    is then of a session, and what is won in one, in parts of those 100 big blinds.

    With an ``ante`` each of them puts in that many big blinds before the blinds of every hand."""

    codes: tuple[int, ...]
    weight: float = 1.0
    cash: bool = False
    ante: float = 0.0

    def __post_init__(self) -> None:
        if not 2 <= len(self.codes) <= SEATS:
            raise ValueError("a lineup has from two to six players")


@dataclass(frozen=True)
class Table:
    """A kind of table to play at. The usual one is that of the app and of the frozen protocol:
    a tournament that begins with six players."""

    seats: int = SEATS
    cash: bool = False
    ante: float = 0.0

    @classmethod
    def of(cls, arguments: Namespace) -> Self:
        """The one of its ``options``."""
        return cls(arguments.seats, arguments.cash, arguments.ante)

    def lineup(self, codes: Sequence[int]) -> Lineup:
        """These players, at a table of this kind."""
        return Lineup(tuple(codes), cash=self.cash, ante=self.ante)

    def one_among(self, who: int, others: int) -> Lineup:
        """All the players but one are copies of the same one."""
        return self.lineup((who, *(others,) * (self.seats - 1)))

    def named(self, what: str) -> str:
        """With what is not as usual here after it."""
        seats = f"_{self.seats}" if self.seats < SEATS else ""
        return what + seats + ("_cash" if self.cash else "") + ("_ante" if self.ante else "")

    def played(self) -> str:
        """What there are many of, for a line that somebody reads."""
        seats = f" de {self.seats} sillas" if self.seats < SEATS else ""
        ante = f" con ante de {self.ante:g} ciegas" if self.ante else ""
        return ("sesiones sin torneo" if self.cash else "torneos") + seats + ante

    def about(self) -> dict[str, dict[str, int | bool | float]]:
        """For the file of a measure: it says nothing if this is the usual one. There were no antes
        before, and without one it says the same as then."""
        said = asdict(self)
        if not self.ante:
            del said["ante"]
        return {} if self == Table() else {"table": said}

    @staticmethod
    def options(parser: ArgumentParser) -> None:
        parser.add_argument(
            "--seats",
            type=int,
            choices=range(2, SEATS + 1),
            default=SEATS,
            help="players that each tournament begins with",
        )
        parser.add_argument(
            "--cash",
            action="store_true",
            help="no tournaments: sessions of 100 hands with fixed blinds and no prizes, where "
            "everybody begins each hand with 100 big blinds",
        )
        parser.add_argument(
            "--ante",
            type=float,
            default=0.0,
            help="big blinds that each player puts in before the blinds of every hand",
        )


@dataclass
class Rows:
    """Finished learner decisions, contiguous per seat and hand."""

    features: np.ndarray
    privileged: np.ndarray
    action: np.ndarray
    log_probability: np.ndarray
    result: np.ndarray
    scale: np.ndarray
    group: np.ndarray
    last: np.ndarray

    def __len__(self) -> int:
        return len(self.action)


def _library_name() -> str:
    if os.name == "nt":
        return "poker_sim.dll"
    return "libpoker_sim.dylib" if os.uname().sysname == "Darwin" else "libpoker_sim.so"


def find_library(explicit: str | os.PathLike[str] | None = None) -> Path:
    """Locate the compiled simulator, preferring an explicit choice."""
    candidates: list[Path] = []
    chosen = explicit or os.environ.get(LIBRARY_ENVIRONMENT_VARIABLE)
    if chosen:
        candidates.append(Path(chosen))
    else:
        repository = Path(__file__).resolve().parents[3]
        target = Path(os.environ.get("CARGO_TARGET_DIR", repository / "target"))
        candidates += [
            target / "native" / "release" / _library_name(),
            target / "release" / _library_name(),
        ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    tried = ", ".join(str(candidate) for candidate in candidates)
    raise SimulatorError(
        f"simulator library not found ({tried}); run `cargo build --release -p poker-sim`"
    )


def _load(path: Path) -> ctypes.CDLL:
    library = ctypes.CDLL(str(path))
    pointer = ctypes.c_void_p
    u8, f32 = ctypes.POINTER(ctypes.c_uint8), ctypes.POINTER(ctypes.c_float)
    i8, f64 = ctypes.POINTER(ctypes.c_int8), ctypes.POINTER(ctypes.c_double)
    i32 = ctypes.POINTER(ctypes.c_int32)
    signatures: dict[str, tuple[object, list[object]]] = {
        "sim_last_error": (ctypes.c_char_p, []),
        "sim_dimension": (ctypes.c_uint32, [ctypes.c_uint32]),
        "sim_layout": (ctypes.c_char_p, []),
        "people_tables": (ctypes.c_char_p, []),
        "sim_create": (
            pointer,
            [
                ctypes.c_char_p,
                ctypes.c_uint32,
                ctypes.c_uint32,
                ctypes.c_uint64,
                f32,
                i8,
                u8,
                f32,
                ctypes.c_uint32,
                ctypes.c_uint8,
                *(ctypes.c_float,) * 3,
                *(ctypes.c_uint32,) * 3,
            ],
        ),
        "sim_destroy": (None, [pointer]),
        "sim_features": (u8, [pointer]),
        "sim_privileged": (u8, [pointer]),
        "sim_policy": (i8, [pointer]),
        "sim_blinds": (u8, [pointer]),
        "sim_punished": (u8, [pointer]),
        "sim_set_lineups": (ctypes.c_int32, [pointer, f32, i8, u8, f32, ctypes.c_uint32]),
        "sim_step": (ctypes.c_uint64, [pointer, u8, f32]),
        "sim_illegal_actions": (ctypes.c_uint64, [pointer]),
        "sim_take_batch": (
            ctypes.c_int64,
            [pointer, u8, u8, u8, f32, f32, f32, u8, u8, ctypes.c_uint64],
        ),
        "sim_tallies": (None, [pointer, f64, ctypes.c_uint8]),
        "sim_watch": (
            ctypes.c_int32,
            [
                pointer,
                ctypes.c_float,
                ctypes.c_uint64,
                ctypes.c_int8,
                *(ctypes.c_uint8,) * 2,
            ],
        ),
        "sim_hands": (None, [pointer, ctypes.POINTER(ctypes.c_uint32)]),
        "sim_seeds": (None, [pointer, ctypes.POINTER(ctypes.c_uint64)]),
        "sim_spots": (ctypes.c_uint64, [pointer]),
        "sim_watched": (
            ctypes.c_int32,
            [pointer, ctypes.c_int8, ctypes.POINTER(ctypes.c_uint32)],
        ),
        "sim_about": (None, [pointer, f64]),
        "river_layout": (ctypes.c_char_p, []),
        "river_open": (
            pointer,
            [
                pointer,
                ctypes.c_uint64,
                *(ctypes.c_uint32,) * 2,
                ctypes.c_int8,
                ctypes.c_uint32,
            ],
        ),
        "river_close": (None, [pointer]),
        "river_size": (None, [pointer, ctypes.POINTER(ctypes.c_uint64)]),
        "river_ask": (ctypes.c_int64, [pointer, ctypes.c_double]),
        "river_write": (None, [pointer, ctypes.c_uint64, u8, i8]),
        "river_put": (ctypes.c_int32, [pointer, f32, ctypes.c_uint64]),
        "river_answer": (ctypes.c_int32, [pointer, *(ctypes.c_uint32,) * 2, f64]),
        "river_take": (ctypes.c_int32, [pointer, pointer]),
        "river_solve": (
            ctypes.c_int32,
            [
                pointer,
                *(ctypes.c_uint32,) * 3,
                *(f64,) * 2,
                *(ctypes.c_uint32,) * 2,
                *(ctypes.c_double,) * 5,
            ],
        ),
        "river_choices": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.c_uint32, u8, ctypes.c_uint32, f32],
        ),
        "river_compare": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), i32, f64],
        ),
        "river_values": (
            ctypes.c_int32,
            [pointer, ctypes.POINTER(ctypes.c_uint32), i32, f64],
        ),
        "river_by_pair": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32, f64],
        ),
        "river_range": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.c_uint32, f64],
        ),
        "river_pairs": (ctypes.c_uint32, []),
        "river_cells": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), i32, f64],
        ),
        "river_follow": (ctypes.c_int32, [pointer, ctypes.c_uint32, ctypes.c_uint32, i8]),
        "river_bets": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), i32, f64],
        ),
        "river_table": (ctypes.c_uint32, []),
        "river_changes": (
            ctypes.c_int32,
            [pointer, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), i32, f64],
        ),
        "river_deeds": (ctypes.c_uint32, []),
        "river_teach": (
            ctypes.c_int32,
            [
                *(pointer, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), i32),
                *(ctypes.c_uint64, ctypes.c_uint64, u8, f32),
            ],
        ),
        "turn_open": (
            pointer,
            [
                pointer,
                ctypes.c_uint64,
                ctypes.POINTER(ctypes.c_uint32),
                f64,
                ctypes.c_uint32,
                ctypes.c_char_p,
            ],
        ),
        "turn_close": (None, [pointer]),
        "turn_size": (None, [pointer, ctypes.POINTER(ctypes.c_uint64)]),
        "turn_ask": (ctypes.c_int64, [pointer, ctypes.c_double, ctypes.c_uint32]),
        "turn_write": (None, [pointer, ctypes.c_uint64, u8, i8]),
        "turn_put": (ctypes.c_int32, [pointer, f32, ctypes.c_uint64]),
        "turn_strong": (ctypes.c_double, [pointer, ctypes.c_uint32, ctypes.c_uint8]),
        "turn_ask_river": (ctypes.c_uint64, [pointer, *(ctypes.c_uint32,) * 2]),
        "turn_write_river": (None, [pointer, ctypes.c_uint64, u8]),
        "turn_put_river": (ctypes.c_int32, [pointer, f32, ctypes.c_uint64]),
        "turn_solve": (
            ctypes.c_int32,
            [
                *(pointer, ctypes.c_uint32),
                *(f64, ctypes.c_uint32) * 2,
                *(ctypes.c_uint32,) * 2,
                ctypes.c_double,
                ctypes.c_uint32,
            ],
        ),
        "turn_against": (
            ctypes.c_int32,
            [
                *(pointer, ctypes.c_uint32),
                *(f64, ctypes.c_uint32) * 2,
                ctypes.c_int32,
                *(ctypes.c_uint32,) * 4,
                f64,
            ],
        ),
        "turn_judge": (
            ctypes.c_int32,
            [pointer, ctypes.POINTER(ctypes.c_uint32), i32, *(ctypes.c_uint32,) * 3, f64],
        ),
        "turn_teach": (
            ctypes.c_int32,
            [
                pointer,
                ctypes.c_uint32,
                f64,
                *(ctypes.c_uint32,) * 3,
                *(ctypes.c_uint64,) * 2,
                u8,
                f32,
            ],
        ),
    }

    def bind(name: str) -> None:
        function = getattr(library, name)
        function.restype, function.argtypes = signatures[name]

    # Asked first, because an older build lacks functions, and what it says cannot be trusted.
    bind("sim_dimension")
    dimension = library.sim_dimension
    if dimension(7) != INTERFACE_VERSION or dimension(5) != len(TALLY_FIELDS):
        raise SimulatorError(
            f"{path} does not match this package; "
            "build it again with `cargo build --release -p poker-sim`"
        )
    for name in signatures:
        bind(name)
    return library


def layout_sha256(library: str | os.PathLike[str] | None = None) -> str:
    """Fingerprint of the features the compiled simulator writes."""
    return _load(find_library(library)).sim_layout().decode().split("\n")[0]


def feature_names(library: str | os.PathLike[str] | None = None) -> tuple[str, ...]:
    """Names of those features, in the order in which every decision is encoded."""
    return tuple(_load(find_library(library)).sim_layout().decode().split("\n")[1:])


def people_tables() -> str:
    """The numbers of those who play by a table, from ``crates/poker-river/src/people``."""
    return _load(find_library()).people_tables().decode()


def _pointer(array: np.ndarray, kind: type) -> object:
    return array.ctypes.data_as(ctypes.POINTER(kind))


class Simulator:
    """Thousands of offline tables that pause whenever a network must act."""

    def __init__(
        self,
        lineups: Sequence[Lineup],
        *,
        tables: int,
        threads: int,
        seed: int,
        collect: bool = True,
        random_start: float = 0.0,
        odd_sizes: float = 0.0,
        ante_share: float = 0.0,
        deep_patch: Collection[int] = (),
        full_table: Collection[int] = (),
        quota: int = 0,
        strength_table: str | os.PathLike[str] | None = None,
        library: str | os.PathLike[str] | None = None,
    ) -> None:
        """The networks of ``deep_patch`` see a deep hand as the program of the owner shows it to
        them: see ``crates/poker-sim/src/deep.rs``. And those of ``full_table``, a table of three to
        five without a tournament as one of six where the first ones have folded: ``full.rs``."""
        self._library = _load(find_library(library))
        dimension = self._library.sim_dimension
        (
            self.feature_count,
            self.privileged_count,
            self.action_count,
            self.group_count,
            self.code_count,
        ) = (int(dimension(index)) for index in range(5))
        fingerprint, *names = self._library.sim_layout().decode().split("\n")
        self.layout_sha256 = fingerprint
        self.feature_names = tuple(names)

        table = strength_table or os.environ.get(TABLE_ENVIRONMENT_VARIABLE)
        if not table:
            raise SimulatorError(
                f"set {TABLE_ENVIRONMENT_VARIABLE} or pass strength_table; "
                "the file is created on first use (about 290 MB)"
            )
        self.tables = tables
        self.lineups = tuple(lineups)
        weights, codes, cash, antes = self._pack(self.lineups)
        handle = self._library.sim_create(
            os.fsencode(table),
            tables,
            threads,
            seed & 0xFFFF_FFFF_FFFF_FFFF,
            _pointer(weights, ctypes.c_float),
            _pointer(codes, ctypes.c_int8),
            _pointer(cash, ctypes.c_uint8),
            _pointer(antes, ctypes.c_float),
            len(self.lineups),
            int(collect),
            random_start,
            odd_sizes,
            ante_share,
            *(sum(1 << slot for slot in set(slots)) for slots in (deep_patch, full_table)),
            quota,
        )
        if not handle:
            raise SimulatorError(self._error())
        self._handle: int | None = handle
        view = np.ctypeslib.as_array
        self.features = view(self._library.sim_features(handle), (tables, self.feature_count))
        self.privileged = view(
            self._library.sim_privileged(handle), (tables, self.privileged_count)
        )
        self.policy = view(self._library.sim_policy(handle), (tables,))
        # The raise of ``absent_rule.py`` in each decision, whoever plays with it.
        self.blinds = view(self._library.sim_blinds(handle), (tables,))
        # How many times whoever decides has made the smallest bet and somebody has raised it.
        self.punished = view(self._library.sim_punished(handle), (tables,))
        self.ready_rows = 0

    @staticmethod
    def _pack(lineups: Sequence[Lineup]) -> tuple[np.ndarray, ...]:
        weights = np.array([lineup.weight for lineup in lineups], dtype=np.float32)
        codes = np.full((len(lineups), SEATS), EMPTY, dtype=np.int8)
        for row, lineup in zip(codes, lineups):
            row[: len(lineup.codes)] = lineup.codes
        cash = np.array([lineup.cash for lineup in lineups], dtype=np.uint8)
        antes = np.array([lineup.ante for lineup in lineups], dtype=np.float32)
        return weights, codes, cash, antes

    def _error(self) -> str:
        return self._library.sim_last_error().decode() or "unknown simulator error"

    def _live(self) -> int:
        if self._handle is None:
            raise SimulatorError("the simulator is closed")
        return self._handle

    def set_lineups(self, lineups: Sequence[Lineup]) -> None:
        """Applies to each table's next tournament and restarts the tallies."""
        weights, codes, cash, antes = self._pack(lineups)
        status = self._library.sim_set_lineups(
            self._live(),
            _pointer(weights, ctypes.c_float),
            _pointer(codes, ctypes.c_int8),
            _pointer(cash, ctypes.c_uint8),
            _pointer(antes, ctypes.c_float),
            len(lineups),
        )
        if status != 0:
            raise SimulatorError(self._error())
        self.lineups = tuple(lineups)

    def step(self, actions: np.ndarray, log_probabilities: np.ndarray) -> int:
        """Play one network decision per table; returns the finished rows."""
        if actions.shape != (self.tables,) or log_probabilities.shape != (self.tables,):
            raise ValueError("one action and one log-probability per table are required")
        actions = np.ascontiguousarray(actions, dtype=np.uint8)
        log_probabilities = np.ascontiguousarray(log_probabilities, dtype=np.float32)
        self.ready_rows = int(
            self._library.sim_step(
                self._live(),
                _pointer(actions, ctypes.c_uint8),
                _pointer(log_probabilities, ctypes.c_float),
            )
        )
        return self.ready_rows

    def take_rows(self) -> Rows:
        count = self.ready_rows
        rows = Rows(
            features=np.empty((count, self.feature_count), dtype=np.uint8),
            privileged=np.empty((count, self.privileged_count), dtype=np.uint8),
            action=np.empty(count, dtype=np.uint8),
            log_probability=np.empty(count, dtype=np.float32),
            result=np.empty(count, dtype=np.float32),
            scale=np.empty(count, dtype=np.float32),
            group=np.empty(count, dtype=np.uint8),
            last=np.empty(count, dtype=np.uint8),
        )
        taken = self._library.sim_take_batch(
            self._live(),
            _pointer(rows.features, ctypes.c_uint8),
            _pointer(rows.privileged, ctypes.c_uint8),
            _pointer(rows.action, ctypes.c_uint8),
            _pointer(rows.log_probability, ctypes.c_float),
            _pointer(rows.result, ctypes.c_float),
            _pointer(rows.scale, ctypes.c_float),
            _pointer(rows.group, ctypes.c_uint8),
            _pointer(rows.last, ctypes.c_uint8),
            count,
        )
        if taken != count:
            raise SimulatorError(self._error())
        self.ready_rows = 0
        return rows

    @property
    def illegal_actions(self) -> int:
        return int(self._library.sim_illegal_actions(self._live()))

    def tallies(self, *, reset: bool = False) -> np.ndarray:
        """Array of shape ``(lineups, codes, len(TALLY_FIELDS))``."""
        output = np.zeros((len(self.lineups), self.code_count, len(TALLY_FIELDS)))
        self._library.sim_tallies(self._live(), _pointer(output, ctypes.c_double), int(reset))
        return output

    def tally(self, tallies: np.ndarray, lineup: int, code: int) -> dict[str, float]:
        return dict(zip(TALLY_FIELDS, tallies[lineup, code + _CODE_OFFSET].tolist()))

    def everywhere(self, code: int) -> dict[str, float]:
        """What somebody has done until now at all the tables together."""
        tallies = self.tallies()[:, code + _CODE_OFFSET].sum(axis=0)
        return dict(zip(TALLY_FIELDS, tallies.tolist()))

    def hands(self) -> np.ndarray:
        """How many hands each table has dealt. As long as it is the same, so is the hand."""
        output = np.zeros(self.tables, dtype=np.uint32)
        self._library.sim_hands(self._live(), _pointer(output, ctypes.c_uint32))
        return output

    def seeds(self) -> np.ndarray:
        """The seed of the tournament that each table is playing. The engine deals the same
        cards with it, unless the table began with fewer players than usual."""
        output = np.zeros(self.tables, dtype=np.uint64)
        self._library.sim_seeds(self._live(), _pointer(output, ctypes.c_uint64))
        return output

    def watch_rivers(
        self,
        probability: float,
        *,
        seed: int,
        code: int = LEARNER,
        absent_rule: bool = False,
        turns: bool = False,
    ) -> None:
        """From now on, set aside with this probability each river that two networks begin
        alone, one of them with this code. Ask for it before the first ``step``. The games
        go on as if nobody watched. With ``absent_rule`` the learner plays with that of
        ``absent_rule.py``, and what the rule decides says nothing of its cards. With ``turns``
        it is about the turns, also for ``rivers`` and ``watched``, and then ask for each one
        with ``turn``. There cannot be an ante: a hand is played again as if there were none."""
        seed &= 0xFFFF_FFFF_FFFF_FFFF
        watch = self._library.sim_watch
        if watch(self._live(), probability, seed, code, absent_rule, turns) != 0:
            raise SimulatorError(self._error())

    def rivers(self) -> dict[str, np.ndarray]:
        """What is known of those that are set aside: a column for each name, and in it a
        value for each river. Of its two players, 0 is the first to speak. Chips are in big
        blinds."""
        names, _ = _river_layout(self._library)
        output = np.zeros((int(self._library.sim_spots(self._live())), len(names)))
        if len(output):
            self._library.sim_about(self._live(), _pointer(output, ctypes.c_double))
        return dict(zip(names, output.T))

    def watched(self, code: int = LEARNER) -> np.ndarray:
        """For each table, the hands of the players with this code, how many times one of
        them began a river against a single network, and how many rivers that more players
        began came down to two."""
        output = np.zeros((self.tables, 3), dtype=np.uint32)
        if self._library.sim_watched(self._live(), code, _pointer(output, ctypes.c_uint32)) != 0:
            raise SimulatorError(self._error())
        return output

    def river(
        self,
        index: int,
        *,
        sizes: int = 2,
        all_in: int = 3,
        only: int | None = None,
        ways: int = 1,
    ) -> "River":
        """Everything that may happen in one of those rivers, if the networks play in so many
        ways. Who gives the best answer can use all the sizes while the round has fewer than
        ``sizes`` bets, and then only go all in while it has fewer than ``all_in``. ``only``
        leaves out the best answers of the players without that code. Several threads can
        call it at once."""
        code = IDLE if only is None else only
        handle = self._library.river_open(self._live(), index, sizes, all_in, code, ways)
        if not handle:
            raise SimulatorError(self._error())
        return River(self._library, handle, ways)

    def turn(
        self, index: int, *sizes: "TurnSizes", ways: int = 1, people: Sequence[str] = ()
    ) -> "Turn":
        """The same for one of the turns, with all the rivers that may come after it. The two
        players have the same sizes, or those of each one are given. ``people`` are the ones that
        may be copied, of those that the app knows."""
        first, second = sizes if len(sizes) == 2 else sizes * 2
        bits = [_bits(of) for one in (first, second) for of in (one.bets, one.raises, one.rivers)]
        actions = np.array(bits, dtype=np.uint32)
        all_in = np.array([first.all_in, second.all_in], dtype=np.float64)
        handle = self._library.turn_open(
            self._live(),
            index,
            _pointer(actions, ctypes.c_uint32),
            _pointer(all_in, ctypes.c_double),
            ways,
            "\n".join(people).encode(),
        )
        if not handle:
            raise SimulatorError(self._error())
        return Turn(self._library, handle, ways)

    def close(self) -> None:
        if self._handle is not None:
            # Views into the simulator's memory must not outlive it.
            self.features = self.privileged = self.policy = np.empty(0)
            self.blinds = self.punished = np.empty(0)
            self._library.sim_destroy(self._handle)
            self._handle = None

    def __enter__(self) -> "Simulator":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __del__(self) -> None:
        if getattr(self, "_handle", None) is not None:
            self.close()


def river_layout(
    library: str | os.PathLike[str] | None = None,
) -> tuple[list[str], list[str]]:
    """Names of what is known of each river, and of each value of its best answers."""
    return _river_layout(_load(find_library(library)))


def _river_layout(library: ctypes.CDLL) -> tuple[list[str], list[str]]:
    about, answer = library.river_layout().decode().split("\n\n")
    return about.split("\n"), answer.split("\n")


def _bits(actions: Iterable[int]) -> int:
    return sum(1 << action for action in set(actions))


def _sides(sides: Sequence[tuple[int, int | None]]) -> tuple[object, object]:
    if len(sides) != 2:
        raise ValueError("there are two players")
    ways = np.array([way for way, _ in sides], dtype=np.uint32)
    solutions = np.array([-1 if own is None else own for _, own in sides], dtype=np.int32)
    return _pointer(ways, ctypes.c_uint32), _pointer(solutions, ctypes.c_int32)


@dataclass(frozen=True)
class Plan:
    """How to work out a way to play the river: see ``crates/poker-river/src/solve.rs``."""

    iterations: int = 400
    plays: tuple[int, ...] = tuple(range(2, 10))
    """The actions that the one who computes may choose, besides to fold, check or call."""
    mixture: tuple[float, ...] = ()
    """How often each way to play brings the hands of the other player to the mixture of
    those that are known. What is missing up to one brings all the pairs alike."""
    known: float = 0.2
    """How often the other player has the hands of that mixture and plays them as well as it
    can."""
    copied: tuple[float, ...] = ()
    """How often it is each of the ways to play and does as that one does, mistakes and all.
    The rest of the time it chooses the pair with which it wins the most compared with today."""
    recognised: bool = False
    """Those shares, and the ones of the mixture, are from before the hand, so whoever would
    hardly have played it like this counts less."""
    any: float = 0.05
    """Of that time, how often it gets any pair instead of the one that it chooses."""
    least: float = 0.0
    """It only chooses among pairs that somebody of the mixture brings so often, where one
    is as often as all the others. With more than nothing, the pairs that are left out may win
    more than today: that is what lets them get away."""
    exit: float | None = None
    """It may also stay out, and take what a pair wins today and so many pots more. Then only
    the pairs that win more than that count, besides the mixture."""
    near: float = 0.0
    """What it costs to do something else than the network, in pots: so many times minus the
    logarithm of how often the network does it. It is only there to choose: of two plays that
    win much the same, the one of the network, which has seen what the other one did before."""


class Round:
    """The start of a betting round between two networks. Ask, let the networks answer and put
    the answers, until it asks for nothing. It is for one thread at a time."""

    kind: ClassVar[str]

    def __init__(self, library: ctypes.CDLL, handle: int, ways: int) -> None:
        self._library, self._handle, self._ways = library, handle, ways
        self._asked = 0
        size = np.zeros(3, dtype=np.uint64)
        self._of("size")(handle, _pointer(size, ctypes.c_uint64))
        self._size: list[int] = size.tolist()

    def _of(self, name: str) -> Any:
        return getattr(self._library, f"{self.kind}_{name}")

    def ask(self, least: float = 0.0, *others: int) -> tuple[np.ndarray, np.ndarray]:
        """The next decisions that the networks have to answer, encoded, and the code of the
        one that each is for. Hands less likely than ``least`` are not asked."""
        count = self._check(self._of("ask")(self._handle, least, *others))
        features = np.empty((count, self._library.sim_dimension(0)), dtype=np.uint8)
        codes = np.empty(count, dtype=np.int8)
        if count:
            self._of("write")(
                self._handle,
                count,
                _pointer(features, ctypes.c_uint8),
                _pointer(codes, ctypes.c_int8),
            )
        self._asked = count
        return features, codes

    def put(self, chances: np.ndarray) -> None:
        """For each way to play, the probability of each action in each of those decisions."""
        if chances.shape != (self._ways, self._asked, self._library.sim_dimension(2)):
            raise ValueError("ten probabilities per way and decision are required")
        chances = np.ascontiguousarray(chances, dtype=np.float32)
        answers = _pointer(chances, ctypes.c_float)
        self._check(self._of("put")(self._handle, answers, chances.size))

    def _check(self, answer: int) -> int:
        if answer < 0:
            raise SimulatorError(self._library.sim_last_error().decode())
        return answer

    def close(self) -> None:
        if self._handle is not None:
            self._of("close")(self._handle)
            self._handle = None

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __del__(self) -> None:
        if getattr(self, "_handle", None) is not None:
            self.close()


@dataclass(frozen=True)
class TurnSizes:
    """What the two may do on a turn and on its rivers besides to fold, check, call and go all
    in: see ``Sizes`` in ``crates/poker-river/src/turn.rs``."""

    bets: tuple[int, ...] = (3, 5, 7)
    raises: tuple[int, ...] = (5,)
    rivers: tuple[int, ...] = (5,)
    all_in: float = 4.0
    """Nobody goes all in for more than so many pots."""


@dataclass(frozen=True)
class TurnPlan:
    """How to work out a turn: see ``TurnPlan`` in ``crates/poker-river/src/turn.rs``."""

    rounds: int = 100
    rivers: int = 48
    """How many of the 48 cards that may come are played in each round."""
    mixture: tuple[float, ...] = (0.95,)
    """How often the other one has the hands of each way to play when it plays well. The rest of
    that time it has any two cards."""
    people: tuple[float, ...] = ()
    """How often it is each of the people of the turn and does as that one does."""
    near: float = 0.0
    threads: int = 1

    def _front(self) -> tuple[object, ...]:
        shares = (np.array(of, dtype=np.float64) for of in (self.mixture, self.people))
        return tuple(part for of in shares for part in (_pointer(of, ctypes.c_double), len(of)))


class Turn(Round):
    """The turn of one hand between two networks, as ``crates/poker-river/src/turn.rs`` works it
    out with all the rivers that may come."""

    kind = "turn"
    LEARNS = -2
    """In place of a solution, somebody who learns the best that there is."""

    def __init__(self, library: ctypes.CDLL, handle: int, ways: int) -> None:
        super().__init__(library, handle, ways)
        self.nodes, self.ends, self.later = self._size
        """Decisions of the turn, ways for it to go on into the rivers, and decisions in each of
        those."""

    def ask(
        self, least: float = 0.0, *others: int, players: Iterable[int] = (0, 1)
    ) -> tuple[np.ndarray, np.ndarray]:
        """Besides what tells the hands of the two, only these players are asked for what they do
        on the turn."""
        return super().ask(least, _bits(players))

    def strong(self, player: int, real: bool = False) -> float:
        """How likely one of the two is to be a strong player by what the other one has seen,
        compared with the invented people or with the ``real`` ones too."""
        return self._library.turn_strong(self._handle, player, real)

    def solve(self, me: int, plan: TurnPlan) -> int:
        """Works out how one of the two should play the turn with the hands of the first way to
        play. The answer is the number of that solution."""
        how = (plan.rounds, plan.rivers, plan.near, plan.threads)
        return self._check(self._library.turn_solve(self._handle, me, *plan._front(), *how))

    def ask_rivers(self, player: int, answer: Callable[[np.ndarray], np.ndarray]) -> None:
        """What one of the two really does on all the rivers. ``answer`` gives the probability of
        each action in each decision."""
        for river in range(48):
            count = self._library.turn_ask_river(self._handle, river, player)
            features = np.empty((count, self._library.sim_dimension(0)), dtype=np.uint8)
            self._library.turn_write_river(self._handle, count, _pointer(features, ctypes.c_uint8))
            chances = np.ascontiguousarray(answer(features), dtype=np.float32)
            answers = _pointer(chances, ctypes.c_float)
            self._check(self._library.turn_put_river(self._handle, answers, chances.size))

    def against(self, me: int, plan: TurnPlan, way: int, solution: int | None = None) -> np.ndarray:
        """What each of the two gets when the other one really plays in that way, also on the
        rivers, which were asked before. ``me`` plays the turn as the first way to play or as a
        solution, and learns the rivers against whom the plan says that is there."""
        output = np.zeros(2)
        number = -1 if solution is None else solution
        how = (number, way, plan.rounds, plan.rivers, plan.threads)
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.turn_against(self._handle, me, *plan._front(), *how, target))
        return output

    def judge(self, plan: TurnPlan, *sides: tuple[int, int | None]) -> np.ndarray:
        """What each of the two gets when it has the hands of a way to play and plays the turn as
        that network, as a solution or as well as it can, and both learn the rivers. The second
        row is what each one gets with the best that there is against the other one."""
        output = np.zeros((2, 2))
        target = _pointer(output, ctypes.c_double)
        how = (plan.rounds, plan.rivers, plan.threads)
        self._check(self._library.turn_judge(self._handle, *_sides(sides), *how, target))
        return output

    def teach(
        self, me: int, plan: TurnPlan, count: int, *, shares: tuple[float, float], seed: int
    ) -> tuple[np.ndarray, np.ndarray]:
        """Works it out and draws so many decisions of one of the two, by how often they come:
        what a network sees in each one, and how likely each action should be. ``shares`` says how
        often that one and the other one have the hands of the first way to play. The rest of the
        time they have any two cards."""
        features = np.zeros((count, self._library.sim_dimension(0)), dtype=np.uint8)
        chances = np.zeros((count, self._library.sim_dimension(2)), dtype=np.float32)
        often = np.array(shares, dtype=np.float64)
        self._check(
            self._library.turn_teach(
                self._handle,
                me,
                _pointer(often, ctypes.c_double),
                plan.rounds,
                plan.rivers,
                plan.threads,
                seed,
                count,
                _pointer(features, ctypes.c_uint8),
                _pointer(chances, ctypes.c_float),
            )
        )
        return features, chances


class River(Round):
    """The river of one hand between two networks, as ``crates/poker-river/src/lib.rs`` works
    it out. When it asks for nothing more it knows the best answers."""

    kind = "river"

    def __init__(self, library: ctypes.CDLL, handle: int, ways: int) -> None:
        super().__init__(library, handle, ways)
        self._fields = len(_river_layout(library)[1])
        self.rows, self.nodes, self.ends = self._size
        """Decisions with every hand that the players might have, decisions without telling
        the hands apart, and ends."""

    def answer(self, me: int, way: int = 0) -> np.ndarray:
        """The best answer of one of the two if the networks play in that way. The values are
        those of ``river_layout``."""
        output = np.zeros(self._fields)
        target = _pointer(output, ctypes.c_double)
        if self._library.river_answer(self._handle, way, me, target) != 0:
            raise SimulatorError(self._library.sim_last_error().decode())
        return output

    def take(self, other: "River") -> None:
        """Adds the ways to play of another river that began alike, once they are complete.
        That one is left without them, so all that it is good for is to close it."""
        self._check(self._library.river_take(self._handle, other._handle))
        self._ways, other._ways = self._ways + other._ways, 0

    def solve(self, me: int, plan: Plan) -> int:
        """Works out how one of the two should play with the hands of the first way to play.
        The answer is the number of that solution."""
        ways = max(len(plan.mixture), len(plan.copied))
        mixture, copied = np.zeros((2, ways))
        mixture[: len(plan.mixture)] = plan.mixture
        copied[: len(plan.copied)] = plan.copied
        return self._check(
            self._library.river_solve(
                self._handle,
                me,
                plan.iterations,
                sum(1 << action for action in {0, 1, *plan.plays}),
                _pointer(mixture, ctypes.c_double),
                _pointer(copied, ctypes.c_double),
                ways,
                int(plan.recognised),
                plan.known,
                plan.any,
                plan.least,
                float("nan") if plan.exit is None else plan.exit,
                plan.near,
            )
        )

    def choices(self, me: int, solution: int, path: Sequence[int] = ()) -> np.ndarray:
        """How likely one of the two is to choose each action, with the cards that it really
        has, if it plays as a solution and these actions were done before in the river."""
        output = np.zeros(self._library.sim_dimension(2), dtype=np.float32)
        steps = np.array(path, dtype=np.uint8)
        target = _pointer(output, ctypes.c_float)
        self._check(
            self._library.river_choices(
                self._handle, me, solution, _pointer(steps, ctypes.c_uint8), len(steps), target
            )
        )
        return output

    def compare(self, me: int, *sides: tuple[int, int | None]) -> np.ndarray:
        """The same as ``answer`` when each of the two, starting with the first to speak, has
        the hands of a way to play and plays as that network or as a solution."""
        output = np.zeros(self._fields)
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_compare(self._handle, me, *_sides(sides), target))
        return output

    def values(self, *sides: tuple[int, int | None]) -> np.ndarray:
        """What each of the two gets when both play like that, how often each one chooses a
        size that is left out, which counts as a call, and how likely those two were to do all
        that they did before. The last one is only good to compare players in one river."""
        output = np.zeros(5)
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_values(self._handle, *_sides(sides), target))
        return output

    def by_pair(self, me: int, way: int = 0, solution: int | None = None) -> np.ndarray:
        """For each pair of cards of one of the two: what its best answer wins from the other
        one, that plays in that way or as a solution, and how often it meets a hand of it."""
        output = np.zeros((2, self._library.river_pairs()))
        number = -1 if solution is None else solution
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_by_pair(self._handle, me, way, number, target))
        return output

    def range(self, me: int, way: int = 0) -> np.ndarray:
        """How likely one of the two is to have each pair of cards if it plays in that way.
        They are all zero if it would never have played the hand like this."""
        output = np.zeros(self._library.river_pairs())
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_range(self._handle, me, way, target))
        return output

    def cells(self, me: int, *sides: tuple[int, int | None]) -> np.ndarray:
        """For each cell of a table, which are the kinds of decision with ten grades of hand
        each, what each action would add if one of the two did it there and then played in the
        best way."""
        output = np.zeros((self._library.river_table(), self._library.sim_dimension(2)))
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_cells(self._handle, me, *_sides(sides), target))
        return output

    def follow(self, me: int, table: np.ndarray, way: int = 0) -> int:
        """One of the two plays as its network, but for the cells of a table that have an
        action. The answer is a number like that of ``solve``. The network has to answer for
        every hand before: ask it with a negative ``least``."""
        table = np.ascontiguousarray(table, dtype=np.int8)
        if table.shape != (self._library.river_table(),):
            raise ValueError("a table has an action for each cell")
        cells = _pointer(table, ctypes.c_int8)
        return self._check(self._library.river_follow(self._handle, me, way, cells))

    def bets(self, me: int, *sides: tuple[int, int | None]) -> np.ndarray:
        """The first bets of one of the two. For each action: how often it makes it, how often
        with a hand that would lose to most of those of the other one, its size in pots, and
        the share of bluffs with which to call it with a hand that only beats those is worth as
        much as to fold it, counting prizes."""
        output = np.zeros((self._library.sim_dimension(2), 4))
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_bets(self._handle, me, *_sides(sides), target))
        return output

    def changes(self, me: int, *sides: tuple[int, int | None]) -> np.ndarray:
        """Why one of the two gains by playing as its side says, instead of as its network. How
        often each of six deeds becomes another one with each tenth of the hands, and what that
        adds: see ``crates/poker-river/src/changes.rs``."""
        output = np.zeros((2, self._library.river_deeds()))
        target = _pointer(output, ctypes.c_double)
        self._check(self._library.river_changes(self._handle, me, *_sides(sides), target))
        return output.reshape(2, DEEDS, DEEDS, -1)

    def teach(
        self, me: int, count: int, *sides: tuple[int, int | None], seed: int
    ) -> tuple[np.ndarray, np.ndarray]:
        """Draws so many decisions of one of the two when both play like that, by how often they
        come and how much there is to win: what a network sees in each one, and how likely each
        action is there. Half of what the other one does is by chance, because something has to
        be done after that too."""
        features = np.zeros((count, self._library.sim_dimension(0)), dtype=np.uint8)
        chances = np.zeros((count, self._library.sim_dimension(2)), dtype=np.float32)
        self._check(
            self._library.river_teach(
                self._handle,
                me,
                *_sides(sides),
                seed,
                count,
                _pointer(features, ctypes.c_uint8),
                _pointer(chances, ctypes.c_float),
            )
        )
        return features, chances
