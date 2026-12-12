"""Schema and synthetic seed data for FactoryVoice's mock CMMS.

All records are fictional demo data. This module does not connect to a real
plant, PLC, ERP, or CMMS.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
from pathlib import Path

DEFAULT_DB_PATH = Path(
    os.getenv("FACTORY_DB") or Path(__file__).resolve().parent / "factory.db"
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS machines (
    machine_id   TEXT PRIMARY KEY,
    machine_name TEXT NOT NULL,
    department   TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('RUNNING','STOPPED','DECOMMISSIONED')),
    location     TEXT NOT NULL,
    criticality  TEXT NOT NULL DEFAULT 'NORMAL' CHECK (criticality IN ('LOW','NORMAL','CRITICAL')),
    synthetic    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS work_orders (
    work_order_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id            TEXT NOT NULL REFERENCES machines(machine_id),
    description           TEXT NOT NULL,
    categories            TEXT NOT NULL DEFAULT '',
    state                 TEXT NOT NULL CHECK (state IN
                              ('OPEN','IN_PROGRESS','PENDING_APPROVAL','CLOSED','CANCELLED','REJECTED')),
    priority              TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','HIGH','URGENT')),
    priority_source       TEXT NOT NULL DEFAULT 'POLICY_RULE',
    reported_operating_state TEXT NOT NULL DEFAULT 'UNKNOWN',
    safety_concern        INTEGER NOT NULL DEFAULT 0,
    approval_required     INTEGER NOT NULL DEFAULT 0,
    approval_reason       TEXT,
    decided_by            TEXT,
    language              TEXT,
    reported_by           TEXT,
    source_request_id     TEXT UNIQUE,
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_wo_machine_state ON work_orders (machine_id, state);

CREATE TABLE IF NOT EXISTS work_order_notes (
    note_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    work_order_id INTEGER NOT NULL REFERENCES work_orders(work_order_id),
    note          TEXT NOT NULL,
    added_by      TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    key           TEXT PRIMARY KEY,
    request_hash  TEXT NOT NULL,
    work_order_id INTEGER NOT NULL REFERENCES work_orders(work_order_id),
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS audit_events (
    event_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type    TEXT NOT NULL,
    actor         TEXT NOT NULL DEFAULT 'system',
    request_id    TEXT,
    machine_id    TEXT,
    work_order_id INTEGER,
    details       TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS spare_parts (
    sku                   TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    category              TEXT NOT NULL,
    machine_compatibility TEXT NOT NULL DEFAULT '',
    quantity_on_hand      INTEGER NOT NULL DEFAULT 0,
    bin_location          TEXT NOT NULL,
    unit_cost_usd         REAL NOT NULL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS part_reservations (
    reservation_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    sku              TEXT NOT NULL REFERENCES spare_parts(sku),
    work_order_ref   TEXT,
    quantity         INTEGER NOT NULL DEFAULT 1,
    reserved_by      TEXT NOT NULL DEFAULT 'agent',
    status           TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','ALLOCATED','CANCELLED')),
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
"""

# (sku, name, category, machine_compatibility, quantity_on_hand, bin_location, unit_cost_usd)
SEED_SPARE_PARTS = [
    ("BEARING-6204", "Deep Groove Ball Bearing 6204", "MECHANICAL", "M-12,M-101,M-105", 12, "Bin A-04", 24.50),
    ("BELT-V-B48", "Heavy-Duty V-Belt B48", "TRANSMISSION", "M-101,M-103", 8, "Bin B-12", 35.00),
    ("SEAL-HYD-50", "High-Pressure Hydraulic Cylinder Seal 50mm", "HYDRAULICS", "M-102", 5, "Bin C-01", 85.00),
    ("PUMP-IMPELLER-8", "Centrifugal Pump Impeller 8in", "UTILITIES", "M-105", 2, "Bin U-03", 210.00),
    ("FUSE-30A-HRC", "Industrial 30A HRC Ceramic Fuse", "ELECTRICAL", "M-12,M-102,M-104", 25, "Bin E-02", 12.00),
    ("LUBRICANT-ISO68", "Industrial Gear Oil ISO VG 68 (5L)", "CHEMICAL", "M-12,M-102,M-104,M-105", 15, "Bin L-05", 45.00),
    ("SENSOR-PROX-24V", "Inductive Proximity Sensor 24V NPN", "ELECTRICAL", "M-101,M-103,M-104", 6, "Bin E-08", 68.00),
]

