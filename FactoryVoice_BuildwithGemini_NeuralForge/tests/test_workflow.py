"""Workflow gateway: the safety rules must hold even if the model misbehaves."""

import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import (
    AimsCycleCountWorkflowSession,
    AimsWorkflowSession,
    AimsManagerWorkflowSession,
    AimsReturnWorkflowSession,
    WorkflowSession,
    aims_cycle_count_tool_declarations,
    aims_return_tool_declarations,
    aims_tool_declarations,
    aims_manager_tool_declarations,
    classify_confirmation,
    tool_declarations,
)
from FactoryVoice_BuildwithGemini_NeuralForge.backend.prompt_aims import AIMS_SYSTEM_PROMPT


@pytest.fixture()
def wf(adapter):
    return WorkflowSession(adapter)


def run_to_proposal(wf, machine="M-12", cats=("OVERHEATING", "ABNORMAL_NOISE"), desc="overheating with unusual noise",
                    **kw):
    assert wf.lookup_machine(machine)["status"] == "VERIFIED"
    wf.check_open_work_orders(machine, list(cats), desc)
    return wf.propose_work_order(machine, desc, list(cats), "RUNNING", **kw)


def operator_says(wf, text):
    wf.note_model_activity()
    wf.note_user_text(text)
    wf.note_turn_boundary()


# ---------------------------------------------------------- ordering gates
def test_cannot_propose_for_unverified_machine(wf):
    r = wf.propose_work_order("M-12", "overheating")
    assert r["status"] == "BLOCKED"


def test_model_cannot_self_certify_an_unknown_id(wf):
    assert wf.lookup_machine("M-99")["status"] == "NOT_FOUND"
    assert wf.propose_work_order("M-99", "overheating badly")["status"] == "BLOCKED"


def test_duplicate_check_is_mandatory_before_proposal(wf):
    wf.lookup_machine("M-12")
    assert wf.propose_work_order("M-12", "overheating badly")["status"] == "BLOCKED"


def test_duplicate_blocks_proposal_until_operator_says_distinct(wf):
    wf.lookup_machine("M-101")
    res = wf.check_open_work_orders("M-101", ["OVERHEATING"], "very hot")
    assert res["status"] == "MATCHES_FOUND"
    assert wf.propose_work_order("M-101", "conveyor very hot", ["OVERHEATING"])["status"] == "BLOCKED"
    ok = wf.propose_work_order("M-101", "different: gearbox oil seeping", ["LEAK"], distinct_from_existing=True)
    assert ok["status"] == "PROPOSED"


# ------------------------------------------------------- confirmation gate
def test_model_cannot_confirm_in_same_turn_as_readback(wf):
    prop = run_to_proposal(wf)
    r = wf.confirm_and_create_work_order(prop["proposal_id"], "yes")
    assert r["status"] == "BLOCKED"
    assert len(wf.adapter.cmms.list_work_orders()) == 3


def test_aims_history_summary_tool_uses_read_only_aggregate_adapter(adapter, monkeypatch):
    expected = {"status": "OK", "total_incidents": 3}
    calls = []

    def summarize():
        calls.append(True)
        return expected

    monkeypatch.setattr(adapter, "get_incident_analytics", summarize, raising=False)
    workflow = AimsWorkflowSession(adapter)

    assert any(
        declaration["name"] == "summarize_incident_history"
        for declaration in aims_tool_declarations()
    )
    assert workflow.tool_mapping()["summarize_incident_history"]() == expected
    assert calls == [True]


def test_aims_procedure_search_is_exposed_as_read_only_tool(adapter, monkeypatch):
    expected = {"status": "OK", "read_only": True, "results": []}
    workflow = AimsWorkflowSession(adapter)
    calls = []

    def search(query):
        calls.append(query)
        return expected

    monkeypatch.setattr(workflow.knowledge_base, "search", search)
    tool_names = {declaration["name"] for declaration in aims_tool_declarations()}

    assert "search_site_procedure" in tool_names
    assert tool_names == set(workflow.tool_mapping())
    assert workflow.tool_mapping()["search_site_procedure"](query="incident review") == expected
    assert calls == ["incident review"]


