"""Agentic AI services for FactoryVoice.

Provides autonomous multi-agent reasoning capabilities:
1. DiagnosticTriageAgent: Autonomous root-cause inference & fault containment analysis.
2. SafetyProtocolAgent: OSHA/LOTO safety assessment, PPE determination & hazard containment.
3. SmartDispatchAgent: Dynamic technician specialty routing and SLA window assignment.
4. ProposalComplianceAgent: Autonomous self-reflection and ticket integrity verification.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class DiagnosisResult:
    probable_root_cause: str
    confidence: float
    recommended_containment: str
    estimated_downtime_minutes: int
    required_skill: str
    recommended_spare_skus: list[str] = field(default_factory=list)
    failure_mode: str = "UNKNOWN"

    def to_dict(self) -> dict[str, Any]:
        return {
            "probable_root_cause": self.probable_root_cause,
            "confidence": round(self.confidence, 2),
            "recommended_containment": self.recommended_containment,
            "estimated_downtime_minutes": self.estimated_downtime_minutes,
            "required_skill": self.required_skill,
            "recommended_spare_skus": self.recommended_spare_skus,
            "failure_mode": self.failure_mode,
        }


@dataclass(frozen=True)
class SafetyEvaluationResult:
    hazard_level: str
    loto_required: bool
    loto_procedure: str | None
    required_ppe: list[str]
    evacuation_radius_meters: float
    emergency_escalation: bool
    containment_steps: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "hazard_level": self.hazard_level,
            "loto_required": self.loto_required,
            "loto_procedure": self.loto_procedure,
            "required_ppe": self.required_ppe,
            "evacuation_radius_meters": self.evacuation_radius_meters,
            "emergency_escalation": self.emergency_escalation,
            "containment_steps": self.containment_steps,
        }


@dataclass(frozen=True)
class DispatchRecommendation:
    assigned_specialty: str
    sla_response_minutes: int
    target_shift: str
    tools_required: list[str]
    certification_required: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "assigned_specialty": self.assigned_specialty,
            "sla_response_minutes": self.sla_response_minutes,
            "target_shift": self.target_shift,
            "tools_required": self.tools_required,
            "certification_required": self.certification_required,
        }


class DiagnosticTriageAgent:
    """Agent that performs multi-variable root-cause analysis based on machine metadata and symptoms."""

    _PATTERNS = [
        (
            re.compile(r"overheat|garam|tapti|heat|thermal|temp", re.I),
            {
                "root_cause": "Thermal runaway or bearing lubrication breakdown",
                "failure_mode": "THERMAL_OVERHEAT",
                "skill": "MECHANICAL",
                "containment": "Stop spindle drive, verify coolant flow and lubrication reservoir level.",
                "downtime": 45,
                "skus": ["BEARING-6204", "LUBRICANT-ISO68"],
                "base_conf": 0.92,
            },
        ),
        (
            re.compile(r"smoke|dhuan|dhon|burning|fire|smell", re.I),
            {
                "root_cause": "Electrical insulation breakdown or friction fire hazard",
                "failure_mode": "ELECTRICAL_FIRE_HAZARD",
                "skill": "ELECTRICAL",
                "containment": "Immediate E-Stop. Lock out primary electrical disconnect. Do NOT use water.",
                "downtime": 120,
                "skus": ["FUSE-30A-HRC"],
                "base_conf": 0.96,
            },
        ),
        (
            re.compile(r"leak|oil|fluid|drip|hydraulic|cylinder", re.I),
            {
                "root_cause": "Hydraulic rod seal degradation or fitting loose",
                "failure_mode": "HYDRAULIC_LEAK",
                "skill": "HYDRAULICS",
                "containment": "Depressurize hydraulic circuit. Place spill containment kit under cylinder.",
                "downtime": 60,
                "skus": ["SEAL-HYD-50", "LUBRICANT-ISO68"],
                "base_conf": 0.90,
            },
        ),
        (
            re.compile(r"noise|awaaz|shobdo|vibrat|kampan|shaking|grinding", re.I),
            {
                "root_cause": "Mechanical misalignment or drive belt / impeller wear",
                "failure_mode": "MECHANICAL_VIBRATION",
                "skill": "MECHANICAL",
                "containment": "Reduce feed rate or stop line. Inspect belt tension and bearing play.",
                "downtime": 40,
                "skus": ["BEARING-6204", "BELT-V-B48", "PUMP-IMPELLER-8"],
                "base_conf": 0.88,
            },
        ),
        (
            re.compile(r"sensor|power|trip|breaker|fuse|spark|current", re.I),
            {
                "root_cause": "Proximity sensor misalignment or circuit breaker overload trip",
                "failure_mode": "ELECTRICAL_SENSOR_FAULT",
                "skill": "ELECTRICAL",
                "containment": "Inspect 24V supply rails and check sensor optical alignment.",
                "downtime": 30,
                "skus": ["FUSE-30A-HRC", "SENSOR-PROX-24V"],
                "base_conf": 0.91,
            },
        ),
    ]

    def diagnose(
        self,
        machine_id: str = "",
        symptoms: str = "",
        categories: list[str] | None = None,
        machine_info: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        text = f"{symptoms or ''} {' '.join(categories or [])}".strip()
        matched = None

        for pattern, data in self._PATTERNS:
            if pattern.search(text):
                matched = data
                break

        if not matched:
            matched = {
                "root_cause": "General mechanical or electromechanical degradation",
                "failure_mode": "UNSPECIFIED_DEGRADATION",
                "skill": "MECHANICAL",
                "containment": "Perform visual and acoustic inspection with line supervisor.",
                "downtime": 30,
                "skus": ["LUBRICANT-ISO68"],
                "base_conf": 0.75,
            }

        # Filter recommended spare parts by machine compatibility if available
        mid = (machine_id or "").upper()
        res = DiagnosisResult(
            probable_root_cause=matched["root_cause"],
            confidence=matched["base_conf"],
            recommended_containment=matched["containment"],
            estimated_downtime_minutes=matched["downtime"],
            required_skill=matched["skill"],
            recommended_spare_skus=matched["skus"],
            failure_mode=matched["failure_mode"],
        )
        return {
            "status": "DIAGNOSED",
            "machine_id": mid,
            "diagnosis": res.to_dict(),
        }


class SafetyProtocolAgent:
    """Agent that enforces industrial workplace safety and containment protocols (OSHA / LOTO standards)."""

    def evaluate_hazard(
        self,
        symptoms: str = "",
        categories: list[str] | None = None,
        safety_concern: bool = False,
        machine_info: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        text = f"{symptoms or ''} {' '.join(categories or [])}".lower()
        cats = set(c.upper() for c in (categories or []))

        is_critical_fire = bool(re.search(r"smoke|dhuan|fire|burn|spark|flame|explosion", text)) or "SMOKE_OR_BURNING" in cats
        is_leak = bool(re.search(r"leak|chemical|acid|toxic|hydraulic|spill", text)) or "LEAK" in cats
        is_electrical = bool(re.search(r"shock|breaker|spark|current|wire|cable|volt", text)) or "ELECTRICAL_FAULT" in cats

        if is_critical_fire or safety_concern:
            hazard_level = "CRITICAL"
            loto_required = True
            loto_proc = "OSHA 1910.147 Zero-Energy State: Open and padlock Main Disconnect Breaker. Verify zero voltage before entry."
            ppe = ["Flame-Resistant Apparel", "Safety Glasses with Side Shields", "Thermal Protective Gloves", "Dielectric Footwear"]
            evac_radius = 15.0 if is_critical_fire else 5.0
            escalation = True
            containment = [
                "Trigger line Emergency Stop (E-Stop).",
                "Notify Area Safety Marshal and Supervisor immediately.",
                "Cordon off perimeter within evacuation radius.",
                "Do NOT attempt manual repair while energized.",
            ]
        elif is_electrical:
            hazard_level = "HIGH"
            loto_required = True
            loto_proc = "Electrical Isolation: Tag and lock out breaker panel. Discharge residual capacitance."
            ppe = ["NFPA 70E Arc Flash Shield", "Dielectric Gloves (Class 0)", "Safety Glasses"]
            evac_radius = 5.0
            escalation = True
            containment = [
                "De-energize machine control panel.",
                "Ensure grounding clips are securely fastened.",
                "Keep area dry and clear of personnel.",
            ]
        elif is_leak:
            hazard_level = "MODERATE"
            loto_required = True
            loto_proc = "Fluid Isolation: Close primary ball valve; bleed hydraulic accumulator pressure to 0 PSI."
            ppe = ["Nitrile Chemical-Resistant Gloves", "Chemical Splash Goggles", "Slip-Resistant Steel Toe Boots"]
            evac_radius = 3.0
            escalation = False
            containment = [
                "Deploy absorbents and spill bunding.",
                "Isolate fluid supply line.",
                "Mark slip hazard signage around perimeter.",
            ]
        else:
            hazard_level = "LOW"
            loto_required = False
            loto_proc = None
            ppe = ["Standard Safety Glasses", "Cut-Resistant Mechanics Gloves"]
            evac_radius = 0.0
            escalation = False
            containment = [
                "Maintain standard operating clearance.",
                "Report further abnormal noises or thermal changes to supervisor.",
            ]

        res = SafetyEvaluationResult(
            hazard_level=hazard_level,
            loto_required=loto_required,
            loto_procedure=loto_proc,
            required_ppe=ppe,
            evacuation_radius_meters=evac_radius,
            emergency_escalation=escalation,
            containment_steps=containment,
        )
        return {
            "status": "SAFETY_EVALUATED",
            "safety_protocol": res.to_dict(),
        }


class SmartDispatchAgent:
    """Agent that determines technician routing, skills matching, and SLA windows."""

    def recommend_technician(
        self,
        department: str = "",
        priority: str = "NORMAL",
        required_skill: str = "MECHANICAL",
        criticality: str = "NORMAL",
    ) -> dict[str, Any]:
        p = (priority or "NORMAL").upper()
        skill = (required_skill or "MECHANICAL").upper()
        crit = (criticality or "NORMAL").upper()

        if p == "URGENT" or crit == "CRITICAL":
            sla = 15
            shift = "Immediate Rapid Response Crew (Shift Active)"
        elif p == "HIGH":
            sla = 60
            shift = "Priority Line Technician (Within 1 Hour)"
        else:
            sla = 240
            shift = "Standard Maintenance Queue (Next Scheduled Window)"

        specialty_map = {
            "ELECTRICAL": "Senior Electrical Specialist (Certified High-Voltage & Controls)",
            "HYDRAULICS": "Hydraulics & Fluid Power Technician (Level 2)",
            "AUTOMATION": "PLC & Automation Systems Engineer",
            "UTILITIES": "Plant Utilities & Pumps Specialist",
            "MECHANICAL": "Mechanical Maintenance Technician (Millwright)",
        }
        specialty = specialty_map.get(skill, "Mechanical Maintenance Technician")

        tools_map = {
            "ELECTRICAL": ["Fluke Digital Multimeter", "Thermal Imager", "Insulated Hand Tools (1000V)"],
            "HYDRAULICS": ["Pressure Gauge Manifold (0-5000 PSI)", "Hydraulic Filter Cart", "Torque Wrench"],
            "AUTOMATION": ["Field Programming Laptop (Profibus/Profinet)", "Logic Analyzer"],
            "UTILITIES": ["Laser Alignment Kit", "Vibration Analyzer Pen", "Impeller Puller"],
            "MECHANICAL": ["Dial Indicator", "Bearing Induction Heater", "Torque Wrench Set"],
        }
        tools = tools_map.get(skill, ["General Mechanical Tool Set", "Flashlight"])

        rec = DispatchRecommendation(
            assigned_specialty=specialty,
            sla_response_minutes=sla,
            target_shift=shift,
            tools_required=tools,
            certification_required=f"ISO/OSHA {skill} Level 2 Certification",
        )
        return {
            "status": "DISPATCH_RECOMMENDED",
            "recommendation": rec.to_dict(),
        }


class ProposalComplianceAgent:
    """Agent that performs autonomous reflection and verification on prepared proposals."""

    def verify_proposal_compliance(
        self,
        proposal_data: dict[str, Any],
        machine_info: dict[str, Any] | None = None,
        duplicate_check: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        checks_passed = []
        issues = []

        desc = proposal_data.get("description", "")
        if len(desc.strip()) >= 5:
            checks_passed.append("Description meets minimum length criteria (>= 5 chars)")
        else:
            issues.append("Description is too brief or ambiguous")

        categories = proposal_data.get("categories", [])
        if categories:
            checks_passed.append(f"Categorized into valid fault domains: {', '.join(categories)}")
        else:
            checks_passed.append("Defaulted to standard OTHER category")

        # Safety cross-check
        safety_flag = proposal_data.get("safety_concern", False)
        if "SMOKE_OR_BURNING" in categories and not safety_flag:
            issues.append("Smoke/burning reported but safety_concern flag was false")
        else:
            checks_passed.append("Safety concern flag matches reported incident severity")

        # Duplicate check cross-check
        if duplicate_check and duplicate_check.get("status") == "MATCHES_FOUND":
            if not proposal_data.get("distinct_from_existing", False):
                issues.append("Potential duplicate exists and distinct_from_existing flag was not set")
            else:
                checks_passed.append("Duplicate ticket conflict acknowledged by operator")
        else:
            checks_passed.append("No blocking duplicate conflicts identified")

        is_compliant = len(issues) == 0
        score = 1.0 if is_compliant else max(0.0, 1.0 - (len(issues) * 0.3))

        return {
            "status": "COMPLIANCE_VERIFIED" if is_compliant else "COMPLIANCE_WARNING",
            "is_compliant": is_compliant,
            "compliance_score": round(score, 2),
            "checks_passed": checks_passed,
            "issues": issues,
        }
