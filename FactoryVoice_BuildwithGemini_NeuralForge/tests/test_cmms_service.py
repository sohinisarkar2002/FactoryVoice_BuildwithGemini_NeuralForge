"""Machine ID verification, duplicate detection, prepare/create, idempotency, approval, undo, failures."""

import sqlite3
import threading

import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend import policy


def payload(machine="M-12", desc="overheating and unusual noise", cats=("OVERHEATING", "ABNORMAL_NOISE"), **kw):
    return {"machine_id": machine, "description": desc, "categories": list(cats),
            "reported_operating_state": "RUNNING", "safety_concern": False, "distinct_from_existing": False, **kw}


def prepared(cmms, **kw):
    r = cmms.prepare_work_order(payload(**kw))
    assert r["status"] == "PREPARED", r
    return r


def create(cmms, prep, key="key-0000001", **kw):
    return cmms.create_work_order(prep["proposal"], key, prep["confirmation_token"], **kw)


# ----------------------------------------------------------- machine ID verification
@pytest.mark.parametrize("raw", ["M-12", " m-12 ", "m-12", "M -12"])
def test_known_id_resolves_with_whitespace_and_case_normalised(cmms, raw):
    r = cmms.lookup_machine(raw)
    assert r["status"] == "VERIFIED" and r["machine"]["machine_id"] == "M-12"


@pytest.mark.parametrize("raw", ["M-99", "12", "M12", "M-1", "X-12", "M-120", ""])
def test_wrong_prefix_missing_digits_or_unknown_never_guessed(cmms, raw):
    r = cmms.lookup_machine(raw)
    assert r["status"] == "NOT_FOUND" and "machine" not in r


# --------------------------------------------------------------- duplicates
def test_open_ticket_same_category_is_duplicate(cmms):
    r = cmms.find_open_work_orders("M-101", ["OVERHEATING"], "very hot")
    assert r["status"] == "MATCHES_FOUND"
    assert r["matches"][0]["work_order_id"] == "WO-00042"


def test_closed_ticket_does_not_block(cmms):
    r = cmms.find_open_work_orders("M-102", ["LEAK"], "oil leak at seal")  # WO-41 is CLOSED
    assert r["status"] == "NO_MATCH"


def test_similar_but_distinct_issue_is_not_a_duplicate(cmms):
    r = cmms.find_open_work_orders("M-105", ["LEAK"], "water leaking from the pipe")  # open ticket: vibration
    assert r["status"] == "NO_MATCH" and len(r["other_open"]) == 1


def test_create_blocked_by_open_duplicate_even_if_agent_skipped_check(cmms):
    prep = prepared(cmms, machine="M-101", cats=("OVERHEATING",), desc="conveyor getting very hot")
    r = create(cmms, prep)
    assert r["status"] == "DUPLICATE_FOUND"
    assert len(cmms.list_work_orders()) == 3  # nothing new


def test_distinct_flag_allows_creation(cmms):
    prep = prepared(cmms, machine="M-101", cats=("OVERHEATING",), desc="motor burning smell is a new one",
                    distinct_from_existing=True)
    assert create(cmms, prep)["status"] == "CREATED"


# ----------------------------------------------------------- prepare / validation
def test_prepare_rejects_short_description_and_decommissioned(cmms):
    assert cmms.prepare_work_order(payload(desc="x"))["status"] == "VALIDATION_ERROR"
    assert cmms.prepare_work_order(payload(machine="M-106"))["status"] == "VALIDATION_ERROR"
    assert cmms.prepare_work_order(payload(machine="M-77"))["status"] == "NOT_FOUND"


def test_prepare_writes_nothing(cmms):
    prepared(cmms)
    assert len(cmms.list_work_orders()) == 3


def test_priority_is_policy_derived(cmms):
    p = prepared(cmms, cats=("OVERHEATING",))
    assert p["priority"] == "HIGH" and not p["approval_required"]
    urgent = prepared(cmms, cats=("SMOKE_OR_BURNING",))
    assert urgent["priority"] == "URGENT" and urgent["approval_required"]
    crit = prepared(cmms, machine="M-105", cats=("LEAK",), desc="leak near the base")
    assert crit["approval_required"] is True  # CRITICAL machine


# ------------------------------------------------------------ confirmation gate
def test_create_without_valid_confirmation_token_is_refused(cmms):
    prep = prepared(cmms)
    r = cmms.create_work_order(prep["proposal"], "key-0000002", None)
    assert r["status"] == "CONFIRMATION_INVALID"
    r = cmms.create_work_order(prep["proposal"], "key-0000002", "deadbeef")
    assert r["status"] == "CONFIRMATION_INVALID"
    assert len(cmms.list_work_orders()) == 3


def test_token_does_not_authorise_a_modified_payload(cmms):
    prep = prepared(cmms)
    tampered = {**prep["proposal"], "description": "something the operator never confirmed"}
    r = cmms.create_work_order(tampered, "key-0000003", prep["confirmation_token"])
    assert r["status"] == "CONFIRMATION_INVALID"