def test_noise_or_silence_is_not_confirmation(wf):
    prop = run_to_proposal(wf)
    operator_says(wf, "hmm uh the machine is loud")
    assert wf.confirm_and_create_work_order(prop["proposal_id"])["status"] == "NEEDS_CLEAR_CONFIRMATION"


@pytest.mark.parametrize("reply", ["No, it's M-13", "nahi nahi ruko", "না ভুল হয়েছে", "नहीं गलत है", "wait, make it stopped"])
def test_decline_or_correction_never_creates(wf, reply):
    prop = run_to_proposal(wf)
    operator_says(wf, reply)
    assert wf.confirm_and_create_work_order(prop["proposal_id"])["status"] == "NOT_CONFIRMED"
    assert len(wf.adapter.cmms.list_work_orders()) == 3


@pytest.mark.parametrize("reply", ["Yes please", "haan kar do", "হ্যাঁ ঠিক আছে", "हाँ सही है", "ji theek hai"])
def test_clear_confirmation_in_any_language_creates(wf, reply):
    prop = run_to_proposal(wf)
    operator_says(wf, reply)
    r = wf.confirm_and_create_work_order(prop["proposal_id"], reply)
    assert r["status"] == "CREATED" and r["work_order_id"].startswith("WO-")


def test_correction_replaces_proposal_and_old_one_cannot_be_confirmed(wf):
    first = run_to_proposal(wf)
    operator_says(wf, "no wait it is actually stopped")
    second = wf.propose_work_order("M-12", "overheating, machine stopped", ["OVERHEATING"], "STOPPED")
    assert second["proposal_id"] != first["proposal_id"]
    operator_says(wf, "yes")
    assert wf.confirm_and_create_work_order(first["proposal_id"])["status"] == "BLOCKED"
    assert wf.confirm_and_create_work_order(second["proposal_id"])["status"] == "CREATED"


def test_repeated_confirm_call_is_idempotent(wf):
    prop = run_to_proposal(wf)
    operator_says(wf, "yes")
    a = wf.confirm_and_create_work_order(prop["proposal_id"])
    b = wf.confirm_and_create_work_order(prop["proposal_id"])
    assert a["work_order_id"] == b["work_order_id"]
    assert len(wf.adapter.cmms.list_work_orders()) == 4


def test_ui_confirm_button_works_and_ui_reject_discards(wf):
    prop = run_to_proposal(wf)
    assert wf.ui_confirm()["status"] == "CREATED"
    wf2 = WorkflowSession(wf.adapter)
    run_to_proposal(wf2, machine="M-103", cats=("LEAK",), desc="oil leak at packaging unit")
    assert wf2.ui_reject()["status"] == "REJECTED" and wf2.proposal is None


# -------------------------------------------------- humans, undo, status
def test_urgent_goes_to_human_approval_state(wf):
    prop = run_to_proposal(wf, cats=("SMOKE_OR_BURNING",), desc="smoke from the motor", safety_concern=True)
    assert prop["approval_required"] is True
    operator_says(wf, "yes")
    r = wf.confirm_and_create_work_order(prop["proposal_id"])
    assert r["work_order"]["state"] == "PENDING_APPROVAL" and wf.state == "PENDING_APPROVAL"


def test_undo_cancels_created_ticket(wf):
    prop = run_to_proposal(wf)
    operator_says(wf, "yes")
    ref = wf.confirm_and_create_work_order(prop["proposal_id"])["work_order_id"]
    assert wf.undo_last_work_order("mistake")["work_order"]["state"] == "CANCELLED"
    assert wf.get_work_order_status(ref)["work_order"]["state"] == "CANCELLED"
    assert WorkflowSession(wf.adapter).undo_last_work_order()["status"] == "NOTHING_TO_UNDO"


def test_handoff_is_logged(wf):
    r = wf.request_human_handoff("could not hear machine id twice", "unclear audio", "NORMAL")
    assert r["status"] == "HANDOFF_REQUESTED" and wf.handoffs
    assert any(e["event_type"] == "HUMAN_HANDOFF" for e in wf.adapter.cmms.list_audit_events())


