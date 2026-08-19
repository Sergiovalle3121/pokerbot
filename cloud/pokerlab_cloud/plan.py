from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
import hashlib
import json
import re

from .budget import BudgetPolicy, bounded_cost
from .pricing import PriceAttestation

IDENTIFIER = re.compile(r"^[a-z][a-z0-9-]{2,62}$")
ZONE = re.compile(r"^[a-z]+-[a-z0-9]+[0-9]-[a-z]$")
SERVICE_ACCOUNT = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.iam\.gserviceaccount\.com$")
IMAGE_DIGEST = re.compile(r"^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9._-]+)?@sha256:[0-9a-f]{64}$")
GCS_URI = re.compile(r"^gs://[a-z0-9][a-z0-9._-]{2,62}/[A-Za-z0-9._/-]+$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


@dataclass(frozen=True, slots=True)
class MachineProfile:
    machine_type: str
    gpu_type: str
    gpu_count: int
    gpu_built_in: bool
    image_project: str
    image_family: str
    boot_disk_gb: int

    @classmethod
    def from_json(cls, path: str | Path, machine_type: str) -> "MachineProfile":
        value = json.loads(Path(path).read_text(encoding="utf-8"))["machines"][machine_type]
        return cls(machine_type=machine_type, **value)


@dataclass(frozen=True, slots=True)
class JobPlan:
    schema_version: str
    run_id: str
    phase: str
    project_id: str
    zone: str
    service_account: str
    machine: MachineProfile
    container_image: str
    checkpoint_uri: str
    max_runtime_minutes: int
    price: PriceAttestation
    maximum_cost_usd: Decimal
    startup_script: str
    startup_script_sha256: str
    resume_from: str | None = None
    data_root: str = "/mnt/disks/pokerlab"
    provisioning_model: str = "SPOT"
    on_host_maintenance: str = "TERMINATE"
    automatic_restart: bool = False
    external_ip: bool = False

    def __post_init__(self) -> None:
        if not IDENTIFIER.fullmatch(self.run_id) or not IDENTIFIER.fullmatch(self.project_id):
            raise ValueError("run_id and project_id must be safe Google Cloud identifiers")
        if not ZONE.fullmatch(self.zone):
            raise ValueError("invalid Compute Engine zone")
        if not SERVICE_ACCOUNT.fullmatch(self.service_account):
            raise ValueError("a dedicated service-account email is required")
        if self.provisioning_model != "SPOT" or self.on_host_maintenance != "TERMINATE":
            raise ValueError("PokerLab jobs are Spot-only and terminate on maintenance")
        if self.automatic_restart or self.external_ip:
            raise ValueError("automatic restart and public IPs are forbidden")
        if not 1 <= self.max_runtime_minutes <= 24 * 60:
            raise ValueError("max runtime must be between one minute and 24 hours")
        if self.machine.gpu_type != "nvidia-l4" or self.machine.gpu_count != 1:
            raise ValueError("v1 is certified only for one NVIDIA L4")
        if self.price.machine_type != self.machine.machine_type:
            raise ValueError("price attestation machine type does not match the planned machine")
        if not SHA256.fullmatch(self.startup_script_sha256):
            raise ValueError("startup_script_sha256 must be a lowercase SHA-256 digest")
        if not GCS_URI.fullmatch(self.checkpoint_uri):
            raise ValueError("checkpoint_uri must be a concrete gs:// bucket prefix")
        if self.resume_from is not None and not GCS_URI.fullmatch(self.resume_from):
            raise ValueError("resume_from must be a concrete gs:// object or prefix")

    def canonical_dict(self) -> dict[str, Any]:
        result = asdict(self)
        result["price"]["usd_per_hour"] = str(self.price.usd_per_hour)
        result["price"]["observed_at"] = self.price.observed_at.isoformat()
        result["maximum_cost_usd"] = str(self.maximum_cost_usd)
        return result

    @property
    def approval_hash(self) -> str:
        payload = json.dumps(self.canonical_dict(), sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def require_execution_ready(self, now: datetime | None = None) -> None:
        self.price.require_fresh(now=now)
        if not IMAGE_DIGEST.fullmatch(self.container_image):
            raise ValueError("execution requires an immutable container image pinned by sha256 digest")
        script = Path(self.startup_script).resolve()
        if not script.is_file():
            raise ValueError(f"startup script does not exist: {script}")
        if sha256_file(script) != self.startup_script_sha256:
            raise ValueError("startup script changed after the plan was approved")


def create_plan(
    *,
    run_id: str,
    phase: str,
    project_id: str,
    zone: str,
    service_account: str,
    machine: MachineProfile,
    container_image: str,
    checkpoint_uri: str,
    max_runtime_minutes: int,
    price: PriceAttestation,
    startup_script: str | Path,
    budget: BudgetPolicy,
    phase_spent: Decimal = Decimal("0"),
    total_spent: Decimal = Decimal("0"),
    resume_from: str | None = None,
) -> JobPlan:
    script = Path(startup_script).resolve()
    if not script.is_file():
        raise ValueError(f"startup script does not exist: {script}")
    maximum_cost = bounded_cost(price.usd_per_hour, max_runtime_minutes)
    budget.check(
        phase=phase,
        maximum_cost=maximum_cost,
        phase_spent=phase_spent,
        total_spent=total_spent,
    )
    return JobPlan(
        schema_version="cloud_job_plan.v2",
        run_id=run_id,
        phase=phase,
        project_id=project_id,
        zone=zone,
        service_account=service_account,
        machine=machine,
        container_image=container_image,
        checkpoint_uri=checkpoint_uri,
        max_runtime_minutes=max_runtime_minutes,
        price=price,
        maximum_cost_usd=maximum_cost,
        startup_script=str(script),
        startup_script_sha256=sha256_file(script),
        resume_from=resume_from,
    )
