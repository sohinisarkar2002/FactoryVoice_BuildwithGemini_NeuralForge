"""Tests for the read-only Enterprise agent tools. Offline: AIMS is an httpx MockTransport; no ADK, no Gemini."""

from datetime import datetime, timedelta, timezone

import httpx
import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.enterprise_agent.tools import (
    ALLOWED_PATHS, AimsReadClient, ReadOnlyViolation, build_tools)

NOW = datetime.now(timezone.utc)
OLD = (NOW - timedelta(days=400)).isoformat()
RECENT = (NOW - timedelta(days=2)).isoformat()

DATA = {
    "/api/orders/incidents": [
        {"incidentType": "MACHINE", "status": "OPEN", "createdAt": RECENT, "machine": {"machineCode": "M-12"},
         "item": None, "reportedBy": {"name": "Secret Name"}, "message": "private free text"},
        {"incidentType": "MACHINE", "status": "RESOLVED", "createdAt": RECENT, "machine": {"machineCode": "M-12"},
         "item": None, "reportedBy": {"name": "Secret Name"}, "message": "private free text"},
        {"incidentType": "SKU", "status": "OPEN", "createdAt": OLD, "machine": None, "item": {"sku": "SKU-1"}},
    ],
    "/api/low-stock-alerts": [{"stockLevel": 3, "reorderPoint": 10, "item": {"sku": "SKU-9", "name": "Bolt"}}] * 30,
    "/api/rma": [{"status": "PENDING_INSPECTION", "createdAt": RECENT, "item": {"sku": "SKU-2"},
                  "reportedBy": {"name": "Secret Name"}}],
    "/api/orders/pipeline-status": {"pendingWithAdmin": 4},
    "/api/cycle-counts": [
        {"id": "c1", "status": "SUBMITTED", "physicalCount": 12, "createdAt": RECENT, "item": {"sku": "SKU-3"}},
        {"id": "c2", "status": "APPROVED", "physicalCount": 5, "createdAt": RECENT, "item": {"sku": "SKU-4"}},
    ],
}


class FakeAims:
    def __init__(self, fail_with=None):
        self.requests = []
        self.fail_with = fail_with

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append((request.method, request.url.path, request.headers.get("authorization")))
        if self.fail_with:
            return httpx.Response(self.fail_with, json={"message": "secret upstream detail"})
        return httpx.Response(200, json=DATA[request.url.path])


def make(fail_with=None):
    aims = FakeAims(fail_with)
    http = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(aims.handle))
    return aims, AimsReadClient(base_url="http://aims.test", token="jwt", client=http)


def test_every_tool_only_sends_get_requests_to_allowlisted_paths():
    aims, client = make()
    for tool in build_tools(client).values():
        tool()
    assert aims.requests, "tools made no requests"
    assert {method for method, _, _ in aims.requests} == {"GET"}
    assert {path for _, path, _ in aims.requests} <= ALLOWED_PATHS
    assert all(auth == "Bearer jwt" for _, _, auth in aims.requests)


def test_no_tool_name_suggests_a_write():
    names = " ".join(build_tools(make()[1]))
    for verb in ("create", "update", "delete", "approve", "reject", "submit", "confirm", "resolve", "write"):
        assert verb not in names


@pytest.mark.parametrize("path", ["/api/items/1", "/api/auth/login", "/api/cycle-counts/abc/review", "https://evil.test/x"])
def test_paths_outside_the_allowlist_are_refused_before_any_request(path):
    aims, client = make()
    with pytest.raises(ReadOnlyViolation):
        client.get(path)
    assert aims.requests == []


def test_client_exposes_no_write_method():
    _, client = make()
    assert not any(hasattr(client, name) for name in ("post", "put", "patch", "delete", "request"))


