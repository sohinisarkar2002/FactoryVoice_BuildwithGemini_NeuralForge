import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.aims_adapter import AimsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.security import configured_origin, is_allowed_factoryvoice_origin


@pytest.fixture()
def adapter():
    calls = []

    def handle(request):
        calls.append(request)
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"role": "VIEWER"})
        if request.url.path == "/api/orders/machines/M102":
            return httpx.Response(200, json={
                "status": "VERIFIED",
                "machine": {
                    "id": "machine-id",
                    "machine_id": "M102",
                    "machine_name": "Conveyor",
                    "location": "Aisle 2",
                },
            })
        if request.url.path == "/api/items/voice-lookup":
            return httpx.Response(200, json={
                "id": "item-id",
                "sku": "SKU-22",
                "name": "Packing tape",
                "stockLevel": 18,
                "aisle": "A2",
                "rack": "R4",
                "bin": "B12",
                "reorderPoint": 8,
                "unitCost": 42.5,
                "preferredSupplier": {"name": "Private supplier"},
            })
        if request.url.path == "/api/orders/incidents/mine":
            return httpx.Response(200, json=[{
                "id": "own-incident",
                "incidentType": "SKU",
                "item": {"sku": "SKU-22"},
                "status": "IN_PROGRESS",
                "createdAt": "2026-12-07T10:00:00Z",
                "resolutionHistory": [{"action": "MANAGER_MARKED_RESOLVED", "at": "2026-12-07T11:00:00Z", "note": "private note"}],
                "message": "private incident description",
                "reportedBy": {"name": "private reporter"},
            }])
        if request.url.path == "/api/orders/incidents/open":
            return httpx.Response(200, json=[{
                "id": "existing-incident",
                "message": "Conveyor overheating",
                "status": "IN_PROGRESS",
                "resolutionNote": "Technician assigned",
                "aiSummary": "Categories: OVERHEATING. Operating state reported: UNKNOWN.",
            }])
        if request.url.path == "/api/orders/incidents" and request.method == "POST":
            return httpx.Response(201, json={"id": f"incident-{len(calls)}", "status": "PENDING_REVIEW"})
        if request.url.path == "/api/rma" and request.method == "POST":
            return httpx.Response(201, json={"id": "return-request-1", "status": "PENDING_INSPECTION"})
        if request.url.path == "/api/cycle-counts" and request.method == "POST":
            return httpx.Response(201, json={"id": "cycle-count-1", "status": "SUBMITTED"})
        if request.url.path == "/api/rma" and request.method == "GET":
            return httpx.Response(200, json=[{
                "id": "own-return",
                "status": "PENDING_INSPECTION",
                "quantity": 2,
                "createdAt": "2026-12-07T10:00:00Z",
                "item": {"sku": "SKU-22", "name": "Packing tape"},
                "reason": "private return details",
                "reportedBy": {"name": "private reporter"},
            }])
        return httpx.Response(404, json={"message": "Not found"})

    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(handle),
    )
    instance = AimsAdapter(
        base_url="http://aims.test",
        token="viewer-jwt",
        confirmation_secret="test-confirmation-secret",
        client=client,
    )
    instance.calls = calls
    return instance


def test_factoryvoice_adapter_uses_the_supplied_aims_jwt(adapter):
    assert adapter.validate_session()["status"] == "OK"
    assert adapter.calls[0].url.path == "/api/auth/me"
    assert adapter.calls[0].headers["authorization"] == "Bearer viewer-jwt"


def test_manager_adapter_requires_a_backend_verified_manager_role():
    role = {"value": "MANAGER"}
    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"role": role["value"]})),
    )
    manager = AimsAdapter(
        base_url="http://aims.test", token="manager-jwt", confirmation_secret="test-secret",
        expected_role="MANAGER", client=client,
    )
    assert manager.validate_session() == {"status": "OK", "role": "MANAGER"}
    role["value"] = "VIEWER"
    assert manager.validate_session()["status"] == "ERROR"


