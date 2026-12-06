from FactoryVoice_BuildwithGemini_NeuralForge.backend.knowledge_base import (
    DOCUMENT_DISCLAIMER,
    WarehouseKnowledgeBase,
)


def test_search_returns_relevant_section_and_academic_disclaimer():
    result = WarehouseKnowledgeBase().search("damaged SKU stock quarantine")

    assert result["status"] == "OK"
    assert result["read_only"] is True
    assert result["disclaimer"] == DOCUMENT_DISCLAIMER
    assert result["results"][0]["section"] == "SKU and inventory discrepancy reports"
    assert "Warehouse Operator Incident Playbook" in result["results"][0]["source"]


def test_search_returns_no_match_instead_of_inventing_guidance():
    result = WarehouseKnowledgeBase().search("astronaut telescope orbit")

    assert result["status"] == "NO_MATCH"
    assert "results" not in result
    assert result["disclaimer"] == DOCUMENT_DISCLAIMER


def test_search_reports_missing_playbook(tmp_path):
    result = WarehouseKnowledgeBase(tmp_path / "missing.md").search("machine incident")

    assert result == {
        "status": "ERROR",
        "message": "The academic procedure library is unavailable.",
    }


def test_search_rejects_empty_or_oversized_queries():
    knowledge_base = WarehouseKnowledgeBase()

    assert knowledge_base.search("")["status"] == "VALIDATION_ERROR"
    assert knowledge_base.search("x" * 301)["status"] == "VALIDATION_ERROR"
