"""Telling the operator a run is waiting, or done — Task 113.4, ADR-008 decision 6.

A long run that stops for a human is only as good as the human noticing.
`[orchestration].notify_command` is an argv list — never a shell string —
run with one JSON payload on stdin whenever a run starts waiting
(`approval.requested`, `question.asked`) and whenever it ends
(`run.finished`, whatever its state):

    {"run_id": ..., "event": ..., "node": ..., "approval" | "question" |
     "state": ..., "next_command": "aidlc run approve ..."}

It has ten seconds. A failure — the command is missing, exits non-zero, or
times out — is recorded as `notify.failed` and changes nothing else: a run's
state never depends on whether anyone was told about it.

Both engines call `send` at the point the event is recorded, once per
recorded event (their idempotency keys make a repeat a no-op), and so does
`aidlc run cancel`.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §4.2

Verifies: REQ-AIDLC-029
"""

from __future__ import annotations

import contextlib
import json
import subprocess
from pathlib import Path
from typing import Any

from aidlc.cli import config as cfg_mod
from aidlc.cli.orchestration import ledger as led

# The events an operator is told about.
EVENTS: frozenset[str] = frozenset({"approval.requested", "question.asked", "run.finished"})
TIMEOUT_SECONDS = 10


def command(root: Path) -> list[str]:
    """The configured argv, or [] when none is set or the config is unreadable."""
    try:
        return cfg_mod.notify_command(cfg_mod.resolved(root))
    except cfg_mod.ConfigError:
        return []


def payload(run_id: str, event_type: str, data: dict[str, Any]) -> dict[str, Any]:
    """What the command reads on stdin: the run, the event, and what to do next."""
    node = data.get("node")
    out: dict[str, Any] = {"run_id": run_id, "event": event_type, "node": node}
    if event_type == "approval.requested":
        out["approval"] = data.get("approval", "")
        out["next_command"] = data.get("grant") or f"aidlc run approve {run_id} {node}"
    elif event_type == "question.asked":
        out["question"] = data.get("question", "")
        out["options"] = list(data.get("options") or [])
        out["next_command"] = data.get("answer") or \
            f"aidlc run answer {run_id} {node} --choice <option>"
    else:
        out["state"] = data.get("state", "")
        out["reason"] = data.get("reason", "")
        out["next_command"] = f"aidlc run status {run_id}"
    return out


def send(root: Path, ledger: led.Ledger, run_id: str, event_type: str,
         data: dict[str, Any], *, argv: list[str] | None = None) -> bool:
    """Run the notify command for one recorded event; False if it failed.

    Never raises: a notification that cannot be sent is evidence on the
    record (`notify.failed`), not a reason to stop the run.
    """
    if event_type not in EVENTS:
        return True
    argv = command(root) if argv is None else argv
    if not argv:
        return True
    body = json.dumps(payload(run_id, event_type, data), sort_keys=True,
                      ensure_ascii=False)
    try:
        proc = subprocess.run(argv, input=body, text=True, encoding="utf-8",
                              capture_output=True, timeout=TIMEOUT_SECONDS,
                              check=False)
        problem = "" if proc.returncode == 0 else \
            f"exited {proc.returncode}: {(proc.stderr or '').strip()[:200]}"
    except subprocess.TimeoutExpired:
        problem = f"timed out after {TIMEOUT_SECONDS}s"
    except (OSError, ValueError) as exc:
        problem = f"did not run: {exc}"
    if not problem:
        return True
    with contextlib.suppress(led.LedgerError):
        ledger.append(run_id, "notify.failed",
                      {"event": event_type, "node": data.get("node"),
                       "command": argv[0], "reason": problem})
    return False


__all__ = ["EVENTS", "TIMEOUT_SECONDS", "command", "payload", "send"]
