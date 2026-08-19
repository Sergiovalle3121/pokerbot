from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any
import json
import os

from .budget import BudgetPolicy, BudgetViolation

ACTIVE_STATUSES = frozenset({"reserved", "unknown", "launched"})
TERMINAL_STATUSES = frozenset({"failed", "completed", "terminated"})
VALID_STATUSES = ACTIVE_STATUSES | TERMINAL_STATUSES
TRANSITIONS = {
    "reserved": frozenset({"failed", "launched", "unknown"}),
    "unknown": frozenset({"completed", "launched", "terminated"}),
    "launched": frozenset({"completed", "terminated", "unknown"}),
    "failed": frozenset(),
    "completed": frozenset(),
    "terminated": frozenset(),
}


@dataclass(frozen=True, slots=True)
class LedgerTotals:
    phase_historical_spend: Decimal
    historical_spend: Decimal
    phase_active_exposure: Decimal
    active_exposure: Decimal

    @property
    def phase_spent(self) -> Decimal:
        """Conservative budget consumption: history plus unresolved exposure."""
        return self.phase_historical_spend + self.phase_active_exposure

    @property
    def total_spent(self) -> Decimal:
        """Conservative budget consumption: history plus unresolved exposure."""
        return self.historical_spend + self.active_exposure


@dataclass(frozen=True, slots=True)
class RunRecord:
    run_id: str
    phase: str
    maximum_cost_usd: Decimal
    status: str
    project_id: str | None
    zone: str | None
    plan_hash: str | None
    accounted_cost_usd: Decimal

    @property
    def active(self) -> bool:
        return self.status in ACTIVE_STATUSES


