"""The review guards — hooks that hold a stop, a push, or an approval.

`stop-guard` blocks a Stop while a task in review lacks a passing review on
a hard gate; `push-guard` blocks a push or merge without a current
integration review; `guard` is the always-on human-approval guard for an
install without the rendered policy hooks (Task 112, ADR-008 decision 4).
Each reuses the gate verifier, so a guard and `aidlc check` agree.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers.review import REVIEWABLE_GATES


def _hard_review_errors(root: Path, cfg: dict, gates=None) -> list[str]:
    """Reasons a hard reviewable gate is blocked by a missing/bad review.

    Reuses the gate verifier so guards and `aidlc check` agree. Empty when
    review is off/soft or all records pass — so guards are no-ops on
    minimal/standard and never block spuriously.
    """
    from aidlc.cli.verifiers import review as review_v
    reasons: list[str] = []
    for gate in (gates or REVIEWABLE_GATES):
        if cfg_mod.gate_state(cfg, gate) != "hard":
            continue
        for f in review_v.verify_gate(root, cfg, gate):
            if f.level == "error":
                reasons.append(f"[{gate}] {f.message}")
    return reasons


def _read_event() -> dict:
    try:
        return json.load(sys.stdin)
    except Exception:
        return {}


def _cmd_stop_guard(args, root: Path, cfg: dict) -> int:
    event = _read_event()
    if event.get("stop_hook_active"):
        return 0  # already in a stop-hook loop; don't re-block
    reasons = _hard_review_errors(root, cfg)
    if reasons:
        print(json.dumps({
            "decision": "block",
            "reason": "A task in review status lacks a passing review on a hard "
                      "gate. Run `aidlc review run` (or `aidlc review init "
                      "--human` + finalize), or record a ## Review Waiver:.\n- "
                      + "\n- ".join(reasons),
        }))
    return 0


def _cmd_push_guard(args, root: Path, cfg: dict) -> int:
    event = _read_event()
    cmd = ((event.get("tool_input") or {}).get("command") or "")
    if not re.search(r"\bgit\s+push\b|\bgh\s+pr\s+merge\b", cmd):
        return 0  # not a push/merge; allow
    reasons = _hard_review_errors(root, cfg, gates=("integration",))
    if reasons:
        print("aidlc review: blocking push/merge — integration review missing "
              "or stale:\n- " + "\n- ".join(reasons), file=sys.stderr)
        return 2  # Claude Code PreToolUse: non-zero denies the tool call
    return 0


def _cmd_guard(args, root: Path) -> int:
    """PreToolUse: the always-on human-approval guard for an install that
    has not rendered the AIDLC policy hooks (Task 112, ADR-008 decision 4).

    The same rule the rendered policy hook applies: deny the agent the
    commands that create or seal a human approval and any write under
    the review records. Light enough for every install: it reads one
    payload and no run state. An unreadable config still has a reviews
    directory to protect, and an unreadable payload is denied: what the
    guard cannot read it cannot judge.
    """
    from aidlc.cli.orchestration import harness_policy as hp

    try:
        event = json.loads(sys.stdin.buffer.read())
    except (OSError, ValueError):
        event = None
    if not isinstance(event, dict):
        print("AIDLC policy denied this tool call: the hook payload cannot "
              "be read, so the human-approval guard cannot judge it "
              "(ADR-008 decision 4)", file=sys.stderr)
        return 2
    try:
        reviews = cfg_mod.reviews_dir(cfg_mod.resolved(root), root)
    except cfg_mod.ConfigError:
        reviews = root / "aidlc" / "reviews"
    denial = hp.human_approval_denial(event.get("tool_name"),
                                      event.get("tool_input"), root, reviews)
    if denial:
        print(f"AIDLC policy denied this tool call: {denial}", file=sys.stderr)
        return 2  # Claude Code PreToolUse: exit 2 denies the tool call
    return 0