def test_manager_incident_queries_use_authoritative_records_and_minimize_personal_data():
    incident = {
        "id": "3d5e0ae1-3e7d-4d55-89f0-05fe8602c381",
        "incidentType": "SKU", "status": "PENDING_REVIEW",
        "item": {"sku": "SKU-22", "name": "Packing tape", "unitCost": 42},
        "reportedBy": {"id": "private-user-id", "name": "A. Operator", "email": "private@example.test"},
        "message": "Please replenish 12 units", "aiSummary": "Categories: LOW_STOCK. Operating state reported: UNKNOWN.",
        "createdAt": "2026-12-06T23:30:00Z", "resolutionHistory": [],
    }
    def handle(request):
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"role": "MANAGER"})
        if request.url.path == "/api/orders/incidents":
            return httpx.Response(200, json=[incident])
        return httpx.Response(404, json={"message": "Not found"})

    client = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(handle))
    manager = AimsAdapter(base_url="http://aims.test", token="manager-jwt", confirmation_secret="test-secret",
                          expected_role="MANAGER", client=client)
    result = manager.get_manager_incidents(replenishment_only=True, start_date="2026-12-06")
    assert result["status"] == "OK"
    assert result["matched_count"] == 1
    assert result["incidents"][0]["reported_by"] == "A. Operator"
    assert result["incidents"][0]["target"]["identifier"] == "SKU-22"
    assert "email" not in result["incidents"][0]
    assert "private-user-id" not in json.dumps(result)
    assert manager.get_manager_incident(incident["id"])["incident"]["resolution_history"] == []
    assert manager.get_manager_incident("not-an-id")["status"] == "VALIDATION_ERROR"


def test_rejected_aims_jwt_does_not_fall_back_to_service_credentials():
    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(403, json={"message": "Invalid or expired token"})
        ),
    )
    adapter = AimsAdapter(
        base_url="http://aims.test",
        token="expired-jwt",
        confirmation_secret="test-confirmation-secret",
        client=client,
    )
    assert adapter.validate_session()["status"] == "ERROR"


def test_factoryvoice_requires_a_viewer_role():
    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"role": "ADMIN"})
        ),
    )
    adapter = AimsAdapter(
        base_url="http://aims.test",
        token="admin-jwt",
        confirmation_secret="test-confirmation-secret",
        client=client,
    )
    assert adapter.validate_session()["status"] == "ERROR"


def test_factoryvoice_revalidates_aims_session_before_each_operation():
    calls = []

    def handle(request):
        calls.append(request.url.path)
        if request.url.path == "/api/auth/me":
            return httpx.Response(403, json={"message": "Session revoked"})
        return httpx.Response(201, json={"id": "should-not-be-created"})

    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(handle),
    )
    adapter = AimsAdapter(
        base_url="http://aims.test",
        token="viewer-jwt",
        confirmation_secret="test-confirmation-secret",
        client=client,
    )

    result = adapter._request("POST", "/api/orders/incidents", json={"message": "issue"})

    assert result["http_status"] == 403
    assert calls == ["/api/auth/me"]


@pytest.mark.parametrize(
    ("origin", "expected"),
    [
        ("http://localhost:8000", True),
        (None, False),
        ("", False),
        ("http://attacker.test", False),
        ("http://localhost:8000.evil.test", False),
    ],
)
def test_factoryvoice_websocket_origin_must_match_exactly(origin, expected):
    assert is_allowed_factoryvoice_origin(origin, "http://localhost:8000") is expected


@pytest.mark.parametrize(
    ("value", "default", "expected"),
    [
        ("http://aims.test", "http://localhost:5173", "http://aims.test"),
        ("", "http://localhost:5173", "http://localhost:5173"),
        (None, "http://localhost:5173", "http://localhost:5173"),
        ("http://aims.test/", "http://localhost:5173", "http://aims.test"),
    ],
)
def test_origin_configuration_uses_default_for_empty_values(value, default, expected):
    assert configured_origin(value, default) == expected


