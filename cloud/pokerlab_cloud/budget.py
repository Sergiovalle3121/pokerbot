from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_UP
from pathlib import Path
from typing import Mapping
import json


class BudgetViolation(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class BudgetPolicy:
    phases: Mapping[str, Decimal]
    reserve: Decimal
    total_cap: Decimal

    def __post_init__(self) -> None:
        if any(value <= 0 for value in self.phases.values()) or self.reserve < 0:
            raise ValueError("phase budgets must be positive and reserve cannot be negative")
        if sum(self.phases.values(), self.reserve) != self.total_cap:
            raise ValueError("phase budgets plus reserve must equal the hard total cap")

    @classmethod
    def from_json(cls, path: str | Path) -> "BudgetPolicy":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls(
            phases={name: Decimal(str(amount)) for name, amount in data["phases_usd"].items()},
            reserve=Decimal(str(data["reserve_usd"])),
            total_cap=Decimal(str(data["total_cap_usd"])),
        )

    def phase_cap(self, phase: str) -> Decimal:
        try:
            return self.phases[phase]
        except KeyError as exc:
            raise BudgetViolation(f"unknown budget phase: {phase}") from exc

    def check(
        self,
        *,
        phase: str,
        maximum_cost: Decimal,
        phase_spent: Decimal = Decimal("0"),
        total_spent: Decimal = Decimal("0"),
    ) -> None:
        if maximum_cost <= 0:
            raise BudgetViolation("maximum job cost must be positive")
        if phase_spent + maximum_cost > self.phase_cap(phase):
            raise BudgetViolation(
                f"phase {phase!r} would reach ${phase_spent + maximum_cost}, above ${self.phase_cap(phase)}"
            )
        # Reserve is deliberately not spendable by a training launch.
        spendable_total = self.total_cap - self.reserve
        if total_spent + maximum_cost > spendable_total:
            raise BudgetViolation(
                f"training would reach ${total_spent + maximum_cost}, above spendable cap ${spendable_total}"
            )


def bounded_cost(hourly_price: Decimal, runtime_minutes: int) -> Decimal:
    if hourly_price <= 0 or runtime_minutes <= 0:
        raise BudgetViolation("price and runtime must be positive")
    cost = hourly_price * Decimal(runtime_minutes) / Decimal(60)
    return cost.quantize(Decimal("0.01"), rounding=ROUND_UP)

