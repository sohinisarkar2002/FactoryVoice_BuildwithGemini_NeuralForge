"""Tests for Semantic Vector Search, Cross-lingual Deduplication, and Enterprise Grounding."""

import pytest
from FactoryVoice_BuildwithGemini_NeuralForge.backend.semantic_search import (
    SemanticVectorSearch,
    VertexGroundingClient,
)
from FactoryVoice_BuildwithGemini_NeuralForge.backend.knowledge_base import WarehouseKnowledgeBase
from FactoryVoice_BuildwithGemini_NeuralForge.backend import policy


def test_cross_lingual_similarity_hindi():
    desc_en = "Pump spindle is severely overheating"
    desc_hi = "Pump mein garam ho raha hai"
    sim = SemanticVectorSearch.compute_similarity(desc_en, desc_hi)
    assert sim >= 0.25


def test_cross_lingual_similarity_bengali():
    desc_en = "Conveyor motor loud noise and vibration"
    desc_bn = "Conveyor theke prochur shobdo ebong kampan hocche"
    sim = SemanticVectorSearch.compute_similarity(desc_en, desc_bn)
    assert sim >= 0.25


def test_find_semantic_duplicates():
    open_orders = [
        {"work_order_id": "WO-00040", "description": "Pump vibration above normal during startup", "categories": "VIBRATION"},
        {"work_order_id": "WO-00042", "description": "Conveyor overheating and abnormal noise", "categories": "OVERHEATING,ABNORMAL_NOISE"},
    ]
    # Spoken in Hindi
    matches = SemanticVectorSearch.find_semantic_duplicates(
        open_orders,
        new_description="Motor garam ho raha hai aur tez awaj aa rahi hai",
        new_categories=["OVERHEATING", "ABNORMAL_NOISE"],
    )
    assert len(matches) >= 1
    assert matches[0].reference_id == "WO-00042"


def test_policy_find_duplicates_with_semantic_matching():
    open_orders = [
        {"work_order_id": "WO-00042", "description": "Conveyor overheating and abnormal noise", "categories": ""},
    ]
    # No shared category passed, but description strongly matches semantically
    dups, others = policy.find_duplicates(
        open_orders,
        categories=["OTHER"],
        symptoms="Conveyor khub gorom hoye geche aar sound hocche",
    )
    assert len(dups) == 1
    assert dups[0]["work_order_id"] == "WO-00042"


def test_grounding_client_fallback():
    client = VertexGroundingClient(data_store_id=None)
    assert client.is_enterprise_enabled() is False
    res = client.search_enterprise_corpus("overheating protocol")
    assert res["status"] == "FALLBACK_TO_LOCAL"


def test_knowledge_base_local_search_integration():
    kb = WarehouseKnowledgeBase()
    res = kb.search("conveyor jam procedure")
    assert res["status"] in ("OK", "NO_MATCH")
    if res["status"] == "OK":
        assert len(res["results"]) > 0
        assert "document" in res["results"][0]
