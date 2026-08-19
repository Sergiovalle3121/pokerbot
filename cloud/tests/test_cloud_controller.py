from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import Mock, patch
import json
import subprocess
import sys
import tempfile
import unittest

CLOUD_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = CLOUD_ROOT.parent
sys.path.insert(0, str(CLOUD_ROOT))

from pokerlab_cloud.budget import BudgetPolicy, BudgetViolation, bounded_cost
from pokerlab_cloud.commands import create_instance_args
from pokerlab_cloud.controller import (
    EXECUTION_OPT_IN_VALUE,
    EXECUTION_OPT_IN_VARIABLE,
    launch,
    reconcile,
    terminate,
)
from pokerlab_cloud.ledger import BudgetLedger
from pokerlab_cloud.plan import MachineProfile, create_plan
from pokerlab_cloud.preflight import (
    Check,
    PreflightReport,
    credential_location_check,
    run_live_preflight,
)
from pokerlab_cloud.pricing import PriceAttestation


def budget() -> BudgetPolicy:
    return BudgetPolicy.from_json(CLOUD_ROOT / "config" / "budget.json")


def machine() -> MachineProfile:
    return MachineProfile.from_json(CLOUD_ROOT / "config" / "machine_profiles.json", "g2-standard-16")


def price(*, reference: bool = False, age_hours: float = 0, machine_type: str = "g2-standard-16") -> PriceAttestation:
    return PriceAttestation(
        machine_type=machine_type,
        usd_per_hour=Decimal("0.645"),
        observed_at=datetime.now(timezone.utc) - timedelta(hours=age_hours),
        source="https://cloud.google.com/spot-vms/pricing",
        reference_only=reference,
    )


def plan(**overrides: object):
    values = dict(
        run_id="pokerlab-pilot-001",
        phase="pilot",
        project_id="test-project",
        zone="us-central1-a",
        service_account="trainer@test-project.iam.gserviceaccount.com",
        machine=machine(),
        container_image="us-docker.pkg.dev/test-project/pokerlab/train@sha256:" + "a" * 64,
        checkpoint_uri="gs://pokerlab-checkpoints/runs/pilot-001",
        max_runtime_minutes=180,
        price=price(),
        startup_script=CLOUD_ROOT / "scripts" / "startup.sh",
        budget=budget(),
    )
    values.update(overrides)
    return create_plan(**values)


def reserve(ledger: BudgetLedger, candidate=None) -> object:
    candidate = candidate or plan()
    ledger.reserve(
        run_id=candidate.run_id,
        phase=candidate.phase,
        project_id=candidate.project_id,
        zone=candidate.zone,
        plan_hash=candidate.approval_hash,
        maximum_cost_usd=candidate.maximum_cost_usd,
        budget=budget(),
    )
    return candidate


def instance_payload(candidate, *, plan_hash: str | None = None, managed: str = "true") -> dict[str, object]:
    return {
        "name": candidate.run_id,
        "selfLink": (
            f"https://www.googleapis.com/compute/v1/projects/{candidate.project_id}/zones/"
            f"{candidate.zone}/instances/{candidate.run_id}"
        ),
        "zone": f"https://www.googleapis.com/compute/v1/projects/{candidate.project_id}/zones/{candidate.zone}",
        "labels": {"pokerlab-managed": managed, "pokerlab-run-id": candidate.run_id},
        "metadata": {"items": [
            {"key": "pokerlab-run-id", "value": candidate.run_id},
            {"key": "pokerlab-plan-hash", "value": plan_hash or candidate.approval_hash},
        ]},
    }


def good_live_payloads(candidate) -> list[dict[str, object]]:
    return [
        {"projectId": candidate.project_id, "lifecycleState": "ACTIVE"},
        {"name": candidate.machine.machine_type, "guestCpus": 16},
        {"name": "resolved-gpu-image", "status": "READY"},
        {"quotas": [
            {"metric": "NVIDIA_L4_GPUS", "limit": 2, "usage": 0},
            {"metric": "PREEMPTIBLE_CPUS", "limit": 32, "usage": 0},
        ]},
        {"email": candidate.service_account, "disabled": False},
    ]


