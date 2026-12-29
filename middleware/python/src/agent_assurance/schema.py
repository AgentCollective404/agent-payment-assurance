from __future__ import annotations

from typing import Any


def validate_schema(value: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    problems: list[str] = []
    expected = schema.get("type")
    if expected and not _matches_type(value, expected):
        problems.append(f"{path} expected type {expected}")
        return problems
    if "enum" in schema and value not in schema["enum"]:
        problems.append(f"{path} is not one of the allowed values")
    if expected == "object" or (expected is None and isinstance(value, dict)):
        if not isinstance(value, dict):
            return problems
        for field in schema.get("required", []):
            if field not in value:
                problems.append(f"Missing required field: {field}")
        properties = schema.get("properties", {})
        for key, child in properties.items():
            if key in value:
                problems.extend(validate_schema(value[key], child, f"{path}.{key}"))
        if schema.get("additionalProperties") is False:
            extra = sorted(set(value) - set(properties))
            for key in extra:
                problems.append(f"Unexpected field: {key}")
    if expected == "array" or (expected is None and isinstance(value, list)):
        if isinstance(value, list) and isinstance(schema.get("items"), dict):
            for index, item in enumerate(value):
                problems.extend(validate_schema(item, schema["items"], f"{path}[{index}]"))
    return problems


def _matches_type(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    return True
