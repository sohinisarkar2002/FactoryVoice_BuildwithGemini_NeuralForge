"""Mock CMMS REST API (FastAPI). SYNTHETIC DATA ONLY.

Run:  uvicorn backend.cmms_api:app --port 8100
"""

from __future__ import annotations

from fastapi import FastAPI, Header, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware

from backend.cmms_service import MockCmms
from backend.schemas import (AuditEventRequest, CancelRequest, CreateRequest, DecisionRequest, FindOpenRequest,
                             SparePartReserveRequest, WorkOrderPayload)

app = FastAPI(title="FactoryVoice mock CMMS (synthetic data)", version="0.1")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

cmms = MockCmms()

_HTTP = {
    "NOT_FOUND": 404, "VALIDATION_ERROR": 422, "CONFIRMATION_INVALID": 403, "IDEMPOTENCY_CONFLICT": 409,
    "DUPLICATE_FOUND": 409, "INVALID_STATE": 409, "ERROR": 500,
}


def _respond(result: dict, response: Response) -> dict:
    response.status_code = _HTTP.get(result.get("status"), 201 if result.get("status") == "CREATED" else 200)
    return result


@app.get("/health")
def health():
    return {"status": "ok", "mock": True, "data": "synthetic"}


@app.get("/machines")
def machines():
    return cmms.list_machines()


@app.get("/machines/{machine_id}")
def machine(machine_id: str, response: Response):
    return _respond(cmms.lookup_machine(machine_id), response)


@app.post("/work-orders/search")
def search_open(req: FindOpenRequest, response: Response):
    return _respond(cmms.find_open_work_orders(req.machine_id, req.categories, req.symptoms), response)


@app.post("/work-orders/prepare")
def prepare(req: WorkOrderPayload, response: Response):
    return _respond(cmms.prepare_work_order(req.model_dump()), response)


@app.post("/work-orders")
def create(req: CreateRequest, response: Response, idempotency_key: str = Header(default="", alias="Idempotency-Key")):
    result = cmms.create_work_order(req.model_dump(exclude={"confirmation_token", "actor", "language"}),
                                    idempotency_key, req.confirmation_token, req.actor, req.language)
    return _respond(result, response)


@app.get("/work-orders")
def list_work_orders(limit: int = 100):
    return cmms.list_work_orders(limit)


@app.get("/work-orders/{ref}")
def get_work_order(ref: str, response: Response):
    return _respond(cmms.get_work_order(ref), response)


@app.post("/work-orders/{ref}/decision")
def decide(ref: str, req: DecisionRequest, response: Response):
    return _respond(cmms.decide_work_order(ref, req.decision, req.decided_by), response)


@app.post("/work-orders/{ref}/cancel")
def cancel(ref: str, req: CancelRequest, response: Response):
    return _respond(cmms.cancel_work_order(ref, req.reason, req.actor), response)


@app.get("/audit-events")
def audit_events(limit: int = 100):
    return cmms.list_audit_events(limit)


@app.post("/audit-events")
def add_audit_event(req: AuditEventRequest):
    return cmms.record_event(req.event_type, req.actor, req.request_id, req.machine_id, req.work_order_id, req.details)


@app.get("/spare-parts")
def lookup_spare_parts(machine_id: str = "", query: str = "", response: Response = None):
    res = cmms.lookup_spare_parts(machine_id, query)
    return _respond(res, response) if response else res


@app.post("/spare-parts/reserve")
def reserve_spare_part(req: SparePartReserveRequest, response: Response):
    return _respond(cmms.reserve_spare_part(req.sku, req.quantity, req.work_order_ref, req.actor), response)


@app.get("/metrics")
def metrics():
    return cmms.metrics()


@app.post("/admin/reset")
def reset():
    return cmms.reset()
