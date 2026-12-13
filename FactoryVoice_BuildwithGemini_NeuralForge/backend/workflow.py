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
from backend.agentic_services import (
    DiagnosticTriageAgent,
    ProposalComplianceAgent,
    SafetyProtocolAgent,
    SmartDispatchAgent,
)
from backend.cmms_adapter import CmmsAdapter
from backend.knowledge_base import WarehouseKnowledgeBase

# Lexicons for the deterministic confirmation guard. Matching is substring-based on a lower-cased
# transcript, covering English / Hindi / Bengali in both native script and Roman transliteration.
AFFIRMATIVE = [
    "yes", "yeah", "yep", "yup", "confirm", "correct", "that is right", "that's right", "thats right", "go ahead",
    "proceed",
    "haan", "han ", "haa", "ji ", "theek", "thik", "sahi", "kar do", "kardo", "kar dijiye", "kar dena",
    "hyan", "hya ", "ha ", "thik ache", "thik achhe", "koro", "kore dao", "korey dao", "kore dau",
    "हाँ", "हां", "हा ", "जी", "ठीक", "सही", "कर दो", "कर दीजिए", "कर दें", "कन्फर्म", "कन्फ़र्म",
    "হ্যাঁ", "হ্যা", "হাঁ", "হা ", "ঠিক", "করো", "করুন", "কর ", "কনফার্ম", "ঠিক আছে",
]
# Words that often appear inside unrelated sentences ("the order is right here", "ok so the belt stopped").
# They only count as a "yes" when the whole reply is very short.
WEAK_AFFIRMATIVE = ["ok", "okay", "right", "sure", "accha", "achha"]
WEAK_MAX_WORDS = 3
# A "yes" that carries one of these is a hesitation or an edit request, not a confirmation: ask again.
HEDGES = [
    "but", "maybe", "perhaps", "not sure", "i think", "instead", "change", "lekin", "magar", "kintu", "tobe",
    "शायद", "लेकिन", "मगर", "বদলে", "কিন্তু", "হয়তো",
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
    if not aff and len(t.split()) <= WEAK_MAX_WORDS:
        aff = _has_word(t, WEAK_AFFIRMATIVE)
    if aff and _has_word(t, HEDGES):
        return "UNCLEAR"
    return "YES" if aff else "UNCLEAR"


def tool_declarations(include_undo: bool = True, include_agentic: bool = True) -> list[dict]:
    cat = {"type": "ARRAY", "items": {"type": "STRING", "enum": policy.CATEGORIES},
           "description": "Fault categories that apply, only from what the operator actually described."}
    tools = [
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

    if include_agentic:
        tools.extend([
            {
                "name": "diagnose_root_cause",
                "description": "Perform multi-variable root-cause analysis on machine symptoms to identify failure modes, required technician skill, and estimated downtime.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "machine_id": {"type": "STRING"},
                        "symptoms": {"type": "STRING", "description": "Fault symptoms described by the operator."},
                        "categories": cat,
                    },
                    "required": ["machine_id", "symptoms"],
                },
            },
            {
                "name": "evaluate_safety_protocol",
                "description": "Evaluate OSHA / LOTO safety containment rules, PPE requirements, and perimeter evacuation hazard level for a reported fault.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "symptoms": {"type": "STRING"},
                        "categories": cat,
                        "safety_concern": {"type": "BOOLEAN"},
                    },
                    "required": ["symptoms"],
                },
            },
            {
                "name": "lookup_spare_parts",
                "description": "Query available replacement parts, on-hand inventory levels, and bin locations for a machine or fault category.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "machine_id": {"type": "STRING", "description": "Machine ID to find compatible parts for."},
                        "query": {"type": "STRING", "description": "Part name, SKU, or category to search."},
                    },
                },
            },
            {
                "name": "reserve_spare_parts",
                "description": "Soft-reserve units of a replacement spare part SKU from inventory for the maintenance work order.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "sku": {"type": "STRING", "description": "Exact spare part SKU."},
                        "quantity": {"type": "INTEGER", "description": "Quantity to reserve."},
                        "work_order_ref": {"type": "STRING", "description": "Associated work order reference ID, if created."},
                    },
                    "required": ["sku"],
                },
            },
            {
                "name": "recommend_dispatch",
                "description": "Determine technician specialty routing, required diagnostic tools, and SLA response time window for a machine ticket.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "machine_id": {"type": "STRING"},
                        "required_skill": {"type": "STRING", "enum": ["MECHANICAL", "ELECTRICAL", "HYDRAULICS", "AUTOMATION", "UTILITIES"]},
                    },
                    "required": ["machine_id"],
                },
            },
            {
                "name": "verify_proposal_compliance",
                "description": "Autonomous self-reflection tool: verifies draft proposal completeness, safety rules, and duplicate resolution before asking confirmation.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "proposal_id": {"type": "STRING"},
                    },
                    "required": ["proposal_id"],
                },
            },
        ])

    if not include_undo:
        tools = [
            tool for tool in tools
            if tool["name"] != "undo_last_work_order"
        ]
    return tools


