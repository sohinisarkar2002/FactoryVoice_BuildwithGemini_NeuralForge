"""Audit trail helpers. Events are written inside the caller's transaction when possible."""

from __future__ import annotations

import json
import sqlite3


def log_event(conn: sqlite3.Connection, event_type: str, *, actor: str = "system", request_id: str | None = None,
              machine_id: str | None = None, work_order_id: int | None = None, details: dict | None = None) -> None:
    conn.execute(
        "INSERT INTO audit_events (event_type, actor, request_id, machine_id, work_order_id, details) "
        "VALUES (?,?,?,?,?,?)",
        (event_type, actor, request_id, machine_id, work_order_id, json.dumps(details or {}, ensure_ascii=False)),
    )


def list_events(conn: sqlite3.Connection, limit: int = 50) -> list[dict]:
    rows = conn.execute("SELECT * FROM audit_events ORDER BY event_id DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["details"] = json.loads(d["details"] or "{}")
        except ValueError:
            pass
        out.append(d)
    return out
