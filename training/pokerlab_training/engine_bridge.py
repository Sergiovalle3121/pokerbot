from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence
import json
import os
import shutil
import subprocess

from .action_masking import ActionId, LegalActionSet
from .schema import ActionRecord, FEATURE_SCHEMA_VERSION, MAX_PLAYERS, Observation, assert_no_private_leak

PROTOCOL_VERSION = "pokerlab_training_driver.v1"
BUCKET_TO_ACTION = {
    "fold": ActionId.FOLD,
    "check_call": ActionId.CHECK_CALL,
    "raise_min": ActionId.RAISE_MIN,
    "pot33": ActionId.POT_033,
    "pot50": ActionId.POT_050,
    "pot75": ActionId.POT_075,
    "pot100": ActionId.POT_100,
    "pot150": ActionId.POT_150,
    "pot200": ActionId.POT_200,
    "all_in": ActionId.ALL_IN,
}
STREET_TO_INDEX = {"preflop": 0, "flop": 1, "turn": 2, "river": 3, "complete": 3}
BASELINE_STYLES = ("random", "nit", "tag", "lag", "calling_station", "shove")


@dataclass(frozen=True, slots=True)
class TerminalPlayer:
    seat: int
    place: int
    prize: int
    stack: int


@dataclass(frozen=True, slots=True)
class BridgeState:
    done: bool
    observation: Observation | None
    legal_actions: LegalActionSet | None
    hand_reset: bool
    terminal_players: tuple[TerminalPlayer, ...] = ()
    replay_hash: str | None = None


def _cargo_executable() -> str | None:
    discovered = shutil.which("cargo")
    if discovered:
        return discovered
    candidate = Path.home() / ".cargo" / "bin" / ("cargo.exe" if os.name == "nt" else "cargo")
    return str(candidate) if candidate.is_file() else None


def resolve_engine_driver(
    workspace_root: str | Path,
    *,
    explicit: str | Path | None = None,
    build_if_missing: bool = True,
) -> Path:
    root = Path(workspace_root).resolve()
    executable_name = "poker_training_driver.exe" if os.name == "nt" else "poker_training_driver"
    candidates = []
    configured = explicit or os.environ.get("POKERLAB_ENGINE_DRIVER")
    if configured:
        candidates.append(Path(configured).expanduser())
    candidates.extend((root / "target" / "release" / executable_name, root / "target" / "debug" / executable_name))
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved.is_file():
            return resolved
    if not build_if_missing:
        raise FileNotFoundError("poker_training_driver was not found; pass --engine-driver or enable building")
    cargo = _cargo_executable()
    if cargo is None:
        raise FileNotFoundError("Cargo is required to build the local Rust training driver")
    manifest = root / "crates" / "poker-engine" / "Cargo.toml"
    if not manifest.is_file():
        raise FileNotFoundError(f"poker-engine manifest not found: {manifest}")
    subprocess.run(
        [cargo, "build", "--manifest-path", str(manifest), "--bin", "poker_training_driver"],
        cwd=root,
        check=True,
        shell=False,
    )
    output = root / "target" / "debug" / executable_name
    if not output.is_file():
        raise FileNotFoundError(f"Cargo succeeded but did not create {output}")
    return output.resolve()


def _action_kind(value: Any) -> str:
    if isinstance(value, Mapping):
        return str(value.get("kind", ""))
    return str(value)


def _convert_observation(raw: Mapping[str, Any], tournament_id: str) -> tuple[Observation, LegalActionSet]:
    assert_no_private_leak(raw)
    players = sorted(raw.get("players", ()), key=lambda item: int(item["seat"]))
    if len(players) != MAX_PLAYERS or [int(item["seat"]) for item in players] != list(range(MAX_PLAYERS)):
        raise ValueError("Rust driver observation must contain seats 0..5 exactly once")
    actor = int(raw["acting_seat"])
    legal_mask = [False] * len(ActionId)
    amounts = [0] * len(ActionId)
    actor_street_commitment = int(players[actor]["street_contribution"])
    for option in raw.get("legal_actions", ()):
        bucket = str(option.get("bucket", ""))
        try:
            action = BUCKET_TO_ACTION[bucket]
        except KeyError as exc:
            raise ValueError(f"unsupported Rust action bucket {bucket!r}") from exc
        if legal_mask[action]:
            raise ValueError(f"duplicate Rust action bucket {bucket!r}")
        legal_mask[action] = True
        amount = option.get("amount_to")
        amounts[action] = actor_street_commitment if amount is None else int(amount)
    legal = LegalActionSet(tuple(legal_mask), tuple(amounts))

    history: list[ActionRecord] = []
    for record in raw.get("action_history", ()):
        kind = _action_kind(record.get("action"))
        action = 0 if kind == "fold" else 1 if kind in {"check", "call"} else 2
        history.append(ActionRecord(
            street=STREET_TO_INDEX[str(record["street"])],
            seat=int(record["seat"]),
            action=action,
            amount=int(record.get("bet_to", 0)),
            pot_after=int(record.get("pot_after", 0)),
        ))
    active = tuple(str(item["state"]) != "eliminated" for item in players)
    all_in = tuple(str(item["state"]) == "all_in" for item in players)
    hand_number = int(raw["hand_number"])
    minimum_raise = raw.get("minimum_raise_to")
    observation = Observation(
        schema_version=FEATURE_SCHEMA_VERSION,
        tournament_id=tournament_id,
        hand_number=hand_number,
        acting_seat=actor,
        button_seat=int(raw["button"]),
        hero_cards=tuple(int(card) for card in raw["hero_hole_cards"]),
        board=tuple(int(card) for card in raw.get("board", ())),
        stacks=tuple(int(item["stack"]) for item in players),
        committed=tuple(int(item["total_contribution"]) for item in players),
        active=active,
        all_in=all_in,
        pot=int(raw["pot"]),
        amount_to_call=int(raw["to_call"]),
        min_raise_to=int(minimum_raise if minimum_raise is not None else raw["maximum_raise_to"]),
        small_blind=int(raw["small_blind"]),
        big_blind=int(raw["big_blind"]),
        level_index=(hand_number - 1) // 12,
        payouts=tuple(int(value) for value in raw["payouts"]),
        action_history=tuple(history),
    )
    return observation, legal


