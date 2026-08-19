from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping
import hmac
import json
import os
import subprocess

from .budget import BudgetPolicy
from .commands import create_instance_args, delete_instance_args, describe_instance_args
from .ledger import BudgetLedger, RunRecord
from .plan import IDENTIFIER, ZONE, JobPlan
from .preflight import local_preflight, run_live_preflight

EXECUTION_OPT_IN_VARIABLE = "POKERLAB_ENABLE_GCLOUD_EXECUTION"
EXECUTION_OPT_IN_VALUE = "I_UNDERSTAND_THIS_CREATES_BILLABLE_RESOURCES"


@dataclass(frozen=True, slots=True)
class CommandResult:
    argv: tuple[str, ...]
    executed: bool
    approval_hash: str | None = None
    status: str | None = None


def _require_registered(
    ledger: BudgetLedger,
    *,
    run_id: str,
    project_id: str | None = None,
    zone: str | None = None,
) -> RunRecord:
    record = ledger.get_run(run_id)
    if record is None:
        raise ValueError(f"run {run_id!r} is not registered in the ledger")
    if record.project_id is None or record.zone is None or record.plan_hash is None:
        raise ValueError("legacy ledger entry has no bound cloud identity and cannot control an instance")
    if project_id is not None and project_id != record.project_id:
        raise ValueError("requested project does not match the immutable ledger registration")
    if zone is not None and zone != record.zone:
        raise ValueError("requested zone does not match the immutable ledger registration")
    if not record.active:
        raise ValueError(f"run {run_id!r} is already terminal with status {record.status!r}")
    return record


def _parse_json_result(result: Any, operation: str) -> dict[str, Any]:
    try:
        payload = json.loads(result.stdout)
    except (AttributeError, TypeError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"{operation} returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise RuntimeError(f"{operation} returned a non-object JSON value")
    return payload


def _resource_matches(value: Any, kind: str, expected: str) -> bool:
    text = str(value or "")
    return text == expected or text.endswith(f"/{kind}/{expected}")


def _metadata(payload: dict[str, Any]) -> dict[str, str]:
    metadata = payload.get("metadata")
    items = metadata.get("items") if isinstance(metadata, dict) else None
    if not isinstance(items, list):
        raise RuntimeError("instance metadata is missing")
    result: dict[str, str] = {}
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("key"), str):
            raise RuntimeError("instance metadata contains an invalid item")
        key = item["key"]
        if key in result:
            raise RuntimeError(f"instance metadata contains duplicate key {key!r}")
        result[key] = str(item.get("value", ""))
    return result


def _require_owned_instance(payload: dict[str, Any], record: RunRecord) -> None:
    assert record.project_id is not None and record.zone is not None and record.plan_hash is not None
    labels = payload.get("labels")
    labels = labels if isinstance(labels, dict) else {}
    metadata = _metadata(payload)
    self_link = str(payload.get("selfLink", ""))
    failures: list[str] = []
    if payload.get("name") != record.run_id:
        failures.append("name")
    if not _resource_matches(payload.get("zone"), "zones", record.zone):
        failures.append("zone")
    if f"/projects/{record.project_id}/" not in self_link:
        failures.append("project")
    if labels.get("pokerlab-managed") != "true" or labels.get("pokerlab-run-id") != record.run_id:
        failures.append("management labels")
    if metadata.get("pokerlab-run-id") != record.run_id:
        failures.append("run metadata")
    if not hmac.compare_digest(metadata.get("pokerlab-plan-hash", ""), record.plan_hash):
        failures.append("plan hash")
    if failures:
        raise PermissionError("refusing to control instance: ownership mismatch in " + ", ".join(failures))


def _is_not_found(exc: subprocess.CalledProcessError) -> bool:
    output = " ".join(
        str(value or "") for value in (getattr(exc, "stderr", ""), getattr(exc, "stdout", ""))
    ).casefold()
    return "not_found" in output or "not found" in output or "was not found" in output


