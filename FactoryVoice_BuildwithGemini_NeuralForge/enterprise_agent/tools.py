"""Read-only AIMS tools for the FactoryVoice Enterprise agent.

Safety model (enforced here, not by the prompt):
  * The only HTTP verb the tools can use is GET (``AimsReadClient.get``); the client itself also does one fixed sign-in POST.
  * Only the paths in ``ALLOWED_PATHS`` can be requested.
  * Results are summarised and bounded; reporter names, free-text messages and
    credentials are never returned.
  * AIMS still applies its own authentication and role checks to every call.

This module has no dependency on Google ADK so it can be tested offline.
"""

from __future__ import annotations

import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

ALLOWED_PATHS = frozenset({
    "/api/orders/incidents",
    "/api/low-stock-alerts",
    "/api/rma",
    "/api/orders/pipeline-status",
    "/api/cycle-counts",
})

MAX_ROWS = 20


class ReadOnlyViolation(Exception):
    """Raised when something tries to leave the read-only allowlist."""


class AimsReadClient:
    """GET-only client for the allowlisted AIMS paths.

    Credentials: pass ``token`` (tests) or set ``AIMS_AGENT_EMAIL`` + ``AIMS_AGENT_PASSWORD``. With a password the client
    signs in itself, keeps the short-lived JWT in memory only, and signs in again once if AIMS answers 401/403. No token
    is ever configured, stored or logged. ``AIMS_AGENT_PASSWORD`` should be injected from Secret Manager, not a plain env var.
    The only non-GET request this class can send is that fixed sign-in POST to ``LOGIN_PATH``.
    """

    LOGIN_PATH = "/api/auth/login"

    def __init__(self, base_url: str | None = None, token: str | None = None,
                 client: httpx.Client | None = None, timeout: float = 12.0,
                 email: str | None = None, password: str | None = None):
        self.base_url = (base_url or os.getenv("AIMS_BASE_URL", "")).rstrip("/")
        self._token = token or ""
        self._email = email or os.getenv("AIMS_AGENT_EMAIL", "")
        self._password = password or os.getenv("AIMS_AGENT_PASSWORD", "")
        if not self.base_url:
            raise ValueError("AIMS_BASE_URL is required.")
        if not self._token and not (self._email and self._password):
            raise ValueError("Set AIMS_AGENT_EMAIL and AIMS_AGENT_PASSWORD (a dedicated AIMS account).")
        self._client = client or httpx.Client(base_url=self.base_url, timeout=timeout, follow_redirects=False)

    def _sign_in(self) -> None:
        if not (self._email and self._password):
            return
        response = self._client.post(self.LOGIN_PATH, json={"email": self._email, "password": self._password})
        response.raise_for_status()
        self._token = response.json()["token"]

    def get(self, path: str) -> Any:
        if path not in ALLOWED_PATHS:
            raise ReadOnlyViolation(f"Path not allowed for the read-only agent: {path}")
        if not self._token:
            self._sign_in()
        response = self._client.get(path, headers={"Authorization": f"Bearer {self._token}"})
        if response.status_code in (401, 403) and self._email and self._password:
            self._sign_in()
            response = self._client.get(path, headers={"Authorization": f"Bearer {self._token}"})
        response.raise_for_status()
        return response.json()