def test_cmms_down_never_reports_success(wf):
    class Down:
        def __getattr__(self, name):
            return lambda *a, **k: {"status": "ERROR", "message": "CMMS unavailable"}

    w = WorkflowSession(Down())
    assert w.lookup_machine("M-12")["status"] == "ERROR"
    assert w.propose_work_order("M-12", "overheating")["status"] == "BLOCKED"


# ----------------------------------------------------------- misc
def test_classifier_edge_cases():
    assert classify_confirmation("") == "UNCLEAR"
    assert classify_confirmation("yes but no") == "NO"  # hesitation fails safe
    assert classify_confirmation("know") == "UNCLEAR"  # 'no' inside another word must not match
    assert classify_confirmation("ok") == "UNCLEAR" or classify_confirmation("ok ") == "YES"


def test_tool_declarations_match_mapping(wf):
    names = {d["name"] for d in tool_declarations()}
    assert names == set(wf.tool_mapping())


def test_snapshot_is_json_serialisable(wf):
    import json
    run_to_proposal(wf)
    json.dumps(wf.snapshot())


class FakeAimsAdapter:
    def __init__(self, duplicate=False, past_resolutions=None):
        self.duplicate = duplicate
        self.created = []
        self.return_requests = []
        self.cycle_counts = []
        self.past_resolutions = past_resolutions or []
        self.purchase_orders = []
        self.inventory = {"SKU-22": 18}
        self._created_by_key = {}

    def lookup_machine(self, code):
        return {
            "status": "VERIFIED",
            "machine": {
                "id": "machine-id",
                "machine_id": code,
                "machine_name": "Conveyor",
                "location": "Aisle 2",
            },
        }

    def lookup_item(self, sku):
        return {
            "status": "VERIFIED",
            "item": {"id": "item-id", "sku": sku, "name": "Packing tape"},
        }

    def find_open_incidents(self, incident_type, target_id, categories, symptoms):
        if self.duplicate:
            return {
                "status": "MATCHES_FOUND",
                "matches": [{
                    "work_order_id": "existing-incident",
                    "description": symptoms,
                    "state": "IN_PROGRESS",
                    "resolution": None,
                }],
                "other_open": [],
                "past_resolutions": self.past_resolutions,
            }
        return {"status": "NO_MATCH", "matches": [], "other_open": [], "past_resolutions": self.past_resolutions}

    def prepare_work_order(self, payload):
        return {
            "status": "PREPARED",
            "proposal": payload,
            "payload_hash": "payload-hash",
            "confirmation_token": "signed-proposal",
            "priority": "NORMAL",
            "priority_reasons": [],
            "approval_required": False,
            "approval_reason": None,
        }

    def create_work_order(self, payload, idempotency_key, confirmation_token, actor, language):
        if idempotency_key in self._created_by_key:
            return {
                "status": "ALREADY_PROCESSED",
                "work_order_id": self._created_by_key[idempotency_key],
                "work_order": {"work_order_id": self._created_by_key[idempotency_key], "state": "PENDING_REVIEW"},
            }
        self.created.append(payload)
        result = {
            "status": "CREATED",
            "work_order_id": "aims-incident-id",
            "work_order": {"work_order_id": "aims-incident-id", "state": "PENDING_REVIEW"},
        }
        self._created_by_key[idempotency_key] = result["work_order_id"]
        return result

    def prepare_return_request(self, sku, quantity, reason):
        return {
            "status": "PREPARED",
            "proposal": {
                "item_id": "item-id",
                "sku": sku,
                "item_name": "Packing tape",
                "quantity": quantity,
                "reason": reason,
            },
            "payload_hash": "return-payload-hash",
            "confirmation_token": "signed-return",
        }

    def create_return_request(self, payload, idempotency_key, confirmation_token):
        self.return_requests.append((payload, idempotency_key, confirmation_token))
        return {
            "status": "CREATED",
            "return_request_id": "return-request-id",
        }

    def prepare_cycle_count(self, sku, physical_count, notes=""):
        return {
            "status": "PREPARED",
            "proposal": {
                "item_id": "item-id",
                "sku": sku,
                "item_name": "Packing tape",
                "physical_count": physical_count,
                "notes": notes,
            },
            "payload_hash": "count-payload-hash",
            "confirmation_token": "signed-count",
        }

    def create_cycle_count(self, payload, idempotency_key, confirmation_token):
        self.cycle_counts.append((payload, idempotency_key, confirmation_token))
        return {"status": "CREATED", "cycle_count_id": "cycle-count-id"}

    def record_event(self, *_args, **_kwargs):
        return {"status": "OK"}

    def get_work_order(self, ref):
        return {"status": "OK", "work_order": {"work_order_id": ref, "state": "IN_PROGRESS"}}


