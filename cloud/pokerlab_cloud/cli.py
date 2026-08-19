from __future__ import annotations

from argparse import ArgumentParser, Namespace
from dataclasses import asdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
import json
import os

from .budget import BudgetPolicy
from .commands import create_instance_args, render_args
from .controller import launch, reconcile, terminate
from .ledger import BudgetLedger
from .plan import MachineProfile, create_plan
from .preflight import local_preflight, run_live_preflight
from .pricing import PriceAttestation, query_catalog_candidates

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
CONFIG_ROOT = PACKAGE_ROOT / "config"
DEFAULT_STARTUP = PACKAGE_ROOT / "scripts" / "startup.sh"
DEFAULT_LEDGER = Path(os.environ.get("POKERLAB_CLOUD_LEDGER", r"D:\PokerBotData\cloud\ledger.json"))


def _add_plan_arguments(parser: ArgumentParser) -> None:
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--phase", choices=("pilot", "main", "attackers", "evaluation"), required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--zone", default="us-central1-a")
    parser.add_argument("--service-account", required=True)
    parser.add_argument("--machine-type", default="g2-standard-16")
    parser.add_argument("--container-image", required=True)
    parser.add_argument("--checkpoint-uri", required=True)
    parser.add_argument("--resume-from")
    parser.add_argument("--max-runtime-minutes", type=int, required=True)
    parser.add_argument("--price-usd-hour", type=Decimal)
    parser.add_argument("--price-as-of", help="timezone-aware ISO-8601 timestamp")
    parser.add_argument("--price-source", help="HTTPS page used to verify the complete VM price")
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)


def _parser() -> ArgumentParser:
    parser = ArgumentParser(description="PokerLab fail-closed Google Cloud controller")
    commands = parser.add_subparsers(dest="command", required=True)
    plan = commands.add_parser("plan", help="render a plan and approval hash; never contacts Google Cloud")
    _add_plan_arguments(plan)
    preflight = commands.add_parser("preflight", help="local checks by default; --live adds read-only queries")
    _add_plan_arguments(preflight)
    preflight.add_argument("--live", action="store_true")
    launch_parser = commands.add_parser("launch", help="dry-run unless --execute and all guards are present")
    _add_plan_arguments(launch_parser)
    launch_parser.add_argument("--execute", action="store_true")
    launch_parser.add_argument("--approval-hash")
    price = commands.add_parser("price", help="show cached reference or explicitly query candidate SKUs")
    price.add_argument("--machine-type", default="g2-standard-16")
    price.add_argument("--region", default="us-central1")
    price.add_argument("--description-term", action="append", default=["G2", "Spot"])
    price.add_argument("--live-query", action="store_true")
    terminate_parser = commands.add_parser("terminate", help="render deletion unless explicitly authorized")
    terminate_parser.add_argument("--project", required=True)
    terminate_parser.add_argument("--zone", required=True)
    terminate_parser.add_argument("--run-id", required=True)
    terminate_parser.add_argument("--execute", action="store_true")
    terminate_parser.add_argument("--confirm-run-id")
    terminate_parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    reconcile_parser = commands.add_parser(
        "reconcile", help="describe a registered run and reconcile its fail-closed ledger state"
    )
    reconcile_parser.add_argument("--run-id", required=True)
    reconcile_parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    reconcile_parser.add_argument("--live", action="store_true")
    return parser


def _price(arguments: Namespace) -> PriceAttestation:
    supplied = (arguments.price_usd_hour, arguments.price_as_of, arguments.price_source)
    if any(value is not None for value in supplied):
        if not all(value is not None for value in supplied):
            raise ValueError("price override requires --price-usd-hour, --price-as-of and --price-source together")
        return PriceAttestation(
            machine_type=arguments.machine_type,
            usd_per_hour=arguments.price_usd_hour,
            observed_at=datetime.fromisoformat(arguments.price_as_of),
            source=arguments.price_source,
            reference_only=False,
        )
    return PriceAttestation.from_reference_json(CONFIG_ROOT / "reference_prices.json", arguments.machine_type)


