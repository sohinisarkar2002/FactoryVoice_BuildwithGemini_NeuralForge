"""Request hashing, confirmation tokens and the idempotency-key lookup used by work-order creation."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3

# Server-side secret that binds a confirmation token to one exact payload. In production this would live
# in a secret manager; for the demo it is read from the environment or generated per process.
_SECRET = (os.getenv("CMMS_SIGNING_SECRET") or secrets.token_hex(32)).encode()


def canonical_payload(p: dict) -> dict:
    return {
        "machine_id": p["machine_id"],
        "description": " ".join(str(p["description"]).split()),
        "categories": sorted(p.get("categories") or []),
        "reported_operating_state": p.get("reported_operating_state", "UNKNOWN"),
        "safety_concern": bool(p.get("safety_concern", False)),
        "distinct_from_existing": bool(p.get("distinct_from_existing", False)),
    }


def request_hash(payload: dict) -> str:
    return hashlib.sha256(json.dumps(canonical_payload(payload), sort_keys=True).encode()).hexdigest()


def sign_confirmation(payload_hash: str) -> str:
    return hmac.new(_SECRET, payload_hash.encode(), hashlib.sha256).hexdigest()


def verify_confirmation(payload_hash: str, token: str | None) -> bool:
    return bool(token) and hmac.compare_digest(sign_confirmation(payload_hash), token)


def find_committed(conn: sqlite3.Connection, key: str) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM idempotency_keys WHERE key = ?", (key,)).fetchone()
