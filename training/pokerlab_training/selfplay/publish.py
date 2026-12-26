"""Writes ``<model>.evaluation.json``, the results the app shows for a model.

    python -m pokerlab_training.selfplay.publish models/sng6_selfplay_v1 \\
        --protocol <output directory of poker-batch-eval> \\
        --reference <another one, played by a built-in bot> \\
        --styles styles.json --never-bets never.json --earlier rivals.json \\
        --specialist specialist.json

The ``.json`` files come from ``evaluate --json``; ``never.json`` measures the
player ``never-bets``, the scale for all other results, and the others have to
measure the checkpoint the model was exported from. Intervals of the frozen
protocol are computed over seed blocks: the tournaments of a block share their
decks, so they are not independent of each other.

A bot that works out its rivers takes too long to play all that. Its network alone
does, and ``poker-batch-eval run-whole-bot`` leaves in the same directory what the
whole bot wins. The page says who played each part.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from .evaluate import NEVER_BETS, describe

EVALUATION_VERSION = "model_evaluation.v1"
Z95 = 1.96
FIRST_PRIZE = 3.9
"""In entry fees; the preset pays 390 and 210 for an entry of 100."""

PROTOCOL_LINEUPS = {
    "random": "Azar",
    "nit": "Muy cautos (nit)",
    "tag": "Cautos (TAG)",
    "lag": "Agresivos (LAG)",
    "calling_station": "Pagadores",
    "shove_push_fold": "Todo o nada",
    "mixed": "Uno de cada, sin azar",
}
BASELINE_NAMES = {
    "random": "Azar",
    "nit": "Muy cauto (nit)",
    "tag": "Cauto (TAG)",
    "lag": "Agresivo (LAG)",
    "calling_station": "Pagador",
    "shove_push_fold": "Todo o nada",
}
ALONE = "Lo jugó su red sola, sin calcular la última ronda."
WHOLE_BOT_VERSION = "whole_bot_report.v1"
STYLE_LINEUPS = {
    "solid": "Sólidos",
    "loose_aggressive": "Sueltos y agresivos",
    "rock": "Rocas",
    "sticky_caller": "Pagadores tercos",
    "maniac": "Maníacos",
    "short_stack_specialist": "Expertos en pila corta",
    "mixed_styles": "Uno de cada, sin expertos",
}


class Protocol:
    """Samples of one complete run, as arrays indexed by lineup, block and seat."""

    def __init__(self, directory: Path) -> None:
        self.report = json.loads((directory / "evaluation-report.json").read_text())["report"]
        self.lock = json.loads((directory / "plan.lock.json").read_text())
        self.plan = self.lock["plan"]
        payouts: dict[str, list[float]] = {name: [] for name in PROTOCOL_LINEUPS}
        paired: dict[str, list[float]] = {name: [] for name in PROTOCOL_LINEUPS}
        with (directory / "samples.jsonl").open(encoding="utf-8") as lines:
            for line in lines:
                sample = json.loads(line)
                scale = 1.0 / sample["entry_fee"]
                payouts[sample["lineup_id"]].append(sample["payout"] * scale)
                (pair,) = sample["paired_baselines"]
                paired[sample["lineup_id"]].append(pair["payout"] * scale)
        self.payouts = np.array(list(payouts.values())).reshape(len(payouts), -1, 6)
        self.paired = np.array(list(paired.values())).reshape(self.payouts.shape)

    def seeds(self) -> tuple[int, int]:
        return self.plan["master_seed"], self.plan["seed_blocks_per_lineup"]


def measured(name: str, payouts: np.ndarray) -> dict[str, Any]:
    """``payouts`` has seed blocks on its second-to-last axis and, before it,
    lineups that share those blocks."""
    axes = tuple(axis for axis in range(payouts.ndim) if axis != payouts.ndim - 2)
    blocks = payouts.mean(axis=axes) - 1.0
    margin = Z95 * blocks.std(ddof=1) / math.sqrt(len(blocks))
    roi = float(blocks.mean())
    return {
        "name": name,
        "tournaments": int(payouts.size),
        "roi": roi,
        "roi_low": roi - float(margin),
        "roi_high": roi + float(margin),
        "first_rate": float(np.isclose(payouts, FIRST_PRIZE).mean()),
        "cash_rate": float((payouts > 0.0).mean()),
    }


Rows = Mapping[str, Mapping[str, float]]


def never_bets(results: Rows, lineups: Mapping[str, str]) -> dict[str, Any]:
    return pooled("Nunca apuesta", [quick_result(name, results[key]) for key, name in lineups.items()])


def protocol_group(
    protocol: Protocol, references: Mapping[str, Protocol], waiting: Rows
) -> dict[str, Any]:
    names = list(PROTOCOL_LINEUPS.values())
    return {
        "id": "frozen_protocol",
        "title": "Protocolo congelado",
        "description": (
            "Torneos completos decididos de antemano. El bot ocupa por turnos cada asiento "
            "contra cinco jugadores de reglas fijas, que también tuvo delante al entrenar."
        ),
        "total": measured("Todos", protocol.payouts),
        "opponents": [
            measured(name, payouts) for name, payouts in zip(names, protocol.payouts)
        ],
        "references": [
            measured(BASELINE_NAMES["tag"], protocol.paired),
            *(measured(name, other.payouts) for name, other in references.items()),
            never_bets(waiting, PROTOCOL_LINEUPS),
        ],
    }


def whole_bot(directory: Path, network: Protocol) -> dict[str, Any]:
    """What the whole bot played, if it is in the same directory and about the same run."""
    path = directory / "whole-bot-report.json"
    if not network.plan["candidate"]["backend"].get("network_alone"):
        raise SystemExit("this bot works out its rivers: use plan-onnx --network-alone")
    if not path.exists():
        raise SystemExit(f"this bot works out its rivers: use run-whole-bot, to write {path}")
    report = json.loads(path.read_text(encoding="utf-8"))
    found = [report[name] for name in ("schema_version", "plan_sha256")]
    found.append(report["network_sample_fingerprint_sha256"])
    if found != [
        WHOLE_BOT_VERSION,
        network.lock["plan_sha256"],
        network.report["sample_fingerprint_sha256"],
    ]:
        raise SystemExit(f"{path} is not about what its network played in {directory}")
    return report


def whole_bot_group(report: Mapping[str, Any]) -> dict[str, Any]:
    def row(name: str, part: str) -> dict[str, Any]:
        found = dict(report["total"][part])
        margin = found.pop("margin95")
        low, high = found["roi"] - margin, found["roi"] + margin
        return found | {"name": name, "roi_low": low, "roi_high": high}

    total, rivers = report["total"], report["rivers"]
    every, some = (total[part]["tournaments"] for part in ("network_alone", "whole_bot"))
    return {
        "id": "whole_bot",
        "title": "El bot completo",
        "description": (
            "Este bot calcula la última ronda entre dos en vez de preguntarle a su red, y "
            f"tardaría muchos días en jugar el protocolo entero. Los {every:,} torneos los jugó "
            f"su red sola, y el bot completo repitió {some:,} de ellos: lo que gana es lo de su "
            f"red, más lo que cambia en esos. Calculó {rivers['worked_out']:,} rondas, en "
            f"{report['tournaments_with_rivers']:,} torneos. Otras las jugó su red: "
            f"{rivers['too_much']:,}, porque calculando alguna pareja del rival habría ganado "
            f"más, y {rivers['too_big']:,}, porque pedían demasiado trabajo."
        ),
        "total": row("El bot completo", "whole_bot"),
        "opponents": [
            row("Su red sola", "network_alone"),
            row("Lo que añade calcular", "difference"),
        ],
        "references": [],
    }


def quick_result(name: str, row: Mapping[str, float]) -> dict[str, Any]:
    return {
        "name": name,
        "tournaments": int(row["tournaments"]),
        "roi": row["roi"],
        "roi_low": row["roi"] - row["roi_ci95"],
        "roi_high": row["roi"] + row["roi_ci95"],
        "first_rate": row["wins"],
        "cash_rate": row["cashes"],
    }


def pooled(name: str, rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Average over lineups of similar size, each with the same weight."""
    mean = {key: float(np.mean([row[key] for row in rows])) for key in rows[0] if key != "name"}
    margins = [(row["roi_high"] - row["roi_low"]) / 2.0 for row in rows]
    margin = math.sqrt(sum(value**2 for value in margins)) / len(rows)
    return mean | {
        "name": name,
        "tournaments": sum(row["tournaments"] for row in rows),
        "roi_low": mean["roi"] - margin,
        "roi_high": mean["roi"] + margin,
    }


