"""Per-voice-session workflow: the "agent tool gateway" + "workflow service" from the architecture.

Gemini may only call the methods declared in ``tool_declarations()``. Every safety rule is enforced HERE, in
deterministic code, not merely requested in the prompt:

  1. A machine is only usable after ``lookup_machine`` returned VERIFIED in this session.
  2. A proposal can only be built after the duplicate check ran for that machine.
  3. Nothing is written until the operator confirms the exact proposal that was read back
     (a fresh operator utterance after the read-back, or the on-screen Confirm button).
  4. Creation uses a stable idempotency key + an HMAC confirmation token bound to the exact payload.
  5. A work-order ID is only ever reported if the CMMS returned it.
"""

from __future__ import annotations

import re
import time
import uuid

from backend import policy
from backend.cmms_adapter import CmmsAdapter

# Lexicons for the deterministic confirmation guard. Matching is substring-based on a lower-cased
# transcript, covering English / Hindi / Bengali in both native script and Roman transliteration.
AFFIRMATIVE = [
    "yes", "yeah", "yep", "yup", "confirm", "correct", "right", "okay", "ok ", "go ahead", "proceed", "sure",
    "haan", "han ", "haa", "ji ", "theek", "thik", "sahi", "kar do", "kardo", "kar dijiye", "kar dena",
    "hyan", "hya ", "ha ", "thik ache", "thik achhe", "koro", "kore dao", "korey dao", "kore dau",
    "हाँ", "हां", "हा ", "जी", "ठीक", "सही", "कर दो", "कर दीजिए", "कर दें", "कन्फर्म", "कन्फ़र्म",
    "হ্যাঁ", "হ্যা", "হাঁ", "হা ", "ঠিক", "করো", "করুন", "কর ", "কনফার্ম", "ঠিক আছে",
]
NEGATIVE = [
    "no", "nope", "don't", "do not", "dont", "wrong", "incorrect", "cancel", "stop", "wait", "not yet", "hold on",
    "nahi", "nahin", "mat ", "ruko", "ruk ", "galat", "na na", "nai ", "thamo", "thamun", "bhul", "vul", "na,",
    "नहीं", "नही", "ना ", "मत", "रुको", "रुकिए", "गलत", "रद्द", "रुक",
    "না", "নয়", "থামো", "থামুন", "ভুল", "বাতিল", "দাঁড়াও", "দাড়াও",
]


def _has_word(text: str, items: list[str]) -> bool:
    t = f" {text.lower().strip()} "
    for it in items:
        if re.fullmatch(r"[a-z' ,]+", it):
            if re.search(rf"(?<![a-z]){re.escape(it.strip(' ,'))}(?![a-z])", t):
                return True
        elif it in t:
            return True
    return False


def classify_confirmation(transcript: str) -> str:
    """Return 'YES', 'NO' or 'UNCLEAR' for an operator reply to a read-back."""
    t = (transcript or "").strip()
    if not t:
        return "UNCLEAR"
    neg, aff = _has_word(t, NEGATIVE), _has_word(t, AFFIRMATIVE)
    if neg:
        return "NO"  # any hint of refusal/hesitation wins: fail safe
    return "YES" if aff else "UNCLEAR"