class PlanTests(unittest.TestCase):
    def test_budget_is_exact_and_reserve_is_not_spendable(self) -> None:
        policy = budget()
        self.assertEqual(sum(policy.phases.values(), policy.reserve), Decimal("300"))
        self.assertEqual(bounded_cost(Decimal("0.645"), 180), Decimal("1.94"))
        with self.assertRaises(BudgetViolation):
            policy.check(phase="pilot", maximum_cost=Decimal("15.01"))
        with self.assertRaises(BudgetViolation):
            policy.check(phase="main", maximum_cost=Decimal("10"), total_spent=Decimal("261"))

    def test_approval_hash_binds_resume_and_startup_script_bytes(self) -> None:
        attestation = price()
        first = plan(price=attestation)
        second = plan(price=attestation)
        resumed = plan(price=attestation, resume_from="gs://pokerlab-checkpoints/runs/old/checkpoint-9")
        self.assertEqual(first.approval_hash, second.approval_hash)
        self.assertNotEqual(first.approval_hash, resumed.approval_hash)
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "startup.sh"
            script.write_text("#!/bin/sh\necho one\n", encoding="utf-8")
            before = plan(price=attestation, startup_script=script)
            script.write_text("#!/bin/sh\necho two\n", encoding="utf-8")
            after = plan(price=attestation, startup_script=script)
            self.assertNotEqual(before.startup_script_sha256, after.startup_script_sha256)
            self.assertNotEqual(before.approval_hash, after.approval_hash)
            with self.assertRaisesRegex(ValueError, "changed after"):
                before.require_execution_ready()

    def test_price_attestation_is_bound_to_machine_type(self) -> None:
        with self.assertRaisesRegex(ValueError, "machine type"):
            plan(price=price(machine_type="g2-standard-8"))

    def test_command_is_spot_bounded_private_and_identity_labeled(self) -> None:
        candidate = plan()
        args = create_instance_args(candidate)
        self.assertIn("--provisioning-model=SPOT", args)
        self.assertIn("--instance-termination-action=DELETE", args)
        self.assertIn("--max-run-duration=180m", args)
        self.assertIn("--no-restart-on-failure", args)
        self.assertIn("--no-address", args)
        self.assertIn(f"--labels=pokerlab-managed=true,pokerlab-run-id={candidate.run_id}", args)
        metadata = next(value for value in args if value.startswith("--metadata="))
        self.assertIn(f"pokerlab-plan-hash={candidate.approval_hash}", metadata)
        self.assertIn(f"pokerlab-startup-sha256={candidate.startup_script_sha256}", metadata)
        self.assertFalse(any("STANDARD" in value or "on-demand" in value.lower() for value in args))
        self.assertFalse(any(value.startswith("--accelerator=") for value in args))

    def test_price_must_be_fresh_and_non_reference_for_execution(self) -> None:
        with self.assertRaises(ValueError):
            plan(price=price(reference=True)).require_execution_ready()
        with self.assertRaises(ValueError):
            plan(price=price(age_hours=25)).require_execution_ready()
        plan().require_execution_ready()


class PreflightTests(unittest.TestCase):
    def test_live_preflight_parses_and_validates_all_json(self) -> None:
        candidate = plan()
        payloads = iter(good_live_payloads(candidate))

        def runner(args, **kwargs):
            return Mock(returncode=0, stdout=json.dumps(next(payloads)))

        report = run_live_preflight(candidate, runner)
        self.assertTrue(report.passed, report.checks)
        self.assertEqual([check.name for check in report.checks], [
            "project", "machine_type", "image_family", "regional_quota", "service_account",
        ])

    def test_live_preflight_rejects_wrong_project_disabled_sa_and_quota(self) -> None:
        candidate = plan()
        payloads = good_live_payloads(candidate)
        payloads[0] = {"projectId": "other-project", "lifecycleState": "ACTIVE"}
        payloads[3] = {"quotas": [
            {"metric": "NVIDIA_L4_GPUS", "limit": 1, "usage": 1},
            {"metric": "PREEMPTIBLE_CPUS", "limit": 16, "usage": 16},
        ]}
        payloads[4] = {"email": candidate.service_account, "disabled": True}
        iterator = iter(payloads)
        report = run_live_preflight(candidate, lambda args, **kwargs: Mock(stdout=json.dumps(next(iterator))))
        self.assertFalse(report.passed)
        failed = {check.name for check in report.checks if not check.passed}
        self.assertEqual(failed, {"project", "regional_quota", "service_account"})

    def test_live_preflight_rejects_malformed_json(self) -> None:
        report = run_live_preflight(plan(), lambda args, **kwargs: Mock(stdout="not-json"))
        self.assertFalse(report.passed)
        self.assertTrue(all(not check.passed for check in report.checks))


