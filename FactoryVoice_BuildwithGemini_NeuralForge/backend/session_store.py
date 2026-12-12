"""Short-lived storage for an unconfirmed voice draft, so a dropped connection can resume.

Only the operator's *intent* is kept: the flow and the plain-language read-back of
an unconfirmed proposal. Tokens, JWTs, confirmation state and transcripts are never
stored, and a resumed draft is never auto-confirmed -- the model must re-verify the
details with its tools and the operator must confirm again.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
import threading
import time
from pathlib import Path

DEFAULT_TTL_SECONDS = 30 * 60
MAX_READBACK_CHARS = 1500
DEFAULT_PATH = Path(__file__).resolve().parent.parent / "database" / "sessions.db"


def session_key(user_id: str | None, flow: str) -> str | None:
    """Stable, non-reversible key for one AIMS user and one flow."""
    if not user_id:
        return None
    return hashlib.sha256(f"{user_id}:{flow}".encode()).hexdigest()


class SessionStore:
    def __init__(self, path: str | os.PathLike | None = None, ttl_seconds: int | None = None):
        self.path = str(path or os.getenv("FACTORYVOICE_SESSION_DB") or DEFAULT_PATH)
        self.ttl_seconds = ttl_seconds if ttl_seconds is not None else int(
            os.getenv("FACTORYVOICE_SESSION_TTL_SECONDS", DEFAULT_TTL_SECONDS)
        )
        self._lock = threading.Lock()
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS voice_drafts ("
            "key TEXT PRIMARY KEY, flow TEXT NOT NULL, kind TEXT, "
            "readback TEXT NOT NULL, saved_at REAL NOT NULL)"
        )
        self._conn.commit()

    def save(self, key: str | None, flow: str, kind: str | None, readback: str) -> None:
        if not key or not readback:
            return
        with self._lock:
            self._conn.execute(
                "INSERT OR REPLACE INTO voice_drafts (key, flow, kind, readback, saved_at) VALUES (?, ?, ?, ?, ?)",
                (key, flow, kind, str(readback)[:MAX_READBACK_CHARS], time.time()),
            )
            self._conn.commit()

    def load(self, key: str | None) -> dict | None:
        if not key:
            return None
        with self._lock:
            row = self._conn.execute(
                "SELECT flow, kind, readback, saved_at FROM voice_drafts WHERE key = ?", (key,)
            ).fetchone()
            if row is None:
                return None
            if time.time() - row[3] > self.ttl_seconds:
                self._conn.execute("DELETE FROM voice_drafts WHERE key = ?", (key,))
                self._conn.commit()
                return None
        return {"flow": row[0], "kind": row[1], "readback": row[2], "saved_at": row[3]}

    def clear(self, key: str | None) -> None:
        if not key:
            return
        with self._lock:
            self._conn.execute("DELETE FROM voice_drafts WHERE key = ?", (key,))
            self._conn.commit()

    def purge_expired(self) -> int:
        with self._lock:
            cursor = self._conn.execute(
                "DELETE FROM voice_drafts WHERE saved_at < ?", (time.time() - self.ttl_seconds,)
            )
            self._conn.commit()
            return cursor.rowcount

    def close(self) -> None:
        with self._lock:
            self._conn.close()


def resume_note(draft: dict) -> str:
    """Hidden model instruction for a resumed draft. Never claims anything was saved."""
    return (
        "System: the operator's connection dropped and has been restored. Before it dropped there was an "
        f"UNCONFIRMED draft (nothing was saved): \"{draft['readback']}\". Briefly tell the operator you "
        "can pick this up again, re-verify every identifier with your lookup tools, and read the full "
        "details back. Do not save anything until the operator gives a new, clear confirmation after "
        "that read-back."
    )
