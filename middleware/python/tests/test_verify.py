import os
import socket
import urllib.request

from agent_assurance import verify_result, wrap_result


def test_trusted_result() -> None:
    verdict = verify_result(
        {"status": 200, "body": {"price": "12.00", "currency": "USD"}},
        required_fields=["price", "currency"],
        schema={"type": "object", "required": ["price"], "properties": {"price": {"type": "string"}}},
    )
    assert verdict["trusted"] is True
    assert verdict["problems"] == []
    assert "json_schema" in verdict["checks"]


def test_missing_field_and_error_status() -> None:
    verdict = verify_result(
        {"status": 502, "body": {"currency": "USD"}},
        required_fields=["price"],
    )
    assert verdict["trusted"] is False
    assert "HTTP status 502 is an error" in verdict["problems"]
    assert "Missing required field: price" in verdict["problems"]


def test_invalid_json_and_empty_value() -> None:
    broken = verify_result({"status": 200, "body": "{not-json"})
    assert broken["trusted"] is False
    assert "Result body is not valid JSON" in broken["problems"]

    empty = verify_result(
        {"status": 200, "body": {"price": ""}},
        required_fields=["price"],
    )
    assert empty["trusted"] is False
    assert "Unexpected empty value: price" in empty["problems"]


def test_wrap_result_returns_original_and_verdict() -> None:
    wrapped = wrap_result(lambda: {"status": 200, "body": {"ok": True}}, required_fields=["ok"])
    out = wrapped()
    assert out["result"]["body"]["ok"] is True
    assert out["verdict"]["trusted"] is True


def test_local_checks_make_no_network_calls_and_need_no_account(monkeypatch) -> None:
    def blocked(*_args, **_kwargs):
        raise AssertionError("local checks must not open a network connection")

    monkeypatch.setattr(urllib.request, "urlopen", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket.socket, "connect", blocked)
    for name in ("AGENT_ASSURANCE_API_KEY", "API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(name, raising=False)

    customer = {"status": 200, "body": {"account": "cust_123", "token": "secret-token", "price": "9.00"}}
    verdict = verify_result(
        customer,
        required_fields=["account", "price"],
        schema={"type": "object", "required": ["price"], "properties": {"price": {"type": "string"}}},
    )
    assert verdict["trusted"] is True
    assert "secret-token" not in str(verdict)
    assert os.environ.get("AGENT_ASSURANCE_API_KEY") is None
