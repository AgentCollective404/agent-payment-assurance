import urllib.request

from agent_assurance import RecoveryConfig, recover_result


FAILED = {"status": 500, "body": {}}


def test_recovery_stays_off_by_default() -> None:
    calls: list[str] = []

    def poster(url: str, payload: dict) -> dict:
        calls.append(url)
        return {"ok": True}

    out = recover_result(FAILED, url="https://example.com/paid", poster=poster)
    assert out["verdict"]["trusted"] is False
    assert out["recovery"]["attempted"] is False
    assert calls == []


def test_default_recovery_does_not_call_the_network(monkeypatch) -> None:
    def blocked(*_args, **_kwargs):
        raise AssertionError("recovery must stay off by default")

    monkeypatch.setattr(urllib.request, "urlopen", blocked)
    out = recover_result(FAILED, url="https://example.com/customer")
    assert out["recovery"]["attempted"] is False


def test_recovery_requires_limits_and_never_pays_without_allow_paid() -> None:
    calls: list[tuple[str, dict]] = []

    def poster(url: str, payload: dict) -> dict:
        calls.append((url, payload))
        return {"well_formed": True}

    missing_limits = recover_result(
        FAILED,
        url="https://example.com/paid",
        recovery=RecoveryConfig(enabled=True),
        poster=poster,
    )
    assert missing_limits["recovery"]["attempted"] is False
    assert calls == []

    free = recover_result(
        FAILED,
        url="https://example.com/paid",
        recovery=RecoveryConfig(enabled=True, per_call_limit_usd=0.01, daily_cap_usd=0.05),
        poster=poster,
    )
    assert free["recovery"]["attempted"] is True
    assert free["recovery"]["paid"] is False
    assert free["recovery"]["path"] == "/v1/vet"
    assert calls[0][0].endswith("/v1/vet")


def test_paid_recovery_enforces_client_side_limits() -> None:
    calls: list[str] = []

    def poster(url: str, payload: dict) -> dict:
        calls.append(url)
        return {"ok": True}

    too_small = recover_result(
        FAILED,
        url="https://example.com/paid",
        recovery=RecoveryConfig(
            enabled=True,
            allow_paid=True,
            per_call_limit_usd=0.001,
            daily_cap_usd=1,
        ),
        poster=poster,
    )
    assert too_small["recovery"]["attempted"] is False
    assert calls == []

    config = RecoveryConfig(
        enabled=True,
        allow_paid=True,
        per_call_limit_usd=0.01,
        daily_cap_usd=0.005,
    )
    first = recover_result(FAILED, url="https://example.com/paid", recovery=config, poster=poster)
    assert first["recovery"]["paid"] is True
    second = recover_result(FAILED, url="https://example.com/paid", recovery=config, poster=poster)
    assert second["recovery"]["attempted"] is False
    assert "Daily spend cap" in second["recovery"]["reason"]
    assert len(calls) == 1