def _clamp(value: Any, default: int, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def _since(days: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=days)


def _after(timestamp: Any, cutoff: datetime) -> bool:
    try:
        parsed = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
    except ValueError:
        return False
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed >= cutoff


def _top(counter: Counter, limit: int = 5) -> list[dict]:
    return [{"label": label, "count": count} for label, count in counter.most_common(limit)]


def _failed(error: Exception) -> dict:
    # Never echo URLs, tokens or upstream bodies back to the model.
    if isinstance(error, httpx.HTTPStatusError):
        return {"status": "ERROR", "message": f"AIMS refused or failed the request (HTTP {error.response.status_code})."}
    return {"status": "ERROR", "message": "AIMS could not be reached."}


def build_tools(client: AimsReadClient) -> dict:
    """Return the plain functions the agent may call. Every one is a GET-only summary."""

    def get_incident_summary(days: int = 30) -> dict:
        """Count AIMS incidents by type and status, and the most reported machines and SKUs, over the last N days (1-365)."""
        days = _clamp(days, 30, 1, 365)
        try:
            rows = client.get("/api/orders/incidents")
        except (httpx.HTTPError, ValueError) as error:
            return _failed(error)
        cutoff = _since(days)
        recent = [r for r in rows if _after(r.get("createdAt"), cutoff)]
        machines = Counter((r.get("machine") or {}).get("machineCode") for r in recent if r.get("machine"))
        skus = Counter((r.get("item") or {}).get("sku") for r in recent if r.get("item"))
        return {
            "status": "OK", "days": days, "total": len(recent),
            "byType": dict(Counter(r.get("incidentType") for r in recent)),
            "byStatus": dict(Counter(r.get("status") for r in recent)),
            "topMachines": _top(machines), "topSkus": _top(skus),
        }

    def get_low_stock_alerts(limit: int = 10) -> dict:
        """List open low-stock alerts (SKU, name, current stock, reorder point), newest first. Limit 1-20."""
        limit = _clamp(limit, 10, 1, MAX_ROWS)
        try:
            rows = client.get("/api/low-stock-alerts")
        except (httpx.HTTPError, ValueError) as error:
            return _failed(error)
        return {"status": "OK", "openAlerts": len(rows), "items": [
            {"sku": (r.get("item") or {}).get("sku"), "name": (r.get("item") or {}).get("name"),
             "stockLevel": r.get("stockLevel"), "reorderPoint": r.get("reorderPoint")}
            for r in rows[:limit]]}

    def get_return_summary(days: int = 90) -> dict:
        """Count return (RMA) requests by status, and the SKUs with the most returns, over the last N days (1-365)."""
        days = _clamp(days, 90, 1, 365)
        try:
            rows = client.get("/api/rma")
        except (httpx.HTTPError, ValueError) as error:
            return _failed(error)
        cutoff = _since(days)
        recent = [r for r in rows if _after(r.get("createdAt"), cutoff)]
        skus = Counter((r.get("item") or {}).get("sku") for r in recent if r.get("item"))
        return {"status": "OK", "days": days, "total": len(recent),
                "byStatus": dict(Counter(r.get("status") for r in recent)), "topSkus": _top(skus)}

    def get_order_pipeline_status() -> dict:
        """Number of EDI orders waiting for Admin approval (and, for Viewers, for Manager release)."""
        try:
            data = client.get("/api/orders/pipeline-status")
        except (httpx.HTTPError, ValueError) as error:
            return _failed(error)
        return {"status": "OK", **{k: v for k, v in data.items() if isinstance(v, int)}}

    def get_cycle_counts_awaiting_review(limit: int = 10) -> dict:
        """List submitted cycle counts that still need Manager review (SKU, counted quantity, submission date). Limit 1-20."""
        limit = _clamp(limit, 10, 1, MAX_ROWS)
        try:
            rows = client.get("/api/cycle-counts")
        except (httpx.HTTPError, ValueError) as error:
            return _failed(error)
        pending = [r for r in rows if r.get("status") == "SUBMITTED"]
        return {"status": "OK", "awaitingReview": len(pending), "counts": [
            {"id": r.get("id"), "sku": (r.get("item") or {}).get("sku"), "physicalCount": r.get("physicalCount"),
             "submittedAt": r.get("createdAt")} for r in pending[:limit]]}

    return {f.__name__: f for f in (
        get_incident_summary, get_low_stock_alerts, get_return_summary,
        get_order_pipeline_status, get_cycle_counts_awaiting_review)}
