"""What the hook reads and how it answers — payloads, limits, exit codes.

The harness hands the hook one JSON object on stdin and reads its answer
from the exit code and stderr: exit 2 blocks a PreToolUse, and nothing else
does. Every limit the hook works within lives here, with the exit paths
every event handler returns through and the parsers of what agents write.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.6, §2.8

Verifies: REQ-AIDLC-019
"""

from __future__ import annotations

import json
import sys
from typing import Any

# The session events (Task 114): they print `aidlc resume --brief`, inside a
# run or not, and judge and record nothing.
SESSION_EVENTS = ("SessionStart", "PreCompact")
EVENTS = ("PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop",
          "Stop", *SESSION_EVENTS)
DENY_EXIT = 2
MAX_PAYLOAD_BYTES = 4 * 1024 * 1024
# What a session event may print: the brief view is at most 15 lines; this
# bounds it again, in bytes, whatever the view holds (a long title, a long
# question), because the harness adds every byte to the context.
SESSION_OUTPUT_MAX_LINES = 15
SESSION_OUTPUT_MAX_BYTES = 4096
# How long PreToolUse waits for another writer's lock before denying. Short:
# the tool call is blocked while it waits, and a denial can be retried.
LEDGER_TIMEOUT = 5.0
# Bounded reads of harness transcripts. The header is in the first user
# message; the result is near the end.
TRANSCRIPT_HEAD_BYTES = 512 * 1024
TRANSCRIPT_MAX_BYTES = 32 * 1024 * 1024
DIGEST_MAX_BYTES = 16 * 1024 * 1024

HOOK_ACTOR = "aidlc-hook"

# The main session's `PostToolUse(Agent)` (Task 89, Harness LLD §2.8.8). On
# 2.1.286 a background launch reports `status: "async_launched"` with
# `isAsync: true` and no result. Only `completed` — the one status ever
# seen at an agent's end (2.1.92) — is a terminal result; any other status
# is no completion signal.
AGENT_LAUNCHED = "async_launched"
AGENT_TERMINAL = "completed"
# The reason a launched agent's attempt is failed when the main session's
# Stop no longer lists it as a background task and no SubagentStop closed it
# (a `maxTurns` cut-off on 2.1.286). `run verify` reports it as a hook gap.
UNOBSERVED_END = "unobserved_end"

# The headless executor's node binding (Task 77). The same string as
# `harness_policy.SUBJECT_ENV`, kept here so the no-op path does not import
# the policy module to read one environment variable (a test pins the two).
SUBJECT_ENV = "AIDLC_HOOK_SUBJECT"


# ---------------------------------------------------------------------------
# Exit paths
# ---------------------------------------------------------------------------


def _deny(reason: str) -> int:
    print(f"AIDLC policy denied this tool call: {reason}", file=sys.stderr)
    return DENY_EXIT


def _note(event: str, reason: str) -> int:
    print(f"aidlc hook {event}: {reason}", file=sys.stderr)
    return 0


def _broken(event: str, reason: str) -> int:
    """Inside a run, something the decision depends on is unusable."""
    if event == "PreToolUse":
        return _deny(f"{reason} — failing closed inside an active AIDLC run")
    return _note(event, f"{reason}; nothing recorded")


def crash_exit(event: str, exc: BaseException) -> int:
    """The exit code for an exception that escaped. Used by `__main__` too."""
    return _broken(event, f"hook error {type(exc).__name__}: {exc}")


# ---------------------------------------------------------------------------
# Reading, bounding, parsing
# ---------------------------------------------------------------------------


def _read_payload(event: str) -> tuple[dict | None, str]:
    """(payload, "") or (None, why it cannot be used)."""
    try:
        raw = sys.stdin.buffer.read(MAX_PAYLOAD_BYTES + 1)
        if len(raw) > MAX_PAYLOAD_BYTES:
            return None, "hook payload is too large"
        payload = json.loads(raw)
    except (OSError, ValueError) as exc:
        return None, f"hook payload is not JSON ({exc})"
    if not isinstance(payload, dict):
        return None, "hook payload is not an object"
    named = payload.get("hook_event_name")
    if named is not None and named != event:
        return None, f"payload is for {named!r}, not {event!r}"
    return payload, ""


def cap_session_output(text: str) -> str:
    """`text` bounded to SESSION_OUTPUT_MAX_LINES lines and
    SESSION_OUTPUT_MAX_BYTES bytes (UTF-8), cut at a line, with a last line
    saying where the rest is."""
    more = "... (the full view: python aidlc/cli resume)"
    lines = text.splitlines()
    if len(lines) > SESSION_OUTPUT_MAX_LINES:
        lines = [*lines[:SESSION_OUTPUT_MAX_LINES - 1], more]
    out = "\n".join(lines) + "\n"
    if len(out.encode("utf-8")) <= SESSION_OUTPUT_MAX_BYTES:
        return out
    budget = SESSION_OUTPUT_MAX_BYTES - len(more.encode("utf-8")) - 2
    keep = out.encode("utf-8")[:budget].decode("utf-8", "ignore")
    keep = keep[:keep.rfind("\n")] if "\n" in keep else ""
    return (keep + "\n" if keep else "") + more + "\n"


def _json_object(text: str) -> Any:
    """A JSON object from the whole text or its last ```json fence."""
    stripped = text.strip()
    candidates = [stripped]
    if "```" in stripped:
        fences = stripped.split("```")
        for block in reversed(fences[1::2]):
            body = block[4:] if block.startswith("json") else block
            candidates.insert(0, body.strip())
    for candidate in candidates:
        if not candidate.startswith("{"):
            continue
        try:
            value = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    return None


def _int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0