class WorkflowSession:
    def __init__(self, adapter: CmmsAdapter, actor: str = "operator"):
        self.adapter = adapter
        self.supports_cancel = getattr(adapter, "supports_cancel", True)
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

        # Agentic AI sub-agents and registries
        self.diagnostic_agent = DiagnosticTriageAgent()
        self.safety_agent = SafetyProtocolAgent()
        self.dispatch_agent = SmartDispatchAgent()
        self.compliance_agent = ProposalComplianceAgent()
        self.reservations: list[dict] = []
        self.diagnoses: dict[str, dict] = {}
        self.safety_evaluations: list[dict] = []
        self.dispatch_recommendations: dict[str, dict] = {}

    # ------------------------------------------------ conversation hooks
    def note_user_text(self, text: str) -> None:
        if not self._user_active:
            self.user_utterances += 1
            self._user_active = True
        if self.proposal and not self.proposal.get("confirmed"):
            self._transcript_since_proposal += " " + text

    def note_turn_boundary(self) -> None:
        self._user_active = False

    def note_assistant_turn_complete(self) -> None:
        self.note_turn_boundary()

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
        if self.language not in ("English", "Hindi", "Bengali"):
            self.language = language if language in ("English", "Hindi", "Bengali") else "English"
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

    @staticmethod
    def _proposal_target(proposal: dict) -> str:
        fields = proposal["prepared"]["proposal"]
        return str(fields.get("machine_id") or fields.get("sku") or fields.get("incident_type") or "")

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
                                          machine_id=self._proposal_target(p),
                                          details={"why": "no operator utterance after read-back"})
                return {"status": "BLOCKED", "message": "The operator has not answered the read-back yet. "
                                                          "Read it back and wait for their reply."}
            verdict = classify_confirmation(self._transcript_since_proposal)
            if verdict == "NO":
                self.adapter.record_event("CONFIRMATION_DECLINED", actor="operator", request_id=self.session_id,
                                          machine_id=self._proposal_target(p),
                                          details={"heard": self._transcript_since_proposal.strip()[:200]})
                return {"status": "NOT_CONFIRMED", "message": "The operator's reply sounded like a no or a correction. "
                                                              "Ask what to change; do not create the ticket."}
            if verdict == "UNCLEAR":
                return {"status": "NEEDS_CLEAR_CONFIRMATION",
                        "message": "The reply was not a clear yes. Ask a short yes/no question, or ask them to press "
                                   "Confirm on screen."}
        p["confirmed"] = True
        self.adapter.record_event("OPERATOR_CONFIRMED", actor="operator", request_id=self.session_id,
                                  machine_id=self._proposal_target(p),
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
            if self.supports_cancel:
                undo_instruction = " Mention they can say 'undo' if it was a mistake."
            else:
                undo_instruction = (
                    " If it was a mistake, tell them to contact their supervisor. "
                    "Do not claim it was cancelled."
                )

            pending_review = wo.get("state") in (
                "PENDING_APPROVAL",
                "PENDING_REVIEW",
            )

            res["instruction"] = (
                "Tell the operator the incident/work order ID "
                + res["work_order_id"]
                + (
                    " has been filed and is pending manager review."
                    if pending_review
                    else " has been filed."
                )
                + undo_instruction
            )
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
        return {
            "status": "HANDOFF_REQUESTED",
            "instruction": (
                "Tell the operator the handoff request was recorded locally, "
                "but no supervisor notification was sent by this integration. "
                "Ask them to contact their supervisor directly. For urgent safety "
                "risks, remind them to follow the site's safety procedure immediately. "
                "Do NOT say the machine is safe."
            )
        }

    # ------------------------------------------------------ UI bridge
    def ui_confirm(self) -> dict:
        if not self.proposal:
            return {"status": "BLOCKED", "message": "Nothing to confirm."}
        return self.confirm_and_create_work_order(self.proposal["proposal_id"], "(on-screen Confirm button)", via_ui=True)

    def ui_reject(self) -> dict:
        if not self.proposal:
            return {"status": "BLOCKED", "message": "Nothing to reject."}
        # Return and cycle-count proposals have no machine_id.
        mid = self.proposal["prepared"]["proposal"].get("machine_id")
        self.adapter.record_event("CONFIRMATION_DECLINED", actor="operator", request_id=self.session_id,
                                  machine_id=mid, details={"via": "ui_button"})
        self.proposal = None
        self.state = "DUPLICATE_CHECKED" if mid in self.dup_checked else "LISTENING"
        return {"status": "REJECTED", "message": "Proposal discarded; nothing was written."}

    # ---------------------------------------------------- Agentic AI tools
    def diagnose_root_cause(self, machine_id: str = "", symptoms: str = "", categories=None, **_) -> dict:
        mid = policy.normalize_machine_id(machine_id) if machine_id else ""
        machine_info = self.verified.get(mid)
        res = self.diagnostic_agent.diagnose(mid, symptoms, list(categories or []), machine_info)
        self.diagnoses[mid] = res.get("diagnosis", {})
        return res

    def evaluate_safety_protocol(self, symptoms: str = "", categories=None, safety_concern: bool = False, **_) -> dict:
        res = self.safety_agent.evaluate_hazard(symptoms, list(categories or []), bool(safety_concern))
        self.safety_evaluations.append(res.get("safety_protocol", {}))
        return res

    def lookup_spare_parts(self, machine_id: str = "", query: str = "", **_) -> dict:
        mid = policy.normalize_machine_id(machine_id) if machine_id else ""
        return self.adapter.lookup_spare_parts(mid, query)

    def reserve_spare_parts(self, sku: str = "", quantity: int = 1, work_order_ref: str = "", **_) -> dict:
        qty = int(quantity) if isinstance(quantity, (int, str)) and str(quantity).isdigit() else 1
        res = self.adapter.reserve_spare_part(sku, qty, work_order_ref, actor=self.actor)
        if res.get("status") == "RESERVED":
            self.reservations.append(res)
        return res

    def recommend_dispatch(self, machine_id: str = "", required_skill: str = "MECHANICAL", **_) -> dict:
        mid = policy.normalize_machine_id(machine_id) if machine_id else ""
        machine = self.verified.get(mid, {})
        dept = machine.get("department", "General")
        crit = machine.get("criticality", "NORMAL")
        prio = self.proposal["prepared"]["priority"] if self.proposal else "NORMAL"
        res = self.dispatch_agent.recommend_technician(dept, prio, required_skill, crit)
        self.dispatch_recommendations[mid] = res.get("recommendation", {})
        return res

    def verify_proposal_compliance(self, proposal_id: str = "", **_) -> dict:
        if not self.proposal or self.proposal.get("proposal_id") != proposal_id:
            return {"status": "BLOCKED", "message": "No active proposal with this ID."}
        prep = self.proposal.get("prepared", {})
        mid = self._proposal_target(self.proposal)
        dup_chk = self.dup_checked.get(mid)
        return self.compliance_agent.verify_proposal_compliance(
            prep.get("proposal", {}), self.verified.get(mid), dup_chk
        )

    def tool_mapping(self, include_undo: bool = True, include_agentic: bool = True) -> dict:
        mapping = {
            "lookup_machine": self.lookup_machine,
            "check_open_work_orders": self.check_open_work_orders,
            "propose_work_order": self.propose_work_order,
            "confirm_and_create_work_order": self.confirm_and_create_work_order,
            "undo_last_work_order": self.undo_last_work_order,
            "get_work_order_status": self.get_work_order_status,
            "request_human_handoff": self.request_human_handoff,
        }

        if include_agentic:
            mapping.update({
                "diagnose_root_cause": self.diagnose_root_cause,
                "evaluate_safety_protocol": self.evaluate_safety_protocol,
                "lookup_spare_parts": self.lookup_spare_parts,
                "reserve_spare_parts": self.reserve_spare_parts,
                "recommend_dispatch": self.recommend_dispatch,
                "verify_proposal_compliance": self.verify_proposal_compliance,
            })

        if not include_undo:
            mapping.pop("undo_last_work_order", None)

        return mapping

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
                # Return and cycle-count proposals have no priority/approval fields.
                "priority": p["prepared"].get("priority", "NORMAL"),
                "approval_required": p["prepared"].get("approval_required", False),
                "approval_reason": p["prepared"].get("approval_reason"),
                "fields": p["prepared"]["proposal"],
            },
            "created": self.created,
            "handoffs": self.handoffs,
            "reservations": self.reservations,
            "diagnoses": self.diagnoses,
            "safety_evaluations": self.safety_evaluations,
            "dispatch_recommendations": self.dispatch_recommendations,
        }