def tool_declarations() -> list[dict]:
    cat = {"type": "ARRAY", "items": {"type": "STRING", "enum": policy.CATEGORIES},
           "description": "Fault categories that apply, only from what the operator actually described."}
    return [
        {
            "name": "lookup_machine",
            "description": "Verify a machine ID against the factory asset registry. MUST be called before using any "
                           "machine ID. Returns VERIFIED with authoritative details, or NOT_FOUND.",
            "parameters": {"type": "OBJECT", "properties": {
                "machine_id": {"type": "STRING", "description": "Machine ID exactly as understood, e.g. M-12"}},
                "required": ["machine_id"]},
        },
        {
            "name": "check_open_work_orders",
            "description": "After a machine is VERIFIED, search open maintenance tickets on that machine for a "
                           "possible duplicate of the reported fault. Must be called before propose_work_order.",
            "parameters": {"type": "OBJECT", "properties": {
                "machine_id": {"type": "STRING"}, "categories": cat,
                "symptoms": {"type": "STRING", "description": "Operator's own description of the fault, in English"}},
                "required": ["machine_id", "symptoms"]},
        },
        {
            "name": "propose_work_order",
            "description": "Prepare (NOT create) a work order and get the exact read-back text to speak. Call again "
                           "with corrected fields whenever the operator changes anything; the old proposal is replaced.",
            "parameters": {"type": "OBJECT", "properties": {
                "machine_id": {"type": "STRING"},
                "description": {"type": "STRING", "description": "Fault description in English using only what the "
                                                                 "operator said. No invented causes or durations."},
                "categories": cat,
                "reported_operating_state": {"type": "STRING", "enum": policy.OPERATING_STATES,
                                             "description": "RUNNING/STOPPED only if the operator said so, else UNKNOWN"},
                "safety_concern": {"type": "BOOLEAN", "description": "true only if the operator raised a safety risk"},
                "distinct_from_existing": {"type": "BOOLEAN", "description": "true only if the operator explicitly said "
                                           "this is a DIFFERENT problem from an open ticket that was flagged as similar"},
                "language": {"type": "STRING", "description": "Operator language, e.g. Bengali, Hindi, English, Hinglish"}},
                "required": ["machine_id", "description"]},
        },
        {
            "name": "confirm_and_create_work_order",
            "description": "Create the work order for the proposal that was read back. ONLY call after the operator "
                           "has clearly said yes to the read-back in a NEW utterance. Never call it on your own.",
            "parameters": {"type": "OBJECT", "properties": {
                "proposal_id": {"type": "STRING"},
                "operator_confirmation_quote": {"type": "STRING",
                                                "description": "The operator's words that confirmed (any language)"}},
                "required": ["proposal_id"]},
        },
        {
            "name": "undo_last_work_order",
            "description": "Undo: cancel the work order created in this session when the operator says it was a mistake.",
            "parameters": {"type": "OBJECT", "properties": {"reason": {"type": "STRING"}}},
        },
        {
            "name": "get_work_order_status",
            "description": "Read the current state of a work order from the CMMS.",
            "parameters": {"type": "OBJECT", "properties": {"work_order_id": {"type": "STRING"}},
                           "required": ["work_order_id"]},
        },
        {
            "name": "request_human_handoff",
            "description": "Escalate to a human maintenance planner/supervisor: unclear speech that persists, a "
                           "possible safety hazard, a duplicate the operator disputes, or anything outside policy.",
            "parameters": {"type": "OBJECT", "properties": {
                "reason": {"type": "STRING"}, "summary": {"type": "STRING"},
                "urgency": {"type": "STRING", "enum": ["NORMAL", "URGENT"]}}, "required": ["reason"]},
        },
    ]


