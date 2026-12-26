"""Turn a self-play checkpoint into the model that the app plays with.

The graph is written node by node instead of being traced, so the same weights
always give the same bytes and nothing about the training machine ends up in a
published file.  The result is only kept after ONNX Runtime reproduces the
checkpoint's decisions on positions from real games.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import torch
from onnx import TensorProto, helper, numpy_helper

from .absent_rule import RULE
from .evaluate import frozen_protocol_lineups, style_lineups
from .network import (
    ACTION_COUNT,
    ILLEGAL_LOGIT,
    INPUT_SCALE,
    NetworkSpec,
    Policy,
    checked_minimum,
    parameter_count,
)
from .reads import SMALL_BET
from .recognise import NEAREST, Named, Usual
from .river_rule import RULES
from .river_solve import MIXTURE, for_the_app, read_plan
from .simulator import OTHER_INPUTS, Plan, Simulator

MANIFEST_VERSION = "agent_manifest.v2"
FEATURE_SCHEMA_VERSION = "observation.v2"
ACTION_SCHEMA_VERSION = "discrete_bets.v2"
RULESET_ID = "sng6_regular_65_35_v1"
OPSET = 17
MAXIMUM_LOGIT_ERROR = 1e-3
MAXIMUM_PROBABILITY_ERROR = 1e-4


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_graph(policy: Policy) -> onnx.ModelProto:
    """The network with its input scaling and legality mask inside."""
    layers = [module for module in policy.tower if isinstance(module, torch.nn.Linear)]
    feature_count = layers[0].in_features
    constants = {
        "scale": np.array(INPUT_SCALE, dtype=np.float32),
        "illegal": np.array(ILLEGAL_LOGIT, dtype=np.float32),
        "flags_start": np.array([feature_count - ACTION_COUNT], dtype=np.int64),
        "flags_end": np.array([feature_count], dtype=np.int64),
        "flags_axis": np.array([1], dtype=np.int64),
    }
    nodes = [
        helper.make_node("Cast", ["features"], ["bytes"], to=TensorProto.FLOAT),
        helper.make_node("Mul", ["bytes", "scale"], ["hidden_0"]),
    ]
    for index, layer in enumerate(layers):
        constants[f"weight_{index}"] = layer.weight.detach().numpy().astype(np.float32)
        constants[f"bias_{index}"] = layer.bias.detach().numpy().astype(np.float32)
        last = index == len(layers) - 1
        output = "raw_logits" if last else f"linear_{index}"
        nodes.append(
            helper.make_node(
                "Gemm", [f"hidden_{index}", f"weight_{index}", f"bias_{index}"], [output], transB=1
            )
        )
        if not last:
            nodes.append(helper.make_node("Relu", [output], [f"hidden_{index + 1}"]))
    nodes += [
        helper.make_node("Slice", ["features", "flags_start", "flags_end", "flags_axis"], ["flags"]),
        helper.make_node("Cast", ["flags"], ["legal"], to=TensorProto.BOOL),
        helper.make_node("Where", ["legal", "raw_logits", "illegal"], ["logits"]),
    ]
    graph = helper.make_graph(
        nodes,
        "pokerlab_selfplay_policy",
        [helper.make_tensor_value_info("features", TensorProto.UINT8, ["batch", feature_count])],
        [helper.make_tensor_value_info("logits", TensorProto.FLOAT, ["batch", ACTION_COUNT])],
        [numpy_helper.from_array(value, name) for name, value in constants.items()],
    )
    model = helper.make_model(
        graph,
        opset_imports=[helper.make_opsetid("", OPSET)],
        ir_version=8,
        producer_name="pokerlab_training.selfplay",
    )
    onnx.checker.check_model(model, full_check=True)
    return model


@torch.inference_mode()
def real_positions(policy: Policy, simulator: Simulator, count: int) -> np.ndarray:
    """Decisions the policy itself meets against every kind of opponent."""
    noise = torch.Generator().manual_seed(7)
    ignored = np.zeros(simulator.tables, dtype=np.float32)
    collected: list[np.ndarray] = []
    # The first tournaments all start alike, so let them spread out first.
    warm_up, wanted = 200, -(-count // (simulator.tables // 16))
    for step in range(warm_up + wanted):
        features = simulator.features
        if step >= warm_up:
            collected.append(features[(step % 16) :: 16].copy())
        logits = policy(torch.from_numpy(features))
        logits = logits - torch.empty_like(logits).exponential_(generator=noise).log_()
        simulator.step(logits.argmax(dim=-1).numpy().astype(np.uint8), ignored)
    return np.concatenate(collected)[:count]


@torch.inference_mode()
def compare(policy: Policy, model: bytes, positions: np.ndarray) -> dict[str, float | int | bool]:
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1
    session = onnxruntime.InferenceSession(model, options, providers=["CPUExecutionProvider"])
    served = np.concatenate(
        [session.run(["logits"], {"features": positions[i : i + 1]})[0] for i in range(len(positions))]
    )
    expected = policy(torch.from_numpy(positions)).numpy()
    legal = positions[:, -ACTION_COUNT:] != 0
    logit_error = float(np.abs(served - expected)[legal].max())

    def shares(logits: np.ndarray) -> np.ndarray:
        weights = np.exp(logits.astype(np.float64) - logits.max(axis=1, keepdims=True))
        return weights / weights.sum(axis=1, keepdims=True)

    probability_error = float(np.abs(shares(served) - shares(expected)).max())
    masked = bool(np.all(served[~legal] == np.float32(ILLEGAL_LOGIT)))
    return {
        "positions": len(positions),
        "max_logit_error": logit_error,
        "max_probability_error": probability_error,
        "parity_passed": masked
        and logit_error <= MAXIMUM_LOGIT_ERROR
        and probability_error <= MAXIMUM_PROBABILITY_ERROR,
    }


def refuse_to_lose(directory: Path, rules: Mapping[str, object]) -> None:
    """A new bot takes the place of the one in the same folder. That one has its rules in its
    manifest and not in its network, so they could be lost without anybody noticing."""
    for path in sorted(directory.glob("*.manifest.json")):
        manifest = json.loads(path.read_text(encoding="utf-8"))
        lost = [name for name, rule in rules.items() if name in manifest and not rule]
        if lost:
            options = " and ".join(f"--{name.replace('_', '-')}" for name in lost)
            raise ValueError(
                f"the bot of {path} plays with {options}, and this one would not. Give it that "
                "too, or export it to another folder"
            )


def export(
    checkpoint_path: Path,
    output_directory: Path,
    *,
    agent_id: str,
    description: str,
    weights: str = "average",
    minimum_probability: float = 0.0,
    river_rule: str | None = None,
    absent_rule: str | None = None,
    small_bet: str | None = None,
    river_plan: Named | None = None,
    usual: Usual | None = None,
    nearest: int = NEAREST,
    positions: int = 4096,
) -> Path:
    """Writes ``<agent_id>.onnx`` and its manifest; returns the manifest path.

    With ``river_rule`` the app plays this network with that rule of ``river_rule.py``, with
    ``absent_rule``, with that of ``absent_rule.py``, and with ``small_bet``, with that of
    ``reads.py``. With ``river_plan`` it works out the rivers between two players as
    ``river_solve.py`` does with that plan. The network is the same: all that is in the code of
    the app, and the manifest asks for it. If the plan copies people as they have been seen to
    play, they go in ``<agent_id>.people.json``, with what ``usual`` says of them.
    """
    checked_minimum(minimum_probability)
    plan, people = None, None
    if river_plan:
        plan, people = for_the_app(river_plan, usual, nearest=nearest)
    rules = {
        "river_rule": river_rule,
        "absent_rule": absent_rule,
        "small_bet": small_bet,
        "river_plan": plan,
    }
    refuse_to_lose(output_directory, rules)
    checkpoint_bytes = checkpoint_path.read_bytes()
    state = torch.load(io.BytesIO(checkpoint_bytes), map_location="cpu", weights_only=True)
    progress, spec = state["progress"], NetworkSpec(**state["spec"])
    if progress["iteration"] < 1 or progress["rows"] < 1:
        raise ValueError("the checkpoint has not been trained")
    policy = Policy(spec)
    policy.load_state_dict(state[weights])
    policy.eval()
    if not all(torch.isfinite(parameter).all() for parameter in policy.parameters()):
        raise ValueError("the checkpoint contains weights that are not finite")

    lineups = [*frozen_protocol_lineups().values(), *style_lineups().values()]
    with Simulator(
        lineups, tables=1024, threads=2, seed=11, collect=False, odd_sizes=0.1
    ) as simulator:
        layout = simulator.layout_sha256
        if state["layout_sha256"] != layout:
            raise ValueError(f"the checkpoint {OTHER_INPUTS}")
        sample = real_positions(policy, simulator, positions)
        if simulator.illegal_actions:
            raise RuntimeError("the policy chose an illegal action")

    model = build_graph(policy).SerializeToString(deterministic=True)
    parity = compare(policy, model, sample)
    if not parity["parity_passed"]:
        raise RuntimeError(f"ONNX Runtime does not reproduce the checkpoint: {parity}")

    config = state["config"]
    manifest = {
        "manifest_version": MANIFEST_VERSION,
        "agent_id": agent_id,
        "description": description,
        "artifact_status": "trained_candidate",
        "model_format": "onnx-fp32",
        "model_file": f"{agent_id}.onnx",
        "model_sha256": sha256(model),
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "action_schema_version": ACTION_SCHEMA_VERSION,
        "layout_sha256": layout,
        "feature_count": spec.feature_count,
        "ruleset_id": RULESET_ID,
        "parameter_count": parameter_count(policy),
        "minimum_probability": minimum_probability,
        "training": {
            "trained": True,
            "algorithm": "ppo_selfplay",
            "weights": weights,
            "iterations": progress["iteration"],
            "decisions": progress["rows"],
            "seconds": round(progress["seconds"]),
            "seed": config["seed"],
            "checkpoint_sha256": sha256(checkpoint_bytes),
        },
        "verification": {
            **parity,
            "training_checkpoint_verified": True,
            "onnx_opset": OPSET,
            "onnx_version": onnx.__version__,
            "onnxruntime_version": onnxruntime.__version__,
            "pytorch_version": torch.__version__.split("+")[0],
        },
    }
    files = {manifest["model_file"]: model}
    if plan and people:
        name, text = f"{agent_id}.people.json", json.dumps(people, ensure_ascii=False) + "\n"
        files[name] = text.encode("utf-8")
        plan["copies"] |= {"people_file": name, "people_sha256": sha256(files[name])}
    manifest.update({name: rule for name, rule in rules.items() if rule})
    output_directory.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (output_directory / name).write_bytes(content)
    manifest_path = output_directory / f"{agent_id}.manifest.json"
    text = json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    # The same bytes on every system: the published results name their hash.
    manifest_path.write_text(text, encoding="utf-8", newline="\n")
    return manifest_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("--agent-id", required=True)
    parser.add_argument("--description", required=True)
    parser.add_argument("--output-directory", type=Path, default=Path("models"))
    parser.add_argument("--weights", choices=("average", "policy"), default="average")
    parser.add_argument("--minimum-probability", type=float, default=0.0)
    parser.add_argument(
        "--river-rule", choices=RULES, help="the app plays it with this rule of river_rule.py"
    )
    parser.add_argument("--absent-rule", choices=(RULE,), help="and with this one of absent_rule.py")
    parser.add_argument("--small-bet", choices=(SMALL_BET,), help="and with this one of reads.py")
    parser.add_argument(
        "--river-plan",
        metavar="PLAN",
        help="and works out the river with this plan, as in river_solve.py but without a name",
    )
    parser.add_argument(
        "--usual",
        type=Path,
        metavar="FILE",
        help="what recognise.py says of the people that the plan copies. Those drawn at random "
        "that are there are its crowd",
    )
    parser.add_argument("--nearest", type=int, default=NEAREST, help="how many of them count")
    arguments = parser.parse_args()
    plan, usual = arguments.river_plan, arguments.usual
    if plan is not None and not plan.strip():
        parser.error("--river-plan says nothing")
    manifest_path = export(
        arguments.checkpoint,
        arguments.output_directory,
        agent_id=arguments.agent_id,
        description=arguments.description,
        weights=arguments.weights,
        minimum_probability=arguments.minimum_probability,
        river_rule=arguments.river_rule,
        absent_rule=arguments.absent_rule,
        small_bet=arguments.small_bet,
        river_plan=read_plan(f"app: {plan}", Plan(mixture=MIXTURE)) if plan else None,
        usual=json.loads(usual.read_text("utf-8")) if usual else None,
        nearest=arguments.nearest,
    )
    print(manifest_path.read_text(encoding="utf-8"), end="")


if __name__ == "__main__":
    main()
