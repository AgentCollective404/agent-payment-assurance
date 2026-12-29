# agent-assurance

Use this when a Python agent is about to act on a tool or API result and you want a local trust verdict first.

The default path makes **no network calls**. It checks HTTP status, JSON, required fields, unexpected empty values, and an optional JSON Schema, then returns `{trusted, checks, problems}`.

Optional recovery is off until you pass `RecoveryConfig(enabled=True, per_call_limit_usd=..., daily_cap_usd=...)`. Paid routes stay unused unless `allow_paid=True` as well. Spend limits are enforced in this client.

```python
from agent_assurance import verify_result

verdict = verify_result(
    {"status": 200, "body": {"price": "12.00", "currency": "USD"}},
    required_fields=["price", "currency"],
    schema={"type": "object", "required": ["price"], "properties": {"price": {"type": "string"}}},
)
```

This package is prepared for PyPI and is not published.