def test_duplicate_lookup_is_targeted_and_includes_resolution(adapter):
    adapter.lookup_machine("M102")
    result = adapter.find_open_incidents(
        "MACHINE",
        "M102",
        ["OVERHEATING"],
        "Conveyor overheating",
    )
    request = next(call for call in adapter.calls if call.url.path == "/api/orders/incidents/open")
    assert request.url.params["incidentType"] == "MACHINE"
    assert request.url.params["machineId"] == "machine-id"
    assert result["status"] == "MATCHES_FOUND"
    assert result["matches"][0]["resolution"] == "Technician assigned"


def test_location_duplicate_lookup_filters_by_the_exact_warehouse_location(adapter):
    location = "Aisle 4, Rack B, Bin 12"
    adapter.find_open_incidents("LOCATION", location, ["OTHER"], "damaged shelf")

    request = next(call for call in adapter.calls if call.url.path == "/api/orders/incidents/open")
    assert request.url.params["incidentType"] == "LOCATION"
    assert request.url.params["warehouseLocation"] == location


def test_history_analytics_returns_aggregates_without_reporter_or_description_data():
    now = datetime.now(timezone.utc)
    incidents = [
        {
            "incidentType": "MACHINE",
            "status": "IN_PROGRESS",
            "operatorLanguage": "Hindi",
            "machine": {"machineCode": "M-102"},
            "createdAt": now.isoformat(),
            "aiSummary": "Categories: OVERHEATING. Operating state reported: STOPPED.",
            "message": "Private machine report",
            "reportedBy": {"name": "Private operator"},
        },
        {
            "incidentType": "MACHINE",
            "status": "PENDING_REVIEW",
            "machine": {"machineCode": "M-102"},
            "createdAt": (now - timedelta(days=4)).isoformat(),
            "aiSummary": "Categories: OVERHEATING. Operating state reported: RUNNING.",
            "message": "Another private report",
            "reportedBy": {"name": "Another operator"},
        },
        {
            "incidentType": "SKU",
            "status": "RESOLVED",
            "operatorLanguage": "Bengali",
            "item": {"sku": "SKU-22"},
            "createdAt": (now - timedelta(days=35)).isoformat(),
            "message": "Description: damaged package\nFault categories: LEAK",
            "reportedBy": {"name": "Third operator"},
        },
    ]

    def handle(request):
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"role": "VIEWER"})
        if request.url.path == "/api/orders/incidents" and request.method == "GET":
            return httpx.Response(200, json=incidents)
        return httpx.Response(404, json={"message": "Not found"})

    client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(handle),
    )
    adapter = AimsAdapter(
        base_url="http://aims.test",
        token="viewer-jwt",
        confirmation_secret="test-confirmation-secret",
        client=client,
    )

    result = adapter.get_incident_analytics()

    assert result["status"] == "OK"
    assert result["total_incidents"] == 3
    assert result["by_type"] == {"MACHINE": 2, "SKU": 1}
    assert result["by_operator_language"] == {
        "Bengali": 1,
        "Hindi": 1,
        "UNKNOWN": 1,
    }
    assert result["repeated_machines"] == [{"identifier": "M-102", "count": 2}]
    assert result["fault_categories"][0] == {"name": "OVERHEATING", "count": 2}
    assert result["open_age_days"]["1_to_7_days"] == 1
    assert "Private operator" not in repr(result)
    assert "Private machine report" not in repr(result)