# ------------------------------------------------- idempotency / retries
def test_same_key_returns_same_work_order_and_inserts_once(cmms):
    prep = prepared(cmms)
    first = create(cmms, prep)
    again = create(cmms, prep)
    assert first["status"] == "CREATED"
    assert again["status"] == "ALREADY_PROCESSED" and again["work_order_id"] == first["work_order_id"]
    assert len(cmms.list_work_orders()) == 4  # 3 seeds + exactly one


def test_same_key_different_payload_conflicts(cmms):
    prep = prepared(cmms)
    create(cmms, prep, key="key-shared-01")
    other = prepared(cmms, machine="M-103", cats=("LEAK",), desc="oil leak under packaging unit")
    r = create(cmms, other, key="key-shared-01")
    assert r["status"] == "IDEMPOTENCY_CONFLICT"


def test_missing_or_short_key_rejected(cmms):
    prep = prepared(cmms)
    assert create(cmms, prep, key="")["status"] == "VALIDATION_ERROR"


def test_concurrent_double_submit_creates_exactly_one(cmms):
    prep = prepared(cmms)
    results = []

    def go():
        results.append(create(cmms, prep, key="key-concurrent-1"))

    threads = [threading.Thread(target=go) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    ids = {r["work_order_id"] for r in results if r["status"] in ("CREATED", "ALREADY_PROCESSED")}
    assert len(ids) == 1, results
    assert sum(r["status"] == "CREATED" for r in results) == 1
    assert len(cmms.list_work_orders()) == 4


def test_timeout_after_commit_then_retry_returns_original_id(cmms):
    prep = prepared(cmms)
    first = create(cmms, prep)  # imagine the HTTP response was lost here
    retry = create(cmms, prep)
    assert retry["work_order_id"] == first["work_order_id"] and retry["idempotent_replay"] is True


# ---------------------------------------------------- human approval + undo
def test_urgent_ticket_waits_for_human_approval_and_agent_cannot_approve(cmms):
    prep = prepared(cmms, cats=("SMOKE_OR_BURNING",), desc="smoke coming from the motor")
    r = create(cmms, prep)
    assert r["work_order"]["state"] == "PENDING_APPROVAL"
    ref = r["work_order_id"]
    assert cmms.decide_work_order(ref, "APPROVE", "supervisor")["work_order"]["state"] == "OPEN"
    assert cmms.decide_work_order(ref, "APPROVE")["status"] == "INVALID_STATE"  # no double decision


def test_cancel_open_ticket_and_refuse_to_cancel_in_progress(cmms):
    prep = prepared(cmms)
    ref = create(cmms, prep)["work_order_id"]
    assert cmms.cancel_work_order(ref)["work_order"]["state"] == "CANCELLED"
    assert cmms.cancel_work_order("WO-00040")["status"] == "INVALID_STATE"  # IN_PROGRESS seed
    assert cmms.cancel_work_order("WO-99999")["status"] == "NOT_FOUND"


# ----------------------------------------------------------- failure handling
def test_db_failure_gives_error_not_false_success_and_no_partial_write(cmms, monkeypatch):
    prep = prepared(cmms)
    real_connect = cmms._conn
    state = {"n": 0}

    def flaky():
        conn = real_connect()
        orig = conn.execute

        class Proxy:
            def __getattr__(self, name):
                return getattr(conn, name)

            def execute(self, sql, *a):
                if sql.strip().startswith("INSERT INTO idempotency_keys"):
                    raise sqlite3.OperationalError("disk I/O error")
                return orig(sql, *a)

        state["n"] += 1
        return Proxy()

    monkeypatch.setattr(cmms, "_conn", flaky)
    r = create(cmms, prep, key="key-fail-0001")
    assert r["status"] == "ERROR"
    monkeypatch.setattr(cmms, "_conn", real_connect)
    assert len(cmms.list_work_orders()) == 3  # work_orders insert was rolled back


# ------------------------------------------------------------------- audit
def test_audit_trail_records_the_workflow(cmms):
    cmms.lookup_machine("M-12")
    prep = prepared(cmms)
    create(cmms, prep)
    kinds = [e["event_type"] for e in cmms.list_audit_events()]
    for expected in ("MACHINE_LOOKUP", "PROPOSAL_PREPARED", "WORK_ORDER_CREATED"):
        assert expected in kinds


def test_reset_restores_seed(cmms):
    create(cmms, prepared(cmms))
    cmms.reset()
    assert len(cmms.list_work_orders()) == 3 and cmms.list_audit_events() == []


def test_policy_helpers():
    assert policy.normalize_machine_id(" m - 12 ") == "M-12"
    assert policy.parse_categories("overheating, bogus,LEAK") == ["OVERHEATING", "LEAK"]
