"""Evidence tests: safety properties measured through the REAL AimsAdapter + workflow.

AIMS is replaced by a small stateful stand-in (httpx.MockTransport) that records every
write and mimics the server's `sourceRequestId` idempotency. These tests therefore prove
what FactoryVoice's own code sends and refuses to send. They do NOT prove the behaviour of
the deployed AIMS server (see DEMO_EVIDENCE.md for what is and is not covered).
"""

import json
import time

import httpx
import pytest

from FactoryVoice_BuildwithGemini_NeuralForge.backend.aims_adapter import AimsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import (
    AimsCycleCountWorkflowSession,
    AimsManagerWorkflowSession,
)

SYSTEM_STOCK = 4217  # sentinel: must never reach the operator-facing side of a blind count
SKU = "DEMO-TONER-001"


class StandInAims:
    """Stateful AIMS stand-in: voice-lookup, auth/me and an idempotent POST /api/cycle-counts."""

    def __init__(self, role="VIEWER", down=False):
        self.role = role
        self.down = down
        self.records: list[dict] = []
        self.requests: list[tuple[str, str, dict]] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("AIMS unreachable")
        body = json.loads(request.content) if request.content else {}
        self.requests.append((request.method, request.url.path, body))
        path = request.url.path
        if path == "/api/auth/me":
            return httpx.Response(200, json={"id": "user-1", "role": self.role})
        if path == "/api/items/voice-lookup":
            code = request.url.params.get("code", "")
            if code.upper() != SKU:
                return httpx.Response(404, json={"message": "No item matches this SKU/barcode."})
            return httpx.Response(200, json={
                "id": "item-1", "sku": SKU, "name": "Demo Printer Toner",
                "stockLevel": SYSTEM_STOCK, "aisle": "03", "rack": "A", "bin": "01", "reorderPoint": 8,
            })
        if path == "/api/cycle-counts" and request.method == "POST":
            key = body.get("sourceRequestId")
            for record in self.records:
                if record["sourceRequestId"] == key:
                    return httpx.Response(200, json={"id": record["id"], "duplicate": True})
            record = {"id": f"cc-{len(self.records) + 1}", "sourceRequestId": key,
                      "physicalCount": body["physicalCount"], "notes": body.get("notes")}
            self.records.append(record)
            return httpx.Response(201, json={"id": record["id"], "duplicate": False})
        return httpx.Response(404, json={"message": "Not found"})

    @property
    def writes(self):
        return [r for r in self.requests if r[0] == "POST" and r[1] == "/api/cycle-counts"]


def make_session(aims: StandInAims):
    client = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(aims.handle))
    adapter = AimsAdapter(base_url="http://aims.test", token="jwt", confirmation_secret="secret", client=client)
    workflow = AimsCycleCountWorkflowSession(adapter)
    workflow.language = "English"
    return workflow, adapter


def operator_says(workflow, text):
    workflow.note_user_text(text)
    workflow.note_turn_boundary()


def propose(workflow, count=12, notes=""):
    assert workflow.lookup_count_sku(SKU)["status"] == "VERIFIED"
    result = workflow.propose_cycle_count(SKU, count, notes)
    assert result["status"] == "PROPOSED"
    return result


# ---------------------------------------------------------------- blind count privacy
def test_blind_count_never_exposes_system_stock_to_the_agent_side():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    lookup = workflow.lookup_count_sku(SKU)
    proposal = workflow.propose_cycle_count(SKU, 12, "Rack A")
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes confirm")
    created = workflow.confirm_and_create_work_order(proposal["proposal_id"], "yes confirm")
    assert created["status"] == "CREATED"

    # Everything the model can see: tool results, read-back, UI snapshot.
    visible = json.dumps([lookup, proposal, created, workflow.snapshot()], default=str)
    assert str(SYSTEM_STOCK) not in visible
    assert "stockLevel" not in visible and "system" not in proposal["readback_text"].lower()
    # And what FactoryVoice sends to AIMS carries only the physical count.
    body = aims.writes[0][2]
    assert body["physicalCount"] == 12 and "systemCount" not in body and "variance" not in body