@pytest.mark.parametrize(
    ("incident_type", "identifier", "expected_target_field"),
    [
        ("MACHINE", "M102", "machineId"),
        ("SKU", "SKU-22", "itemId"),
        ("LOCATION", "Aisle 4, Rack B, Bin 12", "warehouseLocation"),
        ("OTHER", "", None),
    ],
)
def test_factoryvoice_creates_each_incident_category_only_through_aims(
    adapter, incident_type, identifier, expected_target_field
):
    if incident_type == "MACHINE":
        assert adapter.lookup_machine(identifier)["status"] == "VERIFIED"
    elif incident_type == "SKU":
        assert adapter.lookup_item(identifier)["status"] == "VERIFIED"

    proposal = adapter.prepare_work_order({
        "incident_type": incident_type,
        "target_id": identifier,
        "description": "Operator reported a warehouse issue",
        "categories": ["OTHER"],
    })
    assert proposal["status"] == "PREPARED"
    assert proposal["proposal"]["incident_summary"] == (
        "Categories: OTHER. Operating state reported: UNKNOWN. Safety concern reported: No."
    )
    assert adapter.create_work_order(
        proposal["proposal"],
        "session-request-123",
        proposal["confirmation_token"],
        language="Bengali",
    )["status"] == "CREATED"

    post = next(call for call in reversed(adapter.calls) if call.method == "POST")
    assert post.url.path == "/api/orders/incidents"
    assert post.headers["authorization"] == "Bearer viewer-jwt"
    body = json.loads(post.content)
    assert body["incidentType"] == incident_type
    assert body["source"] == "FACTORYVOICE"
    assert body["operatorLanguage"] == "Bengali"
    assert body["aiSummary"] == proposal["proposal"]["incident_summary"]
    assert body["sourceRequestId"] == "session-request-123"
    if incident_type in ("MACHINE", "SKU"):
        assert body[expected_target_field] in ("machine-id", "item-id")
    elif incident_type == "LOCATION":
        assert body["warehouseLocation"] == identifier
        assert "machineId" not in body and "itemId" not in body
    else:
        assert "machineId" not in body and "itemId" not in body


def test_factoryvoice_return_request_verifies_and_submits_with_retry_key(adapter):
    assert adapter.lookup_item("SKU-22")["status"] == "VERIFIED"
    proposal = adapter.prepare_return_request("SKU-22", 2, "Damaged packaging")
    assert proposal["status"] == "PREPARED"

    result = adapter.create_return_request(
        proposal["proposal"],
        "return-session-request-1",
        proposal["confirmation_token"],
    )
    assert result["status"] == "CREATED"
    assert result["return_request_id"] == "return-request-1"
    request = next(call for call in reversed(adapter.calls) if call.url.path == "/api/rma")
    body = json.loads(request.content)
    assert body == {
        "itemId": "item-id",
        "quantity": 2,
        "reason": "Damaged packaging",
        "source": "FACTORYVOICE",
        "sourceRequestId": "return-session-request-1",
    }


def test_factoryvoice_return_request_rejects_changed_proposal(adapter):
    adapter.lookup_item("SKU-22")
    proposal = adapter.prepare_return_request("SKU-22", 2, "Damaged packaging")
    changed = {**proposal["proposal"], "quantity": 3}

    result = adapter.create_return_request(
        changed,
        "return-session-request-2",
        proposal["confirmation_token"],
    )

    assert result["status"] == "CONFIRMATION_INVALID"
    assert not any(call.url.path == "/api/rma" for call in adapter.calls)


def test_factoryvoice_cycle_count_submits_blind_count_with_retry_key(adapter):
    assert adapter.lookup_item("SKU-22")["status"] == "VERIFIED"
    proposal = adapter.prepare_cycle_count("SKU-22", 14, "Rack C")
    assert proposal["status"] == "PREPARED"

    result = adapter.create_cycle_count(
        proposal["proposal"],
        "count-session-request-1",
        proposal["confirmation_token"],
    )
    assert result == {"status": "CREATED", "cycle_count_id": "cycle-count-1"}
    request = next(call for call in reversed(adapter.calls) if call.url.path == "/api/cycle-counts")
    assert json.loads(request.content) == {
        "itemId": "item-id",
        "physicalCount": 14,
        "notes": "Rack C",
        "source": "FACTORYVOICE",
        "sourceRequestId": "count-session-request-1",
    }


