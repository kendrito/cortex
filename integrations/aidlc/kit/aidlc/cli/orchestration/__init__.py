"""Durable local orchestration.

    schema.py     workflow definitions and graph validation
    state.py      run/node/attempt state machines and the event reducer
    ledger.py     the append-only SQLite event log
    mailbox.py    persisted, correlated messages between workers
    artifacts.py  immutable, content-addressed outputs

Optional and off by default: with `orchestration.mode = "off"` nothing here
runs and the gates behave exactly as they did before it existed. The gate
path never imports this package, so `aidlc check` stays offline and
dependency-free (REQ-AIDLC-006).

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md
"""

from __future__ import annotations