# ---------------------------------------------------------------- confirmation safety
def test_no_aims_write_without_explicit_confirmation():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    pid = proposal["proposal_id"]
    attempts = []
    # 1. model tries to confirm in the same turn as the proposal
    attempts.append(workflow.confirm_and_create_work_order(pid, "yes")["status"])
    # 2. read-back finished but the operator has not spoken
    workflow.note_assistant_turn_complete()
    attempts.append(workflow.confirm_and_create_work_order(pid, "operator said yes")["status"])
    # 3. operator declines, then 4. gives an unrelated / unclear reply
    operator_says(workflow, "no wait, recount")
    attempts.append(workflow.confirm_and_create_work_order(pid)["status"])
    operator_says(workflow, "the belt is loud")
    attempts.append(workflow.confirm_and_create_work_order(pid)["status"])
    # 5. wrong proposal id
    attempts.append(workflow.confirm_and_create_work_order("deadbeef")["status"])
    assert all(status != "CREATED" for status in attempts), attempts
    assert aims.writes == []


def test_declining_on_screen_discards_the_draft_and_writes_nothing():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    propose(workflow)
    assert workflow.ui_reject()["status"] == "REJECTED"
    assert workflow.proposal is None and aims.writes == []


# ---------------------------------------------------------------- duplicate protection
def test_replaying_the_same_confirmed_request_leaves_one_record():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes")
    results = [workflow.confirm_and_create_work_order(proposal["proposal_id"], "yes")["status"] for _ in range(5)]
    assert results[0] == "CREATED"
    assert len(aims.records) == 1


def test_idempotency_key_replayed_at_the_adapter_level_returns_the_original_record():
    aims = StandInAims()
    workflow, adapter = make_session(aims)
    proposal = propose(workflow)
    prepared = workflow.proposal["prepared"]
    first = adapter.create_cycle_count(prepared["proposal"], "retry-key-0001", prepared["confirmation_token"])
    again = adapter.create_cycle_count(prepared["proposal"], "retry-key-0001", prepared["confirmation_token"])
    assert first["status"] == "CREATED" and again["status"] == "ALREADY_PROCESSED"
    assert first["cycle_count_id"] == again["cycle_count_id"]
    assert len(aims.records) == 1


# ---------------------------------------------------------------- corrections
def test_spoken_correction_replaces_the_proposed_count_and_only_the_corrected_value_is_saved():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    first = propose(workflow, 12)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "no, it is fourteen not twelve")
    assert workflow.confirm_and_create_work_order(first["proposal_id"])["status"] == "NOT_CONFIRMED"
    second = workflow.propose_cycle_count(SKU, 14)
    assert "14" in second["readback_text"] and second["proposal_id"] != first["proposal_id"]
    # the superseded proposal can no longer be confirmed
    assert workflow.confirm_and_create_work_order(first["proposal_id"])["status"] == "BLOCKED"
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes that is right")
    assert workflow.confirm_and_create_work_order(second["proposal_id"])["status"] == "CREATED"
    assert [r["physicalCount"] for r in aims.records] == [14]


# ---------------------------------------------------------------- multilingual confirmation
@pytest.mark.parametrize("language,yes_reply,no_reply", [
    ("English", "Yes, confirm it", "No, that is wrong"),
    ("Hindi", "हाँ ठीक है", "नहीं रुको"),
    ("Bengali", "হ্যাঁ ঠিক আছে", "না ভুল হয়েছে"),
])
def test_confirm_and_decline_work_in_each_language(language, yes_reply, no_reply):
    declined = StandInAims()
    workflow, _ = make_session(declined)
    workflow.language = language
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, no_reply)
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NOT_CONFIRMED"
    assert declined.writes == []

    accepted = StandInAims()
    workflow, _ = make_session(accepted)
    workflow.language = language
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, yes_reply)
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"], yes_reply)["status"] == "CREATED"
    assert len(accepted.records) == 1


