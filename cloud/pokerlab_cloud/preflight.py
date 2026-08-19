from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Callable, Mapping
import json
import os
import shutil
import subprocess

from .plan import JobPlan


@dataclass(frozen=True, slots=True)
class Check:
    name: str
    passed: bool
    detail: str


@dataclass(frozen=True, slots=True)
class PreflightReport:
    checks: tuple[Check, ...]
    live: bool

    @property
    def passed(self) -> bool:
        return all(check.passed for check in self.checks)

    def require_passed(self) -> None:
        failures = [check for check in self.checks if not check.passed]
        if failures:
            detail = "; ".join(f"{check.name}: {check.detail}" for check in failures)
            raise RuntimeError(f"preflight failed: {detail}")


def credential_location_check(
    workspace_root: str | Path,
    environment: Mapping[str, str] | None = None,
) -> Check:
    environment = os.environ if environment is None else environment
    value = environment.get("GOOGLE_APPLICATION_CREDENTIALS")
    if not value:
        return Check("credentials_outside_repo", True, "using ambient gcloud/ADC credentials")
    credential_path = Path(value).expanduser().resolve()
    root = Path(workspace_root).resolve()
    if credential_path == root or root in credential_path.parents:
        return Check("credentials_outside_repo", False, "GOOGLE_APPLICATION_CREDENTIALS points inside repository")
    return Check("credentials_outside_repo", True, str(credential_path))


def local_preflight(
    workspace_root: str | Path,
    environment: Mapping[str, str] | None = None,
) -> PreflightReport:
    gcloud = shutil.which("gcloud")
    return PreflightReport(
        (
            Check("gcloud_installed", gcloud is not None, gcloud or "gcloud not found on PATH"),
            credential_location_check(workspace_root, environment),
        ),
        live=False,
    )


def live_preflight_commands(plan: JobPlan) -> tuple[tuple[str, ...], ...]:
    region = plan.zone.rsplit("-", 1)[0]
    return (
        ("gcloud", "projects", "describe", plan.project_id, "--format=json(projectId,lifecycleState)"),
        (
            "gcloud", "compute", "machine-types", "describe", plan.machine.machine_type,
            f"--project={plan.project_id}", f"--zone={plan.zone}", "--format=json",
        ),
        (
            "gcloud", "compute", "images", "describe-from-family", plan.machine.image_family,
            f"--project={plan.machine.image_project}", "--format=json(name,status)",
        ),
        (
            "gcloud", "compute", "regions", "describe", region,
            f"--project={plan.project_id}", "--format=json(quotas)",
        ),
        (
            "gcloud", "iam", "service-accounts", "describe", plan.service_account,
            f"--project={plan.project_id}", "--format=json(email,disabled)",
        ),
    )


def _exact_name(value: Any, expected: str) -> bool:
    name = str(value or "")
    return name == expected or name.endswith(f"/{expected}")


def _quota_available(quotas: Any, metrics: set[str]) -> Decimal | None:
    if not isinstance(quotas, list):
        return None
    available: list[Decimal] = []
    for quota in quotas:
        if not isinstance(quota, dict) or str(quota.get("metric", "")).upper() not in metrics:
            continue
        try:
            available.append(Decimal(str(quota["limit"])) - Decimal(str(quota.get("usage", 0))))
        except (KeyError, InvalidOperation, TypeError, ValueError):
            return None
    return max(available) if available else None


def _validate_payloads(plan: JobPlan, payloads: list[dict[str, Any] | None]) -> tuple[Check, ...]:
    checks: list[Check] = []

    project = payloads[0]
    project_ok = bool(
        project
        and project.get("projectId") == plan.project_id
        and project.get("lifecycleState") == "ACTIVE"
    )
    checks.append(Check(
        "project",
        project_ok,
        "exact project is ACTIVE" if project_ok else "projectId mismatch or project is not ACTIVE",
    ))

    machine = payloads[1]
    guest_cpus = 0
    try:
        if machine is not None:
            guest_cpus = int(machine.get("guestCpus", 0))
    except (TypeError, ValueError):
        guest_cpus = 0
    machine_ok = bool(machine and _exact_name(machine.get("name"), plan.machine.machine_type) and guest_cpus > 0)
    checks.append(Check(
        "machine_type",
        machine_ok,
        f"exact machine has {guest_cpus} vCPUs" if machine_ok else "machine type mismatch or guestCpus missing",
    ))

    image = payloads[2]
    image_ok = bool(image and image.get("status") == "READY" and image.get("name"))
    checks.append(Check(
        "image_family",
        image_ok,
        f"resolved READY image {image.get('name')}" if image_ok else "image family did not resolve to a READY image",
    ))

    quota = payloads[3]
    l4_available = _quota_available(quota.get("quotas") if quota else None, {"NVIDIA_L4_GPUS"})
    quota_items = quota.get("quotas") if quota else None
    spot_cpu_available = _quota_available(quota_items, {"PREEMPTIBLE_CPUS"})
    regular_cpu_available = _quota_available(quota_items, {"CPUS"})
    # Some projects expose the dedicated Spot/preemptible metric and others
    # only the general CPU metric. Never let a general quota mask an explicitly
    # exhausted Spot quota.
    cpu_available = spot_cpu_available if spot_cpu_available is not None else regular_cpu_available
    quota_ok = bool(
        machine_ok
        and l4_available is not None
        and l4_available >= plan.machine.gpu_count
        and cpu_available is not None
        and cpu_available >= guest_cpus
    )
    checks.append(Check(
        "regional_quota",
        quota_ok,
        (
            f"available L4={l4_available}, Spot/CPU={cpu_available}; required L4={plan.machine.gpu_count}, "
            f"CPU={guest_cpus}"
        ),
    ))

    service_account = payloads[4]
    service_account_ok = bool(
        service_account
        and service_account.get("email") == plan.service_account
        and service_account.get("disabled", False) is False
    )
    checks.append(Check(
        "service_account",
        service_account_ok,
        "exact service account is enabled" if service_account_ok else "service-account mismatch or account is disabled",
    ))
    return tuple(checks)


def run_live_preflight(
    plan: JobPlan,
    runner: Callable[..., Any] = subprocess.run,
) -> PreflightReport:
    commands = live_preflight_commands(plan)
    payloads: list[dict[str, Any] | None] = []
    query_failures: list[Check] = []
    names = ("project", "machine_type", "image_family", "regional_quota", "service_account")
    for name, args in zip(names, commands, strict=True):
        try:
            result = runner(args, check=True, capture_output=True, text=True, shell=False)
            payload = json.loads(result.stdout)
            if not isinstance(payload, dict):
                raise ValueError("JSON result is not an object")
            payloads.append(payload)
        except (subprocess.CalledProcessError, OSError, json.JSONDecodeError, TypeError, ValueError) as exc:
            payloads.append(None)
            query_failures.append(Check(name, False, f"read-only query or JSON validation failed: {exc}"))

    semantic = {check.name: check for check in _validate_payloads(plan, payloads)}
    semantic.update({check.name: check for check in query_failures})
    return PreflightReport(tuple(semantic[name] for name in names), live=True)