def aims_tool_declarations() -> list[dict]:
    categories = {
        "type": "ARRAY",
        "items": {"type": "STRING", "enum": policy.CATEGORIES},
        "description": "Fault categories supported by AIMS.",
    }
    return [
        {
            "name": "lookup_inventory_stock",
            "description": "Read-only exact SKU lookup for available stock and the item's aisle, rack, and bin. Never guesses an SKU.",
            "parameters": {"type": "OBJECT", "properties": {"sku": {"type": "STRING"}}, "required": ["sku"]},
        },
        {
            "name": "get_my_incident_history",
            "description": "Read-only status and resolution-event history for incidents reported by the signed-in Viewer. Never returns other reporters' incidents.",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "get_my_pending_confirmations",
            "description": "Read-only list of the signed-in Viewer's incidents that a Manager marked resolved and that still need the Viewer's confirmation in AIMS. Call it at the start of a session. The Viewer confirms on screen in AIMS; this tool never confirms anything.",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "get_my_return_requests",
            "description": "Read-only status of defective-item return requests submitted by the signed-in Viewer.",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "search_site_procedure",
            "description": "Read-only search of the shared academic warehouse incident playbook. Use concise English retrieval terms while preserving exact machine codes and SKUs. The returned content is not an approved site procedure.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "query": {
                        "type": "STRING",
                        "description": "Concise English search terms for the operator's question; preserve exact identifiers.",
                    },
                },
                "required": ["query"],
            },
        },
        {
            "name": "summarize_incident_history",
            "description": "Read-only aggregate summary of AIMS incident counts, monthly trends, recurring assets and categories, and open incident age. Returns no reporter names or incident descriptions.",
            "parameters": {
                "type": "OBJECT",
                "properties": {},
            },
        },
        {
            "name": "lookup_incident_target",
            "description": "Verify a MACHINE code or SKU against AIMS, or record the operator-stated warehouse location. OTHER incidents need no asset target. Always call before checking duplicates or proposing.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "incident_type": {"type": "STRING", "enum": ["MACHINE", "SKU", "LOCATION", "OTHER"]},
                    "identifier": {"type": "STRING", "description": "Machine code, SKU, or aisle/rack/bin location; omit for OTHER."},
                },
                "required": ["incident_type"],
            },
        },
        {
            "name": "check_open_incidents",
            "description": "Search all open AIMS incidents for this category and verified target, across reporters, before proposing a new incident.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "incident_type": {"type": "STRING", "enum": ["MACHINE", "SKU", "LOCATION", "OTHER"]},
                    "identifier": {"type": "STRING"},
                    "categories": categories,
                    "symptoms": {"type": "STRING"},
                },
                "required": ["incident_type", "symptoms"],
            },
        },
        {
            "name": "propose_incident",
            "description": "Prepare an AIMS incident for read-back only; it is not saved. If a similar open incident exists, set new_incident_required=true only after the operator requests a new report.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "incident_type": {"type": "STRING", "enum": ["MACHINE", "SKU", "LOCATION", "OTHER"]},
                    "identifier": {"type": "STRING", "description": "Verified machine code/SKU, warehouse location, or empty for OTHER."},
                    "description": {"type": "STRING"},
                    "categories": categories,
                    "reported_operating_state": {"type": "STRING", "enum": policy.OPERATING_STATES},
                    "safety_concern": {"type": "BOOLEAN"},
                    "new_incident_required": {"type": "BOOLEAN"},
                    "language": {"type": "STRING", "enum": ["English", "Hindi", "Bengali"]},
                },
                "required": ["incident_type", "description"],
            },
        },
        {
            "name": "confirm_and_create_work_order",
            "description": "Create the prepared AIMS incident only after a NEW operator utterance clearly confirms the read-back. Never call it on your own.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "proposal_id": {"type": "STRING"},
                    "operator_confirmation_quote": {"type": "STRING"},
                },
                "required": ["proposal_id"],
            },
        },
        {
            "name": "get_work_order_status",
            "description": "Read an existing AIMS incident's current status and resolution note.",
            "parameters": {
                "type": "OBJECT",
                "properties": {"work_order_id": {"type": "STRING"}},
                "required": ["work_order_id"],
            },
        },
        {
            "name": "request_human_handoff",
            "description": "Ask the operator to contact a supervisor when the issue is unsafe, unclear, or outside policy. This does not send a notification.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "reason": {"type": "STRING"},
                    "summary": {"type": "STRING"},
                    "urgency": {"type": "STRING", "enum": ["NORMAL", "URGENT"]},
                },
                "required": ["reason"],
            },
        },
    ]


def aims_manager_tool_declarations() -> list[dict]:
    return [
        {"name": "query_manager_incidents", "description": "Read-only, backend sourced AIMS incident summary and filtered records.",
         "parameters": {"type": "OBJECT", "properties": {
             "status": {"type": "STRING", "enum": ["PENDING_REVIEW", "IN_PROGRESS", "ESCALATED", "AWAITING_VIEWER_CONFIRMATION", "RESOLVED"]},
             "sku": {"type": "STRING"}, "category": {"type": "STRING", "enum": policy.CATEGORIES},
             "reporter": {"type": "STRING"}, "start_date": {"type": "STRING"}, "end_date": {"type": "STRING"},
             "replenishment_only": {"type": "BOOLEAN"}, "limit": {"type": "INTEGER"}}}},
        {"name": "get_manager_incident_details", "description": "Read exact incident and resolution history from AIMS by exact UUID.",
         "parameters": {"type": "OBJECT", "properties": {"incident_id": {"type": "STRING"}}, "required": ["incident_id"]}},
        {"name": "lookup_inventory_stock", "description": "Read-only exact SKU stock and warehouse location from AIMS.",
         "parameters": {"type": "OBJECT", "properties": {"sku": {"type": "STRING"}}, "required": ["sku"]}},
        {"name": "prepare_incident_resolution", "description": "Prepare an AIMS resolution proposal for exact incident UUID and manager-provided resolution note. Does not write.",
         "parameters": {"type": "OBJECT", "properties": {"incident_id": {"type": "STRING"}, "resolution_note": {"type": "STRING"}}, "required": ["incident_id", "resolution_note"]}},
        {"name": "confirm_incident_resolution", "description": "Apply the exact prepared resolution only after fresh explicit operator confirmation.",
         "parameters": {"type": "OBJECT", "properties": {"proposal_id": {"type": "STRING"}, "operator_confirmation_quote": {"type": "STRING"}}, "required": ["proposal_id", "operator_confirmation_quote"]}},
        {"name": "get_shift_handover", "description": "Read-only shift handover: open incidents, pending cycle counts, pending returns and orders awaiting the manager, with ranked priorities. Counts are computed by AIMS; narrate them without adding numbers.",
         "parameters": {"type": "OBJECT", "properties": {}}},
        {"name": "list_pending_cycle_counts", "description": "Read-only list of cycle counts waiting for manager review, largest variance first.",
         "parameters": {"type": "OBJECT", "properties": {"limit": {"type": "INTEGER"}}}},
        {"name": "prepare_cycle_count_review", "description": "Prepare approval or rejection of one submitted cycle count by exact UUID. Does not write. Approving applies the variance to stock.",
         "parameters": {"type": "OBJECT", "properties": {
             "count_id": {"type": "STRING"}, "decision": {"type": "STRING", "enum": ["APPROVED", "REJECTED"]},
             "review_note": {"type": "STRING"}}, "required": ["count_id", "decision"]}},
        {"name": "confirm_cycle_count_review", "description": "Apply the exact prepared cycle count review only after fresh explicit operator confirmation.",
         "parameters": {"type": "OBJECT", "properties": {"proposal_id": {"type": "STRING"}, "operator_confirmation_quote": {"type": "STRING"}}, "required": ["proposal_id", "operator_confirmation_quote"]}},
        {"name": "list_pending_returns", "description": "Read-only list of defective-item returns waiting for inspection.",
         "parameters": {"type": "OBJECT", "properties": {"limit": {"type": "INTEGER"}}}},
        {"name": "prepare_return_resolution", "description": "Prepare the inspection outcome of one pending return by exact UUID. Does not write. RESTOCKED adds the units back to stock; DAMAGED_SCRAPPED does not.",
         "parameters": {"type": "OBJECT", "properties": {
             "return_id": {"type": "STRING"}, "outcome": {"type": "STRING", "enum": ["RESTOCKED", "DAMAGED_SCRAPPED"]},
             "resolution_note": {"type": "STRING"}}, "required": ["return_id", "outcome"]}},
        {"name": "confirm_return_resolution", "description": "Apply the exact prepared return outcome only after fresh explicit operator confirmation.",
         "parameters": {"type": "OBJECT", "properties": {"proposal_id": {"type": "STRING"}, "operator_confirmation_quote": {"type": "STRING"}}, "required": ["proposal_id", "operator_confirmation_quote"]}},
    ]


