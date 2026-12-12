"""CMMS adapter boundary.

The agent/workflow talks ONLY to ``CmmsAdapter``. For the hackathon it is implemented by:
  * ``InProcessCmmsAdapter``  - calls the mock service directly (used by unit tests)
  * ``RestCmmsAdapter``       - calls the mock CMMS REST API over HTTP (used by the live app)
A future SAP PM / IBM Maximo connector would implement the same interface. NO such connector exists today.
"""

from __future__ import annotations

import os
from abc import ABC, abstractmethod

import httpx

from backend.cmms_service import MockCmms


class CmmsAdapter(ABC):
    @abstractmethod
    def lookup_machine(self, machine_id: str) -> dict: ...

    @abstractmethod
    def find_open_work_orders(self, machine_id: str, categories: list[str], symptoms: str) -> dict: ...

    @abstractmethod
    def prepare_work_order(self, payload: dict) -> dict: ...

    @abstractmethod
    def create_work_order(self, payload: dict, idempotency_key: str, confirmation_token: str | None,
                          actor: str = "operator", language: str | None = None) -> dict: ...

    @abstractmethod
    def get_work_order(self, ref: str) -> dict: ...

    @abstractmethod
    def cancel_work_order(self, ref: str, reason: str = "", actor: str = "operator") -> dict: ...

    @abstractmethod
    def record_event(self, event_type: str, **kw) -> dict: ...

    def lookup_spare_parts(self, machine_id: str = "", query: str = "") -> dict:
        return {"status": "OK", "count": 0, "spare_parts": []}

    def reserve_spare_part(self, sku: str, quantity: int = 1, work_order_ref: str = "", actor: str = "operator") -> dict:
        return {"status": "ERROR", "message": "Spare part reservation not implemented for this adapter."}


class InProcessCmmsAdapter(CmmsAdapter):
    def __init__(self, cmms: MockCmms):
        self.cmms = cmms

    def lookup_machine(self, machine_id):
        return self.cmms.lookup_machine(machine_id)

    def find_open_work_orders(self, machine_id, categories, symptoms):
        return self.cmms.find_open_work_orders(machine_id, categories, symptoms)

    def prepare_work_order(self, payload):
        return self.cmms.prepare_work_order(payload)

    def create_work_order(self, payload, idempotency_key, confirmation_token, actor="operator", language=None):
        return self.cmms.create_work_order(payload, idempotency_key, confirmation_token, actor, language)

    def get_work_order(self, ref):
        return self.cmms.get_work_order(ref)

    def cancel_work_order(self, ref, reason="", actor="operator"):
        return self.cmms.cancel_work_order(ref, reason, actor)

    def record_event(self, event_type, **kw):
        return self.cmms.record_event(event_type, **kw)

    def lookup_spare_parts(self, machine_id: str = "", query: str = "") -> dict:
        return self.cmms.lookup_spare_parts(machine_id, query)

    def reserve_spare_part(self, sku: str, quantity: int = 1, work_order_ref: str = "", actor: str = "operator") -> dict:
        return self.cmms.reserve_spare_part(sku, quantity, work_order_ref, actor)


class RestCmmsAdapter(CmmsAdapter):
    """HTTP client for the mock CMMS. Every failure is turned into status=ERROR - never a fake success."""

    def __init__(self, base_url: str | None = None, timeout: float = 8.0, client: httpx.Client | None = None):
        self.base_url = (base_url or os.getenv("CMMS_URL") or "http://localhost:8100").rstrip("/")
        self._client = client or httpx.Client(base_url=self.base_url, timeout=timeout)

    def _call(self, method: str, path: str, **kw) -> dict:
        try:
            r = self._client.request(method, path, **kw)
            data = r.json()
            return data if isinstance(data, dict) else {"status": "OK", "items": data}
        except Exception as e:  # noqa: BLE001
            return {"status": "ERROR", "message": f"CMMS unavailable: {e}"}

    def lookup_machine(self, machine_id):
        return self._call("GET", f"/machines/{machine_id}")

    def find_open_work_orders(self, machine_id, categories, symptoms):
        return self._call("POST", "/work-orders/search",
                          json={"machine_id": machine_id, "categories": categories, "symptoms": symptoms})

    def prepare_work_order(self, payload):
        return self._call("POST", "/work-orders/prepare", json=payload)

    def create_work_order(self, payload, idempotency_key, confirmation_token, actor="operator", language=None):
        body = {**payload, "confirmation_token": confirmation_token, "actor": actor, "language": language}
        return self._call("POST", "/work-orders", json=body, headers={"Idempotency-Key": idempotency_key})

    def get_work_order(self, ref):
        return self._call("GET", f"/work-orders/{ref}")

    def cancel_work_order(self, ref, reason="", actor="operator"):
        return self._call("POST", f"/work-orders/{ref}/cancel", json={"reason": reason, "actor": actor})

    def record_event(self, event_type, **kw):
        return self._call("POST", "/audit-events", json={"event_type": event_type, **kw})

    def lookup_spare_parts(self, machine_id: str = "", query: str = "") -> dict:
        params = {}
        if machine_id:
            params["machine_id"] = machine_id
        if query:
            params["query"] = query
        return self._call("GET", "/spare-parts", params=params)

    def reserve_spare_part(self, sku: str, quantity: int = 1, work_order_ref: str = "", actor: str = "operator") -> dict:
        return self._call("POST", "/spare-parts/reserve", json={
            "sku": sku, "quantity": quantity, "work_order_ref": work_order_ref, "actor": actor
        })