@pytest.mark.parametrize(
    ("incident_type", "identifier"),
    [("MACHINE", "M102"), ("SKU", "SKU-22"), ("LOCATION", "Aisle 2 / Rack C"), ("OTHER", "")],
)
def test_aims_categories_wait_for_explicit_confirmation(incident_type, identifier):
    adapter = FakeAimsAdapter()
    workflow = AimsWorkflowSession(adapter)
    workflow.language = "Bengali"
    assert workflow.lookup_incident_target(incident_type, identifier)["status"] == "VERIFIED"
    assert workflow.check_open_incidents(incident_type, identifier, ["OTHER"], "issue details")["status"] == "NO_MATCH"

    proposal = workflow.propose_incident(
        incident_type, identifier, "issue details", ["OTHER"], language="Bengali"
    )
    assert proposal["status"] == "PROPOSED"
    assert adapter.created == []

    workflow.note_assistant_turn_complete()
    operator_says(workflow, "হ্যাঁ ঠিক আছে")
    result = workflow.confirm_and_create_work_order(proposal["proposal_id"], "হ্যাঁ ঠিক আছে")
    assert result["status"] == "CREATED"
    assert len(adapter.created) == 1
    assert adapter.created[0]["incident_type"] == incident_type


def test_replenishment_intent_requires_confirmation_creates_one_sku_incident_only():
    adapter = FakeAimsAdapter()
    workflow = AimsWorkflowSession(adapter)
    description = "Operator requests replenishment of 12 units because the bin is nearly empty."

    assert workflow.lookup_incident_target("SKU", "SKU-22")["status"] == "VERIFIED"
    assert workflow.check_open_incidents("SKU", "SKU-22", ["OTHER"], description)["status"] == "NO_MATCH"
    proposal = workflow.propose_incident("SKU", "SKU-22", description, ["OTHER"])
    assert proposal["status"] == "PROPOSED"

    # A model call without a new operator utterance after read-back cannot submit.
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"
    assert adapter.created == []
    assert adapter.purchase_orders == []
    assert adapter.inventory["SKU-22"] == 18

    workflow.note_assistant_turn_complete()
    operator_says(workflow, "Yes, submit that request")
    created = workflow.confirm_and_create_work_order(proposal["proposal_id"], "Yes, submit that request")
    replay = workflow.confirm_and_create_work_order(proposal["proposal_id"], "Yes, submit that request")

    assert created["status"] == "CREATED"
    assert replay["status"] == "ALREADY_PROCESSED"
    assert len(adapter.created) == 1
    assert adapter.created[0]["incident_type"] == "SKU"
    assert adapter.created[0]["target_id"] == "SKU-22"
    assert "replenishment" in adapter.created[0]["description"].lower()
    assert adapter.purchase_orders == []
    assert adapter.inventory["SKU-22"] == 18


def test_replenishment_intent_is_explained_as_manager_review_not_inventory_mutation():
    prompt = AIMS_SYSTEM_PROMPT.lower()
    assert "replenishment" in prompt
    assert "manager review" in prompt
    assert "never create a purchase order or change stock" in prompt


def test_aims_return_requires_readback_and_explicit_confirmation():
    adapter = FakeAimsAdapter()
    workflow = AimsReturnWorkflowSession(adapter)
    workflow.language = "English"
    assert workflow.lookup_return_sku("SKU-22")["status"] == "VERIFIED"
    proposal = workflow.propose_return_request("SKU-22", 2, "Damaged packaging")
    assert proposal["status"] == "PROPOSED"
    assert adapter.return_requests == []
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"

    workflow.note_assistant_turn_complete()
    operator_says(workflow, "Yes, submit it")
    result = workflow.confirm_and_create_work_order(proposal["proposal_id"], "Yes, submit it")

    assert result["status"] == "CREATED"
    assert result["return_request_id"] == "return-request-id"
    assert adapter.return_requests[0][0]["quantity"] == 2
    assert adapter.return_requests[0][0]["reason"] == "Damaged packaging"
    assert {tool["name"] for tool in aims_return_tool_declarations()} == set(workflow.tool_mapping())