class ControllerTests(unittest.TestCase):
    def test_dry_run_never_invokes_runner_or_writes_ledger(self) -> None:
        runner = Mock(side_effect=AssertionError("must not execute"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            result = launch(
                plan(), budget=budget(), ledger=BudgetLedger(path),
                workspace_root=WORKSPACE_ROOT, execute=False, runner=runner,
            )
            self.assertFalse(result.executed)
            self.assertFalse(path.exists())
            runner.assert_not_called()

    def test_execution_needs_exact_hash_and_second_opt_in(self) -> None:
        runner = Mock(side_effect=AssertionError("must not execute"))
        with tempfile.TemporaryDirectory() as directory:
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = plan()
            with self.assertRaises(PermissionError):
                launch(
                    candidate, budget=budget(), ledger=ledger, workspace_root=WORKSPACE_ROOT,
                    execute=True, approval_hash="bad", runner=runner,
                )
            with self.assertRaises(PermissionError):
                launch(
                    candidate, budget=budget(), ledger=ledger, workspace_root=WORKSPACE_ROOT,
                    execute=True, approval_hash=candidate.approval_hash, environment={}, runner=runner,
                )
            runner.assert_not_called()

    def test_authorized_path_runs_create_and_records_identity(self) -> None:
        calls: list[tuple[str, ...]] = []

        def runner(args, **kwargs):
            calls.append(tuple(args))
            return Mock(returncode=0, stdout="{}")

        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        environment = {EXECUTION_OPT_IN_VARIABLE: EXECUTION_OPT_IN_VALUE}
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ), patch("pokerlab_cloud.controller.run_live_preflight", return_value=passed):
            candidate = plan()
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            result = launch(
                candidate, budget=budget(), ledger=ledger, workspace_root=WORKSPACE_ROOT,
                execute=True, approval_hash=candidate.approval_hash,
                environment=environment, runner=runner,
            )
            self.assertTrue(result.executed)
            self.assertEqual(calls[0][0:4], ("gcloud", "compute", "instances", "create"))
            record = ledger.get_run(candidate.run_id)
            self.assertEqual(record.status, "launched")
            self.assertEqual(record.plan_hash, candidate.approval_hash)
            self.assertEqual(ledger.totals("pilot").active_exposure, candidate.maximum_cost_usd)

    def test_ambiguous_create_keeps_unknown_exposure_reserved(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        environment = {EXECUTION_OPT_IN_VARIABLE: EXECUTION_OPT_IN_VALUE}
        failure = subprocess.CalledProcessError(1, ["gcloud"], stderr="transport closed")
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ), patch("pokerlab_cloud.controller.run_live_preflight", return_value=passed):
            candidate = plan()
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            with self.assertRaises(subprocess.CalledProcessError):
                launch(
                    candidate, budget=budget(), ledger=ledger, workspace_root=WORKSPACE_ROOT,
                    execute=True, approval_hash=candidate.approval_hash,
                    environment=environment, runner=Mock(side_effect=failure),
                )
            self.assertEqual(ledger.get_run(candidate.run_id).status, "unknown")
            totals = ledger.totals("pilot")
            self.assertEqual(totals.active_exposure, candidate.maximum_cost_usd)
            self.assertEqual(totals.historical_spend, Decimal("0"))

    def test_reconcile_owned_instance_moves_unknown_to_launched(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="unknown")
            runner = Mock(return_value=Mock(stdout=json.dumps(instance_payload(candidate))))
            result = reconcile(ledger=ledger, run_id=candidate.run_id, live=True, runner=runner)
            self.assertEqual(result.status, "launched")
            self.assertEqual(ledger.get_run(candidate.run_id).status, "launched")

    def test_reconcile_not_found_closes_exposure_conservatively(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        not_found = subprocess.CalledProcessError(1, ["gcloud"], stderr="ERROR: resource was not found")
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="unknown")
            result = reconcile(
                ledger=ledger, run_id=candidate.run_id, live=True, runner=Mock(side_effect=not_found)
            )
            self.assertEqual(result.status, "completed")
            totals = ledger.totals("pilot")
            self.assertEqual(totals.active_exposure, Decimal("0"))
            self.assertEqual(totals.historical_spend, candidate.maximum_cost_usd)

    def test_reconcile_refuses_unowned_instance_without_releasing_exposure(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="unknown")
            payload = instance_payload(candidate, plan_hash="f" * 64)
            with self.assertRaises(PermissionError):
                reconcile(
                    ledger=ledger, run_id=candidate.run_id, live=True,
                    runner=Mock(return_value=Mock(stdout=json.dumps(payload))),
                )
            self.assertEqual(ledger.get_run(candidate.run_id).status, "unknown")

    def test_termination_describes_owned_instance_then_updates_ledger(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        environment = {EXECUTION_OPT_IN_VARIABLE: EXECUTION_OPT_IN_VALUE}
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="launched")
            calls: list[tuple[str, ...]] = []

            def runner(args, **kwargs):
                calls.append(tuple(args))
                if "describe" in args:
                    return Mock(stdout=json.dumps(instance_payload(candidate)))
                return Mock(stdout="{}")

            result = terminate(
                ledger=ledger, project_id=candidate.project_id, zone=candidate.zone,
                run_id=candidate.run_id, confirm_run_id=candidate.run_id, execute=True,
                environment=environment, runner=runner,
            )
            self.assertEqual(result.status, "terminated")
            self.assertIn("describe", calls[0])
            self.assertIn("delete", calls[1])
            totals = ledger.totals("pilot")
            self.assertEqual(totals.active_exposure, Decimal("0"))
            self.assertEqual(totals.historical_spend, candidate.maximum_cost_usd)

    def test_termination_requires_registration_and_refuses_wrong_ownership(self) -> None:
        runner = Mock(side_effect=AssertionError("must not execute"))
        with tempfile.TemporaryDirectory() as directory:
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            with self.assertRaisesRegex(ValueError, "not registered"):
                terminate(
                    ledger=ledger, project_id="test-project", zone="us-central1-a",
                    run_id="pokerlab-pilot-001", runner=runner,
                )
            runner.assert_not_called()

        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        environment = {EXECUTION_OPT_IN_VARIABLE: EXECUTION_OPT_IN_VALUE}
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="launched")
            describe_runner = Mock(return_value=Mock(stdout=json.dumps(instance_payload(candidate, managed="false"))))
            with self.assertRaises(PermissionError):
                terminate(
                    ledger=ledger, project_id=candidate.project_id, zone=candidate.zone,
                    run_id=candidate.run_id, confirm_run_id=candidate.run_id, execute=True,
                    environment=environment, runner=describe_runner,
                )
            self.assertEqual(describe_runner.call_count, 1)
            self.assertEqual(ledger.get_run(candidate.run_id).status, "launched")

    def test_ambiguous_delete_returns_to_unknown_and_keeps_exposure(self) -> None:
        passed = PreflightReport((Check("mock", True, "ok"),), live=False)
        environment = {EXECUTION_OPT_IN_VARIABLE: EXECUTION_OPT_IN_VALUE}
        with tempfile.TemporaryDirectory() as directory, patch(
            "pokerlab_cloud.controller.local_preflight", return_value=passed
        ):
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            ledger.transition(run_id=candidate.run_id, status="launched")
            calls = 0

            def runner(args, **kwargs):
                nonlocal calls
                calls += 1
                if calls == 1:
                    return Mock(stdout=json.dumps(instance_payload(candidate)))
                raise subprocess.CalledProcessError(1, args, stderr="transport closed")

            with self.assertRaises(subprocess.CalledProcessError):
                terminate(
                    ledger=ledger, project_id=candidate.project_id, zone=candidate.zone,
                    run_id=candidate.run_id, confirm_run_id=candidate.run_id, execute=True,
                    environment=environment, runner=runner,
                )
            self.assertEqual(ledger.get_run(candidate.run_id).status, "unknown")
            self.assertEqual(ledger.totals("pilot").active_exposure, candidate.maximum_cost_usd)