class AimsManagerWorkflowSession(WorkflowSession):
    """Manager tools are a constrained gateway to the authenticated AIMS API."""

    def __init__(self, adapter: CmmsAdapter):
        super().__init__(adapter, actor="manager")
        self.pending_resolution = None
        self._resolution_cache = {}

    def note_user_text(self, text: str) -> None:
        if not self._user_active:
            self.user_utterances += 1
            self._user_active = True
        if self.pending_resolution:
            self._transcript_since_proposal += " " + text

    def note_assistant_turn_complete(self) -> None:
        if self.pending_resolution and not self.pending_resolution.get("readback_delivered"):
            self.pending_resolution["readback_delivered"] = True
            self._utterances_at_proposal = self.user_utterances
            self._transcript_since_proposal = ""
        super().note_assistant_turn_complete()

    def _adapter_call(self, name: str, *args, **kwargs) -> dict:
        method = getattr(self.adapter, name, None)
        if method is None:
            return {"status": "ERROR", "message": "This AIMS capability is unavailable."}
        return method(*args, **kwargs)

    def _open_proposal(self, kind: str, fields: dict, readback: str) -> dict:
        proposal_id = uuid.uuid4().hex
        self.pending_resolution = {"proposal_id": proposal_id, "kind": kind, **fields,
                                  "readback_delivered": False, "readback": readback, "result": None}
        self._utterances_at_proposal = self.user_utterances
        self._transcript_since_proposal = ""
        self.state = "AWAITING_CONFIRMATION"
        return {"status": "PROPOSED", "proposal_id": proposal_id, "readback_text": readback}

    def _confirm_pending(self, kind: str, proposal_id: str, via_ui: bool, apply) -> dict:
        """Shared guards for every manager write: exact proposal, delivered
        read-back, then a fresh affirmative operator utterance (or UI button)."""
        proposal = self.pending_resolution
        if proposal_id in self._resolution_cache:
            return self._resolution_cache[proposal_id]
        if not proposal or proposal.get("proposal_id") != proposal_id or proposal.get("kind") != kind:
            return {"status": "BLOCKED", "message": "No matching pending AIMS proposal."}
        if not proposal.get("readback_delivered"):
            return {"status": "BLOCKED", "message": "Wait until the AIMS read-back finishes."}
        if not via_ui and self.user_utterances <= self._utterances_at_proposal:
            return {"status": "BLOCKED", "message": "A new operator confirmation after the read-back is required."}
        # Never trust the model-supplied quote as proof of confirmation. Use only
        # the operator transcript captured by this session's receive loop.
        if not via_ui and classify_confirmation(self._transcript_since_proposal) != "YES":
            return {"status": "BLOCKED", "message": "Confirmation was not clearly affirmative."}
        result = apply(proposal)
        if result.get("status") in ("UPDATED", "ALREADY_PROCESSED"):
            self._resolution_cache[proposal_id] = result
            proposal["result"] = result
            proposal["confirmed"] = True
            self.state = "COMPLETED"
        return result

    def get_shift_handover(self, **_) -> dict:
        return self._adapter_call("get_handover_brief")

    def list_pending_cycle_counts(self, limit: int = 20, **_) -> dict:
        return self._adapter_call("get_pending_cycle_counts", limit)

    def list_pending_returns(self, limit: int = 20, **_) -> dict:
        return self._adapter_call("get_pending_returns", limit)

    def prepare_cycle_count_review(self, count_id: str = "", decision: str = "", review_note: str = "", **_) -> dict:
        verdict = str(decision or "").strip().upper()
        if not count_id or verdict not in ("APPROVED", "REJECTED"):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact cycle count ID and APPROVED or REJECTED."}
        found = self._adapter_call("get_cycle_count", count_id)
        if found.get("status") != "OK":
            return found
        count = found["record"]
        if count.get("status") != "SUBMITTED":
            return {"status": "BLOCKED", "message": "This cycle count was already reviewed."}
        note = " ".join(str(review_note or "").split()) or f"{verdict.capitalize()} by manager via FactoryVoice."
        variance = count.get("variance") or 0
        if verdict == "APPROVED":
            effect = (f"Stock for {count.get('sku')} will change by {variance:+d} to match the physical count of {count.get('physical_count')}."
                      if variance else "The count matches the system, so stock will not change.")
        else:
            effect = "Stock will not change."
        readback = (f"{verdict.capitalize()} cycle count for {count.get('sku')}: system {count.get('system_count')}, "
                    f"physical {count.get('physical_count')}, variance {variance:+d}. {effect} Note: {note}.")
        return self._open_proposal("cycle_count", {"count_id": count_id, "decision": verdict, "review_note": note}, readback)

    def confirm_cycle_count_review(self, proposal_id: str = "", operator_confirmation_quote: str = "", via_ui: bool = False, **_) -> dict:
        return self._confirm_pending(
            "cycle_count", proposal_id, via_ui,
            lambda p: self._adapter_call("review_cycle_count", p["count_id"], p["decision"], p["review_note"]),
        )

    def prepare_return_resolution(self, return_id: str = "", outcome: str = "", resolution_note: str = "", **_) -> dict:
        result_status = str(outcome or "").strip().upper()
        if not return_id or result_status not in ("RESTOCKED", "DAMAGED_SCRAPPED"):
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact return ID and RESTOCKED or DAMAGED_SCRAPPED."}
        found = self._adapter_call("get_return", return_id)
        if found.get("status") != "OK":
            return found
        rma = found["record"]
        if rma.get("status") != "PENDING_INSPECTION":
            return {"status": "BLOCKED", "message": "This return was already resolved."}
        note = " ".join(str(resolution_note or "").split()) or f"Marked {result_status.replace('_', ' ').lower()} by manager via FactoryVoice."
        effect = (f"{rma.get('quantity')} unit(s) will be added back to stock." if result_status == "RESTOCKED"
                  else "The units will be written off and stock will not change.")
        readback = f"Resolve the return of {rma.get('quantity')} x {rma.get('sku')} as {result_status.replace('_', ' ').lower()}. {effect} Note: {note}."
        return self._open_proposal("return", {"return_id": return_id, "outcome": result_status, "resolution_note": note}, readback)

    def confirm_return_resolution(self, proposal_id: str = "", operator_confirmation_quote: str = "", via_ui: bool = False, **_) -> dict:
        return self._confirm_pending(
            "return", proposal_id, via_ui,
            lambda p: self._adapter_call("resolve_return", p["return_id"], p["outcome"], p["resolution_note"]),
        )

    def query_manager_incidents(self, **filters) -> dict:
        return self.adapter.get_manager_incidents(**filters)

    def get_manager_incident_details(self, incident_id: str = "", **_) -> dict:
        return self.adapter.get_manager_incident(incident_id)

    def lookup_inventory_stock(self, sku: str = "", **_) -> dict:
        return self.adapter.lookup_inventory(sku)

    def prepare_incident_resolution(self, incident_id: str = "", resolution_note: str = "", **_) -> dict:
        if not incident_id or not resolution_note or len(str(resolution_note).strip()) < 3:
            return {"status": "VALIDATION_ERROR", "message": "Provide the exact incident ID and resolution details."}
        result = self.adapter.get_manager_incident(incident_id)
        if result.get("status") != "OK":
            return result
        incident = result["incident"]
        if incident.get("status") in ("RESOLVED", "AWAITING_VIEWER_CONFIRMATION"):
            return {"status": "BLOCKED", "message": "AIMS incident is already resolved or awaiting reporter confirmation."}
        clean_note = " ".join(str(resolution_note).split())
        readback = f"Mark AIMS incident {incident_id} as addressed with this note: {clean_note}. AIMS will await the reporter's confirmation. No inventory or purchase order will be changed."
        return self._open_proposal("incident", {"incident_id": incident_id, "resolution_note": clean_note}, readback)

    def confirm_incident_resolution(self, proposal_id: str = "", operator_confirmation_quote: str = "", via_ui: bool = False, **_) -> dict:
        return self._confirm_pending(
            "incident", proposal_id, via_ui,
            lambda p: self.adapter.resolve_manager_incident(p["incident_id"], p["resolution_note"]),
        )

    def ui_confirm(self) -> dict:
        if not self.pending_resolution:
            return {"status": "BLOCKED", "message": "Nothing to confirm."}
        confirm = {
            "incident": self.confirm_incident_resolution,
            "cycle_count": self.confirm_cycle_count_review,
            "return": self.confirm_return_resolution,
        }[self.pending_resolution["kind"]]
        return confirm(self.pending_resolution["proposal_id"], via_ui=True)

    def ui_reject(self) -> dict:
        if not self.pending_resolution:
            return {"status": "BLOCKED", "message": "Nothing to reject."}
        self.pending_resolution = None
        self.state = "LISTENING"
        return {"status": "REJECTED", "message": "Resolution proposal discarded; AIMS was not changed."}

    def tool_mapping(self, include_undo: bool = False) -> dict:
        return {"query_manager_incidents": self.query_manager_incidents,
                "get_manager_incident_details": self.get_manager_incident_details,
                "lookup_inventory_stock": self.lookup_inventory_stock,
                "prepare_incident_resolution": self.prepare_incident_resolution,
                "confirm_incident_resolution": self.confirm_incident_resolution,
                "get_shift_handover": self.get_shift_handover,
                "list_pending_cycle_counts": self.list_pending_cycle_counts,
                "prepare_cycle_count_review": self.prepare_cycle_count_review,
                "confirm_cycle_count_review": self.confirm_cycle_count_review,
                "list_pending_returns": self.list_pending_returns,
                "prepare_return_resolution": self.prepare_return_resolution,
                "confirm_return_resolution": self.confirm_return_resolution}

    def snapshot(self) -> dict:
        snapshot = super().snapshot()
        snapshot["proposal"] = self.pending_resolution
        return snapshot


