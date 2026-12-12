"""Request models for the mock CMMS REST API."""

from __future__ import annotations

from pydantic import BaseModel, Field


class FindOpenRequest(BaseModel):
    machine_id: str
    categories: list[str] = Field(default_factory=list)
    symptoms: str = ""


class WorkOrderPayload(BaseModel):
    machine_id: str
    description: str
    categories: list[str] = Field(default_factory=list)
    reported_operating_state: str = "UNKNOWN"
    safety_concern: bool = False
    distinct_from_existing: bool = False


class CreateRequest(WorkOrderPayload):
    confirmation_token: str | None = None
    actor: str = "operator"
    language: str | None = None


class DecisionRequest(BaseModel):
    decision: str
    decided_by: str = "supervisor"


class CancelRequest(BaseModel):
    reason: str = ""
    actor: str = "operator"


class AuditEventRequest(BaseModel):
    event_type: str
    actor: str = "agent"
    request_id: str | None = None
    machine_id: str | None = None
    work_order_id: str | None = None
    details: dict = Field(default_factory=dict)


class SparePartReserveRequest(BaseModel):
    sku: str
    quantity: int = 1
    work_order_ref: str = ""
    actor: str = "operator"