class BudgetLedger:
    """Append-only local accounting ledger with fail-closed active exposure."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def _read(self) -> dict[str, Any]:
        if not self.path.exists():
            return {"schema_version": "budget_ledger.v2", "events": []}
        value = json.loads(self.path.read_text(encoding="utf-8"))
        if value.get("schema_version") not in {"budget_ledger.v1", "budget_ledger.v2"}:
            raise ValueError("invalid budget ledger schema")
        if not isinstance(value.get("events"), list):
            raise ValueError("invalid budget ledger events")
        if value["schema_version"] == "budget_ledger.v1":
            migrated_events: list[Any] = []
            for raw_event in value["events"]:
                if not isinstance(raw_event, dict):
                    raise ValueError("invalid legacy ledger event")
                event = dict(raw_event)
                # v1 labelled every create exception as failed even though the
                # request could have succeeded. Preserve that exposure.
                if event.get("status") == "failed":
                    event["status"] = "unknown"
                if event.get("status") == "terminated":
                    event["accounted_cost_usd"] = str(event["maximum_cost_usd"])
                    event["cost_basis"] = "legacy_maximum_bound"
                migrated_events.append(event)
            return {"schema_version": "budget_ledger.v2", "events": migrated_events}
        return value

    def _write(self, value: dict[str, Any]) -> None:
        value["schema_version"] = "budget_ledger.v2"
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        os.replace(temporary, self.path)

    @contextmanager
    def _locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock_path = self.path.with_suffix(self.path.suffix + ".lock")
        descriptor: int | None = None
        try:
            descriptor = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            yield
        finally:
            if descriptor is not None:
                os.close(descriptor)
            try:
                lock_path.unlink()
            except FileNotFoundError:
                pass

    @staticmethod
    def _record_from_event(event: dict[str, Any]) -> RunRecord:
        status = str(event.get("status", ""))
        if status not in VALID_STATUSES:
            raise ValueError(f"invalid ledger status: {status!r}")
        maximum = Decimal(str(event["maximum_cost_usd"]))
        accounted = Decimal(str(event.get("accounted_cost_usd", "0")))
        if maximum <= 0 or accounted < 0:
            raise ValueError("ledger costs must be non-negative and maximum cost must be positive")
        return RunRecord(
            run_id=str(event["run_id"]),
            phase=str(event["phase"]),
            maximum_cost_usd=maximum,
            status=status,
            project_id=str(event["project_id"]) if event.get("project_id") is not None else None,
            zone=str(event["zone"]) if event.get("zone") is not None else None,
            plan_hash=str(event["plan_hash"]) if event.get("plan_hash") is not None else None,
            accounted_cost_usd=accounted,
        )

    @classmethod
    def _latest_records(cls, value: dict[str, Any]) -> dict[str, RunRecord]:
        latest: dict[str, RunRecord] = {}
        identities: dict[str, tuple[Any, ...]] = {}
        statuses: dict[str, str] = {}
        for raw_event in value["events"]:
            if not isinstance(raw_event, dict):
                raise ValueError("invalid ledger event")
            record = cls._record_from_event(raw_event)
            identity = (
                record.phase,
                record.maximum_cost_usd,
                record.project_id,
                record.zone,
                record.plan_hash,
            )
            previous_identity = identities.get(record.run_id)
            if previous_identity is not None and identity != previous_identity:
                raise ValueError(f"immutable ledger identity changed for run {record.run_id!r}")
            previous_status = statuses.get(record.run_id)
            if previous_status is None and record.status != "reserved":
                raise ValueError(f"first ledger event for run {record.run_id!r} must be reserved")
            if previous_status is not None and record.status not in TRANSITIONS[previous_status]:
                raise ValueError(
                    f"invalid recorded ledger transition {previous_status!r} -> {record.status!r}"
                )
            identities[record.run_id] = identity
            statuses[record.run_id] = record.status
            latest[record.run_id] = record
        return latest

    @classmethod
    def _totals_from(cls, value: dict[str, Any], phase: str) -> LedgerTotals:
        records = cls._latest_records(value).values()
        historical = [record for record in records if record.status in TERMINAL_STATUSES]
        active = [record for record in records if record.status in ACTIVE_STATUSES]
        phase_historical = sum(
            (record.accounted_cost_usd for record in historical if record.phase == phase),
            Decimal("0"),
        )
        total_historical = sum((record.accounted_cost_usd for record in historical), Decimal("0"))
        phase_exposure = sum(
            (record.maximum_cost_usd for record in active if record.phase == phase),
            Decimal("0"),
        )
        total_exposure = sum((record.maximum_cost_usd for record in active), Decimal("0"))
        return LedgerTotals(phase_historical, total_historical, phase_exposure, total_exposure)

    def totals(self, phase: str) -> LedgerTotals:
        return self._totals_from(self._read(), phase)

    def get_run(self, run_id: str) -> RunRecord | None:
        return self._latest_records(self._read()).get(run_id)

    @staticmethod
    def _event(
        *,
        record: RunRecord,
        status: str,
        accounted_cost_usd: Decimal = Decimal("0"),
        cost_basis: str | None = None,
    ) -> dict[str, Any]:
        event: dict[str, Any] = {
            "run_id": record.run_id,
            "phase": record.phase,
            "project_id": record.project_id,
            "zone": record.zone,
            "plan_hash": record.plan_hash,
            "maximum_cost_usd": str(record.maximum_cost_usd),
            "accounted_cost_usd": str(accounted_cost_usd),
            "status": status,
            "recorded_at": datetime.now(timezone.utc).isoformat(),
        }
        if cost_basis is not None:
            event["cost_basis"] = cost_basis
        return event

    def reserve(
        self,
        *,
        run_id: str,
        phase: str,
        project_id: str,
        zone: str,
        plan_hash: str,
        maximum_cost_usd: Decimal,
        budget: BudgetPolicy,
    ) -> None:
        """Atomically check the ledger and reserve the entire worst-case cost."""
        with self._locked():
            value = self._read()
            if run_id in self._latest_records(value):
                raise BudgetViolation("run_id has already appeared in the ledger; use a new immutable run id")
            totals = self._totals_from(value, phase)
            budget.check(
                phase=phase,
                maximum_cost=maximum_cost_usd,
                phase_spent=totals.phase_spent,
                total_spent=totals.total_spent,
            )
            record = RunRecord(
                run_id=run_id,
                phase=phase,
                project_id=project_id,
                zone=zone,
                plan_hash=plan_hash,
                maximum_cost_usd=maximum_cost_usd,
                accounted_cost_usd=Decimal("0"),
                status="reserved",
            )
            value["events"].append(self._event(record=record, status="reserved"))
            self._write(value)

    def transition(
        self,
        *,
        run_id: str,
        status: str,
        accounted_cost_usd: Decimal | None = None,
    ) -> RunRecord:
        if status not in VALID_STATUSES or status == "reserved":
            raise ValueError("invalid ledger transition status")
        with self._locked():
            value = self._read()
            record = self._latest_records(value).get(run_id)
            if record is None:
                raise ValueError(f"run {run_id!r} is not registered in the ledger")
            if status not in TRANSITIONS[record.status]:
                raise ValueError(f"invalid ledger transition {record.status!r} -> {status!r}")
            if status in {"completed", "terminated"}:
                cost = record.maximum_cost_usd if accounted_cost_usd is None else accounted_cost_usd
                basis = "maximum_bound" if accounted_cost_usd is None else "verified_actual"
            elif status == "failed":
                cost = Decimal("0") if accounted_cost_usd is None else accounted_cost_usd
                basis = "confirmed_no_instance"
            else:
                if accounted_cost_usd is not None:
                    raise ValueError("active states cannot record historical spend")
                cost = Decimal("0")
                basis = None
            if cost < 0:
                raise ValueError("accounted cost cannot be negative")
            value["events"].append(
                self._event(record=record, status=status, accounted_cost_usd=cost, cost_basis=basis)
            )
            self._write(value)
            return RunRecord(
                run_id=record.run_id,
                phase=record.phase,
                project_id=record.project_id,
                zone=record.zone,
                plan_hash=record.plan_hash,
                maximum_cost_usd=record.maximum_cost_usd,
                accounted_cost_usd=cost,
                status=status,
            )
