"""Read-only retrieval over the academic warehouse incident playbook."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path


DOCUMENT_TITLE = "Warehouse Operator Incident Playbook"
DOCUMENT_VERSION = "1.0"
DOCUMENT_DISCLAIMER = (
    "Academic demo content only. It is not an approved site procedure or a substitute "
    "for local safety rules, training, or supervisor instructions."
)
DEFAULT_PLAYBOOK_PATH = (
    Path(__file__).resolve().parents[1]
    / "knowledge"
    / "warehouse_operator_incident_playbook.md"
)
MAX_QUERY_LENGTH = 300
MAX_DOCUMENT_BYTES = 250_000
MAX_EXCERPT_LENGTH = 900
MAX_RESULTS = 3

_TOKEN_PATTERN = re.compile(r"[^\W_]+(?:[-/][^\W_]+)*", flags=re.UNICODE)
_STOP_WORDS = {
    "a", "an", "and", "are", "as", "at", "be", "can", "do", "for", "from",
    "how", "i", "in", "is", "it", "me", "of", "on", "or", "should", "tell",
    "that", "the", "this", "to", "what", "when", "where", "which", "with",
}


@dataclass(frozen=True)
class ProcedureSection:
    title: str
    content: str


def _tokens(text: str) -> list[str]:
    return [
        token
        for token in _TOKEN_PATTERN.findall(text.casefold())
        if token not in _STOP_WORDS
    ]


def _parse_sections(markdown: str) -> list[ProcedureSection]:
    sections: list[ProcedureSection] = []
    title = "Overview"
    content: list[str] = []

    for line in markdown.splitlines():
        if line.startswith("### ") or line.startswith("## "):
            if content:
                sections.append(ProcedureSection(title, "\n".join(content).strip()))
            title = line.lstrip("# ").strip()
            content = []
        else:
            content.append(line)

    if content:
        sections.append(ProcedureSection(title, "\n".join(content).strip()))
    return [section for section in sections if section.content]


def _section_slug(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", title.casefold()).strip("-")


class WarehouseKnowledgeBase:
    """Search the shared, non-sensitive academic demo playbook or Vertex AI Search Enterprise Store."""

    def __init__(self, path: Path = DEFAULT_PLAYBOOK_PATH, data_store_id: str | None = None):
        self.path = path
        try:
            from backend.semantic_search import VertexGroundingClient
        except ImportError:
            from FactoryVoice_BuildwithGemini_NeuralForge.backend.semantic_search import VertexGroundingClient  # type: ignore
        self.grounding_client = VertexGroundingClient(data_store_id=data_store_id)

    def search(self, query: str = "") -> dict:
        normalized_query = str(query or "").strip()
        if not normalized_query:
            return {"status": "VALIDATION_ERROR", "message": "A procedure search query is required."}
        if len(normalized_query) > MAX_QUERY_LENGTH:
            return {
                "status": "VALIDATION_ERROR",
                "message": f"Search queries must be {MAX_QUERY_LENGTH} characters or fewer.",
            }

        # Check Vertex AI Search Enterprise Grounding if enabled
        if self.grounding_client.is_enterprise_enabled():
            v_res = self.grounding_client.search_enterprise_corpus(normalized_query)
            if v_res.get("status") == "OK":
                return v_res

        return self._search_local(normalized_query)

    def _search_local(self, normalized_query: str) -> dict:
        query_tokens = list(dict.fromkeys(_tokens(normalized_query)))
        if not query_tokens:
            return {"status": "VALIDATION_ERROR", "message": "The query has no searchable terms."}

        try:
            if self.path.stat().st_size > MAX_DOCUMENT_BYTES:
                return {"status": "ERROR", "message": "The procedure library exceeds its configured size limit."}
            sections = _parse_sections(self.path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError):
            return {"status": "ERROR", "message": "The academic procedure library is unavailable."}

        if not sections:
            return {"status": "ERROR", "message": "The procedure library contains no searchable sections."}

        ranked: list[tuple[float, ProcedureSection]] = []
        query_phrase = " ".join(query_tokens)
        for section in sections:
            title_tokens = Counter(_tokens(section.title))
            body_tokens = Counter(_tokens(section.content))
            score = 0.0
            for token in query_tokens:
                score += min(body_tokens[token], 4)
                score += 2.0 * min(title_tokens[token], 1)

            searchable_text = " ".join(_tokens(f"{section.title} {section.content}"))
            if query_phrase in searchable_text:
                score += 3.0
            if score:
                ranked.append((score, section))

        ranked.sort(key=lambda result: result[0], reverse=True)
        if not ranked:
            return {
                "status": "NO_MATCH",
                "document": DOCUMENT_TITLE,
                "message": "No relevant section was found in the academic demo playbook.",
                "disclaimer": DOCUMENT_DISCLAIMER,
            }

        results = []
        for _, section in ranked[:MAX_RESULTS]:
            excerpt = " ".join(section.content.split())
            if len(excerpt) > MAX_EXCERPT_LENGTH:
                excerpt = excerpt[:MAX_EXCERPT_LENGTH].rsplit(" ", 1)[0].rstrip(".,;:") + "..."
            results.append({
                "document": DOCUMENT_TITLE,
                "version": DOCUMENT_VERSION,
                "section": section.title,
                "source": f"{DOCUMENT_TITLE} v{DOCUMENT_VERSION} / {section.title} (#{_section_slug(section.title)})",
                "excerpt": excerpt,
            })

        return {
            "status": "OK",
            "read_only": True,
            "disclaimer": DOCUMENT_DISCLAIMER,
            "results": results,
        }