# (machine_id, name, department, status, location, criticality)
SEED_MACHINES = [
    ("M-12", "CNC Lathe 12", "Machining", "RUNNING", "Machining Bay 1", "NORMAL"),
    ("M-101", "Conveyor Belt", "Assembly", "RUNNING", "Assembly Line A", "NORMAL"),
    ("M-102", "Hydraulic Press", "Fabrication", "RUNNING", "Press Shop", "NORMAL"),
    ("M-103", "Packaging Unit", "Packaging", "RUNNING", "Packing Hall", "NORMAL"),
    ("M-104", "CNC Machine", "Machining", "STOPPED", "Machining Bay 2", "NORMAL"),
    ("M-105", "Industrial Pump", "Utilities", "RUNNING", "Pump House", "CRITICAL"),
    ("M-106", "Old Lathe (retired)", "Machining", "DECOMMISSIONED", "Scrap Yard", "LOW"),
]

# (id, machine_id, description, categories, state, priority, created_at)
SEED_WORK_ORDERS = [
    (
        40,
        "M-105",
        "Pump vibration above normal during startup",
        "VIBRATION",
        "IN_PROGRESS",
        "HIGH",
        "2026-11-26T08:10:00.000Z",
    ),
    (
        41,
        "M-102",
        "Hydraulic press oil leak at cylinder seal",
        "LEAK",
        "CLOSED",
        "NORMAL",
        "2026-11-20T10:30:00.000Z",
    ),
    (
        42,
        "M-101",
        "Conveyor overheating and abnormal noise",
        "OVERHEATING,ABNORMAL_NOISE",
        "OPEN",
        "NORMAL",
        "2026-11-28T14:05:00.000Z",
    ),
]


def connect(db_path: str | os.PathLike | None = None) -> sqlite3.Connection:
    """Open a SQLite connection with explicit transaction control."""
    conn = sqlite3.connect(
        str(db_path or DEFAULT_DB_PATH),
        timeout=10,
        isolation_level=None,
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db(db_path: str | os.PathLike | None = None, reset: bool = False) -> Path:
    """Create the schema and seed demo records only when the machine table is empty."""
    path = Path(db_path or DEFAULT_DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(path)
    try:
        if reset:
            conn.executescript(
                """
                DROP TABLE IF EXISTS part_reservations;
                DROP TABLE IF EXISTS spare_parts;
                DROP TABLE IF EXISTS audit_events;
                DROP TABLE IF EXISTS idempotency_keys;
                DROP TABLE IF EXISTS work_order_notes;
                DROP TABLE IF EXISTS work_orders;
                DROP TABLE IF EXISTS machines;
                """
            )
            if conn.execute(
                "SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'"
            ).fetchone():
                conn.execute("DELETE FROM sqlite_sequence")
        conn.executescript(SCHEMA)
        if conn.execute("SELECT COUNT(*) FROM machines").fetchone()[0] == 0:
            conn.execute("BEGIN")
            conn.executemany(
                "INSERT INTO machines (machine_id, machine_name, department, status, location, criticality) "
                "VALUES (?,?,?,?,?,?)",
                SEED_MACHINES,
            )
            for wo_id, machine_id, desc, cats, state, priority, created in SEED_WORK_ORDERS:
                conn.execute(
                    "INSERT INTO work_orders (work_order_id, machine_id, description, categories, state, priority, "
                    "created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                    (wo_id, machine_id, desc, cats, state, priority, created, created),
                )
            if conn.execute("SELECT COUNT(*) FROM spare_parts").fetchone()[0] == 0:
                conn.executemany(
                    "INSERT INTO spare_parts (sku, name, category, machine_compatibility, quantity_on_hand, bin_location, unit_cost_usd) "
                    "VALUES (?,?,?,?,?,?,?)",
                    SEED_SPARE_PARTS,
                )
            conn.execute("COMMIT")
    finally:
        conn.close()
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reset", action="store_true", help="drop all tables and re-seed")
    parser.add_argument("--db", default=None, help="database path (default: database/factory.db)")
    args = parser.parse_args()
    out = init_db(args.db, reset=args.reset)
    print(f"Synthetic factory DB ready: {out}")
