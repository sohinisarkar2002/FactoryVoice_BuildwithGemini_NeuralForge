"""FactoryVoice read-only agent built with Google ADK.

``root_agent`` is the object ADK tooling looks for. It exposes five GET-only AIMS summaries and nothing that writes.
Configuration comes from environment variables so no credential is stored in the repository:

    AIMS_BASE_URL            e.g. https://<aims-api>.run.app
    AIMS_AGENT_EMAIL         e-mail of a dedicated AIMS account
    AIMS_AGENT_PASSWORD      its password, injected from Secret Manager (never a plain env var)
    ENTERPRISE_AGENT_MODEL   Gemini model id (default gemini-3.5-flash, verified on the global endpoint for this project)
"""

from __future__ import annotations

import os

from google.adk.agents import Agent
from google.adk.models import Gemini

from .tools import AimsReadClient, build_tools

INSTRUCTION = """You are the FactoryVoice read-only assistant for AIMS (warehouse inventory).
- Answer only from the tools. If a tool returns an ERROR or cannot answer, say so; never guess numbers, SKUs or machine IDs.
- You cannot create, change, approve, reject or delete anything. If asked to, explain that writes happen in FactoryVoice
  (voice, with explicit confirmation) or in the AIMS dashboard, and offer a read-only summary instead.
- Quote counts and SKUs exactly as returned. Be concise."""


def _build() -> Agent:
    tools = build_tools(AimsReadClient())
    return Agent(
        name="factoryvoice_readonly",
        # Gemini 3.x models are served from the global endpoint, not a regional one (verified for this project).
        model=Gemini(model=os.getenv("ENTERPRISE_AGENT_MODEL", "gemini-3.5-flash"), client_kwargs={"location": "global"}),
        description="Read-only AIMS operational summaries: incidents, low stock, returns, order pipeline, cycle counts awaiting review.",
        instruction=INSTRUCTION,
        tools=list(tools.values()),
    )


root_agent = _build()
