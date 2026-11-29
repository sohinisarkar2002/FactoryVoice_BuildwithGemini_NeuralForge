"""Workflow gateway: the safety rules must hold even if the model misbehaves."""

import pytest

from backend.workflow import WorkflowSession, classify_confirmation, tool_declarations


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
    assert wf.adapter.cmms.list_work_orders().__len__() == 3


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