def test_aims_cycle_count_requires_readback_and_explicit_confirmation():
    adapter = FakeAimsAdapter()
    workflow = AimsCycleCountWorkflowSession(adapter)
    workflow.language = "English"
    assert workflow.lookup_count_sku("SKU-22")["status"] == "VERIFIED"
    proposal = workflow.propose_cycle_count("SKU-22", 0, "Rack C")
    assert proposal["status"] == "PROPOSED"
    assert "system" not in proposal["readback_text"].lower()
    assert adapter.cycle_counts == []
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"

    workflow.note_assistant_turn_complete()
    operator_says(workflow, "Yes, submit it")
    result = workflow.confirm_and_create_work_order(proposal["proposal_id"], "Yes, submit it")

    assert result["status"] == "CREATED"
    assert result["cycle_count_id"] == "cycle-count-id"
    assert adapter.cycle_counts[0][0]["physical_count"] == 0
    assert adapter.cycle_counts[0][1].startswith(workflow.session_id)
    assert {tool["name"] for tool in aims_cycle_count_tool_declarations()} == set(workflow.tool_mapping())


def test_aims_cycle_count_rejects_unverified_sku_and_bad_counts():
    workflow = AimsCycleCountWorkflowSession(FakeAimsAdapter())
    assert workflow.propose_cycle_count("SKU-22", 3)["status"] == "BLOCKED"
    workflow.lookup_count_sku("SKU-22")
    assert workflow.propose_cycle_count("SKU-22", -1)["status"] == "VALIDATION_ERROR"
    assert workflow.propose_cycle_count("SKU-22", True)["status"] == "VALIDATION_ERROR"


def test_aims_cycle_count_declined_confirmation_never_creates():
    adapter = FakeAimsAdapter()
    workflow = AimsCycleCountWorkflowSession(adapter)
    workflow.lookup_count_sku("SKU-22")
    proposal = workflow.propose_cycle_count("SKU-22", 12)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "No, wait, I will recount")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NOT_CONFIRMED"
    assert adapter.cycle_counts == []


def test_aims_return_cannot_prepare_unverified_sku():
    workflow = AimsReturnWorkflowSession(FakeAimsAdapter())
    assert workflow.propose_return_request("SKU-22", 1, "Defective")["status"] == "BLOCKED"


def test_aims_duplicate_requires_operator_to_request_new_incident():
    workflow = AimsWorkflowSession(FakeAimsAdapter(duplicate=True))
    workflow.lookup_incident_target("OTHER")
    matches = workflow.check_open_incidents("OTHER", symptoms="forklift hydraulic leak")
    assert matches["status"] == "MATCHES_FOUND"
    assert workflow.propose_incident("OTHER", description="forklift hydraulic leak")["status"] == "BLOCKED"
    assert workflow.propose_incident(
        "OTHER", description="forklift hydraulic leak", new_incident_required=True
    )["status"] == "BLOCKED"
    assert workflow.adapter.created == []

    operator_says(workflow, "Yes, file a new incident")
    proposal = workflow.propose_incident(
        "OTHER",
        description="forklift hydraulic leak",
        new_incident_required=True,
    )
    assert proposal["status"] == "PROPOSED"
    assert workflow.adapter.created == []


def test_aims_declined_confirmation_never_creates():
    adapter = FakeAimsAdapter()
    workflow = AimsWorkflowSession(adapter)
    workflow.lookup_incident_target("OTHER")
    workflow.check_open_incidents("OTHER", symptoms="floor obstruction")
    proposal = workflow.propose_incident("OTHER", description="floor obstruction")
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "No, wait")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NOT_CONFIRMED"
    assert adapter.created == []