class WorkflowSession:
    def __init__(self, adapter: CmmsAdapter, actor: str = "operator"):
        self.adapter = adapter
        self.actor = actor
        self.session_id = uuid.uuid4().hex[:12]
        self.language: str | None = None
        self.verified: dict[str, dict] = {}
        self.dup_checked: dict[str, dict] = {}
        self.proposal: dict | None = None
        self.created: list[dict] = []
        self.handoffs: list[dict] = []
        self.user_utterances = 0
        self._user_active = False
        self._transcript_since_proposal = ""
        self._utterances_at_proposal = 0
        self.state = "LISTENING"

    # ------------------------------------------------ conversation hooks
    def note_user_text(self, text: str) -> None:
        if not self._user_active:
            self.user_utterances += 1
            self._user_active = True
        if self.proposal and not self.proposal.get("confirmed"):
            self._transcript_since_proposal += " " + text

    def note_turn_boundary(self) -> None:
        self._user_active = False

    def note_model_activity(self) -> None:
        self._user_active = False

    # ------------------------------------------------------ tools
    def lookup_machine(self, machine_id: str = "", **_) -> dict:
        res = self.adapter.lookup_machine(machine_id)
        if res.get("status") == "VERIFIED":
            m = res["machine"]
            self.verified[m["machine_id"]] = m
            self.state = "MACHINE_VERIFIED"
            if m["status"] == "DECOMMISSIONED":
                res["warning"] = "This machine is DECOMMISSIONED; tickets cannot be raised against it."
        elif res.get("status") == "NOT_FOUND":
            res["instruction"] = ("Tell the operator this ID was not found. Do NOT guess a replacement. Ask them to "
                                  "repeat or spell the ID digit by digit.")
        elif res.get("status") == "ERROR":
            res["instruction"] = "Verification is unavailable. Do not treat the machine as verified."
        return res

    def check_open_work_orders(self, machine_id: str = "", categories=None, symptoms: str = "", **_) -> dict:
        mid = policy.normalize_machine_id(machine_id)
        if mid not in self.verified:
            return {"status": "BLOCKED", "message": "Machine not verified yet. Call lookup_machine first."}
        res = self.adapter.find_open_work_orders(mid, list(categories or []), symptoms)
        if res.get("status") in ("MATCHES_FOUND", "NO_MATCH"):
            self.dup_checked[mid] = {"status": res["status"], "matches": [m["work_order_id"] for m in res["matches"]]}
            self.state = "DUPLICATE_CHECKED"
            if res["status"] == "MATCHES_FOUND":
                res["instruction"] = (
                    "Tell the operator an open ticket already exists for a similar fault and read its ID and "
                    "description. Ask whether their problem is the same (then do NOT create a new ticket; offer "
                    "to add to the existing one via a human handoff) or a clearly DIFFERENT problem.")
        return res

    def propose_work_order(self, machine_id: str = "", description: str = "", categories=None,
                           reported_operating_state: str = "UNKNOWN", safety_concern: bool = False,
                           distinct_from_existing: bool = False, language: str | None = None, **_) -> dict:
        mid = policy.normalize_machine_id(machine_id)
        if mid not in self.verified:
            return {"status": "BLOCKED", "message": "Machine not verified yet. Call lookup_machine first."}
        chk = self.dup_checked.get(mid)
        if chk is None:
            return {"status": "BLOCKED", "message": "Run check_open_work_orders for this machine first."}
        if chk["status"] == "MATCHES_FOUND" and not distinct_from_existing:
            return {"status": "BLOCKED", "message": (
                f"Open ticket(s) {', '.join(chk['matches'])} may already cover this fault. Ask the operator; only "
                "if they say it is a different problem call again with distinct_from_existing=true.")}
        if language:
            self.language = language
        res = self.adapter.prepare_work_order({
            "machine_id": mid, "description": description, "categories": list(categories or []),
            "reported_operating_state": reported_operating_state or "UNKNOWN",
            "safety_concern": bool(safety_concern), "distinct_from_existing": bool(distinct_from_existing)})
        if res.get("status") != "PREPARED":
            return res
        if self.proposal and not self.proposal.get("confirmed"):
            self.adapter.record_event("PROPOSAL_SUPERSEDED", actor="agent", request_id=self.session_id, machine_id=mid,
                                      details={"old": self.proposal["proposal_id"]})
        prop = res["proposal"]
        m = res["machine"]
        readback = (f"Machine {prop['machine_id']} ({m['machine_name']}, {m['location']}). "
                    f"Reported problem: {prop['description']}. Operating state reported: "
                    f"{prop['reported_operating_state']}. Priority by policy: {res['priority']}."
                    + (" This needs supervisor approval before work starts." if res["approval_required"] else ""))
        self.proposal = {
            "proposal_id": uuid.uuid4().hex[:8], "prepared": res, "readback": readback, "confirmed": False,
            "created_at": time.time(),
        }
        self._transcript_since_proposal = ""
        self._utterances_at_proposal = self.user_utterances
        self.state = "AWAITING_CONFIRMATION"
        return {
            "status": "PROPOSED", "proposal_id": self.proposal["proposal_id"], "readback_text": readback,
            "priority": res["priority"], "priority_reasons": res["priority_reasons"],
            "approval_required": res["approval_required"],
            "instruction": ("Read this back to the operator in THEIR language, then STOP and wait for their answer. "
                            "Do not call confirm_and_create_work_order until they clearly say yes."),
        }

    def confirm_and_create_work_order(self, proposal_id: str = "", operator_confirmation_quote: str = "",
                                      via_ui: bool = False, **_) -> dict:
        p = self.proposal
        if not p or p["proposal_id"] != proposal_id:
            return {"status": "BLOCKED", "message": "No such pending proposal. Call propose_work_order first."}
        if p.get("confirmed"):
            return self._create(p)  # idempotent retry of the same confirmed proposal
        if not via_ui:
            if self.user_utterances <= self._utterances_at_proposal:
                self.adapter.record_event("CONFIRMATION_BLOCKED", actor="agent", request_id=self.session_id,
                                          machine_id=p["prepared"]["proposal"]["machine_id"],
                                          details={"why": "no operator utterance after read-back"})
                return {"status": "BLOCKED", "message": "The operator has not answered the read-back yet. "
                                                          "Read it back and wait for their reply."}
            verdict = classify_confirmation(self._transcript_since_proposal)
            if verdict == "NO":
                self.adapter.record_event("CONFIRMATION_DECLINED", actor="operator", request_id=self.session_id,
                                          machine_id=p["prepared"]["proposal"]["machine_id"],
                                          details={"heard": self._transcript_since_proposal.strip()[:200]})
                return {"status": "NOT_CONFIRMED", "message": "The operator's reply sounded like a no or a correction. "
                                                              "Ask what to change; do not create the ticket."}
            if verdict == "UNCLEAR":
                return {"status": "NEEDS_CLEAR_CONFIRMATION",
                        "message": "The reply was not a clear yes. Ask a short yes/no question, or ask them to press "
                                   "Confirm on screen."}
        p["confirmed"] = True
        self.adapter.record_event("OPERATOR_CONFIRMED", actor="operator", request_id=self.session_id,
                                  machine_id=p["prepared"]["proposal"]["machine_id"],
                                  details={"via": "ui_button" if via_ui else "voice",
                                           "quote": (operator_confirmation_quote or self._transcript_since_proposal)[:200]})
        return self._create(p)

    def _create(self, p: dict) -> dict:
        prep = p["prepared"]
        key = f"{self.session_id}-{prep['payload_hash'][:16]}"  # stable per confirmed payload -> retry-safe
        res = self.adapter.create_work_order(prep["proposal"], key, prep["confirmation_token"], self.actor,
                                             self.language)
        status = res.get("status")
        if status in ("CREATED", "ALREADY_PROCESSED"):
            if not any(c["work_order_id"] == res["work_order_id"] for c in self.created):
                self.created.append(res["work_order"] if "work_order" in res else {"work_order_id": res["work_order_id"]})
            wo = res.get("work_order", {})
            self.state = "PENDING_APPROVAL" if wo.get("state") == "PENDING_APPROVAL" else "CREATED"
            res["instruction"] = ("Tell the operator the work order ID " + res["work_order_id"] +
                                  (" is created but waits for supervisor approval (a human will review it)."
                                   if wo.get("state") == "PENDING_APPROVAL" else " is created.") +
                                  " Mention they can say 'undo' if it was a mistake.")
        elif status == "DUPLICATE_FOUND":
            self.state = "DUPLICATE_CHECKED"
            p["confirmed"] = False
            res["instruction"] = "Tell the operator an open ticket was found in the final check; nothing was created."
        else:
            p["confirmed"] = False
            res["instruction"] = ("Tell the operator the work order was NOT created and nothing was saved. Offer to "
                                  "retry or hand off to a human. Never claim success.")
        return res

    def undo_last_work_order(self, reason: str = "", **_) -> dict:
        if not self.created:
            return {"status": "NOTHING_TO_UNDO", "message": "No work order was created in this session."}
        ref = self.created[-1]["work_order_id"]
        res = self.adapter.cancel_work_order(ref, reason or "operator requested undo", self.actor)
        if res.get("status") == "OK":
            self.state = "CANCELLED"
            res["instruction"] = f"Tell the operator {ref} was cancelled."
        return res

    def get_work_order_status(self, work_order_id: str = "", **_) -> dict:
        return self.adapter.get_work_order(work_order_id)

    def request_human_handoff(self, reason: str = "", summary: str = "", urgency: str = "NORMAL", **_) -> dict:
        entry = {"reason": reason, "summary": summary, "urgency": urgency, "at": time.time()}
        self.handoffs.append(entry)
        self.adapter.record_event("HUMAN_HANDOFF", actor="agent", request_id=self.session_id,
                                  details={"reason": reason, "summary": summary, "urgency": urgency})
        self.state = "HANDOFF"
        return {"status": "HANDOFF_REQUESTED",
                "instruction": ("Tell the operator a supervisor/planner has been notified and will follow up. For "
                                "any urgent safety risk, remind them to follow the site's own safety procedure and "
                                "contact the supervisor directly now. Do NOT say the machine is safe.")}

    # ------------------------------------------------------ UI bridge
    def ui_confirm(self) -> dict:
        if not self.proposal:
            return {"status": "BLOCKED", "message": "Nothing to confirm."}
        return self.confirm_and_create_work_order(self.proposal["proposal_id"], "(on-screen Confirm button)", via_ui=True)

    def ui_reject(self) -> dict:
        if not self.proposal:
            return {"status": "BLOCKED", "message": "Nothing to reject."}
        mid = self.proposal["prepared"]["proposal"]["machine_id"]
        self.adapter.record_event("CONFIRMATION_DECLINED", actor="operator", request_id=self.session_id,
                                  machine_id=mid, details={"via": "ui_button"})
        self.proposal = None
        self.state = "DUPLICATE_CHECKED" if mid in self.dup_checked else "LISTENING"
        return {"status": "REJECTED", "message": "Proposal discarded; nothing was written."}

    def tool_mapping(self) -> dict:
        return {
            "lookup_machine": self.lookup_machine,
            "check_open_work_orders": self.check_open_work_orders,
            "propose_work_order": self.propose_work_order,
            "confirm_and_create_work_order": self.confirm_and_create_work_order,
            "undo_last_work_order": self.undo_last_work_order,
            "get_work_order_status": self.get_work_order_status,
            "request_human_handoff": self.request_human_handoff,
        }

    def snapshot(self) -> dict:
        p = self.proposal
        return {
            "session_id": self.session_id,
            "state": self.state,
            "language": self.language,
            "verified_machines": list(self.verified.values()),
            "duplicate_checks": self.dup_checked,
            "proposal": None if not p else {
                "proposal_id": p["proposal_id"], "readback": p["readback"], "confirmed": p["confirmed"],
                "priority": p["prepared"]["priority"], "approval_required": p["prepared"]["approval_required"],
                "approval_reason": p["prepared"]["approval_reason"],
                "fields": p["prepared"]["proposal"],
            },
            "created": self.created,
            "handoffs": self.handoffs,
        }
