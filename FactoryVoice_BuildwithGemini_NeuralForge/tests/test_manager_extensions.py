"""Tests for the manager cycle-count / return / handover tools, viewer nudges, session resume and the benchmark."""

import json

import httpx
import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.aims_adapter import AimsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.session_store import (
    SessionStore,
    resume_note,
    session_key,
)
from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import (
    AimsManagerWorkflowSession,
    AimsWorkflowSession,
    aims_manager_tool_declarations,
    aims_tool_declarations,
)
from FactoryVoice_BuildwithGemini_NeuralForge.benchmarks import run as benchmark

COUNT_ID = "3d5e0ae1-3e7d-4d55-89f0-05fe8602c381"
RMA_ID = "9a1b2c3d-1111-4222-8333-444455556666"


def operator_says(workflow, text):
    workflow.note_user_text(text)
    workflow.note_turn_boundary()


# ------------------------------------------------------------------ adapter

def make_adapter(role="MANAGER", records=None, calls=None):
    records = records or {}
    calls = calls if calls is not None else []

    def handle(request):
        path = request.url.path
        calls.append((request.method, path, request.content.decode() if request.content else ""))
        if path == "/api/auth/me":
            return httpx.Response(200, json={"id": "user-1", "role": role})
        if path in records:
            status, body = records[path]
            return httpx.Response(status, json=body)
        return httpx.Response(404, json={"message": "Not found"})

    client = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(handle))
    return AimsAdapter(base_url="http://aims.test", token="jwt", confirmation_secret="secret",
                       expected_role=role, client=client)


COUNT = {"id": COUNT_ID, "status": "SUBMITTED", "item": {"sku": "SKU-1", "name": "Bolt"},
         "systemCount": 10, "physicalCount": 7, "variance": -3, "submittedBy": {"email": "private@example.test"}}
RMA = {"id": RMA_ID, "status": "PENDING_INSPECTION", "item": {"sku": "SKU-2", "name": "Gear"},
       "quantity": 4, "reason": "cracked", "reportedBy": {"email": "private@example.test"}}


def test_adapter_remembers_user_id_without_changing_validate_session_result():
    adapter = make_adapter()
    assert adapter.validate_session() == {"status": "OK", "role": "MANAGER"}
    assert adapter.user_id == "user-1"


def test_adapter_lists_only_pending_counts_and_returns_without_personal_data():
    reviewed = {**COUNT, "id": "00000000-0000-4000-8000-000000000001", "status": "APPROVED"}
    adapter = make_adapter(records={
        "/api/cycle-counts": (200, [reviewed, COUNT]),
        "/api/rma": (200, [RMA, {**RMA, "id": "x", "status": "RESTOCKED"}]),
    })
    counts = adapter.get_pending_cycle_counts()
    assert counts["pending_count"] == 1 and counts["cycle_counts"][0]["id"] == COUNT_ID
    returns = adapter.get_pending_returns()
    assert returns["pending_count"] == 1 and returns["returns"][0]["sku"] == "SKU-2"
    assert "private@example.test" not in json.dumps([counts, returns])


def test_adapter_review_and_resolve_send_the_expected_payload_and_handle_409():
    calls = []
    adapter = make_adapter(calls=calls, records={
        f"/api/cycle-counts/{COUNT_ID}/review": (200, {**COUNT, "status": "APPROVED"}),
        f"/api/rma/{RMA_ID}/resolve": (409, {"message": "already resolved"}),
    })
    assert adapter.review_cycle_count(COUNT_ID, "approved", "ok")["status"] == "UPDATED"
    assert json.loads(calls[-1][2]) == {"decision": "APPROVED", "reviewNote": "ok"}
    assert adapter.resolve_return(RMA_ID, "RESTOCKED", "fine")["status"] == "ALREADY_PROCESSED"


@pytest.mark.parametrize("args", [("bad-id", "APPROVED", "n"), (COUNT_ID, "MAYBE", "n"), (COUNT_ID, "APPROVED", "")])
def test_adapter_rejects_invalid_review_input_before_calling_aims(args):
    calls = []
    adapter = make_adapter(calls=calls)
    assert adapter.review_cycle_count(*args)["status"] == "VALIDATION_ERROR"
    assert calls == []


def test_adapter_handover_requests_facts_without_a_second_model_call():
    calls = []
    adapter = make_adapter(calls=calls)
    adapter._client = httpx.Client(
        base_url="http://aims.test",
        transport=httpx.MockTransport(lambda r: (
            httpx.Response(200, json={"id": "u", "role": "MANAGER"}) if r.url.path == "/api/auth/me"
            else (calls.append(str(r.url)) or httpx.Response(200, json={"summary": "s", "priorities": [{"label": "a"}], "facts": {"x": 1}}))
        )),
    )
    result = adapter.get_handover_brief()
    assert result["status"] == "OK" and result["facts"] == {"x": 1}
    assert "narrative=false" in calls[0]


