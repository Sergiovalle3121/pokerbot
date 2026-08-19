from __future__ import annotations

from pathlib import Path
from typing import Sequence
import shlex

from .plan import JobPlan


def create_instance_args(plan: JobPlan) -> tuple[str, ...]:
    metadata = {
        "pokerlab-phase": plan.phase,
        "pokerlab-run-id": plan.run_id,
        "pokerlab-plan-hash": plan.approval_hash,
        "pokerlab-startup-sha256": plan.startup_script_sha256,
        "pokerlab-container-image": plan.container_image,
        "pokerlab-checkpoint-uri": plan.checkpoint_uri,
    }
    if plan.resume_from:
        metadata["pokerlab-resume-from"] = plan.resume_from
    metadata_argument = ",".join(f"{name}={value}" for name, value in metadata.items())
    args = [
        "gcloud",
        "compute",
        "instances",
        "create",
        plan.run_id,
        f"--project={plan.project_id}",
        f"--zone={plan.zone}",
        f"--machine-type={plan.machine.machine_type}",
        "--provisioning-model=SPOT",
        "--instance-termination-action=DELETE",
        f"--max-run-duration={plan.max_runtime_minutes}m",
        "--maintenance-policy=TERMINATE",
        "--no-restart-on-failure",
        "--no-address",
        "--boot-disk-auto-delete=yes",
        f"--boot-disk-size={plan.machine.boot_disk_gb}GB",
        "--boot-disk-type=pd-balanced",
        f"--image-project={plan.machine.image_project}",
        f"--image-family={plan.machine.image_family}",
        f"--service-account={plan.service_account}",
        "--scopes=https://www.googleapis.com/auth/cloud-platform",
        "--shielded-secure-boot",
        "--shielded-vtpm",
        "--shielded-integrity-monitoring",
        f"--labels=pokerlab-managed=true,pokerlab-run-id={plan.run_id}",
        f"--metadata={metadata_argument}",
        f"--metadata-from-file=startup-script={Path(plan.startup_script).resolve()}",
        "--format=json",
    ]
    if not plan.machine.gpu_built_in:
        args.append(f"--accelerator=type={plan.machine.gpu_type},count={plan.machine.gpu_count}")
    return tuple(args)


def describe_instance_args(*, project_id: str, zone: str, run_id: str) -> tuple[str, ...]:
    return (
        "gcloud",
        "compute",
        "instances",
        "describe",
        run_id,
        f"--project={project_id}",
        f"--zone={zone}",
        "--format=json",
    )


def delete_instance_args(*, project_id: str, zone: str, run_id: str) -> tuple[str, ...]:
    return (
        "gcloud",
        "compute",
        "instances",
        "delete",
        run_id,
        f"--project={project_id}",
        f"--zone={zone}",
        "--quiet",
        "--format=json",
    )


def render_args(args: Sequence[str]) -> str:
    """Display only. Execution always receives the original argv and shell=False."""
    return shlex.join(args)
