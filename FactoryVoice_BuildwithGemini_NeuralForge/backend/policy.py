"""Business rules of the (mock) CMMS. Deterministic code, never the language model, decides these."""

from __future__ import annotations

import re

CATEGORIES = [
    "OVERHEATING",
    "ABNORMAL_NOISE",
    "VIBRATION",
    "LEAK",
    "ELECTRICAL_FAULT",
    "SMOKE_OR_BURNING",
    "UNEXPECTED_STOP",
    "PERFORMANCE_DEGRADED",
    "OTHER",
]

OPERATING_STATES = ["RUNNING", "STOPPED", "UNKNOWN"]
OPEN_STATES = ("OPEN", "IN_PROGRESS", "PENDING_APPROVAL")
PRIORITIES = ["NORMAL", "HIGH", "URGENT"]

_STOPWORDS = {
    "the", "a", "an", "is", "are", "and", "or", "of", "on", "in", "at", "to", "with", "has", "have",
    "machine", "making", "very", "too", "again", "some", "it", "its", "this", "that", "there",
}


def normalize_machine_id(raw: str) -> str:
    """Whitespace/case normalisation only. Never guesses prefixes or digits."""
    return re.sub(r"\s+", "", raw or "").upper()


def parse_categories(value) -> list[str]:
    """Accept a list or comma string; keep only known categories, de-duplicated and ordered."""
    if value is None:
        return []
    items = value.split(",") if isinstance(value, str) else list(value)
    out: list[str] = []
    for item in items:
        c = str(item).strip().upper()
        if c in CATEGORIES and c not in out:
            out.append(c)
    return out


def tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if t not in _STOPWORDS and len(t) > 2}


def compute_priority(categories: list[str], operating_state: str, safety_concern: bool,
                     criticality: str) -> tuple[str, list[str]]:
    """Return (priority, reasons). Priority is always policy-derived, not model-invented."""
    reasons: list[str] = []
    level = 0  # 0 NORMAL, 1 HIGH, 2 URGENT
    if safety_concern:
        level = 2
        reasons.append("operator flagged a safety concern")
    if "SMOKE_OR_BURNING" in categories:
        level = 2
        reasons.append("smoke / burning reported")
    if level < 1 and (set(categories) & {"OVERHEATING", "ELECTRICAL_FAULT", "UNEXPECTED_STOP"}
                      or operating_state == "STOPPED"):
        level = 1
        reasons.append("overheating / electrical / stoppage reported")
    if criticality == "CRITICAL" and level < 2:
        level += 1
        reasons.append("machine is marked CRITICAL (priority raised one level)")
    return PRIORITIES[level], reasons


def approval_policy(priority: str, criticality: str) -> tuple[bool, str | None]:
    """Human approval is required for URGENT tickets and for CRITICAL machines."""
    if priority == "URGENT":
        return True, "URGENT priority tickets need supervisor approval"
    if criticality == "CRITICAL":
        return True, "tickets on CRITICAL machines need supervisor approval"
    return False, None


def find_duplicates(open_orders: list[dict], categories: list[str], symptoms: str) -> tuple[list[dict], list[dict]]:
    """Split open tickets of one machine into (semantic duplicates, other open tickets).

    A ticket is a likely duplicate if it shares a fault category with the new report, if the
    free-text descriptions overlap strongly (Jaccard >= 0.4), or if cross-lingual semantic concept similarity >= 0.35.
    Closed tickets never reach this function.
    """
    try:
        from backend.semantic_search import SemanticVectorSearch
    except ImportError:
        from FactoryVoice_BuildwithGemini_NeuralForge.backend.semantic_search import SemanticVectorSearch  # type: ignore

    new_cats = set(categories)
    new_tokens = tokens(symptoms)
    dups, others = [], []
    for wo in open_orders:
        wo_cats = {c for c in (wo.get("categories") or "").split(",") if c}
        wo_tokens = tokens(wo.get("description", ""))
        shared = (new_cats & wo_cats) - {"OTHER"}
        union = new_tokens | wo_tokens
        jaccard = len(new_tokens & wo_tokens) / len(union) if union else 0.0
        sem_sim = SemanticVectorSearch.compute_similarity(symptoms, wo.get("description", ""))
        if shared:
            dups.append({**wo, "match_reason": f"same fault category: {', '.join(sorted(shared))}"})
        elif jaccard >= 0.4:
            dups.append({**wo, "match_reason": f"similar description (overlap {jaccard:.0%})"})
        elif sem_sim >= 0.35:
            dups.append({**wo, "match_reason": f"cross-lingual semantic match ({sem_sim:.0%})"})
        else:
            others.append(wo)
    return dups, others