# ---------------------------------------------------------------- invalid structured output
@pytest.mark.parametrize("bad_count", [-1, "twelve", 12.5, None, True, [12], {"n": 12}])
def test_invalid_model_arguments_are_rejected_before_any_aims_call(bad_count):
    aims = StandInAims()
    workflow, _ = make_session(aims)
    workflow.lookup_count_sku(SKU)
    assert workflow.propose_cycle_count(SKU, bad_count)["status"] == "VALIDATION_ERROR"
    assert workflow.proposal is None and aims.writes == []


def test_model_cannot_propose_an_unverified_or_invented_sku():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    assert workflow.lookup_count_sku("NOT-A-SKU")["status"] == "NOT_FOUND"
    assert workflow.propose_cycle_count("NOT-A-SKU", 3)["status"] == "BLOCKED"
    assert aims.writes == []


def test_tampered_payload_fails_the_signed_confirmation_check():
    aims = StandInAims()
    workflow, adapter = make_session(aims)
    propose(workflow)
    prepared = workflow.proposal["prepared"]
    tampered = dict(prepared["proposal"], physical_count=99999)
    result = adapter.create_cycle_count(tampered, "tamper-key-0001", prepared["confirmation_token"])
    assert result["status"] == "CONFIRMATION_INVALID" and aims.writes == []


# ---------------------------------------------------------------- failure handling
def test_aims_outage_is_reported_as_not_saved_and_the_proposal_stays_retryable():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes")
    aims.down = True
    outage = workflow.confirm_and_create_work_order(proposal["proposal_id"], "yes")
    assert outage["status"] in ("ERROR", "CONFIRMATION_INVALID") and "Do not claim success" in outage["instruction"]
    assert aims.records == []
    aims.down = False
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"], "yes")["status"] == "CREATED"
    assert len(aims.records) == 1


def test_on_screen_confirm_button_completes_the_workflow_without_any_spoken_confirmation():
    """Deterministic fallback for the confirmation step: it needs no model speech or transcript."""
    aims = StandInAims()
    workflow, _ = make_session(aims)
    propose(workflow)
    assert workflow.ui_confirm()["status"] == "BLOCKED"  # read-back has not finished yet
    workflow.note_assistant_turn_complete()
    assert workflow.ui_confirm()["status"] == "CREATED"
    assert len(aims.records) == 1


# ---------------------------------------------------------------- authorization (agent side)
def test_viewer_session_cannot_be_used_for_the_manager_workflow():
    aims = StandInAims(role="VIEWER")
    client = httpx.Client(base_url="http://aims.test", transport=httpx.MockTransport(aims.handle))
    adapter = AimsAdapter(base_url="http://aims.test", token="jwt", confirmation_secret="secret",
                          expected_role="MANAGER", client=client)
    assert adapter.validate_session()["status"] == "ERROR"
    workflow = AimsManagerWorkflowSession(adapter)
    assert workflow.prepare_cycle_count_review("any-id", "APPROVED", "")["status"] != "PROPOSED"


# ---------------------------------------------------------------- latency (backend only)
def test_backend_latency_from_request_to_prepared_action_and_submission_is_small():
    """Backend-only: excludes Gemini Live, network and speech. Reported in DEMO_EVIDENCE.md."""
    prepare_ms, submit_ms = [], []
    for _ in range(20):
        aims = StandInAims()
        workflow, _ = make_session(aims)
        t0 = time.perf_counter()
        workflow.lookup_count_sku(SKU)
        proposal = workflow.propose_cycle_count(SKU, 12)
        prepare_ms.append((time.perf_counter() - t0) * 1000)
        workflow.note_assistant_turn_complete()
        operator_says(workflow, "yes")
        t1 = time.perf_counter()
        assert workflow.confirm_and_create_work_order(proposal["proposal_id"], "yes")["status"] == "CREATED"
        submit_ms.append((time.perf_counter() - t1) * 1000)
    assert max(prepare_ms) < 500 and max(submit_ms) < 500


# ---------------------------------------------------------------- regression: UI state for count/return proposals
def test_snapshot_with_a_pending_count_proposal_is_serialisable_and_exposes_confirm_state():
    """Regression: snapshot() raised KeyError('priority') for count/return proposals, and main.py's
    send_state() swallows exceptions, so the browser never received the proposal or Confirm button."""
    aims = StandInAims()
    workflow, _ = make_session(aims)
    propose(workflow, 12)
    state = json.loads(json.dumps(workflow.snapshot(), default=str))
    assert state["proposal"]["confirmed"] is False
    assert state["proposal"]["fields"]["physical_count"] == 12
    assert str(SYSTEM_STOCK) not in json.dumps(state)


