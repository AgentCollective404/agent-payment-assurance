from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable
from urllib.error import URLError
from urllib.request import Request, urlopen

from .verify import verify_result

DEFAULT_BASE = "https://agent-payment-assurance.apps.grok.bot"

FREE_ROUTES = {
    "verify": ("/v1/vet", 0.0),
    "broken_url": ("/v1/scan", 0.0),
    "source": ("/v1/compatibility", 0.0),
    "compare": ("/v1/drift", 0.0),
}

PAID_ROUTES = {
    "verify": ("/v1/verify", 0.005),
    "broken_url": ("/v1/diagnostics", 0.01),
    "source": ("/v1/verify", 0.005),
    "compare": ("/v1/diagnostics", 0.01),
}


@dataclass
class RecoveryConfig:
    enabled: bool = False
    per_call_limit_usd: float = 0.0
    daily_cap_usd: float = 0.0
    allow_paid: bool = False
    base_url: str = DEFAULT_BASE
    action: str = "verify"
    spent_today_usd: float = 0.0
    spend_day: str = field(default_factory=lambda: datetime.now(timezone.utc).date().isoformat())


Poster = Callable[[str, dict[str, Any]], dict[str, Any]]


def recover_result(
    result: Any,
    *,
    url: str | None = None,
    required_fields: list[str] | None = None,
    schema: dict[str, Any] | None = None,
    recovery: RecoveryConfig | None = None,
    poster: Poster | None = None,
    compare_url: str | None = None,
) -> dict[str, Any]:
    verdict = verify_result(result, required_fields=required_fields, schema=schema)
    if verdict["trusted"]:
        return {"verdict": verdict, "recovery": None}
    config = recovery or RecoveryConfig()
    if not config.enabled:
        return {
            "verdict": verdict,
            "recovery": {"attempted": False, "reason": "Recovery is off until it is explicitly enabled."},
        }
    if config.per_call_limit_usd <= 0 or config.daily_cap_usd <= 0:
        return {
            "verdict": verdict,
            "recovery": {"attempted": False, "reason": "Recovery requires a per-call limit and a daily cap."},
        }
    action = config.action if config.action in FREE_ROUTES else "verify"
    path, price = FREE_ROUTES[action]
    if config.allow_paid:
        path, price = PAID_ROUTES[action]
    if price > config.per_call_limit_usd:
        return {
            "verdict": verdict,
            "recovery": {"attempted": False, "reason": "Per-call spend limit would be exceeded."},
        }
    _roll_day(config)
    if config.spent_today_usd + price > config.daily_cap_usd:
        return {
            "verdict": verdict,
            "recovery": {"attempted": False, "reason": "Daily spend cap would be exceeded."},
        }
    if price > 0 and not config.allow_paid:
        return {
            "verdict": verdict,
            "recovery": {"attempted": False, "reason": "Paid recovery is off."},
        }
    payload: dict[str, Any] = {}
    if url:
        payload["url"] = url
    if action == "compare" and compare_url:
        payload["catalog_url"] = compare_url
    send = poster or _post_json
    try:
        report = send(config.base_url.rstrip("/") + path, payload)
    except (URLError, TimeoutError, ValueError) as error:
        return {
            "verdict": verdict,
            "recovery": {"attempted": True, "ok": False, "reason": str(error), "path": path, "price_usd": price},
        }
    config.spent_today_usd += price
    return {
        "verdict": verdict,
        "recovery": {
            "attempted": True,
            "ok": True,
            "path": path,
            "price_usd": price,
            "paid": price > 0,
            "report": report,
        },
    }


def _roll_day(config: RecoveryConfig) -> None:
    today = datetime.now(timezone.utc).date().isoformat()
    if config.spend_day != today:
        config.spend_day = today
        config.spent_today_usd = 0.0


def _post_json(url: str, payload: dict[str, Any]) -> dict[str, Any]:
    request = Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json", "accept": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=10) as response:
        body = response.read().decode("utf-8")
    parsed = json.loads(body)
    if not isinstance(parsed, dict):
        raise ValueError("Recovery response was not a JSON object")
    return parsed
