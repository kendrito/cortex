"""The reference API — one endpoint, standard library only.

Standard library only on purpose: `pip install` inside a test is a network
call, a version resolution, and a platform difference, which are three ways
for an assertion about the orchestrator to fail for reasons that have nothing
to do with the orchestrator.

`SEEDED_DEFECT` flips in the bug the repair-loop fixture exercises, so the
same file serves both states without being edited between runs.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

SEEDED_DEFECT = False

SCHEMA = Path(__file__).resolve().parents[1] / "db" / "schema.sql"


def connect(path: str = ":memory:") -> sqlite3.Connection:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))
    return conn


def get_item(conn: sqlite3.Connection, item_id: int) -> dict | None:
    """Look up one item.

    Absent is `None`; malformed is a `ValueError`. The client depends on the
    distinction — one is an expected outcome, the other is a bug upstream.
    """
    if not isinstance(item_id, int) or isinstance(item_id, bool) or item_id < 1:
        if not SEEDED_DEFECT:
            raise ValueError(f"item_id must be a positive integer, got {item_id!r}")
        # The seeded defect: a malformed id is treated as absent, so a caller
        # bug looks like an empty result and nobody investigates.
        return None

    row = conn.execute(
        "SELECT id, name, quantity FROM items WHERE id = ?", (item_id,)
    ).fetchone()
    return dict(row) if row else None
