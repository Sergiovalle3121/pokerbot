from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Mapping
import hashlib
import json

from .schema import ACTION_SCHEMA_VERSION, FEATURE_SCHEMA_VERSION

REQUIRED_HOLDOUT_LINEUPS = frozenset(
    {"random", "nit", "tag", "lag", "calling_station", "shove_push_fold", "mixed"}
)


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


@dataclass(frozen=True, slots=True)
class AgentManifest:
    manifest_version: str
    agent_id: str
    model_format: str
    model_sha256: str
    model_file: str = ""
    feature_schema_version: str = FEATURE_SCHEMA_VERSION
    action_schema_version: str = ACTION_SCHEMA_VERSION
    ruleset_id: str = "sng6_regular_65_35_v1"
    hidden_size: int = 256
    stochastic_policy: bool = True
    quantized: bool = False
    parameter_count: int = 0
    artifact_status: str = "experimental"
    description: str = ""
    training: Mapping[str, Any] = field(default_factory=dict)
    verification: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not isinstance(self.training, Mapping) or not isinstance(self.verification, Mapping):
            raise ValueError("training and verification manifest fields must be objects")
        if self.model_format not in {"onnx-fp32", "onnx-int8", "pytorch"}:
            raise ValueError("unsupported model format")
        if self.quantized != (self.model_format == "onnx-int8"):
            raise ValueError("quantized flag and model format disagree")
        if len(self.model_sha256) != 64 or any(character not in "0123456789abcdef" for character in self.model_sha256):
            raise ValueError("model_sha256 must be a lowercase SHA-256 hex digest")
        if self.parameter_count < 0:
            raise ValueError("parameter_count cannot be negative")
        if self.artifact_status not in {"untrained_smoke", "trained_candidate", "experimental", "strong"}:
            raise ValueError("unsupported artifact_status")
        trained = self.training.get("trained")
        if self.artifact_status == "trained_candidate" and trained is not True:
            raise ValueError("trained_candidate requires training.trained=true")
        if (
            self.artifact_status == "trained_candidate"
            and self.verification.get("training_checkpoint_verified") is not True
        ):
            raise ValueError("trained_candidate requires verified training checkpoint provenance")
        if self.artifact_status == "untrained_smoke" and trained is True:
            raise ValueError("untrained_smoke cannot claim training.trained=true")

    @classmethod
    def from_json(cls, path: str | Path) -> "AgentManifest":
        with Path(path).open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
        if not isinstance(payload, dict):
            raise ValueError("agent manifest must be a JSON object")
        return cls(**payload)

    def to_json(self, path: str | Path) -> None:
        destination = Path(path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(
            json.dumps(asdict(self), indent=2, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )


@dataclass(frozen=True, slots=True)
class EvaluationReport:
    report_version: str
    agent_id: str
    ruleset_id: str
    tournaments_per_lineup: int
    lineups: tuple[str, ...]
    common_random_seeds: bool
    seat_rotation_complete: bool
    roi: float
    roi_ci95: tuple[float, float]
    paired_delta_ci95: tuple[float, float]
    first_place_rate: float
    cash_rate: float
    mean_finish: float
    worst_lineup_roi: float
    latency_p99_ms: float
    memory_peak_mb: float
    label: str

    def __post_init__(self) -> None:
        expected_label = (
            "strong"
            if self.tournaments_per_lineup >= 100_000
            and REQUIRED_HOLDOUT_LINEUPS.issubset(self.lineups)
            and self.common_random_seeds
            and self.seat_rotation_complete
            and self.roi_ci95[0] > 0
            and self.paired_delta_ci95[0] > 0
            and self.worst_lineup_roi >= -0.05
            and self.latency_p99_ms < 2000
            and self.memory_peak_mb < 1536
            else "experimental"
        )
        if self.label != expected_label:
            raise ValueError(f"label must be {expected_label!r} for these frozen metrics")


def classify_evaluation(**metrics: Any) -> EvaluationReport:
    strong = (
        metrics["tournaments_per_lineup"] >= 100_000
        and REQUIRED_HOLDOUT_LINEUPS.issubset(metrics["lineups"])
        and metrics["common_random_seeds"]
        and metrics["seat_rotation_complete"]
        and metrics["roi_ci95"][0] > 0
        and metrics["paired_delta_ci95"][0] > 0
        and metrics["worst_lineup_roi"] >= -0.05
        and metrics["latency_p99_ms"] < 2000
        and metrics["memory_peak_mb"] < 1536
    )
    return EvaluationReport(label="strong" if strong else "experimental", **metrics)