def test_factoryvoice_cycle_count_rejects_changed_proposal_and_bad_counts(adapter):
    adapter.lookup_item("SKU-22")
    assert adapter.prepare_cycle_count("SKU-22", -1)["status"] == "VALIDATION_ERROR"
    assert adapter.prepare_cycle_count("SKU-99", 1)["status"] == "NOT_FOUND"
    proposal = adapter.prepare_cycle_count("SKU-22", 14)
    changed = {**proposal["proposal"], "physical_count": 40}

    result = adapter.create_cycle_count(changed, "count-session-request-2", proposal["confirmation_token"])

    assert result["status"] == "CONFIRMATION_INVALID"
    assert not any(call.url.path == "/api/cycle-counts" for call in adapter.calls)


def test_viewer_inventory_lookup_returns_only_stock_and_location_fields(adapter):
    result = adapter.lookup_inventory("SKU-22")

    assert result == {
        "status": "FOUND",
        "item": {
            "sku": "SKU-22", "name": "Packing tape", "stock_available": 18,
            "aisle": "A2", "rack": "R4", "bin": "B12", "reorder_point": 8,
        },
    }
    assert adapter.calls[-1].url.path == "/api/items/voice-lookup"
    assert "Private supplier" not in repr(result)
    assert "unitCost" not in repr(result)


def test_viewer_history_queries_return_only_scoped_status_fields(adapter):
    incidents = adapter.get_my_incidents()
    returns = adapter.get_my_return_requests()

    assert incidents["incidents"][0]["id"] == "own-incident"
    assert incidents["incidents"][0]["resolution_history"] == [{
        "action": "MANAGER_MARKED_RESOLVED", "at": "2026-12-07T11:00:00Z"
    }]
    assert "private incident description" not in repr(incidents)
    assert "private note" not in repr(incidents)
    assert returns["return_requests"][0]["id"] == "own-return"
    assert "private return details" not in repr(returns)
    assert "private reporter" not in repr(returns)

def _history_adapter(history):
    def handle(request):
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"role": "VIEWER"})
        if request.url.path == "/api/orders/machines/M104":
            return httpx.Response(200, json={
                "status": "VERIFIED",
                "machine": {"id": "machine-104", "machine_id": "M104", "machine_name": "CNC Machine", "location": "Aisle 1"},
            })
        if request.url.path == "/api/orders/incidents/open":
            return httpx.Response(200, json=[])
        if request.url.path == "/api/orders/incidents" and request.method == "GET":
            return httpx.Response(200, json=history)
        return httpx.Response(404, json={"message": "Not found"})

    return AimsAdapter(
        base_url="http://aims.test",
        token="viewer-jwt",
        confirmation_secret="test-confirmation-secret",
        client=httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(handle)),
    )


def _resolved_m104(message, note):
    return {
        "id": "old-1", "incidentType": "MACHINE", "status": "RESOLVED",
        "machine": {"id": "machine-104", "machineCode": "M-104"},
        "message": message, "resolutionNote": note,
        "updatedAt": "2026-12-06T18:00:00Z", "createdAt": "2026-12-06T17:00:00Z",
    }


def test_past_resolution_is_not_suggested_for_an_unrelated_fault():
    # Reported in Dec 2026: a new "abnormal noise" report on M-104 was described as the same
    # problem as an old conveyor-belt incident. An unrelated fix must not be offered.
    adapter = _history_adapter([_resolved_m104(
        "Machine M-104 is not working and has been stopped for a long time. There appears to be a problem with the conveyor belt.",
        "issue is resolved, pls check and confirm",
    )])
    adapter.lookup_machine("M104")
    result = adapter.find_open_incidents("MACHINE", "M104", ["OTHER"], "Machine making abnormal noise while running")
    assert result["past_resolutions"] == []


def test_past_resolution_is_still_suggested_for_a_genuinely_similar_fault():
    adapter = _history_adapter([_resolved_m104(
        "Machine making a grinding noise while running", "Re-greased the spindle bearing",
    )])
    adapter.lookup_machine("M104")
    result = adapter.find_open_incidents("MACHINE", "M104", ["OTHER"], "Machine making abnormal noise while running")
    assert [row["resolution_note"] for row in result["past_resolutions"]] == ["Re-greased the spindle bearing"]