def styles_group(results: Rows, waiting: Rows) -> dict[str, Any]:
    rows = [quick_result(name, results[key]) for key, name in STYLE_LINEUPS.items()]
    return {
        "id": "reserved_styles",
        "title": "Estilos reservados para la prueba",
        "description": (
            "Cinco jugadores de reglas fijas con hábitos que nadie usó en el entrenamiento, "
            "aunque el bot sí entrenó contra variantes al azar del mismo tipo de jugador."
        ),
        "total": pooled("Todos", rows),
        "opponents": rows,
        "references": [never_bets(waiting, STYLE_LINEUPS)],
    }


def earlier_group(results: Rows, note: str) -> dict[str, Any]:
    return {
        "id": "earlier_versions",
        "title": "Contra versiones anteriores",
        "description": " ".join(
            part for part in ("Cinco copias de una versión menos entrenada.", note) if part
        ),
        "total": None,
        "opponents": [quick_result(name, row) for name, row in results.items()],
        "references": [],
    }


def specialist_group(results: Rows) -> dict[str, Any]:
    return {
        "id": "specialist",
        "title": "Contra un rival que lo estudió",
        "description": (
            "Cinco copias de un rival que partió de este bot y siguió entrenando solo para "
            "ganarle. Es lo mínimo que se le puede explotar, no quién juega mejor en general."
        ),
        "total": None,
        "opponents": [quick_result(name, row) for name, row in results.items()],
        "references": [],
    }


