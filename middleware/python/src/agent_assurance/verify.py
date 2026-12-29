from __future__ import annotations

import json
from typing import Any, Callable

from .schema import validate_schema

JsonDict = dict[str, Any]


def verify_result(
    result: Any,
    *,
    required_fields: list[str] | None = None,
    schema: dict[str, Any] | None = None,
    allow_empty: bool = False,
) -> JsonDict:
    checks: list[str] = []
    problems: list[str] = []
    status = _status_of(result)
    body = _body_of(result)

    checks.append("http_status")
    if status is not None and not (200 <= status < 300):
        problems.append(f"HTTP status {status} is an error")

    checks.append("valid_json")
    parsed, json_problem = _parse_json(body)
    if json_problem:
        problems.append(json_problem)

    payload = parsed if parsed is not None else body
    fields = required_fields or []
    if fields:
        checks.append("required_fields")
        if not isinstance(payload, dict):
            problems.append("Result body is not an object, so required fields cannot be checked")
        else:
            for field in fields:
                if field not in payload:
                    problems.append(f"Missing required field: {field}")

    checks.append("unexpected_empty")
    if not allow_empty and _is_empty(payload):
        problems.append("Unexpected empty result")
    elif not allow_empty and isinstance(payload, dict):
        for field in fields:
            if field in payload and _is_empty(payload[field]):
                problems.append(f"Unexpected empty value: {field}")

    if schema is not None:
        checks.append("json_schema")
        if payload is None:
            problems.append("JSON Schema validation needs a parsed body")
        else:
            problems.extend(validate_schema(payload, schema))

    return {"trusted": len(problems) == 0, "checks": checks, "problems": problems}


def wrap_result(
    fn: Callable[..., Any],
    *,
    required_fields: list[str] | None = None,
    schema: dict[str, Any] | None = None,
    allow_empty: bool = False,
) -> Callable[..., JsonDict]:
    def wrapped(*args: Any, **kwargs: Any) -> JsonDict:
        result = fn(*args, **kwargs)
        verdict = verify_result(
            result,
            required_fields=required_fields,
            schema=schema,
            allow_empty=allow_empty,
        )
        return {"result": result, "verdict": verdict}

    return wrapped


def _status_of(result: Any) -> int | None:
    if isinstance(result, dict):
        for key in ("status", "status_code", "statusCode", "http_status"):
            value = result.get(key)
            if isinstance(value, int):
                return value
    return None


def _body_of(result: Any) -> Any:
    if isinstance(result, dict):
        for key in ("body", "json", "data", "content"):
            if key in result:
                return result[key]
    return result


def _parse_json(body: Any) -> tuple[Any, str | None]:
    if isinstance(body, (dict, list, int, float, bool)) or body is None:
        return body, None
    if isinstance(body, str):
        text = body.strip()
        if not text:
            return body, None
        try:
            return json.loads(text), None
        except json.JSONDecodeError:
            if text[:1] in "{[":
                return None, "Result body is not valid JSON"
            return body, None
    return body, None


def _is_empty(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip() == "":
        return True
    if isinstance(value, (list, dict, tuple, set)) and len(value) == 0:
        return True
    return False