def _job_plan(arguments: Namespace) -> tuple[Any, BudgetPolicy, BudgetLedger]:
    budget = BudgetPolicy.from_json(CONFIG_ROOT / "budget.json")
    machine = MachineProfile.from_json(CONFIG_ROOT / "machine_profiles.json", arguments.machine_type)
    ledger = BudgetLedger(arguments.ledger)
    totals = ledger.totals(arguments.phase)
    plan = create_plan(
        run_id=arguments.run_id,
        phase=arguments.phase,
        project_id=arguments.project,
        zone=arguments.zone,
        service_account=arguments.service_account,
        machine=machine,
        container_image=arguments.container_image,
        checkpoint_uri=arguments.checkpoint_uri,
        resume_from=arguments.resume_from,
        max_runtime_minutes=arguments.max_runtime_minutes,
        price=_price(arguments),
        startup_script=DEFAULT_STARTUP,
        budget=budget,
        phase_spent=totals.phase_spent,
        total_spent=totals.total_spent,
    )
    return plan, budget, ledger


def _print_plan(plan: Any) -> None:
    payload = {
        "dry_run": True,
        "plan": plan.canonical_dict(),
        "approval_hash": plan.approval_hash,
        "gcloud_argv": list(create_instance_args(plan)),
        "gcloud_display": render_args(create_instance_args(plan)),
        "warnings": [
            "No Google Cloud command was executed.",
            "Reference pricing cannot authorize execution; verify and attest a fresh complete VM price.",
            "Spot capacity is not guaranteed and there is no on-demand fallback.",
        ],
    }
    print(json.dumps(payload, indent=2, sort_keys=True))


def main(argv: list[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    if arguments.command == "price":
        if not arguments.live_query:
            quote = PriceAttestation.from_reference_json(
                CONFIG_ROOT / "reference_prices.json", arguments.machine_type
            )
            print(json.dumps({
                "reference_only": True,
                "machine_type": quote.machine_type,
                "usd_per_hour": str(quote.usd_per_hour),
                "as_of": quote.observed_at.isoformat(),
                "source": quote.source,
                "network_called": False,
            }, indent=2))
            return 0
        candidates = query_catalog_candidates(
            region=arguments.region,
            description_terms=arguments.description_term,
        )
        print(json.dumps({
            "candidates_only": True,
            "warning": "SKU candidates are not a complete g2-standard-16 quote; verify the total manually.",
            "items": [
                {**asdict(item), "unit_price_usd": str(item.unit_price_usd) if item.unit_price_usd else None}
                for item in candidates
            ],
        }, indent=2))
        return 0
    if arguments.command == "terminate":
        result = terminate(
            ledger=BudgetLedger(arguments.ledger),
            project_id=arguments.project,
            zone=arguments.zone,
            run_id=arguments.run_id,
            confirm_run_id=arguments.confirm_run_id,
            execute=arguments.execute,
            workspace_root=PACKAGE_ROOT.parent,
        )
        print(json.dumps({
            "executed": result.executed,
            "status": result.status,
            "gcloud_argv": list(result.argv),
            "display": render_args(result.argv),
        }, indent=2))
        return 0
    if arguments.command == "reconcile":
        result = reconcile(
            ledger=BudgetLedger(arguments.ledger),
            run_id=arguments.run_id,
            live=arguments.live,
            workspace_root=PACKAGE_ROOT.parent,
        )
        print(json.dumps({
            "live_query_executed": result.executed,
            "status": result.status,
            "approval_hash": result.approval_hash,
            "gcloud_argv": list(result.argv),
            "display": render_args(result.argv),
        }, indent=2))
        return 0

    plan, budget, ledger = _job_plan(arguments)
    if arguments.command == "plan":
        _print_plan(plan)
        return 0
    if arguments.command == "preflight":
        local = local_preflight(PACKAGE_ROOT.parent)
        reports = [local]
        if arguments.live:
            reports.append(run_live_preflight(plan))
        print(json.dumps({
            "live_queries_executed": bool(arguments.live),
            "passed": all(report.passed for report in reports),
            "checks": [asdict(check) for report in reports for check in report.checks],
        }, indent=2))
        return 0 if all(report.passed for report in reports) else 2
    if arguments.command == "launch":
        result = launch(
            plan,
            budget=budget,
            ledger=ledger,
            workspace_root=PACKAGE_ROOT.parent,
            execute=arguments.execute,
            approval_hash=arguments.approval_hash,
        )
        print(json.dumps({
            "executed": result.executed,
            "approval_hash": result.approval_hash,
            "status": result.status,
            "gcloud_argv": list(result.argv),
            "display": render_args(result.argv),
        }, indent=2))
        return 0
    raise AssertionError("unreachable")


if __name__ == "__main__":
    raise SystemExit(main())