def test_incident_summary_filters_by_window_and_returns_no_personal_data():
    _, client = make()
    result = build_tools(client)["get_incident_summary"](days=30)
    assert result["total"] == 2 and result["byStatus"] == {"OPEN": 1, "RESOLVED": 1}
    assert result["topMachines"] == [{"label": "M-12", "count": 2}]
    assert "Secret Name" not in str(result) and "private free text" not in str(result)


def test_row_limits_are_clamped():
    _, client = make()
    tools = build_tools(client)
    assert len(tools["get_low_stock_alerts"](limit=500)["items"]) == 20
    assert len(tools["get_low_stock_alerts"](limit=-3)["items"]) == 1
    assert tools["get_incident_summary"](days="not a number")["days"] == 30


def test_cycle_counts_listing_never_includes_system_stock_or_variance():
    aims, client = make()
    result = build_tools(client)["get_cycle_counts_awaiting_review"]()
    assert result["awaitingReview"] == 1 and result["counts"][0]["sku"] == "SKU-3"
    assert "systemCount" not in str(result) and "variance" not in str(result)


@pytest.mark.parametrize("status", [401, 403, 500])
def test_aims_refusal_is_reported_without_leaking_upstream_detail_or_the_token(status):
    _, client = make(fail_with=status)
    for tool in build_tools(client).values():
        result = tool()
        assert result["status"] == "ERROR" and str(status) in result["message"]
        assert "secret upstream detail" not in str(result) and "jwt" not in str(result)


def test_missing_configuration_fails_closed(monkeypatch):
    monkeypatch.delenv("AIMS_BASE_URL", raising=False)
    monkeypatch.delenv("AIMS_AGENT_EMAIL", raising=False)
    monkeypatch.delenv("AIMS_AGENT_PASSWORD", raising=False)
    with pytest.raises(ValueError):
        AimsReadClient()
    with pytest.raises(ValueError):
        AimsReadClient(base_url="http://aims.test")

def _login_client(login_status=200, expire_first_token=False):
    calls = {"login": 0, "get": []}

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            calls["login"] += 1
            assert request.method == "POST"
            if login_status != 200:
                return httpx.Response(login_status, json={"message": "Invalid credentials"})
            return httpx.Response(200, json={"token": f"jwt-{calls['login']}"})
        calls["get"].append(request.headers.get("authorization"))
        if expire_first_token and request.headers.get("authorization") == "Bearer jwt-1":
            return httpx.Response(403, json={"message": "expired"})
        return httpx.Response(200, json=DATA[request.url.path])

    http = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(handle))
    client = AimsReadClient(base_url="http://aims.test", email="agent@x", password="pw-secret", client=http)
    return calls, client


def test_agent_signs_in_with_its_own_account_and_keeps_the_token_in_memory_only():
    calls, client = _login_client()
    build_tools(client)["get_incident_summary"]()
    build_tools(client)["get_low_stock_alerts"]()
    assert calls["login"] == 1, "token is reused, not requested per call"
    assert set(calls["get"]) == {"Bearer jwt-1"}


def test_expired_token_triggers_exactly_one_new_sign_in():
    calls, client = _login_client(expire_first_token=True)
    result = build_tools(client)["get_incident_summary"]()
    assert result.get("status") != "ERROR"
    assert calls["login"] == 2 and calls["get"] == ["Bearer jwt-1", "Bearer jwt-2"]


def test_failed_sign_in_is_reported_without_the_password():
    _, client = _login_client(login_status=401)
    for tool in build_tools(client).values():
        result = tool()
        assert result["status"] == "ERROR" and "pw-secret" not in str(result) and "agent@x" not in str(result)


def test_password_alone_or_email_alone_fails_closed(monkeypatch):
    for name in ("AIMS_AGENT_EMAIL", "AIMS_AGENT_PASSWORD"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValueError):
        AimsReadClient(base_url="http://aims.test", email="agent@x")
    with pytest.raises(ValueError):
        AimsReadClient(base_url="http://aims.test", password="pw")
