from __future__ import annotations

from collections import deque
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
import copy
import io
import json
import sys
import tempfile
import unittest

TRAINING_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAINING_ROOT))

from pokerlab_training.action_masking import ActionId
from pokerlab_training.engine_bridge import (
    BridgeState,
    EngineCommand,
    ResetRequest,
    TerminalPlayer,
    VectorBridgeError,
    VectorRustEngineBridge,
)
from pokerlab_training.env_protocol import validate_engine_batch


def _observation(env_id: int, *, leak: bool = False) -> dict[str, object]:
    players = [
        {
            "seat": seat,
            "state": "active",
            "stack": 1500,
            "street_contribution": 0,
            "total_contribution": 0,
        }
        for seat in range(6)
    ]
    if leak:
        players[1]["opponent_hole_cards"] = [7, 20]
    rank = env_id % 13
    return {
        "acting_seat": env_id % 6,
        "players": players,
        "hand_number": 1,
        "button": 5,
        "hero_hole_cards": [rank, rank + 13],
        "board": [],
        "pot": 30,
        "to_call": 0,
        "minimum_raise_to": 40,
        "maximum_raise_to": 1500,
        "small_blind": 10,
        "big_blind": 20,
        "payouts": [390, 210],
        "legal_actions": [{"bucket": "check_call", "amount_to": None}],
        "action_history": [],
    }


def _live_state(env_id: int, *, leak: bool = False) -> dict[str, object]:
    return {
        "env_id": env_id,
        "done": False,
        "hand_reset": True,
        "observation": _observation(env_id, leak=leak),
        "players": [],
        "replay_hash": None,
    }


def _terminal_state(env_id: int) -> dict[str, object]:
    return {
        "env_id": env_id,
        "done": True,
        "hand_reset": False,
        "observation": None,
        "players": [
            {
                "seat": seat,
                "place": seat + 1,
                "prize": 390 if seat == 0 else 210 if seat == 1 else 0,
                "stack": 9000 if seat == 0 else 0,
            }
            for seat in range(6)
        ],
        "replay_hash": f"{env_id + 1:064x}",
    }


class _FakeInput:
    def __init__(self, process: "_FakeProcess") -> None:
        self.process = process
        self.closed = False

    def write(self, value: str) -> int:
        self.process.handle(json.loads(value))
        return len(value)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        self.closed = True


class _FakeOutput:
    def __init__(self, process: "_FakeProcess") -> None:
        self.process = process
        self.closed = False

    def readline(self) -> str:
        if not self.process.responses:
            return ""
        return self.process.responses.popleft()

    def close(self) -> None:
        self.closed = True


class _FakeProcess:
    def __init__(
        self,
        worker_id: int,
        *,
        terminal_after_step: bool = False,
        fail_step: bool = False,
        leak_step: bool = False,
        features: tuple[str, ...] = ("multi_env.v1",),
        maximum_batch: int = 4096,
        maximum_environments: int = 4096,
    ) -> None:
        self.worker_id = worker_id
        self.terminal_after_step = terminal_after_step
        self.fail_step = fail_step
        self.leak_step = leak_step
        self.features = features
        self.maximum_batch = maximum_batch
        self.maximum_environments = maximum_environments
        self.payloads: list[dict[str, object]] = []
        self.responses: deque[str] = deque()
        self.returncode: int | None = None
        self.stdin = _FakeInput(self)
        self.stdout = _FakeOutput(self)
        self.stderr = io.StringIO()

    def _emit(self, value: dict[str, object]) -> None:
        self.responses.append(json.dumps(value, separators=(",", ":")) + "\n")

    def handle(self, payload: dict[str, object]) -> None:
        self.payloads.append(copy.deepcopy(payload))
        operation = payload["op"]
        if operation == "capabilities":
            self._emit({
                "protocol": "pokerlab_training_driver.v1",
                "ok": True,
                "features": list(self.features),
                "max_batch_size": self.maximum_batch,
                "max_environments": self.maximum_environments,
                "error": None,
            })
            return
        if operation == "reset_many":
            states = [_live_state(int(item["env_id"])) for item in payload["resets"]]
            self._emit({
                "protocol": "pokerlab_training_driver.v1",
                "feature": "multi_env.v1",
                "ok": True,
                "states": states,
                "error": None,
            })
            return
        if operation == "step_many":
            if self.fail_step:
                self._emit({
                    "protocol": "pokerlab_training_driver.v1",
                    "feature": "multi_env.v1",
                    "ok": False,
                    "states": [],
                    "error": "injected worker failure",
                })
                return
            env_ids = [int(item["env_id"]) for item in payload["steps"]]
            states = [
                _terminal_state(env_id)
                if self.terminal_after_step
                else _live_state(env_id, leak=self.leak_step)
                for env_id in env_ids
            ]
            self._emit({
                "protocol": "pokerlab_training_driver.v1",
                "feature": "multi_env.v1",
                "ok": True,
                "states": states,
                "error": None,
            })
            return
        if operation == "close":
            self._emit({
                "protocol": "pokerlab_training_driver.v1",
                "ok": True,
                "done": False,
                "hand_reset": False,
                "observation": None,
                "players": [],
                "replay_hash": None,
                "error": None,
            })
            return
        raise AssertionError(operation)

    def poll(self) -> int | None:
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        del timeout
        self.returncode = 0 if self.returncode is None else self.returncode
        return self.returncode

    def kill(self) -> None:
        self.returncode = -9

    def terminate(self) -> None:
        self.returncode = -15


