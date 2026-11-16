"""Tests written from the contract, not from the implementation.

A test written from the code asserts what the code does rather than what it
should do, which is exactly the failure the separate `test-author` role in
`implement-and-repair` exists to prevent.

TEST-UNIT-0140: reference fixture behaviour.

Verifies: REQ-AIDLC-020
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import api  # noqa: E402


@pytest.fixture
def conn():
    connection = api.connect()
    connection.execute(
        "INSERT INTO items (id, name, quantity) VALUES (1, 'widget', 3)")
    yield connection
    connection.close()


def test_an_existing_item_is_returned(conn):
    assert api.get_item(conn, 1) == {"id": 1, "name": "widget", "quantity": 3}


def test_an_absent_item_is_none(conn):
    assert api.get_item(conn, 99) is None


@pytest.mark.parametrize("bad", [0, -1, "1", None, 1.5])
def test_a_malformed_id_raises_rather_than_looking_absent(conn, bad):
    """The distinction the client depends on: absent is an outcome, malformed
    is a bug upstream. Collapsing them hides the caller's mistake."""
    with pytest.raises(ValueError):
        api.get_item(conn, bad)


def test_the_quantity_constraint_lives_in_the_database(conn):
    import sqlite3

    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO items (id, name, quantity) VALUES (2, 'bad', -1)")