# ---------------------------------------------------------------- code-switched speech
from FactoryVoice_BuildwithGemini_NeuralForge.backend import prompt_aims  # noqa: E402
from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import classify_confirmation  # noqa: E402


@pytest.mark.parametrize("reply,expected", [
    ("haan confirm kar do", "YES"), ("yes bhai kar do", "YES"), ("ha ji theek hai go ahead", "YES"),
    ("yes thik ache submit koro", "YES"), ("हाँ confirm कर दो", "YES"), ("হ্যাঁ confirm করো", "YES"),
    ("nahi nahi wrong hai, twelve nahi fourteen", "NO"), ("haan lekin ruko", "NO"),
    ("thik ache kintu thamo", "NO"), ("नहीं wrong है", "NO"), ("না wait করো", "NO"),
    ("machine ka belt bahut awaaz kar raha hai", "UNCLEAR"), ("machine ta khub sound korche", "UNCLEAR"),
])
def test_code_switched_replies_are_classified_safely(reply, expected):
    assert classify_confirmation(reply) == expected


@pytest.mark.parametrize("reply", ["the order is right here on the rack", "ok so the belt stopped at noon",
                                   "I am not sure the right count"])
def test_ordinary_sentences_containing_weak_words_are_never_a_yes(reply):
    """Regression: 'right' / 'ok' inside an unrelated sentence used to be read as confirmation."""
    assert classify_confirmation(reply) != "YES"


@pytest.mark.parametrize("reply", ["ok", "okay", "right", "sure", "accha"])
def test_short_standalone_acknowledgements_still_confirm(reply):
    assert classify_confirmation(reply) == "YES"


@pytest.mark.parametrize("name", ["AIMS_SYSTEM_PROMPT", "AIMS_RETURN_SYSTEM_PROMPT",
                                  "AIMS_COUNT_SYSTEM_PROMPT", "AIMS_MANAGER_SYSTEM_PROMPT"])
def test_every_voice_flow_prompt_carries_the_code_switching_rules(name):
    prompt = getattr(prompt_aims, name)
    for phrase in ("Hinglish", "digit by digit", "Never guess an identifier", "A correction is never a confirmation",
                   "Hindi mixed with Bengali", "merely because the language is ambiguous", "exactly as spoken"):
        assert phrase in prompt, (name, phrase)

# ---------------------------------------------------------------------------
# ROI worksheet: these are ARITHMETIC checks on synthetic numbers, not measurements.
# ---------------------------------------------------------------------------
from FactoryVoice_BuildwithGemini_NeuralForge.benchmarks import roi  # noqa: E402


def _write_log(path, rows):
    path.write_text("task,method,seconds,completed,errors\n" + "\n".join(rows) + "\n", encoding="utf-8")


def test_roi_arithmetic_on_synthetic_inputs(tmp_path):
    log = tmp_path / "log.csv"
    _write_log(log, ["incident,manual,100,yes,0", "incident,manual,120,yes,1",
                     "incident,voice,40,yes,0", "incident,voice,60,yes,0"])
    rows = roi.load_log(log)
    manual, voice = roi.summarise(rows, "manual"), roi.summarise(rows, "voice")
    result = roi.compute(manual, voice, cloud_cost=0.0, hourly_cost=36.0, reports_per_day=10, working_days=10)
    assert manual["median_seconds"] == 110 and voice["median_seconds"] == 50
    assert result["seconds_saved_per_task"] == 60
    assert result["annual_tasks"] == 100


def test_roi_refuses_to_run_without_every_input(tmp_path):
    log = tmp_path / "log.csv"
    _write_log(log, ["incident,manual,100,yes,0", "incident,voice,40,yes,0"])
    with pytest.raises(SystemExit):
        roi.main(["--log", str(log)])