def test_aims_confirmation_is_blocked_until_readback_finishes():
    adapter = FakeAimsAdapter()
    workflow = AimsWorkflowSession(adapter)
    workflow.lookup_incident_target("OTHER")
    workflow.check_open_incidents("OTHER", symptoms="floor obstruction")
    proposal = workflow.propose_incident("OTHER", description="floor obstruction")

    operator_says(workflow, "Yes")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"
    assert workflow.ui_confirm()["status"] == "BLOCKED"
    assert adapter.created == []

    workflow.note_assistant_turn_complete()
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"
    operator_says(workflow, "Yes")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "CREATED"


def test_aims_past_resolution_suggestion_instruction():
    adapter = FakeAimsAdapter(past_resolutions=[
        {"incident_id": "prev-1", "resolution_note": "Re-tensioned drive belt", "resolved_at": "2026-12-06"}
    ])
    workflow = AimsWorkflowSession(adapter)
    workflow.lookup_incident_target("MACHINE", "M102")
    res = workflow.check_open_incidents("MACHINE", "M102", ["OVERHEATING"], "Belt slipping")
    assert res["status"] == "NO_MATCH"
    assert "Re-tensioned drive belt" in res["instruction"]


class FakeManagerAimsAdapter:
    def __init__(self):
        self.resolutions = []

    def get_manager_incident(self, incident_id):
        return {"status": "OK", "incident": {"id": incident_id, "status": "PENDING_REVIEW"}}

    def get_manager_incidents(self, **filters):
        return {"status": "OK", "matched_count": 0, "incidents": [], "filters": filters}

    def lookup_inventory(self, sku):
        return {"status": "VERIFIED", "sku": sku, "stockLevel": 4}

    def resolve_manager_incident(self, incident_id, resolution_note):
        self.resolutions.append((incident_id, resolution_note))
        return {"status": "UPDATED", "incident": {"id": incident_id, "status": "AWAITING_VIEWER_CONFIRMATION"}}


def test_manager_tools_are_backend_only_and_read_operations_are_passthrough():
    adapter = FakeManagerAimsAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    assert set(workflow.tool_mapping()) == {tool["name"] for tool in aims_manager_tool_declarations()}
    assert workflow.query_manager_incidents(status="PENDING_REVIEW")["status"] == "OK"
    assert workflow.lookup_inventory_stock("SKU-1")["stockLevel"] == 4
    assert adapter.resolutions == []


def test_manager_resolution_requires_exact_proposal_readback_and_fresh_confirmation():
    adapter = FakeManagerAimsAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    incident_id = "3d5e0ae1-3e7d-4d55-89f0-05fe8602c381"
    assert workflow.prepare_incident_resolution("", "fixed") ["status"] == "VALIDATION_ERROR"
    proposal = workflow.prepare_incident_resolution(incident_id, "Replaced the damaged component")
    assert proposal["status"] == "PROPOSED"
    assert workflow.confirm_incident_resolution(proposal["proposal_id"], "yes")["status"] == "BLOCKED"
    assert adapter.resolutions == []

    workflow.note_assistant_turn_complete()
    assert workflow.confirm_incident_resolution(proposal["proposal_id"], "yes")["status"] == "BLOCKED"
    assert adapter.resolutions == []
    operator_says(workflow, "yes, confirm this resolution")
    result = workflow.confirm_incident_resolution(proposal["proposal_id"], "fabricated model quote")
    assert result["status"] == "UPDATED"
    assert result["incident"]["status"] == "AWAITING_VIEWER_CONFIRMATION"
    assert workflow.confirm_incident_resolution(proposal["proposal_id"], "yes")["status"] == "UPDATED"
    assert adapter.resolutions == [(incident_id, "Replaced the damaged component")]


def test_manager_resolution_rejects_unclear_fresh_confirmation():
    adapter = FakeManagerAimsAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    proposal = workflow.prepare_incident_resolution(
        "3d5e0ae1-3e7d-4d55-89f0-05fe8602c381", "Replaced the damaged component"
    )
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "maybe later")
    assert workflow.confirm_incident_resolution(proposal["proposal_id"], "yes") ["status"] == "BLOCKED"
    assert adapter.resolutions == []