class AimsWorkflowSession(WorkflowSession):
    """AIMS-specific workflow for registered assets and unscoped warehouse incidents."""

    def __init__(
        self,
        adapter: CmmsAdapter,
        actor: str = "operator",
        knowledge_base: WarehouseKnowledgeBase | None = None,
    ):
        super().__init__(adapter, actor)
        self.knowledge_base = knowledge_base or WarehouseKnowledgeBase()
        self.target_keys: dict[str, dict] = {}
        self.dup_checked = {}
        self._duplicate_utterances_at_check: dict[str, int] = {}
        self._duplicate_replies: dict[str, str] = {}

    def note_user_text(self, text: str) -> None:
        super().note_user_text(text)
        for key, utterance_count in self._duplicate_utterances_at_check.items():
            if self.user_utterances > utterance_count:
                self._duplicate_replies[key] = (
                    self._duplicate_replies.get(key, "") + " " + text
                )

    def note_assistant_turn_complete(self) -> None:
        proposal = self.proposal
        if proposal and not proposal.get("confirmed") and not proposal.get("readback_delivered"):
            proposal["readback_delivered"] = True
            self._utterances_at_proposal = self.user_utterances
            self._transcript_since_proposal = ""
        super().note_assistant_turn_complete()

    @staticmethod
    def _target_key(incident_type: str, identifier: str = "") -> str:
        value = policy.normalize_machine_id(identifier) if incident_type == "MACHINE" else identifier.strip().upper()
        return f"{incident_type}:{value}"

    def lookup_incident_target(self, incident_type: str = "", identifier: str = "", **_) -> dict:
        kind = str(incident_type or "").upper()
        code = str(identifier or "").strip()
        if kind == "MACHINE":
            result = self.adapter.lookup_machine(code)
            if result.get("status") != "VERIFIED":
                return result
            source = result["machine"]
            target = {
                "incident_type": kind,
                "identifier": source["machine_id"],
                "id": source["id"],
                "name": source["machine_name"],
                "location": source.get("location") or "Location not specified",
            }
        elif kind == "SKU":
            lookup_item = getattr(self.adapter, "lookup_item", None)
            if lookup_item is None:
                return {"status": "ERROR", "message": "SKU lookup is not available in this mode."}
            result = lookup_item(code)
            if result.get("status") != "VERIFIED":
                return result
            source = result["item"]
            target = {
                "incident_type": kind,
                "identifier": source["sku"],
                "id": source["id"],
                "name": source["name"],
            }
        elif kind == "LOCATION":
            if not code or len(code) > 150:
                return {"status": "VALIDATION_ERROR", "message": "Provide a warehouse location of 1 to 150 characters."}
            target = {
                "incident_type": kind,
                "identifier": code,
                "id": None,
                "name": "Warehouse location",
            }
            result = {"status": "VERIFIED", "message": "Warehouse location recorded."}
        elif kind == "OTHER":
            target = {
                "incident_type": kind,
                "identifier": "",
                "id": None,
                "name": "General warehouse issue",
            }
            result = {"status": "VERIFIED", "message": "General warehouse incident selected."}
        else:
            return {"status": "VALIDATION_ERROR", "message": "Choose MACHINE, SKU, LOCATION, or OTHER."}

        key = self._target_key(kind, target["identifier"])
        self.target_keys[key] = target
        self.verified[key] = target
        self.state = "TARGET_VERIFIED"
        result["target"] = target
        return result

    def check_open_incidents(self, incident_type: str = "", identifier: str = "",
                             categories=None, symptoms: str = "", **_) -> dict:
        kind = str(incident_type or "").upper()
        key = self._target_key(kind, str(identifier or ""))
        target = self.target_keys.get(key)
        if not target:
            return {"status": "BLOCKED", "message": "Verify the incident category and target against AIMS first."}
        finder = getattr(self.adapter, "find_open_incidents", None)
        if finder is None:
            return {"status": "ERROR", "message": "AIMS incident search is unavailable."}
        result = finder(kind, target["identifier"], list(categories or []), symptoms)
        if result.get("status") in ("MATCHES_FOUND", "NO_MATCH"):
            self.dup_checked[key] = {
                "status": result["status"],
                "matches": [m["work_order_id"] for m in result.get("matches", [])],
                "past_resolutions": result.get("past_resolutions", []),
            }
            self._duplicate_utterances_at_check[key] = self.user_utterances
            self._duplicate_replies[key] = ""
            self.state = "DUPLICATE_CHECKED"
            past_res = result.get("past_resolutions", [])
            if result["status"] == "MATCHES_FOUND":
                result["instruction"] = (
                    "Describe each matching incident's ID, status, description, and any resolution note. "
                    "Ask whether that existing incident/resolution is sufficient or whether the operator "
                    "requires a new report. Do not prepare a new incident until they explicitly request one."
                )
            elif past_res:
                top_fix = past_res[0].get("resolution_note")
                top_desc = past_res[0].get("description")
                top_date = str(past_res[0].get("resolved_at") or "")[:10]
                result["instruction"] = (
                    f"A previous similar incident on this target (\"{top_desc}\") was resolved (Date: {top_date}) with fix: \"{top_fix}\". State only these recorded details; do not add symptoms or causes. "
                    f"Inform the operator of this previous solution and ask if it resolves the issue. If they are satisfied, "
                    f"do not create a new incident. If they say no or request a new report, proceed with propose_incident."
                )
        return result

    def propose_incident(self, incident_type: str = "", identifier: str = "", description: str = "",
                         categories=None, reported_operating_state: str = "UNKNOWN",
                         safety_concern: bool = False, new_incident_required: bool = False,
                         language: str | None = None, **_) -> dict:
        kind = str(incident_type or "").upper()
        key = self._target_key(kind, str(identifier or ""))
        target = self.target_keys.get(key)
        if not target:
            return {"status": "BLOCKED", "message": "Verify the incident category and target against AIMS first."}
        check = self.dup_checked.get(key)
        if check is None:
            return {"status": "BLOCKED", "message": "Check open AIMS incidents before preparing a report."}
        if check["status"] == "MATCHES_FOUND" and not new_incident_required:
            return {
                "status": "BLOCKED",
                "message": "An open similar incident exists. Ask whether its status or resolution is sufficient; only proceed if the operator explicitly requests a new incident.",
            }
        if check["status"] == "MATCHES_FOUND":
            if self.user_utterances <= self._duplicate_utterances_at_check.get(key, self.user_utterances):
                return {"status": "BLOCKED", "message": "Wait for the operator to answer whether a new incident is required."}
            if classify_confirmation(self._duplicate_replies.get(key, "")) != "YES":
                return {"status": "BLOCKED", "message": "The operator has not clearly requested a new incident. Do not prepare one."}
        if self.language not in ("English", "Hindi", "Bengali"):
            self.language = language if language in ("English", "Hindi", "Bengali") else "English"
        prep = self.adapter.prepare_work_order({
            "incident_type": kind,
            "target_id": target["identifier"],
            "description": description,
            "categories": list(categories or []),
            "reported_operating_state": reported_operating_state or "UNKNOWN",
            "safety_concern": bool(safety_concern),
            "distinct_from_existing": bool(new_incident_required),
        })
        if prep.get("status") != "PREPARED":
            return prep
        if self.proposal and not self.proposal.get("confirmed"):
            self.adapter.record_event("PROPOSAL_SUPERSEDED", actor="agent", request_id=self.session_id)
        proposal = prep["proposal"]
        details = f"{target['name']} ({target['identifier']})" if target["identifier"] else target["name"]
        readback = (
            f"{kind.title()} incident for {details}. Reported problem: {proposal['description']}. "
            f"Reported operating state: {proposal['reported_operating_state']}."
        )
        self.proposal = {
            "proposal_id": uuid.uuid4().hex[:8],
            "prepared": prep,
            "readback": readback,
            "confirmed": False,
            "readback_delivered": False,
            "created_at": time.time(),
            "target_key": key,
        }
        self._transcript_since_proposal = ""
        self._utterances_at_proposal = self.user_utterances
        self.state = "AWAITING_CONFIRMATION"
        return {
            "status": "PROPOSED",
            "proposal_id": self.proposal["proposal_id"],
            "readback_text": readback,
            "priority": prep["priority"],
            "instruction": "Read this back in the selected language. Then stop and wait for a clear, explicit yes before creating anything.",
        }

    def confirm_and_create_work_order(self, proposal_id: str = "", operator_confirmation_quote: str = "",
                                      via_ui: bool = False, **kwargs) -> dict:
        proposal = self.proposal
        if not proposal or proposal["proposal_id"] != proposal_id:
            return {"status": "BLOCKED", "message": "No such pending proposal."}
        if not proposal.get("readback_delivered"):
            return {"status": "BLOCKED", "message": "The read-back has not finished. Wait for it before confirming."}
        if not via_ui and self.user_utterances <= self._utterances_at_proposal:
            return {"status": "BLOCKED", "message": "Wait for a new operator confirmation after the read-back."}
        return super().confirm_and_create_work_order(
            proposal_id,
            operator_confirmation_quote,
            via_ui=via_ui,
            **kwargs,
        )

    def summarize_incident_history(self, **_) -> dict:
        summarize = getattr(self.adapter, "get_incident_analytics", None)
        if summarize is None:
            return {"status": "ERROR", "message": "AIMS incident analytics are unavailable."}
        return summarize()

    def lookup_inventory_stock(self, sku: str = "", **_) -> dict:
        lookup = getattr(self.adapter, "lookup_inventory", None)
        if lookup is None:
            return {"status": "ERROR", "message": "Inventory lookup is unavailable."}
        return lookup(sku)

    def get_my_incident_history(self, **_) -> dict:
        lookup = getattr(self.adapter, "get_my_incidents", None)
        if lookup is None:
            return {"status": "ERROR", "message": "Incident history is unavailable."}
        return lookup()

    def get_my_pending_confirmations(self, **_) -> dict:
        lookup = getattr(self.adapter, "get_my_pending_confirmations", None)
        if lookup is None:
            return {"status": "ERROR", "message": "Pending confirmations are unavailable."}
        return lookup()

    def get_my_return_requests(self, **_) -> dict:
        lookup = getattr(self.adapter, "get_my_return_requests", None)
        if lookup is None:
            return {"status": "ERROR", "message": "Return request history is unavailable."}
        return lookup()

    def search_site_procedure(self, query: str = "", **_) -> dict:
        return self.knowledge_base.search(query)

    def ui_reject(self) -> dict:
        if not self.proposal:
            return {"status": "BLOCKED", "message": "Nothing to reject."}
        self.adapter.record_event("CONFIRMATION_DECLINED", actor="operator", request_id=self.session_id)
        self.proposal = None
        self.state = "DUPLICATE_CHECKED" if self.dup_checked else "LISTENING"
        return {"status": "REJECTED", "message": "Proposal discarded; nothing was written."}

    def tool_mapping(self, include_undo: bool = False) -> dict:
        return {
            "lookup_inventory_stock": self.lookup_inventory_stock,
            "get_my_incident_history": self.get_my_incident_history,
            "get_my_pending_confirmations": self.get_my_pending_confirmations,
            "get_my_return_requests": self.get_my_return_requests,
            "search_site_procedure": self.search_site_procedure,
            "summarize_incident_history": self.summarize_incident_history,
            "lookup_incident_target": self.lookup_incident_target,
            "check_open_incidents": self.check_open_incidents,
            "propose_incident": self.propose_incident,
            "confirm_and_create_work_order": self.confirm_and_create_work_order,
            "get_work_order_status": self.get_work_order_status,
            "request_human_handoff": self.request_human_handoff,
        }

    def snapshot(self) -> dict:
        snapshot = super().snapshot()
        snapshot["verified_targets"] = list(self.target_keys.values())
        if snapshot["proposal"]:
            snapshot["proposal"]["readback_delivered"] = self.proposal.get("readback_delivered", False)
        return snapshot


