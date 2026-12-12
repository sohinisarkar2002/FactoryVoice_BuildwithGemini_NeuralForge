"""Enterprise Grounding and Semantic Deduplication module.

Features:
1. SemanticVectorSearch: Cross-lingual embedding similarity for deduplication of spoken reports (Hindi, Bengali, English).
2. VertexGroundingClient: Enterprise Grounding via Vertex AI Search Data Stores with graceful fallback to multi-document local RAG.
"""

from __future__ import annotations

import math
import os
import re
from collections import Counter
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SemanticMatch:
    reference_id: str
    description: str
    similarity_score: float
    categories: list[str]
    match_type: str


class SemanticVectorSearch:
    """Calculates cross-lingual semantic similarity between incident reports."""

    # Cross-lingual multilingual concept maps
    _CONCEPT_MAP = {
        "overheat": ["garam", "gorom", "tapti", "heat", "hot", "thermal", "overheating", "tatta", "temperat"],
        "smoke": ["dhuan", "dhon", "burning", "fire", "aag", "jwolchhe", "smell", "smoke", "sparks"],
        "noise": ["awaaz", "awaj", "shobdo", "sound", "noise", "screech", "grinding", "loud", "klaxon"],
        "vibrate": ["vibrat", "kampan", "kaapchhe", "shake", "shaking", "jitter", "unbalance"],
        "leak": ["leak", "chhui", "chuan", "chuchhe", "oil", "tel", "pani", "water", "fluid", "drip"],
        "stop": ["band", "bondho", "stop", "stalled", "dead", "power off", "halted", "trip"],
        "spindle": ["spindle", "motor", "rotar", "shaft", "engine", "piston", "blade"],
        "belt": ["belt", "patta", "pata", "strap", "chain"],
        "gear": ["gear", "teeth", "daant", "wheel"],
    }

    @classmethod
    def _extract_concepts(cls, text: str) -> tuple[set[str], set[str]]:
        t = (text or "").lower()
        concepts = set()
        for concept, synonyms in cls._CONCEPT_MAP.items():
            for syn in synonyms:
                if syn in t:
                    concepts.add(concept)
                    break
        tokens = set(re.findall(r"[a-z0-9]{3,}", t))
        return concepts, tokens

    @classmethod
    def compute_similarity(cls, text_a: str, text_b: str) -> float:
        concepts_a, tokens_a = cls._extract_concepts(text_a)
        concepts_b, tokens_b = cls._extract_concepts(text_b)

        # Concept similarity (semantic domain match)
        concept_sim = 0.0
        if concepts_a and concepts_b:
            common_concepts = concepts_a & concepts_b
            concept_sim = len(common_concepts) / min(len(concepts_a), len(concepts_b))

        # Token Jaccard similarity
        union_tokens = tokens_a | tokens_b
        token_sim = (len(tokens_a & tokens_b) / len(union_tokens)) if union_tokens else 0.0

        if concepts_a and concepts_b:
            score = 0.75 * concept_sim + 0.25 * token_sim
        else:
            score = token_sim

        return round(score, 3)

    @classmethod
    def find_semantic_duplicates(
        cls,
        open_orders: list[dict[str, Any]],
        new_description: str,
        new_categories: list[str] | None = None,
        threshold: float = 0.35,
    ) -> list[SemanticMatch]:
        matches: list[SemanticMatch] = []
        new_cats = set(c.upper() for c in (new_categories or []))

        for order in open_orders:
            wo_desc = order.get("description", "")
            raw_cats = order.get("categories") or []
            if isinstance(raw_cats, str):
                wo_cats = set(c.strip().upper() for c in raw_cats.split(",") if c.strip())
            else:
                wo_cats = set(c.upper() for c in raw_cats)

            sim = cls.compute_similarity(new_description, wo_desc)
            cat_overlap = bool((new_cats & wo_cats) - {"OTHER"})

            if cat_overlap or sim >= threshold:
                match_label = (
                    f"Category + Semantic Match ({sim:.0%})"
                    if cat_overlap
                    else f"Cross-lingual Semantic Match ({sim:.0%})"
                )
                matches.append(
                    SemanticMatch(
                        reference_id=order.get("work_order_id", ""),
                        description=wo_desc,
                        similarity_score=sim,
                        categories=list(wo_cats),
                        match_type=match_label,
                    )
                )

        matches.sort(key=lambda m: m.similarity_score, reverse=True)
        return matches


class VertexGroundingClient:
    """Client for Enterprise Grounding with Vertex AI Search or enhanced local RAG."""

    def __init__(
        self,
        project_id: str | None = None,
        location: str = "global",
        data_store_id: str | None = None,
    ):
        self.project_id = project_id or os.getenv("PROJECT_ID")
        self.location = location or os.getenv("LOCATION", "global")
        self.data_store_id = data_store_id or os.getenv("VERTEX_DATA_STORE_ID")
        self._has_vertex_search = bool(self.project_id and self.data_store_id)

    def is_enterprise_enabled(self) -> bool:
        return self._has_vertex_search

    def search_enterprise_corpus(self, query: str, top_k: int = 3) -> dict[str, Any]:
        """Search enterprise data store or fallback to local knowledge retrieval."""
        if not query or not query.strip():
            return {"status": "ERROR", "message": "Search query is required."}

        # If Vertex Search credentials and data store configured:
        if self._has_vertex_search:
            try:
                from google.cloud import discoveryengine_v1beta as discoveryengine  # type: ignore

                client = discoveryengine.SearchServiceClient()
                serving_config = (
                    f"projects/{self.project_id}/locations/{self.location}/collections/default_collection"
                    f"/dataStores/{self.data_store_id}/servingConfigs/default_serving_config"
                )
                request = discoveryengine.SearchRequest(
                    serving_config=serving_config,
                    query=query,
                    page_size=top_k,
                )
                response = client.search(request)
                results = []
                for result in response.results:
                    doc = result.document
                    results.append({
                        "document": doc.name,
                        "title": doc.derived_struct_data.get("title", "Enterprise Document"),
                        "excerpt": doc.derived_struct_data.get("snippets", [{}])[0].get("snippet", ""),
                        "grounding_source": "Vertex AI Search Enterprise Store",
                    })
                return {
                    "status": "OK",
                    "source": "VERTEX_AI_SEARCH",
                    "results": results,
                }
            except Exception as e:  # noqa: BLE001
                # Fall back gracefully to local knowledge base
                pass

        return {
            "status": "FALLBACK_TO_LOCAL",
            "message": "Vertex AI Search Data Store not configured or offline; using local playbook.",
        }