def launch(
    plan: JobPlan,
    *,
    budget: BudgetPolicy,
    ledger: BudgetLedger,
    workspace_root: str | Path,
    execute: bool = False,
    approval_hash: str | None = None,
    environment: Mapping[str, str] | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> CommandResult:
    """Render by default; execute only after every fail-closed guard passes."""
    command = create_instance_args(plan)
    if not execute:
        return CommandResult(command, False, plan.approval_hash)

    if approval_hash is None or not hmac.compare_digest(approval_hash, plan.approval_hash):
        raise PermissionError("the full approval hash must exactly match this immutable plan")
    environment = os.environ if environment is None else environment
    if environment.get(EXECUTION_OPT_IN_VARIABLE) != EXECUTION_OPT_IN_VALUE:
        raise PermissionError(
            f"set {EXECUTION_OPT_IN_VARIABLE}={EXECUTION_OPT_IN_VALUE} as a second execution opt-in"
        )
    plan.require_execution_ready()
    local_preflight(workspace_root, environment).require_passed()
    run_live_preflight(plan, runner).require_passed()

    ledger.reserve(
        run_id=plan.run_id,
        phase=plan.phase,
        project_id=plan.project_id,
        zone=plan.zone,
        plan_hash=plan.approval_hash,
        maximum_cost_usd=plan.maximum_cost_usd,
        budget=budget,
    )
    try:
        runner(command, check=True, capture_output=True, text=True, shell=False)
    except BaseException:
        # A failed client call cannot prove that the create request had no side effect.
        ledger.transition(run_id=plan.run_id, status="unknown")
        raise
    ledger.transition(run_id=plan.run_id, status="launched")
    return CommandResult(command, True, plan.approval_hash, "launched")


def reconcile(
    *,
    ledger: BudgetLedger,
    run_id: str,
    live: bool = False,
    workspace_root: str | Path | None = None,
    environment: Mapping[str, str] | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> CommandResult:
    if not IDENTIFIER.fullmatch(run_id):
        raise ValueError("invalid run id")
    record = _require_registered(ledger, run_id=run_id)
    assert record.project_id is not None and record.zone is not None
    command = describe_instance_args(project_id=record.project_id, zone=record.zone, run_id=record.run_id)
    if not live:
        return CommandResult(command, False, record.plan_hash, record.status)
    local_preflight(workspace_root or Path.cwd(), environment).require_passed()
    try:
        result = runner(command, check=True, capture_output=True, text=True, shell=False)
    except subprocess.CalledProcessError as exc:
        if not _is_not_found(exc):
            raise
        updated = ledger.transition(run_id=run_id, status="completed")
        return CommandResult(command, True, record.plan_hash, updated.status)
    payload = _parse_json_result(result, "instance describe")
    _require_owned_instance(payload, record)
    if record.status != "launched":
        record = ledger.transition(run_id=run_id, status="launched")
    return CommandResult(command, True, record.plan_hash, record.status)


def terminate(
    *,
    ledger: BudgetLedger,
    project_id: str,
    zone: str,
    run_id: str,
    confirm_run_id: str | None = None,
    execute: bool = False,
    workspace_root: str | Path | None = None,
    environment: Mapping[str, str] | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> CommandResult:
    if not IDENTIFIER.fullmatch(project_id) or not IDENTIFIER.fullmatch(run_id) or not ZONE.fullmatch(zone):
        raise ValueError("invalid project, zone or run id")
    record = _require_registered(ledger, run_id=run_id, project_id=project_id, zone=zone)
    command = delete_instance_args(project_id=project_id, zone=zone, run_id=run_id)
    if not execute:
        return CommandResult(command, False, record.plan_hash, record.status)
    if confirm_run_id != run_id:
        raise PermissionError("--confirm-run-id must exactly match the instance being deleted")
    environment = os.environ if environment is None else environment
    if environment.get(EXECUTION_OPT_IN_VARIABLE) != EXECUTION_OPT_IN_VALUE:
        raise PermissionError("cloud execution environment opt-in is missing")
    local_preflight(workspace_root or Path.cwd(), environment).require_passed()

    describe = describe_instance_args(project_id=project_id, zone=zone, run_id=run_id)
    description = runner(describe, check=True, capture_output=True, text=True, shell=False)
    _require_owned_instance(_parse_json_result(description, "instance describe"), record)
    if record.status != "launched":
        record = ledger.transition(run_id=run_id, status="launched")
    try:
        runner(command, check=True, capture_output=True, text=True, shell=False)
    except BaseException:
        ledger.transition(run_id=run_id, status="unknown")
        raise
    record = ledger.transition(run_id=run_id, status="terminated")
    return CommandResult(command, True, record.plan_hash, record.status)