def test_viewer_pending_confirmations_list_only_awaiting_incidents():
    adapter = make_adapter(role="VIEWER", records={"/api/orders/incidents/mine": (200, [
        {"id": "i1", "status": "AWAITING_VIEWER_CONFIRMATION", "incidentType": "SKU", "item": {"sku": "SKU-9"}},
        {"id": "i2", "status": "RESOLVED", "incidentType": "SKU", "item": {"sku": "SKU-8"}},
    ])})
    result = adapter.get_my_pending_confirmations()
    assert result["pending_count"] == 1
    assert result["pending_confirmations"][0]["target"] == "SKU-9"


# ------------------------------------------------------------------ manager workflow

class FakeAdapter:
    def __init__(self):
        self.writes = []

    def get_cycle_count(self, count_id):
        return {"status": "OK", "record": {"id": count_id, "status": "SUBMITTED", "sku": "SKU-1",
                                           "system_count": 10, "physical_count": 7, "variance": -3}}

    def get_return(self, return_id):
        return {"status": "OK", "record": {"id": return_id, "status": "PENDING_INSPECTION", "sku": "SKU-2", "quantity": 4}}

    def review_cycle_count(self, count_id, decision, note):
        self.writes.append(("count", count_id, decision, note))
        return {"status": "UPDATED", "cycle_count": {"id": count_id}}

    def resolve_return(self, return_id, outcome, note):
        self.writes.append(("return", return_id, outcome, note))
        return {"status": "UPDATED", "return": {"id": return_id}}

    def get_manager_incident(self, incident_id):
        return {"status": "OK", "incident": {"id": incident_id, "status": "PENDING_REVIEW"}}

    def resolve_manager_incident(self, incident_id, note):
        self.writes.append(("incident", incident_id, note))
        return {"status": "UPDATED", "incident": {"id": incident_id}}


def test_manager_tool_mapping_matches_declarations():
    workflow = AimsManagerWorkflowSession(FakeAdapter())
    assert set(workflow.tool_mapping()) == {tool["name"] for tool in aims_manager_tool_declarations()}


def test_viewer_tool_mapping_includes_pending_confirmations(monkeypatch):
    workflow = AimsWorkflowSession(FakeAdapter())
    assert "get_my_pending_confirmations" in {tool["name"] for tool in aims_tool_declarations()}
    assert set(workflow.tool_mapping()) == {tool["name"] for tool in aims_tool_declarations()}
    assert workflow.get_my_pending_confirmations()["status"] == "ERROR"  # adapter lacks the method: guarded, not crashed


def test_cycle_count_review_needs_readback_then_a_fresh_yes():
    adapter = FakeAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    proposal = workflow.prepare_cycle_count_review(COUNT_ID, "APPROVED", "Recount matched")
    assert proposal["status"] == "PROPOSED"
    assert "-3" in proposal["readback_text"] and "SKU-1" in proposal["readback_text"]
    assert workflow.confirm_cycle_count_review(proposal["proposal_id"])["status"] == "BLOCKED"
    workflow.note_assistant_turn_complete()
    assert workflow.confirm_cycle_count_review(proposal["proposal_id"])["status"] == "BLOCKED"
    operator_says(workflow, "yes confirm")
    assert workflow.confirm_cycle_count_review(proposal["proposal_id"], "fabricated")["status"] == "UPDATED"
    assert adapter.writes == [("count", COUNT_ID, "APPROVED", "Recount matched")]
    # Retrying is idempotent and does not write twice.
    assert workflow.confirm_cycle_count_review(proposal["proposal_id"])["status"] == "UPDATED"
    assert len(adapter.writes) == 1


def test_return_resolution_ui_button_confirms_after_readback_only():
    adapter = FakeAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    proposal = workflow.prepare_return_resolution(RMA_ID, "RESTOCKED", "")
    assert "added back to stock" in proposal["readback_text"]
    assert workflow.ui_confirm()["status"] == "BLOCKED"
    workflow.note_assistant_turn_complete()
    assert workflow.ui_confirm()["status"] == "UPDATED"
    assert adapter.writes[0][:3] == ("return", RMA_ID, "RESTOCKED")
    assert workflow.snapshot()["proposal"]["kind"] == "return"


def test_confirming_with_the_wrong_kind_of_proposal_is_blocked():
    adapter = FakeAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    proposal = workflow.prepare_cycle_count_review(COUNT_ID, "REJECTED", "bad count")
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes")
    assert workflow.confirm_return_resolution(proposal["proposal_id"])["status"] == "BLOCKED"
    assert workflow.confirm_incident_resolution(proposal["proposal_id"])["status"] == "BLOCKED"
    assert adapter.writes == []