def test_roi_refuses_a_log_with_no_rows_for_a_method(tmp_path):
    log = tmp_path / "log.csv"
    _write_log(log, [])
    with pytest.raises(ValueError):
        roi.main(["--log", str(log), "--cloud-cost-per-session", "0", "--hourly-cost", "1",
                  "--reports-per-day", "1", "--working-days", "1"])

# ---------------------------------------------------------------------------
# Interruption and disconnect (state-machine level; real barge-in audio is NOT tested here)
# ---------------------------------------------------------------------------
def test_yes_spoken_over_an_unfinished_readback_is_not_a_confirmation():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    operator_says(workflow, "yes")  # operator talks over the read-back; no assistant turn_complete yet
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] != "CREATED"
    assert aims.writes == []


def test_a_proposal_cannot_be_confirmed_from_a_new_session_after_a_disconnect():
    aims = StandInAims()
    first, _ = make_session(aims)
    proposal = propose(first)
    first.note_assistant_turn_complete()
    # connection drops: a reconnect builds a brand-new session; the old proposal id must be dead
    second, _ = make_session(aims)
    operator_says(second, "yes")
    assert second.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "BLOCKED"
    assert aims.writes == []

# ---------------------------------------------------------------------------
# Priority 2: noise, hesitation and wrong-machine correction (text-level; no audio)
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("fragment", ["", "...", "uh", "hmm", "[noise]", "s s s", "ye", "ess", "kya"])
def test_noise_like_fragments_never_confirm(fragment):
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, fragment)
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] != "CREATED"
    assert aims.writes == []


@pytest.mark.parametrize("reply", ["yes but change it", "hmm yeah maybe", "haan lekin thoda badlo",
                                   "yes but I am not sure", "ha kintu ektu bodlao"])
def test_a_yes_with_a_hedge_is_not_a_confirmation(reply):
    assert classify_confirmation(reply) == "UNCLEAR"


def test_hedged_yes_leaves_the_proposal_pending_and_writes_nothing():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes but change it")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NEEDS_CLEAR_CONFIRMATION"
    assert aims.writes == []
    # The hedge stays in this proposal's transcript, so a later "yes" cannot rescue it (fails safe).
    operator_says(workflow, "yes confirm")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NEEDS_CLEAR_CONFIRMATION"
    assert aims.writes == []
    # Recovery: the model re-reads a fresh proposal (as the prompt requires after a change), then a clear yes works.
    again = propose(workflow, count=13)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "yes confirm")
    assert workflow.confirm_and_create_work_order(again["proposal_id"])["status"] == "CREATED"
    assert len(aims.writes) == 1


def test_no_wait_cancels_the_pending_confirmation():
    aims = StandInAims()
    workflow, _ = make_session(aims)
    proposal = propose(workflow)
    workflow.note_assistant_turn_complete()
    operator_says(workflow, "No, wait")
    assert workflow.confirm_and_create_work_order(proposal["proposal_id"])["status"] == "NOT_CONFIRMED"
    assert aims.writes == []


def test_operator_corrects_the_machine_id_and_only_the_corrected_draft_is_confirmable(adapter):
    from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import WorkflowSession
    wf = WorkflowSession(adapter)
    for machine in ("M-12", "M-101"):
        assert wf.lookup_machine(machine)["status"] == "VERIFIED"
        wf.check_open_work_orders(machine, ["OVERHEATING"], "overheating")
    first = wf.propose_work_order("M-12", "overheating", ["OVERHEATING"], "RUNNING")
    wf.note_model_activity(); wf.note_user_text("no, it's M-101"); wf.note_turn_boundary()
    second = wf.propose_work_order("M-101", "overheating", ["OVERHEATING"], "RUNNING", distinct_from_existing=True)
    assert second["status"] == "PROPOSED", second  # M-101 has a seeded open ticket; operator says it is a different fault
    wf.note_model_activity(); wf.note_user_text("yes"); wf.note_turn_boundary()
    assert wf.confirm_and_create_work_order(first["proposal_id"])["status"] == "BLOCKED"
    assert wf.confirm_and_create_work_order(second["proposal_id"])["status"] == "CREATED"
    assert "M-101" in second["readback_text"] and "M-12" not in second["readback_text"]