class RustEngineBridge:
    """One deterministic tournament process speaking JSONL to the Rust engine.

    This adapter is intentionally sequential. It proves the end-to-end contract
    against the real rules engine but is not the future vectorized rollout path.
    """

    def __init__(self, executable: str | Path) -> None:
        path = Path(executable).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        self._process = subprocess.Popen(
            [str(path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            shell=False,
            creationflags=creation_flags,
        )
        self._tournament_id = "uninitialized"

    def __enter__(self) -> "RustEngineBridge":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _request(self, payload: Mapping[str, Any]) -> Mapping[str, Any]:
        if self._process.stdin is None or self._process.stdout is None:
            raise RuntimeError("Rust engine bridge pipes are unavailable")
        self._process.stdin.write(json.dumps(dict(payload), separators=(",", ":")) + "\n")
        self._process.stdin.flush()
        line = self._process.stdout.readline()
        if not line:
            stderr = self._process.stderr.read() if self._process.stderr is not None else ""
            raise RuntimeError(
                f"Rust engine driver exited unexpectedly with code {self._process.poll()}: {stderr.strip()}"
            )
        response = json.loads(line)
        if not isinstance(response, dict) or response.get("protocol") != PROTOCOL_VERSION:
            raise RuntimeError("Rust engine driver returned an incompatible protocol response")
        if response.get("ok") is not True:
            raise RuntimeError(f"Rust engine driver rejected command: {response.get('error', 'unknown error')}")
        return response

    def _state(self, response: Mapping[str, Any]) -> BridgeState:
        done = bool(response.get("done"))
        if done:
            players = tuple(
                TerminalPlayer(
                    int(item["seat"]),
                    int(item["place"]),
                    int(item["prize"]),
                    int(item["stack"]),
                )
                for item in response.get("players", ())
            )
            if len(players) != MAX_PLAYERS:
                raise RuntimeError("terminal Rust response did not contain six placements")
            return BridgeState(True, None, None, bool(response.get("hand_reset")), players, response.get("replay_hash"))
        raw = response.get("observation")
        if not isinstance(raw, dict):
            raise RuntimeError("non-terminal Rust response omitted its observation")
        observation, legal = _convert_observation(raw, self._tournament_id)
        return BridgeState(False, observation, legal, bool(response.get("hand_reset")))

    def reset(self, seed: int, baseline_styles: Sequence[str] = BASELINE_STYLES) -> BridgeState:
        if seed < 0 or seed >= 2**64:
            raise ValueError("Rust tournament seed must fit in u64")
        styles = tuple(str(style) for style in baseline_styles)
        if len(styles) != MAX_PLAYERS or any(style not in BASELINE_STYLES for style in styles):
            raise ValueError("baseline_styles must contain six supported Rust styles")
        self._tournament_id = f"rust-{seed}"
        return self._state(self._request({"op": "reset", "seed": seed, "baseline_styles": styles}))

    def step(self, action: int | ActionId) -> BridgeState:
        return self._state(self._request({"op": "step", "action_id": int(action)}))

    def baseline_step(self) -> BridgeState:
        return self._state(self._request({"op": "baseline_step"}))

    def close(self) -> None:
        if self._process.poll() is None:
            try:
                self._request({"op": "close"})
            except (BrokenPipeError, RuntimeError, json.JSONDecodeError):
                self._process.terminate()
        try:
            self._process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait(timeout=5)
        finally:
            for stream in (self._process.stdin, self._process.stdout, self._process.stderr):
                if stream is not None:
                    stream.close()
