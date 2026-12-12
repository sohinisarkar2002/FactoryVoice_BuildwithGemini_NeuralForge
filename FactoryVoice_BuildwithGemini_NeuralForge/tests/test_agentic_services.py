"""Unit and workflow tests for Agentic AI services and Multi-Agent orchestration."""

import pytest
from FactoryVoice_BuildwithGemini_NeuralForge.backend.agentic_services import (
    DiagnosticTriageAgent,
    ProposalComplianceAgent,
    SafetyProtocolAgent,
    SmartDispatchAgent,
)
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_adapter import InProcessCmmsAdapter
from FactoryVoice_BuildwithGemini_NeuralForge.backend.cmms_service import MockCmms
from FactoryVoice_BuildwithGemini_NeuralForge.backend.workflow import WorkflowSession, tool_declarations


@pytest.fixture()
def workflow(tmp_path):
    cmms = MockCmms(tmp_path / "test_agentic.db")
    adapter = InProcessCmmsAdapter(cmms)
    return WorkflowSession(adapter)


def test_diagnostic_triage_thermal():
    agent = DiagnosticTriageAgent()
    res = agent.diagnose("M-12", "Spindle is overheating severely and temperature rising", ["OVERHEATING"])
    assert res["status"] == "DIAGNOSED"
    diag = res["diagnosis"]
    assert diag["failure_mode"] == "THERMAL_OVERHEAT"
    assert "BEARING-6204" in diag["recommended_spare_skus"]
    assert diag["required_skill"] == "MECHANICAL"
    assert diag["confidence"] >= 0.85


def test_diagnostic_triage_smoke_fire():
    agent = DiagnosticTriageAgent()
    res = agent.diagnose("M-105", "dhuan nikal raha hai motor se", ["SMOKE_OR_BURNING"])
    assert res["status"] == "DIAGNOSED"
    diag = res["diagnosis"]
    assert diag["failure_mode"] == "ELECTRICAL_FIRE_HAZARD"
    assert diag["required_skill"] == "ELECTRICAL"


def test_safety_protocol_critical_fire():
    agent = SafetyProtocolAgent()
    res = agent.evaluate_hazard("Thick black smoke and burning smell", ["SMOKE_OR_BURNING"], safety_concern=True)
    assert res["status"] == "SAFETY_EVALUATED"
    safety = res["safety_protocol"]
    assert safety["hazard_level"] == "CRITICAL"
    assert safety["loto_required"] is True
    assert safety["emergency_escalation"] is True
    assert safety["evacuation_radius_meters"] >= 5.0
    assert any("Disconnect" in step or "Stop" in step for step in safety["containment_steps"])


def test_safety_protocol_minor_issue():
    agent = SafetyProtocolAgent()
    res = agent.evaluate_hazard("Minor cosmetic scratch on door", ["OTHER"], safety_concern=False)
    assert res["status"] == "SAFETY_EVALUATED"
    safety = res["safety_protocol"]
    assert safety["hazard_level"] == "LOW"
    assert safety["loto_required"] is False
    assert safety["emergency_escalation"] is False


def test_smart_dispatch_urgent():
    agent = SmartDispatchAgent()
    res = agent.recommend_technician(department="Machining", priority="URGENT", required_skill="ELECTRICAL", criticality="CRITICAL")
    assert res["status"] == "DISPATCH_RECOMMENDED"
    rec = res["recommendation"]
    assert rec["sla_response_minutes"] <= 15
    assert "Electrical" in rec["assigned_specialty"]
    assert any("Multimeter" in t for t in rec["tools_required"])


def test_smart_dispatch_normal():
    agent = SmartDispatchAgent()
    res = agent.recommend_technician(department="Assembly", priority="NORMAL", required_skill="MECHANICAL", criticality="NORMAL")
    assert res["status"] == "DISPATCH_RECOMMENDED"
    rec = res["recommendation"]
    assert rec["sla_response_minutes"] == 240


def test_proposal_compliance_checker():
    agent = ProposalComplianceAgent()
    proposal = {
        "description": "Spindle motor bearing grinding noise",
        "categories": ["ABNORMAL_NOISE"],
        "safety_concern": False,
        "distinct_from_existing": False,
    }
    res = agent.verify_proposal_compliance(proposal, machine_info={"machine_id": "M-12"}, duplicate_check={"status": "NO_MATCH"})
    assert res["status"] == "COMPLIANCE_VERIFIED"
    assert res["is_compliant"] is True
    assert res["compliance_score"] == 1.0


def test_workflow_agentic_tool_integration(workflow):
    # Lookup machine
    m_res = workflow.lookup_machine("M-12")
    assert m_res["status"] == "VERIFIED"

    # Diagnose
    d_res = workflow.diagnose_root_cause("M-12", "overheating spindle", ["OVERHEATING"])
    assert d_res["status"] == "DIAGNOSED"

    # Safety eval
    s_res = workflow.evaluate_safety_protocol("overheating spindle", ["OVERHEATING"], safety_concern=False)
    assert s_res["status"] == "SAFETY_EVALUATED"

    # Spare parts lookup
    sp_res = workflow.lookup_spare_parts("M-12", "bearing")
    assert sp_res["status"] == "OK"
    assert sp_res["count"] >= 1
    assert any(p["sku"] == "BEARING-6204" for p in sp_res["spare_parts"])

    # Spare parts reserve
    r_res = workflow.reserve_spare_parts("BEARING-6204", 2)
    assert r_res["status"] == "RESERVED"
    assert r_res["quantity_reserved"] == 2

    # Dispatch recommendation
    disp_res = workflow.recommend_dispatch("M-12", "MECHANICAL")
    assert disp_res["status"] == "DISPATCH_RECOMMENDED"

    # Check snapshot contains agentic entries
    snap = workflow.snapshot()
    assert len(snap["reservations"]) == 1
    assert "M-12" in snap["diagnoses"]
    assert "M-12" in snap["dispatch_recommendations"]