class _FakeProcessFactory:
    def __init__(self, overrides: dict[int, dict[str, object]] | None = None) -> None:
        self.overrides = overrides or {}
        self.processes: list[_FakeProcess] = []

    def __call__(self, *_args: object, **_kwargs: object) -> _FakeProcess:
        worker_id = len(self.processes)
        process = _FakeProcess(worker_id, **self.overrides.get(worker_id, {}))
        self.processes.append(process)
        return process


class VectorEngineBridgeTests(unittest.TestCase):
    def _executable(self, directory: str) -> Path:
        executable = Path(directory) / "fake-driver.exe"
        executable.write_bytes(b"fake")
        return executable

    def test_fixed_sharding_persistent_processes_and_canonical_merge(self) -> None:
        factory = _FakeProcessFactory()
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            with VectorRustEngineBridge(self._executable(directory), 2, 5) as bridge:
                self.assertEqual(bridge.shards, ((0, 2, 4), (1, 3)))
                states = bridge.reset_many({
                    env_id: ResetRequest(100 + env_id)
                    for env_id in reversed(range(5))
                })
                self.assertEqual(tuple(states), tuple(range(5)))
                self.assertEqual(len(factory.processes), 2)
                resets_by_worker = [
                    next(payload for payload in process.payloads if payload["op"] == "reset_many")
                    for process in factory.processes
                ]
                self.assertEqual(
                    [[item["env_id"] for item in payload["resets"]] for payload in resets_by_worker],
                    [[0, 2, 4], [1, 3]],
                )

                commands = {
                    env_id: EngineCommand.baseline() if env_id % 2 else EngineCommand.action(ActionId.CHECK_CALL)
                    for env_id in reversed(range(5))
                }
                following = bridge.step_many(commands)
                self.assertEqual(tuple(following), tuple(range(5)))
                self.assertTrue(all(not state.done for state in following.values()))

        for process in factory.processes:
            self.assertEqual(process.returncode, 0)
            self.assertEqual(sum(payload["op"] == "close" for payload in process.payloads), 1)

    def test_tuple_reset_input_and_terminal_contract(self) -> None:
        factory = _FakeProcessFactory({0: {"terminal_after_step": True}})
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            bridge = VectorRustEngineBridge(self._executable(directory), 1, 1)
            bridge.reset_many({0: (77, ("random", "nit", "tag", "lag", "calling_station", "shove"))})
            terminal = bridge.step_many({0: EngineCommand.baseline()})
            self.assertTrue(terminal[0].done)
            self.assertEqual(sorted(player.place for player in terminal[0].terminal_players), list(range(1, 7)))
            with self.assertRaisesRegex(ValueError, "terminal"):
                bridge.step_many({0: EngineCommand.baseline()})
            self.assertFalse(bridge.closed)
            bridge.close()

    def test_local_validation_rejects_illegal_action_without_poisoning(self) -> None:
        factory = _FakeProcessFactory()
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            bridge = VectorRustEngineBridge(self._executable(directory), 1, 1)
            bridge.reset_many({0: ResetRequest(8)})
            before = len(factory.processes[0].payloads)
            with self.assertRaisesRegex(ValueError, "illegal"):
                bridge.step_many({0: EngineCommand.action(ActionId.FOLD)})
            self.assertEqual(len(factory.processes[0].payloads), before)
            self.assertFalse(bridge.closed)
            bridge.step_many({0: EngineCommand.baseline()})
            bridge.close()

    def test_remote_partial_failure_poison_closes_every_worker(self) -> None:
        factory = _FakeProcessFactory({1: {"fail_step": True}})
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            bridge = VectorRustEngineBridge(self._executable(directory), 2, 2)
            bridge.reset_many({0: ResetRequest(1), 1: ResetRequest(2)})
            with self.assertRaisesRegex(VectorBridgeError, "injected worker failure"):
                bridge.step_many({0: EngineCommand.baseline(), 1: EngineCommand.baseline()})
            self.assertTrue(bridge.closed)
            self.assertTrue(all(process.returncode is not None for process in factory.processes))
            with self.assertRaisesRegex(VectorBridgeError, "poisoned"):
                bridge.reset_many({0: ResetRequest(3)})

    def test_nested_private_information_poison_closes_pool(self) -> None:
        factory = _FakeProcessFactory({0: {"leak_step": True}})
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            bridge = VectorRustEngineBridge(self._executable(directory), 1, 1)
            bridge.reset_many({0: ResetRequest(1)})
            with self.assertRaisesRegex(ValueError, "private information leaked"):
                bridge.step_many({0: EngineCommand.baseline()})
            self.assertTrue(bridge.closed)
            self.assertIsNotNone(factory.processes[0].returncode)

    def test_capability_failure_cleans_up_every_spawned_process(self) -> None:
        factory = _FakeProcessFactory({1: {"features": ()}})
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            with self.assertRaisesRegex(VectorBridgeError, "does not advertise"):
                VectorRustEngineBridge(self._executable(directory), 2, 2)
        self.assertEqual(len(factory.processes), 2)
        self.assertTrue(all(process.returncode is not None for process in factory.processes))

    def test_capability_limits_must_cover_each_fixed_shard(self) -> None:
        factory = _FakeProcessFactory({0: {"maximum_environments": 1}})
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            with self.assertRaisesRegex(VectorBridgeError, "fixed shard contains 2"):
                VectorRustEngineBridge(self._executable(directory), 1, 2)
        self.assertIsNotNone(factory.processes[0].returncode)

    def test_protocol_validator_rejects_noncanonical_and_malformed_terminal(self) -> None:
        factory = _FakeProcessFactory()
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_training.engine_bridge.subprocess.Popen", side_effect=factory
        ):
            bridge = VectorRustEngineBridge(self._executable(directory), 1, 2)
            states = bridge.reset_many({0: ResetRequest(1), 1: ResetRequest(2)})
            reversed_states = {1: states[1], 0: states[0]}
            with self.assertRaisesRegex(ValueError, "canonical"):
                validate_engine_batch(bridge, reversed_states)

            players = tuple(TerminalPlayer(seat, seat + 1, 0, 0) for seat in range(6))
            malformed = BridgeState(True, None, None, False, players, "not-a-hash")
            with self.assertRaisesRegex(ValueError, "replay hash"):
                validate_engine_batch(bridge, {0: malformed}, expected_env_ids=(0,))

            live_with_terminal_field = replace(states[0], replay_hash="0" * 64)
            with self.assertRaisesRegex(ValueError, "terminal-only"):
                validate_engine_batch(bridge, {0: live_with_terminal_field}, expected_env_ids=(0,))
            bridge.close()


if __name__ == "__main__":
    unittest.main()
