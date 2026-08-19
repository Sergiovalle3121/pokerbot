from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Iterable
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import json
import subprocess

COMPUTE_ENGINE_SERVICE_ID = "6F81-5844-456A"
CATALOG_URL = f"https://cloudbilling.googleapis.com/v1/services/{COMPUTE_ENGINE_SERVICE_ID}/skus"


@dataclass(frozen=True, slots=True)
class PriceAttestation:
    machine_type: str
    usd_per_hour: Decimal
    observed_at: datetime
    source: str
    reference_only: bool = False

    def __post_init__(self) -> None:
        if self.usd_per_hour <= 0:
            raise ValueError("hourly price must be positive")
        if self.observed_at.tzinfo is None:
            raise ValueError("price timestamp must include a timezone")
        if not self.source.startswith("https://"):
            raise ValueError("price source must be an HTTPS URL")

    def require_fresh(self, now: datetime | None = None, maximum_age_hours: int = 24) -> None:
        now = now or datetime.now(timezone.utc)
        age_seconds = (now.astimezone(timezone.utc) - self.observed_at.astimezone(timezone.utc)).total_seconds()
        if self.reference_only:
            raise ValueError("reference prices cannot authorize execution; provide a fresh attestation")
        if age_seconds < -300 or age_seconds > maximum_age_hours * 3600:
            raise ValueError(f"price attestation must be no older than {maximum_age_hours} hours")

    @classmethod
    def from_reference_json(cls, path: str | Path, machine_type: str) -> "PriceAttestation":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        quote = data["machines"][machine_type]
        return cls(
            machine_type=machine_type,
            usd_per_hour=Decimal(str(quote["usd_per_hour"])),
            observed_at=datetime.fromisoformat(quote["as_of"]),
            source=str(quote["source"]),
            reference_only=True,
        )


@dataclass(frozen=True, slots=True)
class CatalogCandidate:
    sku_name: str
    description: str
    service_regions: tuple[str, ...]
    usage_unit: str
    unit_price_usd: Decimal | None


def _unit_price(pricing_info: list[dict[str, Any]]) -> tuple[str, Decimal | None]:
    if not pricing_info:
        return "", None
    expression = pricing_info[-1].get("pricingExpression", {})
    rates = expression.get("tieredRates", [])
    if not rates:
        return str(expression.get("usageUnit", "")), None
    units = rates[0].get("unitPrice", {})
    price = Decimal(str(units.get("units", 0))) + Decimal(str(units.get("nanos", 0))) / Decimal(1_000_000_000)
    return str(expression.get("usageUnit", "")), price


def query_catalog_candidates(
    *,
    region: str,
    description_terms: Iterable[str],
    token_provider: Callable[[], str] | None = None,
    opener: Callable[..., Any] = urlopen,
) -> tuple[CatalogCandidate, ...]:
    """Read-only Cloud Billing Catalog query; callers must explicitly invoke it.

    Individual SKU prices are diagnostic candidates, not a trusted composite
    machine quote. A human must verify the complete VM price and attest it.
    """
    terms = tuple(term.casefold() for term in description_terms)
    if not terms:
        raise ValueError("at least one SKU description term is required")
    if token_provider is None:
        def token_provider() -> str:
            result = subprocess.run(
                ["gcloud", "auth", "print-access-token"],
                check=True,
                capture_output=True,
                text=True,
                shell=False,
            )
            return result.stdout.strip()
    token = token_provider()
    if not token:
        raise RuntimeError("gcloud returned an empty access token")
    page_token = ""
    candidates: list[CatalogCandidate] = []
    while True:
        parameters = {"currencyCode": "USD", "pageSize": "5000"}
        if page_token:
            parameters["pageToken"] = page_token
        request = Request(
            f"{CATALOG_URL}?{urlencode(parameters)}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        )
        with opener(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
        for sku in payload.get("skus", []):
            description = str(sku.get("description", ""))
            regions = tuple(str(item) for item in sku.get("serviceRegions", ()))
            if not all(term in description.casefold() for term in terms):
                continue
            if region not in regions and "global" not in regions:
                continue
            usage_unit, price = _unit_price(sku.get("pricingInfo", []))
            candidates.append(
                CatalogCandidate(str(sku.get("name", "")), description, regions, usage_unit, price)
            )
        page_token = str(payload.get("nextPageToken", ""))
        if not page_token:
            break
    return tuple(candidates)