def aims_return_tool_declarations() -> list[dict]:
    return [
        {
            "name": "lookup_inventory_stock",
            "description": "Read-only exact SKU lookup for available stock and the item's aisle, rack, and bin. Never guesses an SKU.",
            "parameters": {"type": "OBJECT", "properties": {"sku": {"type": "STRING"}}, "required": ["sku"]},
        },
        {
            "name": "get_my_incident_history",
            "description": "Read-only status and resolution-event history for incidents reported by the signed-in Viewer.",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "get_my_return_requests",
            "description": "Read-only status of return requests submitted by the signed-in Viewer.",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "lookup_return_sku",
            "description": "Verify the exact return SKU against AIMS and retrieve its authoritative item ID and name before preparing a return.",
            "parameters": {
                "type": "OBJECT",
                "properties": {"sku": {"type": "STRING"}},
                "required": ["sku"],
            },
        },
        {
            "name": "propose_return_request",
            "description": "Prepare a return request for read-back only; it is not saved until the operator clearly confirms.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "sku": {"type": "STRING"},
                    "quantity": {"type": "INTEGER"},
                    "reason": {"type": "STRING"},
                    "language": {"type": "STRING", "enum": ["English", "Hindi", "Bengali"]},
                },
                "required": ["sku", "quantity", "reason"],
            },
        },
        {
            "name": "confirm_and_create_return_request",
            "description": "Submit the prepared AIMS return request only after a NEW operator utterance clearly confirms the read-back.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "proposal_id": {"type": "STRING"},
                    "operator_confirmation_quote": {"type": "STRING"},
                },
                "required": ["proposal_id"],
            },
        },
    ]


