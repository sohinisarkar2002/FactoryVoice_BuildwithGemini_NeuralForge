"""Mock CMMS business logic (SQLite-backed). SYNTHETIC DATA ONLY - not connected to any real system.

Each public method opens its own connection, so the service is safe to call from FastAPI's thread pool.
Domain outcomes are returned as dicts with a ``status`` field; they are not exceptions.
"""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path

from backend import audit, idempotency, policy
from database.init_db import DEFAULT_DB_PATH, connect, init_db

MIN_DESCRIPTION_CHARS = 5


def wo_ref(work_order_id: int) -> str:
    return f"WO-{int(work_order_id):05d}"


def parse_wo_ref(ref) -> int | None:
    m = re.fullmatch(r"\s*(?:WO-?)?0*(\d+)\s*", str(ref), flags=re.IGNORECASE)
    return int(m.group(1)) if m else None


def _machine_dict(row: sqlite3.Row) -> dict:
    return {
        "machine_id": row["machine_id"],
        "machine_name": row["machine_name"],
        "department": row["department"],
        "status": row["status"],
        "location": row["location"],
        "criticality": row["criticality"],
        "synthetic": bool(row["synthetic"]),
    }


def _wo_dict(row: sqlite3.Row) -> dict:
    return {
        "work_order_id": wo_ref(row["work_order_id"]),
        "machine_id": row["machine_id"],
        "description": row["description"],
        "categories": [c for c in (row["categories"] or "").split(",") if c],
        "state": row["state"],
        "priority": row["priority"],
        "priority_source": row["priority_source"],
        "reported_operating_state": row["reported_operating_state"],
        "safety_concern": bool(row["safety_concern"]),
        "approval_required": bool(row["approval_required"]),
        "approval_reason": row["approval_reason"],
        "decided_by": row["decided_by"],
        "language": row["language"],
        "reported_by": row["reported_by"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


class MockCmms:
    def __init__(self, db_path: str | Path | None = None):
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH
        init_db(self.db_path)

    def _conn(self) -> sqlite3.Connection:
        return connect(self.db_path)

    # ---------------------------------------------------------------- reads
    def lookup_machine(self, machine_id: str) -> dict:
        mid = policy.normalize_machine_id(machine_id)
        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM machines WHERE machine_id = ?", (mid,)).fetchone()
            if row is None:
                audit.log_event(conn, "MACHINE_LOOKUP", machine_id=mid, details={"result": "NOT_FOUND"})
                return {"status": "NOT_FOUND", "machine_id": mid,
                        "message": f"No machine with ID '{mid}' exists in the asset registry."}
            audit.log_event(conn, "MACHINE_LOOKUP", machine_id=mid, details={"result": "VERIFIED"})
            return {"status": "VERIFIED", "message": "Machine successfully verified.", "machine": _machine_dict(row)}
        finally:
            conn.close()

    def _open_orders(self, conn: sqlite3.Connection, mid: str) -> list[dict]:
        marks = ",".join("?" * len(policy.OPEN_STATES))
        rows = conn.execute(
            f"SELECT * FROM work_orders WHERE machine_id = ? AND state IN ({marks}) ORDER BY work_order_id DESC",
            (mid, *policy.OPEN_STATES),
        ).fetchall()
        return [_wo_dict(r) | {"categories": r["categories"] or ""} for r in rows]

    @staticmethod
    def _present(wo: dict) -> dict:
        wo = dict(wo)
        wo["categories"] = [c for c in (wo.get("categories") or "").split(",") if c] \
            if isinstance(wo.get("categories"), str) else wo.get("categories", [])
        return wo

    def find_open_work_orders(self, machine_id: str, categories=None, symptoms: str = "") -> dict:
        mid = policy.normalize_machine_id(machine_id)
        cats = policy.parse_categories(categories)
        conn = self._conn()
        try:
            if conn.execute("SELECT 1 FROM machines WHERE machine_id = ?", (mid,)).fetchone() is None:
                return {"status": "NOT_FOUND", "machine_id": mid, "message": "Unknown machine."}
            dups, others = policy.find_duplicates(self._open_orders(conn, mid), cats, symptoms)
            audit.log_event(conn, "DUPLICATE_CHECK", machine_id=mid,
                            details={"matches": [d["work_order_id"] for d in dups],
                                     "other_open": [o["work_order_id"] for o in others]})
            return {
                "status": "MATCHES_FOUND" if dups else "NO_MATCH",
                "machine_id": mid,
                "matches": [self._present(d) for d in dups],
                "other_open": [self._present(o) for o in others],
            }
        finally:
            conn.close()

    def get_work_order(self, ref) -> dict:
        wid = parse_wo_ref(ref)
        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone() if wid else None
            if row is None:
                return {"status": "NOT_FOUND", "message": f"No work order '{ref}'."}
            return {"status": "OK", "work_order": _wo_dict(row)}
        finally:
            conn.close()

    def list_work_orders(self, limit: int = 100) -> list[dict]:
        conn = self._conn()
        try:
            rows = conn.execute("SELECT * FROM work_orders ORDER BY work_order_id DESC LIMIT ?", (limit,)).fetchall()
            return [_wo_dict(r) for r in rows]
        finally:
            conn.close()

    def list_machines(self) -> list[dict]:
        conn = self._conn()
        try:
            return [_machine_dict(r) for r in conn.execute("SELECT * FROM machines ORDER BY machine_id").fetchall()]
        finally:
            conn.close()

    def list_audit_events(self, limit: int = 100) -> list[dict]:
        conn = self._conn()
        try:
            return audit.list_events(conn, limit)
        finally:
            conn.close()

    def metrics(self) -> dict:
        conn = self._conn()
        try:
            by_state = {r["state"]: r["n"] for r in conn.execute(
                "SELECT state, COUNT(*) n FROM work_orders GROUP BY state")}
            by_event = {r["event_type"]: r["n"] for r in conn.execute(
                "SELECT event_type, COUNT(*) n FROM audit_events GROUP BY event_type")}
            return {
                "work_orders_by_state": by_state,
                "work_orders_total": sum(by_state.values()),
                "events": by_event,
                "created": by_event.get("WORK_ORDER_CREATED", 0),
                "duplicates_blocked": by_event.get("DUPLICATE_BLOCKED", 0),
                "idempotent_replays": by_event.get("IDEMPOTENT_REPLAY", 0),
                "approvals_requested": by_event.get("APPROVAL_REQUESTED", 0),
                "human_handoffs": by_event.get("HUMAN_HANDOFF", 0),
                "not_found_lookups": sum(
                    1 for e in audit.list_events(conn, 1000)
                    if e["event_type"] == "MACHINE_LOOKUP" and e["details"].get("result") == "NOT_FOUND"
                ),
            }
        finally:
            conn.close()

    # ------------------------------------------------------------- prepare
    def prepare_work_order(self, payload: dict) -> dict:
        """Validate and normalise a proposed ticket WITHOUT writing it. Returns a signed confirmation token."""
        mid = policy.normalize_machine_id(payload.get("machine_id", ""))
        description = " ".join(str(payload.get("description", "")).split())
        state = str(payload.get("reported_operating_state") or "UNKNOWN").upper()
        errors = []
        if len(description) < MIN_DESCRIPTION_CHARS:
            errors.append("description is missing or too short")
        if state not in policy.OPERATING_STATES:
            errors.append(f"reported_operating_state must be one of {policy.OPERATING_STATES}")
        categories = policy.parse_categories(payload.get("categories")) or ["OTHER"]

        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM machines WHERE machine_id = ?", (mid,)).fetchone()
            if row is None:
                return {"status": "NOT_FOUND", "machine_id": mid, "message": "Machine not in registry."}
            if row["status"] == "DECOMMISSIONED":
                errors.append("machine is DECOMMISSIONED; tickets cannot be raised against it")
            if errors:
                audit.log_event(conn, "PROPOSAL_REJECTED", machine_id=mid, details={"errors": errors})
                return {"status": "VALIDATION_ERROR", "errors": errors}

            normalized = {
                "machine_id": mid,
                "description": description,
                "categories": categories,
                "reported_operating_state": state,
                "safety_concern": bool(payload.get("safety_concern", False)),
                "distinct_from_existing": bool(payload.get("distinct_from_existing", False)),
            }
            priority, reasons = policy.compute_priority(
                categories, state, normalized["safety_concern"], row["criticality"])
            approval, approval_reason = policy.approval_policy(priority, row["criticality"])
            phash = idempotency.request_hash(normalized)
            audit.log_event(conn, "PROPOSAL_PREPARED", machine_id=mid,
                            details={"priority": priority, "approval_required": approval, "hash": phash[:12]})
            return {
                "status": "PREPARED",
                "proposal": normalized,
                "machine": _machine_dict(row),
                "priority": priority,
                "priority_reasons": reasons,
                "approval_required": approval,
                "approval_reason": approval_reason,
                "payload_hash": phash,
                "confirmation_token": idempotency.sign_confirmation(phash),
            }
        finally:
            conn.close()

    # -------------------------------------------------------------- create
    def create_work_order(self, payload: dict, idempotency_key: str, confirmation_token: str | None,
                          actor: str = "operator", language: str | None = None) -> dict:
        """Atomic, idempotent creation of the exact payload the operator confirmed."""
        key = (idempotency_key or "").strip()
        if len(key) < 8:
            return {"status": "VALIDATION_ERROR", "errors": ["Idempotency-Key is required (min 8 chars)"]}
        try:
            normalized = idempotency.canonical_payload(
                {**payload, "machine_id": policy.normalize_machine_id(payload.get("machine_id", ""))})
        except KeyError as e:
            return {"status": "VALIDATION_ERROR", "errors": [f"missing field {e}"]}
        phash = idempotency.request_hash(normalized)

        conn = self._conn()
        try:
            if not idempotency.verify_confirmation(phash, confirmation_token):
                audit.log_event(conn, "CONFIRMATION_INVALID", request_id=key, machine_id=normalized["machine_id"])
                return {"status": "CONFIRMATION_INVALID",
                        "message": "Confirmation token does not match this exact payload; nothing was written."}

            conn.execute("BEGIN IMMEDIATE")
            try:
                existing = idempotency.find_committed(conn, key)
                if existing is not None:
                    if existing["request_hash"] != phash:
                        conn.execute("ROLLBACK")
                        return {"status": "IDEMPOTENCY_CONFLICT",
                                "message": "This key was already used for a different payload."}
                    row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?",
                                       (existing["work_order_id"],)).fetchone()
                    audit.log_event(conn, "IDEMPOTENT_REPLAY", request_id=key, machine_id=normalized["machine_id"],
                                    work_order_id=row["work_order_id"])
                    conn.execute("COMMIT")
                    return {"status": "ALREADY_PROCESSED", "work_order_id": wo_ref(row["work_order_id"]),
                            "idempotent_replay": True, "work_order": _wo_dict(row)}

                machine = conn.execute("SELECT * FROM machines WHERE machine_id = ?",
                                       (normalized["machine_id"],)).fetchone()
                if machine is None or machine["status"] == "DECOMMISSIONED":
                    conn.execute("ROLLBACK")
                    return {"status": "VALIDATION_ERROR", "errors": ["machine unknown or decommissioned"]}

                if not normalized["distinct_from_existing"]:
                    dups, _ = policy.find_duplicates(
                        self._open_orders(conn, normalized["machine_id"]),
                        normalized["categories"], normalized["description"])
                    if dups:
                        audit.log_event(conn, "DUPLICATE_BLOCKED", request_id=key,
                                        machine_id=normalized["machine_id"],
                                        details={"matches": [d["work_order_id"] for d in dups]})
                        conn.execute("COMMIT")  # keep the audit row; no ticket was inserted
                        return {"status": "DUPLICATE_FOUND", "matches": [self._present(d) for d in dups],
                                "message": "An open ticket already covers this fault; nothing was created."}

                priority, _ = policy.compute_priority(normalized["categories"], normalized["reported_operating_state"],
                                                      normalized["safety_concern"], machine["criticality"])
                approval, approval_reason = policy.approval_policy(priority, machine["criticality"])
                state = "PENDING_APPROVAL" if approval else "OPEN"
                cur = conn.execute(
                    "INSERT INTO work_orders (machine_id, description, categories, state, priority, "
                    "reported_operating_state, safety_concern, approval_required, approval_reason, language, "
                    "reported_by, source_request_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (normalized["machine_id"], normalized["description"], ",".join(normalized["categories"]), state,
                     priority, normalized["reported_operating_state"], int(normalized["safety_concern"]),
                     int(approval), approval_reason, language, actor, key),
                )
                wid = cur.lastrowid
                conn.execute("INSERT INTO idempotency_keys (key, request_hash, work_order_id) VALUES (?,?,?)",
                             (key, phash, wid))
                audit.log_event(conn, "WORK_ORDER_CREATED", actor=actor, request_id=key,
                                machine_id=normalized["machine_id"], work_order_id=wid,
                                details={"priority": priority, "state": state})
                if approval:
                    audit.log_event(conn, "APPROVAL_REQUESTED", request_id=key, machine_id=normalized["machine_id"],
                                    work_order_id=wid, details={"reason": approval_reason})
                row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone()
                conn.execute("COMMIT")
                return {"status": "CREATED", "work_order_id": wo_ref(wid), "idempotent_replay": False,
                        "work_order": _wo_dict(row)}
            except sqlite3.IntegrityError:
                # Lost a race on the UNIQUE(key) / UNIQUE(source_request_id) guard: another request committed first.
                conn.execute("ROLLBACK")
                existing = idempotency.find_committed(conn, key)
                if existing is not None and existing["request_hash"] == phash:
                    return {"status": "ALREADY_PROCESSED", "work_order_id": wo_ref(existing["work_order_id"]),
                            "idempotent_replay": True}
                return {"status": "ERROR", "message": "Integrity conflict; nothing was written."}
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        except Exception as e:  # noqa: BLE001 - surface a safe failure state, never a false success
            return {"status": "ERROR", "message": f"Create failed, nothing was written: {e}"}
        finally:
            conn.close()

    # ---------------------------------------------------- human decisions
    def decide_work_order(self, ref, decision: str, decided_by: str = "supervisor") -> dict:
        decision = (decision or "").upper()
        if decision not in ("APPROVE", "REJECT"):
            return {"status": "VALIDATION_ERROR", "errors": ["decision must be APPROVE or REJECT"]}
        wid = parse_wo_ref(ref)
        conn = self._conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone() if wid else None
            if row is None:
                conn.execute("ROLLBACK")
                return {"status": "NOT_FOUND"}
            if row["state"] != "PENDING_APPROVAL":
                conn.execute("ROLLBACK")
                return {"status": "INVALID_STATE", "message": f"Work order is {row['state']}, not PENDING_APPROVAL."}
            new_state = "OPEN" if decision == "APPROVE" else "REJECTED"
            conn.execute("UPDATE work_orders SET state=?, decided_by=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                         "WHERE work_order_id=?", (new_state, decided_by, wid))
            audit.log_event(conn, f"WORK_ORDER_{decision}D" if decision == "APPROVE" else "WORK_ORDER_REJECTED",
                            actor=decided_by, machine_id=row["machine_id"], work_order_id=wid,
                            details={"decision": decision})
            row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone()
            conn.execute("COMMIT")
            return {"status": "OK", "work_order": _wo_dict(row)}
        except Exception as e:  # noqa: BLE001
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            return {"status": "ERROR", "message": str(e)}
        finally:
            conn.close()

    def cancel_work_order(self, ref, reason: str = "", actor: str = "operator") -> dict:
        """Undo: cancel a ticket that has not yet been started."""
        wid = parse_wo_ref(ref)
        conn = self._conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone() if wid else None
            if row is None:
                conn.execute("ROLLBACK")
                return {"status": "NOT_FOUND"}
            if row["state"] not in ("OPEN", "PENDING_APPROVAL"):
                conn.execute("ROLLBACK")
                return {"status": "INVALID_STATE",
                        "message": f"Work order is {row['state']}; only OPEN or PENDING_APPROVAL tickets can be cancelled."}
            conn.execute("UPDATE work_orders SET state='CANCELLED', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                         "WHERE work_order_id=?", (wid,))
            audit.log_event(conn, "WORK_ORDER_CANCELLED", actor=actor, machine_id=row["machine_id"],
                            work_order_id=wid, details={"reason": reason})
            row = conn.execute("SELECT * FROM work_orders WHERE work_order_id = ?", (wid,)).fetchone()
            conn.execute("COMMIT")
            return {"status": "OK", "work_order": _wo_dict(row)}
        except Exception as e:  # noqa: BLE001
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            return {"status": "ERROR", "message": str(e)}
        finally:
            conn.close()

    # ------------------------------------------------------------- misc
    def record_event(self, event_type: str, actor: str = "agent", request_id: str | None = None,
                     machine_id: str | None = None, work_order_id=None, details: dict | None = None) -> dict:
        conn = self._conn()
        try:
            wid = parse_wo_ref(work_order_id) if work_order_id else None
            audit.log_event(conn, event_type, actor=actor, request_id=request_id, machine_id=machine_id,
                            work_order_id=wid, details=details)
            return {"status": "OK"}
        finally:
            conn.close()

    def reset(self) -> dict:
        init_db(self.db_path, reset=True)
        return {"status": "OK", "message": "Synthetic demo data reset."}

    # -------------------------------------------------------- spare parts
    def lookup_spare_parts(self, machine_id: str = "", query: str = "") -> dict:
        mid = policy.normalize_machine_id(machine_id) if machine_id else ""
        q = f"%{(query or '').strip()}%"
        conn = self._conn()
        try:
            if mid and query:
                rows = conn.execute(
                    "SELECT * FROM spare_parts WHERE (machine_compatibility LIKE ? OR name LIKE ? OR category LIKE ?)",
                    (f"%{mid}%", q, q),
                ).fetchall()
            elif mid:
                rows = conn.execute(
                    "SELECT * FROM spare_parts WHERE machine_compatibility LIKE ?",
                    (f"%{mid}%",),
                ).fetchall()
            elif query:
                rows = conn.execute(
                    "SELECT * FROM spare_parts WHERE name LIKE ? OR category LIKE ? OR sku LIKE ?",
                    (q, q, q),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM spare_parts ORDER BY category, sku").fetchall()

            parts = [
                {
                    "sku": r["sku"],
                    "name": r["name"],
                    "category": r["category"],
                    "machine_compatibility": [m.strip() for m in (r["machine_compatibility"] or "").split(",") if m.strip()],
                    "quantity_on_hand": r["quantity_on_hand"],
                    "bin_location": r["bin_location"],
                    "unit_cost_usd": r["unit_cost_usd"],
                }
                for r in rows
            ]
            return {"status": "OK", "count": len(parts), "spare_parts": parts}
        finally:
            conn.close()

    def reserve_spare_part(self, sku: str, quantity: int = 1, work_order_ref: str = "", actor: str = "operator") -> dict:
        part_sku = (sku or "").strip().upper()
        if not part_sku:
            return {"status": "VALIDATION_ERROR", "message": "Part SKU is required."}
        if quantity <= 0:
            return {"status": "VALIDATION_ERROR", "message": "Quantity must be greater than zero."}

        conn = self._conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM spare_parts WHERE sku = ?", (part_sku,)).fetchone()
            if row is None:
                conn.execute("ROLLBACK")
                return {"status": "NOT_FOUND", "message": f"Part SKU '{part_sku}' not found."}

            if row["quantity_on_hand"] < quantity:
                conn.execute("ROLLBACK")
                return {
                    "status": "INSUFFICIENT_STOCK",
                    "sku": part_sku,
                    "available": row["quantity_on_hand"],
                    "requested": quantity,
                    "message": f"Only {row['quantity_on_hand']} units of {part_sku} in stock.",
                }

            new_qty = row["quantity_on_hand"] - quantity
            conn.execute("UPDATE spare_parts SET quantity_on_hand = ? WHERE sku = ?", (new_qty, part_sku))
            cur = conn.execute(
                "INSERT INTO part_reservations (sku, work_order_ref, quantity, reserved_by) VALUES (?,?,?,?)",
                (part_sku, work_order_ref or None, quantity, actor),
            )
            res_id = cur.lastrowid
            audit.log_event(
                conn,
                "SPARE_PART_RESERVED",
                actor=actor,
                details={"sku": part_sku, "quantity": quantity, "bin_location": row["bin_location"], "reservation_id": res_id},
            )
            conn.execute("COMMIT")
            return {
                "status": "RESERVED",
                "reservation_id": res_id,
                "sku": part_sku,
                "name": row["name"],
                "quantity_reserved": quantity,
                "remaining_stock": new_qty,
                "bin_location": row["bin_location"],
                "unit_cost_usd": row["unit_cost_usd"],
                "message": f"Reserved {quantity} unit(s) of {row['name']} at {row['bin_location']}.",
            }
        except Exception as e:  # noqa: BLE001
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            return {"status": "ERROR", "message": str(e)}
        finally:
            conn.close()
