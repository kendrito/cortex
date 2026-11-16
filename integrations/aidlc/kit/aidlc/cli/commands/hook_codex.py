"""`aidlc hook codex <Event>` — the Codex executor's hook (Task 103).

    & '<python>' '<kit>/aidlc/cli' --root '<project>' hook codex PreToolUse
        --subject <run>:<node>:<attempt>:<agent>; exit $LASTEXITCODE

The Codex executor wires this command through `-c hooks.<Event>=...` for
three events (ADR-007 decisions 2 and 4; Harness LLD §2.10):

| Event        | What it does                                                |
|--------------|-------------------------------------------------------------|
| SessionStart | confirm the subject is the ledger's running attempt, then   |
|              | record `hook.armed` for this session (a Codex result is not |
|              | a tool call, so arming cannot wait for the first one)       |
| PreToolUse   | judge the call (`codex_policy.decide`); record              |
|              | `hook.allowed` with the session, the call's `tool_use_id`   |
|              | and a digest of its input, or `policy.denied` (`via: codex`)|
| PostToolUse  | `hook.completed` when the call that ran was allowed in this |
|              | session with the same input; otherwise `policy.bypassed`    |

Every record carries the session (`hooks.session_id_is_thread_id`), so the
executor attests exactly the session whose stream it read.

**Codex fails open around a hook, so this one fails closed inside itself**
(`hooks.crash_fails_open`, `malformed_output_fails_open`,
`timeout_fails_open`). Every handler runs inside a catch-all, and under an
internal deadline (`DEADLINE_SECONDS`, well inside the 120 s the executor
configures). For PreToolUse, any error, an unconfirmed subject, and the
deadline are each a deny. The decision is printed as
`hookSpecificOutput.permissionDecision` JSON with exit 0, never as an exit
code (`hooks.json_deny_blocks`; `exit_2_blocks` is false on Windows). An
allow prints nothing. The other events print nothing either way: a
SessionStart that cannot arm leaves no `hook.armed`, and the executor then
refuses the result.

**The subject is the executor's, in the command line.** The model cannot
change the command a hook runs. The ledger decides whether to trust it:
the run is live, and the node's latest attempt is that number, running,
for that agent. Anything else denies every call (`codex-unconfirmed`).

**Paths are judged in the attempt's own worktree,** the one the runner
recorded in `workspace.prepared`, not wherever the payload's `cwd` says.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-023
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

EVENTS = ("SessionStart", "PreToolUse", "PostToolUse")
DEADLINE_SECONDS = 20.0
MAX_TOOL_USE_ID = 256
MAX_SESSION_ID = 128
VIA = "codex"


def _session(payload: dict) -> str:
    value = payload.get("session_id")
    if isinstance(value, str) and 0 < len(value) <= MAX_SESSION_ID:
        return value
    return ""


@dataclasses.dataclass
class _Decision:
    deny: str = ""          # a reason: print a deny (PreToolUse only)
    note: str = ""          # stderr only


def _deny_json(reason: str) -> str:
    return json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse", "permissionDecision": "deny",
        "permissionDecisionReason": f"AIDLC policy denied this tool call: {reason}"}})


def run(args) -> int:
    """Entry point. Never raises; never exits non-zero."""
    event = str(getattr(args, "codex_event", "") or "")
    expired = threading.Event()
    box: dict[str, Any] = {}

    def work() -> None:
        try:
            box["decision"] = _handle(event, args, expired)
        except BaseException as exc:      # the catch-all ADR-007 requires
            box["decision"] = _Decision(
                deny=f"hook error {type(exc).__name__}: {exc} — failing closed",
                note=f"{type(exc).__name__}: {exc}")

    worker = threading.Thread(target=work, name="aidlc-codex-hook", daemon=True)
    worker.start()
    worker.join(float(getattr(args, "deadline", None) or DEADLINE_SECONDS))
    if worker.is_alive():
        expired.set()
        decision = _Decision(deny=f"the AIDLC hook did not decide within "
                                  f"{DEADLINE_SECONDS:.0f} s — failing closed",
                             note="deadline passed")
    else:
        decision = box.get("decision") or _Decision(deny="the hook decided nothing")
    if decision.note:
        print(f"aidlc hook codex {event}: {decision.note}", file=sys.stderr)
    if event == "PreToolUse" and decision.deny:
        print(_deny_json(decision.deny), flush=True)
    elif event not in EVENTS:
        # Not wired by the executor. A PreToolUse-shaped deny would mean
        # nothing to Codex here, so nothing is printed.
        pass
    return 0


def _read_payload(event: str) -> tuple[dict | None, str]:
    from aidlc.cli.commands.hook import MAX_PAYLOAD_BYTES

    raw = sys.stdin.buffer.read(MAX_PAYLOAD_BYTES + 1)
    if len(raw) > MAX_PAYLOAD_BYTES:
        return None, "hook payload is too large"
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        return None, f"hook payload is not JSON ({exc})"
    if not isinstance(payload, dict):
        return None, "hook payload is not an object"
    if payload.get("hook_event_name") != event:
        return None, (f"payload is for {payload.get('hook_event_name')!r}, "
                      f"not {event!r}")
    return payload, ""


def digest(tool_input: Any) -> str:
    body = json.dumps(tool_input, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=str)
    return "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()


def _handle(event: str, args, expired: threading.Event) -> _Decision:
    from aidlc.cli.commands.hook import _Hook, _project
    from aidlc.cli.orchestration import harness_policy as hp

    if event not in EVENTS:
        return _Decision(note=f"event {event!r} is not wired for Codex")
    subject = hp.parse_subject(getattr(args, "subject", None))
    if subject is None:
        return _Decision(deny="--subject is not <run>:<node>:<attempt>:<agent> — "
                              "failing closed for a Codex node",
                         note="malformed subject")
    payload, problem = _read_payload(event)
    if payload is None:
        return _Decision(deny=f"{problem} — failing closed for Codex node "
                              f"{subject.node_id}", note=problem)
    project = _project(args)
    hook = _Hook.open(project, subject.run_id, payload, event)
    with hook:
        if event == "SessionStart":
            return _session_start(hook, subject)
        if event == "PostToolUse":
            return _post_tool_use(hook, subject)
        return _pre_tool_use(hook, subject, expired)


def _session_start(hook, subject) -> _Decision:
    binding, why = hook.headless_binding(subject)
    if binding is None:
        return _Decision(note=f"not arming: {why}")
    session = _session(hook.payload)
    if not session:
        return _Decision(note="not arming: the payload names no session")
    key = f"hook:armed:{binding.node_id}:{binding.attempt}:{VIA}:{session}"
    if not hook.ledger.has_key(hook.run_id, key):
        hook.append("hook.armed",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "agent": subject.agent, "via": VIA, "first_tool": "SessionStart",
                     "session_id": session},
                    node_id=binding.node_id, attempt=binding.attempt, key=key)
    return _Decision()


def workspace_path(hook, node_id: str, attempt: int) -> Path | None:
    """The worktree the runner prepared for this attempt, or None."""
    path = None
    for event in hook.ledger.events_of_type(hook.run_id, ("workspace.prepared",)):
        p = event.payload
        if p.get("harness") or p.get("mode") not in ("worktree", "snapshot"):
            continue
        if p.get("node") == node_id and event.attempt == attempt and p.get("path"):
            path = Path(str(p["path"]))
    return path


def _inside(candidate: str, base: Path) -> bool:
    nb = os.path.normcase(str(base)).rstrip("\\/")
    nc = os.path.normcase(os.path.realpath(candidate))
    return nc == nb or nc.startswith(nb + os.sep)


def _pre_tool_use(hook, subject, expired: threading.Event) -> _Decision:
    from aidlc.cli.orchestration import codex_policy as cp
    from aidlc.cli.orchestration import harness_policy as hp

    payload = hook.payload
    tool = payload.get("tool_name")
    tool_input = payload.get("tool_input")
    tool_use_id = payload.get("tool_use_id")

    def refuse(binding, rule: str, reason: str, resource: str = "") -> _Decision:
        verdict = hp.Verdict(False, str(tool), "unknown", resource, rule, reason)
        return _record_denial(hook, subject, binding, verdict)

    if not isinstance(tool, str) or not isinstance(tool_input, dict):
        return refuse(None, "malformed", "tool_name or tool_input is missing or malformed")
    if not isinstance(tool_use_id, str) or not tool_use_id \
            or len(tool_use_id) > MAX_TOOL_USE_ID:
        return refuse(None, "malformed", "the call has no usable tool_use_id, so it "
                                         "could not be attested")
    binding, why = hook.headless_binding(subject)
    if binding is None:
        return refuse(None, "codex-unconfirmed",
                      f"{why}; this session is not a running node attempt, so every "
                      "tool call is denied")
    if payload.get("agent_id") is not None:
        return refuse(binding, "codex-subagent",
                      "a Codex node may not run subagents; their tool calls are denied")
    worktree = workspace_path(hook, binding.node_id, binding.attempt)
    if worktree is None:
        return refuse(binding, "codex-no-workspace",
                      "the runner recorded no worktree for this attempt; a Codex node "
                      "never runs in the project itself")
    worktree = Path(os.path.realpath(worktree))
    cwd = payload.get("cwd")
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not _inside(cwd, worktree):
        cwd = str(worktree)
    agent_type = hp.AGENT_TYPE_PREFIX + subject.agent
    ctx = hook._context(subject.agent, agent_type, binding, "")
    ctx = dataclasses.replace(
        ctx, workspace=hp.Workspace(Path(os.path.realpath(hook.project)), worktree),
        cwd=cwd)
    if not ctx.bound:
        return refuse(binding, "codex-unconfirmed", ctx.unbound_reason)
    # The human-approval guard holds on Codex too (Task 112); this hook
    # fails open (ADR-007), so it narrows what a node may do, nothing more.
    from aidlc.cli.commands.hook import _human_approval_denial
    denial = _human_approval_denial(Path(hook.project), payload)
    if denial:
        return refuse(binding, "human-approval", denial)
    verdict = cp.decide(tool, tool_input, ctx)
    if not verdict.allowed:
        return _record_denial(hook, subject, binding, verdict)
    if expired.is_set():
        return _Decision(deny="the hook's deadline passed before it could record "
                              "the allow — failing closed")
    hook.append("hook.allowed",
                {"node": binding.node_id, "attempt": binding.attempt,
                 "session_id": _session(payload),
                 "agent": subject.agent, "tool": tool, "tool_use_id": tool_use_id,
                 "digest": digest(tool_input), "rule": verdict.rule,
                 "resource": verdict.resource[:512], "via": VIA},
                node_id=binding.node_id, attempt=binding.attempt)
    return _Decision()


def _record_denial(hook, subject, binding, verdict) -> _Decision:
    payload = {"agent": subject.agent, "node": binding.node_id if binding else subject.node_id,
               "attempt": binding.attempt if binding else subject.attempt,
               "source": "codex-hook", "via": VIA,
               "tool_use_id": str(hook.payload.get("tool_use_id") or "")[:MAX_TOOL_USE_ID],
               **verdict.to_payload()}
    note = ""
    try:
        hook.append("policy.denied", payload,
                    node_id=payload["node"], attempt=payload["attempt"])
    except Exception as exc:
        note = f"denial not recorded: {exc}"
    return _Decision(deny=f"{verdict.reason} [rule: {verdict.rule}]", note=note)


def allowed(hook, node_id: str, attempt: int, session: str) -> dict[str, str]:
    """tool_use_id -> input digest, for the calls allowed in `session`."""
    return {str(e.payload.get("tool_use_id")): str(e.payload.get("digest"))
            for e in hook.ledger.events_of_type(hook.run_id, ("hook.allowed",))
            if e.payload.get("node") == node_id
            and str(e.payload.get("attempt")) == str(attempt)
            and e.payload.get("session_id") == session}


def _post_tool_use(hook, subject) -> _Decision:
    """A call ran. It is `hook.completed` only if this session's hook
    allowed that `tool_use_id` with this exact input; anything else is
    `policy.bypassed`."""
    payload = hook.payload
    tool_use_id = payload.get("tool_use_id")
    tool = payload.get("tool_name")
    session = _session(payload)
    reason = "a tool call ran that the hook never allowed"
    if isinstance(tool_use_id, str) and tool_use_id and session \
            and payload.get("agent_id") is None:
        expected = allowed(hook, subject.node_id, subject.attempt, session).get(tool_use_id)
        actual = digest(payload.get("tool_input"))
        if expected is not None and expected == actual:
            hook.append("hook.completed",
                        {"node": subject.node_id, "attempt": subject.attempt,
                         "session_id": session, "tool_use_id": tool_use_id,
                         "digest": actual, "via": VIA},
                        node_id=subject.node_id, attempt=subject.attempt,
                        key=f"hook:completed:{subject.node_id}:{subject.attempt}:"
                            f"{session}:{tool_use_id}"[:512])
            return _Decision()
        if expected is not None:
            reason = "the call that ran is not the input the hook allowed"
    hook.append("policy.bypassed",
                {"node": subject.node_id, "attempt": subject.attempt,
                 "agent": subject.agent, "tool": str(tool)[:128],
                 "session_id": session,
                 "tool_use_id": str(tool_use_id or "")[:MAX_TOOL_USE_ID],
                 "subagent": payload.get("agent_id") is not None, "via": VIA,
                 "reason": reason},
                node_id=subject.node_id, attempt=subject.attempt)
    return _Decision(note=f"policy.bypassed recorded for {tool_use_id!r}")


__all__ = ["DEADLINE_SECONDS", "EVENTS", "allowed", "digest", "run",
           "workspace_path"]
