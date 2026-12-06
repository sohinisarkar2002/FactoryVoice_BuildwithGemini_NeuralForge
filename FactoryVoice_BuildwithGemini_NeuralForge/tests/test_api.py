"""REST layer + adapter, exercised through FastAPI's TestClient (no network, no Gemini)."""

import pytest
from fastapi.testclient import TestClient

import FactoryVoice_BuildwithGemini_NeuralForge.backend.main as api
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_adapter import RestCmmsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_service import MockCmms


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(api, "cmms", MockCmms(tmp_path / "api.db"))
    return TestClient(api.app)


def body(**kw):
    return {"machine_id": "M-12", "description": "overheating and unusual noise",
            "categories": ["OVERHEATING"], "reported_operating_state": "RUNNING", **kw}


def test_lookup_status_codes(client):
    assert client.get("/machines/M-12").status_code == 200
    assert client.get("/machines/M-99").status_code == 404


def test_create_requires_idempotency_key_and_confirmation_and_is_idempotent(client):
    prep = client.post("/work-orders/prepare", json=body()).json()
    assert prep["status"] == "PREPARED"
    payload = {**prep["proposal"], "confirmation_token": prep["confirmation_token"]}

    assert client.post("/work-orders", json=payload).status_code == 422  # no Idempotency-Key
    assert client.post("/work-orders", json={**payload, "confirmation_token": "bad"},
                       headers={"Idempotency-Key": "key-http-001"}).status_code == 403

    first = client.post("/work-orders", json=payload, headers={"Idempotency-Key": "key-http-001"})
    again = client.post("/work-orders", json=payload, headers={"Idempotency-Key": "key-http-001"})
    assert first.status_code == 201 and first.json()["status"] == "CREATED"
    assert again.status_code == 200 and again.json()["work_order_id"] == first.json()["work_order_id"]
    assert len(client.get("/work-orders").json()) == 4


def test_duplicate_returns_409(client):
    prep = client.post("/work-orders/prepare", json=body(machine_id="M-101", categories=["OVERHEATING"])).json()
    r = client.post("/work-orders", json={**prep["proposal"], "confirmation_token": prep["confirmation_token"]},
                    headers={"Idempotency-Key": "key-http-002"})
    assert r.status_code == 409 and r.json()["status"] == "DUPLICATE_FOUND"


def test_decision_and_metrics_endpoints(client):
    prep = client.post("/work-orders/prepare", json=body(categories=["SMOKE_OR_BURNING"])).json()
    created = client.post("/work-orders", json={**prep["proposal"], "confirmation_token": prep["confirmation_token"]},
                          headers={"Idempotency-Key": "key-http-003"}).json()
    assert created["work_order"]["state"] == "PENDING_APPROVAL"
    ref = created["work_order_id"]
    assert client.post(f"/work-orders/{ref}/decision", json={"decision": "APPROVE"}).json()["work_order"]["state"] == "OPEN"
    m = client.get("/metrics").json()
    assert m["created"] == 1 and m["approvals_requested"] == 1


def test_rest_adapter_end_to_end_and_failure_is_error_not_success(client):
    adapter = RestCmmsAdapter(base_url="http://testserver", client=client)
    assert adapter.lookup_machine("M-12")["status"] == "VERIFIED"
    assert adapter.lookup_machine("M-99")["status"] == "NOT_FOUND"
    prep = adapter.prepare_work_order(body())
    res = adapter.create_work_order(prep["proposal"], "key-adapter-001", prep["confirmation_token"], "operator", "Hindi")
    assert res["status"] == "CREATED"

    dead = RestCmmsAdapter(base_url="http://127.0.0.1:9", timeout=0.5)
    assert dead.lookup_machine("M-12")["status"] == "ERROR"
    assert dead.create_work_order(prep["proposal"], "key-adapter-002", "x")["status"] == "ERROR"