@pytest.mark.parametrize("reply", ["no wait", "maybe later", "the belt is loud", "nahi nahi ruko"])
def test_unclear_or_negative_replies_never_write(reply):
    adapter = FakeAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    proposal = workflow.prepare_cycle_count_review(COUNT_ID, "APPROVED", "ok")
    workflow.note_assistant_turn_complete()
    operator_says(workflow, reply)
    assert workflow.confirm_cycle_count_review(proposal["proposal_id"])["status"] == "BLOCKED"
    assert adapter.writes == []


def test_earlier_yes_does_not_carry_over_to_a_new_proposal():
    adapter = FakeAdapter()
    workflow = AimsManagerWorkflowSession(adapter)
    first = workflow.prepare_cycle_count_review(COUNT_ID, "APPROVED", "ok")
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes")
    workflow.confirm_cycle_count_review(first["proposal_id"])
    second = workflow.prepare_return_resolution(RMA_ID, "DAMAGED_SCRAPPED", "broken")
    workflow.note_assistant_turn_complete()
    assert workflow.confirm_return_resolution(second["proposal_id"])["status"] == "BLOCKED"
    assert len(adapter.writes) == 1


def test_already_reviewed_records_cannot_be_proposed():
    adapter = FakeAdapter()
    adapter.get_cycle_count = lambda count_id: {"status": "OK", "record": {"status": "APPROVED"}}
    assert AimsManagerWorkflowSession(adapter).prepare_cycle_count_review(COUNT_ID, "APPROVED", "")["status"] == "BLOCKED"


def test_handover_and_lists_are_guarded_when_adapter_lacks_them():
    workflow = AimsManagerWorkflowSession(FakeAdapter())
    assert workflow.get_shift_handover()["status"] == "ERROR"
    assert workflow.list_pending_cycle_counts()["status"] == "ERROR"


# ------------------------------------------------------------------ session resume

def test_session_store_round_trip_ttl_and_clear(tmp_path):
    store = SessionStore(tmp_path / "s.db", ttl_seconds=60)
    key = session_key("user-1", "manager")
    assert key and "user-1" not in key
    assert store.load(key) is None
    store.save(key, "manager", "cycle_count", "Approve cycle count for SKU-1")
    assert store.load(key)["readback"] == "Approve cycle count for SKU-1"
    assert store.load(session_key("user-2", "manager")) is None
    assert store.load(session_key("user-1", "incident")) is None
    store.clear(key)
    assert store.load(key) is None
    store.close()


def test_session_store_expires_old_drafts(tmp_path):
    store = SessionStore(tmp_path / "s.db", ttl_seconds=-1)
    key = session_key("user-1", "return")
    store.save(key, "return", None, "draft")
    assert store.load(key) is None
    store.close()


def test_session_key_requires_a_user_and_resume_note_never_claims_a_save():
    assert session_key(None, "manager") is None
    note = resume_note({"readback": "Return 2 x SKU-1"})
    assert "UNCONFIRMED" in note and "Do not save anything" in note


def test_session_store_holds_no_secrets(tmp_path):
    store = SessionStore(tmp_path / "s.db")
    columns = {row[1] for row in store._conn.execute("PRAGMA table_info(voice_drafts)")}
    assert columns == {"key", "flow", "kind", "readback", "saved_at"}
    store.close()


# ------------------------------------------------------------------ benchmark

def test_benchmark_corpus_has_no_false_accepts_and_full_accuracy():
    cases = json.loads((benchmark.HERE / "corpus.json").read_text(encoding="utf-8"))["cases"]
    result = benchmark.evaluate_classifier(cases)
    assert result["false_accepts"] == []
    assert result["failures"] == []
    assert {"English", "Hindi", "Bengali"} <= {key.split("/")[0] for key in result["summary"]}


def test_benchmark_wer_and_percentiles():
    assert benchmark.word_error_rate("a b c d", "a b c d") == 0
    assert benchmark.word_error_rate("a b c d", "a x c") == 0.5
    assert benchmark.word_error_rate("", "") == 0
    assert benchmark.percentile([1, 2, 3, 4, 100], 50) == 3
    assert benchmark.percentile([], 95) == 0


def test_benchmark_run_writes_reports_and_passes(tmp_path):
    import argparse
    args = argparse.Namespace(
        corpus=str(benchmark.HERE / "corpus.json"), transcripts=str(benchmark.HERE / "transcripts.sample.jsonl"),
        latency_log=None, iterations=5, out=str(tmp_path),
    )
    assert benchmark.run(args) == 0
    assert (tmp_path / "report.json").exists() and (tmp_path / "report.md").exists()