def paired_difference(first: Protocol, second: np.ndarray) -> str:
    blocks = (first.payouts - second).mean(axis=(0, 2))
    margin = Z95 * blocks.std(ddof=1) / math.sqrt(len(blocks))
    return f"{100 * blocks.mean():+.2f} % ± {100 * margin:.2f}"


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def quick_results(path: Path, player: Mapping[str, Any]) -> Mapping[str, Rows]:
    """Results of ``evaluate --json``, if they are about this player."""
    measured = json.loads(path.read_text(encoding="utf-8"))
    if measured["player"] != player:
        raise SystemExit(f"{path} measured {measured['player']}, not {dict(player)}")
    if "table" in measured:
        raise SystemExit(f"{path} is about other tables than those of the app: {measured['table']}")
    return measured["results"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("model", type=Path, help="path of the model without its extension")
    parser.add_argument(
        "--protocol",
        type=Path,
        required=True,
        metavar="DIRECTORY",
        help="output of poker-batch-eval run for this model",
    )
    parser.add_argument(
        "--reference",
        type=Path,
        action="append",
        default=[],
        metavar="DIRECTORY",
        help="output of poker-batch-eval run for a built-in bot; may be repeated",
    )
    parser.add_argument(
        "--styles",
        type=Path,
        required=True,
        metavar="JSON",
        help="from evaluate <checkpoint> --groups styles --json",
    )
    parser.add_argument(
        "--never-bets",
        type=Path,
        required=True,
        metavar="JSON",
        help=f"from evaluate {NEVER_BETS} --json",
    )
    parser.add_argument(
        "--earlier",
        type=Path,
        metavar="JSON",
        help="from evaluate <checkpoint> --groups rivals --rival NAME=PATH ... --json",
    )
    parser.add_argument("--note", default="", help="added to the description of --earlier")
    parser.add_argument(
        "--specialist",
        type=Path,
        metavar="JSON",
        help="like --earlier, with a rival from train --against <checkpoint>",
    )
    arguments = parser.parse_args()

    model = arguments.model.with_name(arguments.model.name + ".onnx")
    manifest = arguments.model.with_name(arguments.model.name + ".manifest.json")
    about = json.loads(manifest.read_text(encoding="utf-8"))
    training = about["training"]
    if about.get("small_bet"):
        raise SystemExit("evaluate.py does not play yet with the small bet of this bot")
    bot = describe(
        training["checkpoint_sha256"],
        training["weights"],
        False,
        about["minimum_probability"],
        about.get("river_rule"),
        absent_rule=about.get("absent_rule"),
    )
    protocol = Protocol(arguments.protocol)
    frozen = json.dumps(protocol.plan["candidate"])
    for path in (model, manifest):
        if _digest(path) not in frozen:
            raise SystemExit(f"the protocol did not play with this {path.name}")
    label = protocol.report["promotion"]["label"]
    whole = whole_bot(arguments.protocol, protocol) if "river_plan" in about else None
    references = {}
    for other in map(Protocol, arguments.reference):
        # Its name comes from the plan, so that nobody gets another one's results.
        references[BASELINE_NAMES[other.plan["candidate"]["backend"]["policy_id"]]] = other
    waiting = quick_results(arguments.never_bets, {"name": NEVER_BETS})
    groups = [
        protocol_group(protocol, references, waiting["protocolo"]),
        styles_group(quick_results(arguments.styles, bot)["estilos"], waiting["estilos"]),
    ]
    if arguments.earlier:
        rivals = quick_results(arguments.earlier, bot)["rivales"]
        groups.append(earlier_group(rivals, arguments.note))
    if arguments.specialist:
        groups.append(specialist_group(quick_results(arguments.specialist, bot)["rivales"]))
    if whole:
        for group in groups:
            group["description"] += f" {ALONE}"
        groups.insert(0, whole_bot_group(whole))
        label = label if whole["verdict"] == "passes" else "experimental"
    evaluation = {
        "schema_version": EVALUATION_VERSION,
        "model_sha256": _digest(model),
        "manifest_sha256": _digest(manifest),
        "strength_label": label,
        "groups": groups,
    }
    output = arguments.model.with_name(arguments.model.name + ".evaluation.json")
    text = json.dumps(evaluation, ensure_ascii=False, indent=2) + "\n"
    output.write_text(text, encoding="utf-8", newline="\n")
    print(f"{output}: {evaluation['strength_label']}")
    difference = paired_difference(protocol, protocol.paired)
    print(f"diferencia pareada contra {BASELINE_NAMES['tag']}: {difference}")
    for name, other in references.items():
        if other.seeds() != protocol.seeds():
            print(f"{name}: jugó con otras semillas; sin diferencia pareada")
            continue
        print(f"diferencia pareada contra {name}: {paired_difference(protocol, other.payouts)}")


if __name__ == "__main__":
    main()