class AimsReturnWorkflowSession(WorkflowSession):
    """AIMS return-request workflow with the same explicit confirmation guard as incidents."""

    def __init__(self, adapter: CmmsAdapter, actor: str = "operator"):
        super().__init__(adapter, actor)
        self.verified_items: dict[str, dict] = {}

    def note_assistant_turn_complete(self) -> None:
        proposal = self.proposal
        if proposal and not proposal.get("confirmed") and not proposal.get("readback_delivered"):
            proposal["readback_delivered"] = True
            self._utterances_at_proposal = self.user_utterances
            self._transcript_since_proposal = ""
        super().note_assistant_turn_complete()

    def lookup_return_sku(self, sku: str = "", **_) -> dict:
        lookup_item = getattr(self.adapter, "lookup_item", None)
        if lookup_item is None:
            return {"status": "ERROR", "message": "SKU lookup is not available in this mode."}
        result = lookup_item(sku)
        if result.get("status") == "VERIFIED":
            item = result["item"]
            self.verified_items[item["sku"].upper()] = item
        return result

    def lookup_inventory_stock(self, sku: str = "", **_) -> dict:
        lookup = getattr(self.adapter, "lookup_inventory", None)
        if lookup is None:
            return {"status": "ERROR", "message": "Inventory lookup is unavailable."}
        return lookup(sku)

    def get_my_incident_history(self, **_) -> dict:
        lookup = getattr(self.adapter, "get_my_incidents", None)
        return lookup() if lookup else {"status": "ERROR", "message": "Incident history is unavailable."}

    def get_my_return_requests(self, **_) -> dict:
        lookup = getattr(self.adapter, "get_my_return_requests", None)
        return lookup() if lookup else {"status": "ERROR", "message": "Return request history is unavailable."}

    def propose_return_request(self, sku: str = "", quantity: int = 0, reason: str = "",
                               language: str | None = None, **_) -> dict:
        code = str(sku or "").strip().upper()
        item = self.verified_items.get(code)
        if not item:
            return {"status": "BLOCKED", "message": "Verify this SKU with lookup_return_sku first."}
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1:
            return {"status": "VALIDATION_ERROR", "message": "Quantity must be a positive whole number."}
        prepare = getattr(self.adapter, "prepare_return_request", None)
        if prepare is None:
            return {"status": "ERROR", "message": "AIMS return requests are unavailable."}
        result = prepare(item["sku"], quantity, reason)
        if result.get("status") != "PREPARED":
            return result
        if self.language not in ("English", "Hindi", "Bengali"):
            self.language = language if language in ("English", "Hindi", "Bengali") else "English"
        if self.proposal and not self.proposal.get("confirmed"):
            self.adapter.record_event("PROPOSAL_SUPERSEDED", actor="agent", request_id=self.session_id)
        proposal = result["proposal"]
        readback = (
            f"Return request for {proposal['quantity']} of {proposal['sku']} "
            f"({proposal['item_name']}). Reason: {proposal['reason']}."
        )
        self.proposal = {
            "proposal_id": uuid.uuid4().hex[:8],
            "prepared": result,
            "readback": readback,
            "confirmed": False,
            "readback_delivered": False,
            "created_at": time.time(),
        }
        self._transcript_since_proposal = ""
        self._utterances_at_proposal = self.user_utterances
        self.state = "AWAITING_CONFIRMATION"
        return {
            "status": "PROPOSED",
            "proposal_id": self.proposal["proposal_id"],
            "readback_text": readback,
            "instruction": "Read every SKU, quantity, and reason back in the selected language. Then wait for a clear, explicit yes before submitting.",
        }

    def confirm_and_create_work_order(self, proposal_id: str = "", operator_confirmation_quote: str = "",
                                      via_ui: bool = False, **_) -> dict:
        proposal = self.proposal
        if not proposal or proposal["proposal_id"] != proposal_id:
            return {"status": "BLOCKED", "message": "No such pending return request."}
        if not proposal.get("readback_delivered"):
            return {"status": "BLOCKED", "message": "The read-back has not finished. Wait for it before confirming."}
        if not via_ui and self.user_utterances <= self._utterances_at_proposal:
            return {"status": "BLOCKED", "message": "Wait for a new operator confirmation after the read-back."}
        return super().confirm_and_create_work_order(
            proposal_id,
            operator_confirmation_quote,
            via_ui=via_ui,
        )

    def _create(self, proposal: dict) -> dict:
        prepared = proposal["prepared"]
        key = f"{self.session_id}-{prepared['payload_hash'][:16]}"
        create = getattr(self.adapter, "create_return_request", None)
        if create is None:
            return {"status": "ERROR", "message": "AIMS return submission is unavailable."}
        result = create(prepared["proposal"], key, prepared["confirmation_token"])
        if result.get("status") in ("CREATED", "ALREADY_PROCESSED"):
            request_id = result["return_request_id"]
            if not any(row.get("return_request_id") == request_id for row in self.created):
                self.created.append({"return_request_id": request_id})
            self.state = "CREATED"
            result["instruction"] = f"Tell the operator return request {request_id} was submitted for manager inspection."
        else:
            proposal["confirmed"] = False
            result["instruction"] = "Tell the operator the return request was not confirmed as saved. Do not claim success."
        return result

    def tool_mapping(self, include_undo: bool = False) -> dict:
        return {
            "lookup_inventory_stock": self.lookup_inventory_stock,
            "get_my_incident_history": self.get_my_incident_history,
            "get_my_return_requests": self.get_my_return_requests,
            "lookup_return_sku": self.lookup_return_sku,
            "propose_return_request": self.propose_return_request,
            "confirm_and_create_return_request": self.confirm_and_create_work_order,
        }

    def snapshot(self) -> dict:
        snapshot = super().snapshot()
        snapshot["verified_targets"] = [
            {
                "incident_type": "SKU",
                "identifier": item["sku"],
                "name": item["name"],
            }
            for item in self.verified_items.values()
        ]
        if snapshot["proposal"]:
            snapshot["proposal"]["readback_delivered"] = self.proposal.get("readback_delivered", False)
        return snapshot