class CredentialAndLedgerTests(unittest.TestCase):
    def test_credentials_inside_repo_are_rejected(self) -> None:
        inside = WORKSPACE_ROOT / "cloud" / "do-not-create-credentials.json"
        self.assertFalse(
            credential_location_check(WORKSPACE_ROOT, {"GOOGLE_APPLICATION_CREDENTIALS": str(inside)}).passed
        )
        outside = Path(tempfile.gettempdir()) / "pokerlab-adc.json"
        self.assertTrue(
            credential_location_check(WORKSPACE_ROOT, {"GOOGLE_APPLICATION_CREDENTIALS": str(outside)}).passed
        )

    def test_historical_spend_is_separate_from_active_exposure(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            totals = ledger.totals("pilot")
            self.assertEqual(totals.historical_spend, Decimal("0"))
            self.assertEqual(totals.active_exposure, candidate.maximum_cost_usd)
            ledger.transition(run_id=candidate.run_id, status="launched")
            ledger.transition(run_id=candidate.run_id, status="terminated")
            totals = ledger.totals("pilot")
            self.assertEqual(totals.historical_spend, candidate.maximum_cost_usd)
            self.assertEqual(totals.active_exposure, Decimal("0"))
            self.assertEqual(totals.total_spent, candidate.maximum_cost_usd)

    def test_atomic_reservation_rejects_reused_run_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            ledger = BudgetLedger(Path(directory) / "ledger.json")
            candidate = reserve(ledger)
            with self.assertRaises(BudgetViolation):
                reserve(ledger, candidate)

    def test_legacy_failed_create_migrates_to_unknown_exposure(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ledger.json"
            path.write_text(json.dumps({
                "schema_version": "budget_ledger.v1",
                "events": [
                    {"run_id": "legacy-run", "phase": "pilot", "maximum_cost_usd": "2", "status": "reserved"},
                    {"run_id": "legacy-run", "phase": "pilot", "maximum_cost_usd": "2", "status": "failed"},
                ],
            }), encoding="utf-8")
            ledger = BudgetLedger(path)
            self.assertEqual(ledger.get_run("legacy-run").status, "unknown")
            self.assertEqual(ledger.totals("pilot").active_exposure, Decimal("2"))


if __name__ == "__main__":
    unittest.main()