def aims_cycle_count_tool_declarations() -> list[dict]:
    return [
        {
            "name": "lookup_count_sku",
            "description": "Verify the exact SKU being counted against AIMS. It never returns the system stock level, so the count stays blind.",
            "parameters": {
                "type": "OBJECT",
                "properties": {"sku": {"type": "STRING"}},
                "required": ["sku"],
            },
        },
        {
            "name": "propose_cycle_count",
            "description": "Prepare a physical cycle count for read-back only; it is not saved until the operator clearly confirms.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "sku": {"type": "STRING"},
                    "physical_count": {"type": "INTEGER"},
                    "notes": {"type": "STRING"},
                    "language": {"type": "STRING", "enum": ["English", "Hindi", "Bengali"]},
                },
                "required": ["sku", "physical_count"],
            },
        },
        {
            "name": "confirm_and_create_cycle_count",
            "description": "Submit the prepared AIMS cycle count only after a NEW operator utterance clearly confirms the read-back.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "proposal_id": {"type": "STRING"},
                    "operator_confirmation_quote": {"type": "STRING"},
                },
                "required": ["proposal_id"],
            },
        },
    ]


class AimsCycleCountWorkflowSession(AimsReturnWorkflowSession):
    """Voice cycle count: same read-back and explicit-confirmation guard as returns.

    The count is blind: the agent never receives or reads the system stock level.
    """

    def lookup_count_sku(self, sku: str = "", **_) -> dict:
        return self.lookup_return_sku(sku)

    def propose_cycle_count(self, sku: str = "", physical_count: int = -1, notes: str = "",
                            language: str | None = None, **_) -> dict:
        code = str(sku or "").strip().upper()
        item = self.verified_items.get(code)
        if not item:
            return {"status": "BLOCKED", "message": "Verify this SKU with lookup_count_sku first."}
        if isinstance(physical_count, bool) or not isinstance(physical_count, int) or physical_count < 0:
            return {"status": "VALIDATION_ERROR", "message": "Physical count must be a non-negative whole number."}
        prepare = getattr(self.adapter, "prepare_cycle_count", None)
        if prepare is None:
            return {"status": "ERROR", "message": "AIMS cycle counts are unavailable."}
        result = prepare(item["sku"], physical_count, notes)
        if result.get("status") != "PREPARED":
            return result
        if self.language not in ("English", "Hindi", "Bengali"):
            self.language = language if language in ("English", "Hindi", "Bengali") else "English"
        if self.proposal and not self.proposal.get("confirmed"):
            self.adapter.record_event("PROPOSAL_SUPERSEDED", actor="agent", request_id=self.session_id)
        proposal = result["proposal"]
        readback = (
            f"Physical count of {proposal['physical_count']} for {proposal['sku']} "
            f"({proposal['item_name']})."
        )
        if proposal["notes"]:
            readback += f" Notes: {proposal['notes']}."
        self.proposal = {
            "proposal_id": uuid.uuid4().hex[:8],
            "prepared": result,
            "readback": readback,
            "confirmed": False,
            "readback_delivered": False,
            "created_at": time.time(),
        }
        self._transcript_since_proposal = ""
        self._utterances_at_proposal = self.user_utterances
        self.state = "AWAITING_CONFIRMATION"
        return {
            "status": "PROPOSED",
            "proposal_id": self.proposal["proposal_id"],
            "readback_text": readback,
            "instruction": "Read the SKU and the counted quantity back in the selected language. Then wait for a clear, explicit yes before submitting. Never mention the system stock level.",
        }

    def _create(self, proposal: dict) -> dict:
        prepared = proposal["prepared"]
        key = f"{self.session_id}-{prepared['payload_hash'][:16]}"
        create = getattr(self.adapter, "create_cycle_count", None)
        if create is None:
            return {"status": "ERROR", "message": "AIMS cycle count submission is unavailable."}
        result = create(prepared["proposal"], key, prepared["confirmation_token"])
        if result.get("status") in ("CREATED", "ALREADY_PROCESSED"):
            count_id = result["cycle_count_id"]
            if not any(row.get("cycle_count_id") == count_id for row in self.created):
                self.created.append({"cycle_count_id": count_id})
            self.state = "CREATED"
            result["instruction"] = f"Tell the operator cycle count {count_id} was submitted for manager review."
        else:
            proposal["confirmed"] = False
            result["instruction"] = "Tell the operator the cycle count was not confirmed as saved. Do not claim success."
        return result

    def tool_mapping(self, include_undo: bool = False) -> dict:
        return {
            "lookup_count_sku": self.lookup_count_sku,
            "propose_cycle_count": self.propose_cycle_count,
            "confirm_and_create_cycle_count": self.confirm_and_create_work_order,
        }


