"""What a `codex exec` reported — its event stream, result, and attestation.

The result is the final agent message, validated against NODE_RESULT's
strict form and cross-checked with the `-o` file. Usage is tokens only
(ADR-007 decision 6): no cost is ever reported, so `cost_cents` is None,
and a malformed counter fails the attempt closed. Inside a run a result
counts only if it attests (ADR-007 decision 4): the hook armed, no call ran
without an allow, the stream's executed calls number no more than the
allows, and it holds no other tool item; otherwise it is `policy_denied`.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10,
docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §7

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

import json
import re
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.executors.base import (
    Degradation,
    InvocationRequest,
    InvocationResult,
    TerminalReason,
    Usage,
    truncate,
)
from aidlc.cli.executors.claude import NODE_RESULT_SCHEMA
from aidlc.cli.executors.codex.home import _is_safe_name
from aidlc.cli.executors.command import CommandExecutor

# Stream items an enforced attempt may produce (ADR-007 decision 4):
# executed calls, which the hook must have allowed, and inert ones. Any
# other item (web, MCP, collaboration) fails the attempt.
EXECUTED_ITEMS = frozenset({"command_execution", "file_change"})
INERT_ITEMS = frozenset({"agent_message", "reasoning", "error", "todo_list"})
# A failed command whose output says the OS refused it (ADR-007 decision 8).
_SANDBOX_REFUSAL = re.compile(
    r"Access (to the path .{0,300}? )?is denied|UnauthorizedAccess|PermissionDenied|"
    r"Permission denied|Operation not permitted|Unable to connect to the remote server",
    re.IGNORECASE)


_RESUME_MISSING = re.compile(r"no rollout found|thread/resume failed", re.IGNORECASE)


@dataclass
class _Run:
    """One `codex exec` process, as observed."""
    returncode: int | None = None
    stdout: str = ""
    stderr: str = ""
    last_message: str | None = None
    reason: TerminalReason | None = None     # set only when it did not finish
    seconds: float = 0.0
    argv: list[str] = field(default_factory=list)


class EventsMixin(CommandExecutor):
    """Interpret one attempt's stream, and attest it inside a run."""

    root: Path | None

    # -- result schema -------------------------------------------------------

    def schema(self, request: InvocationRequest) -> tuple[dict, bool]:
        """(schema, is NODE_RESULT), as for the Claude executor."""
        if request.expect_schema:
            try:
                value = json.loads(request.expect_schema)
            except ValueError:
                value = None
            if isinstance(value, dict):
                return value, False
        return NODE_RESULT_SCHEMA, True

    # -- attestation (ADR-007 decision 4) ------------------------------------

    def _attest(self, request: InvocationRequest, run: _Run,
                result: InvocationResult) -> InvocationResult:
        """Accept the result only if the hook armed, saw every call, and the
        stream agrees with it. Records what the sandbox refused. A result
        that does not attest is `policy_denied`: nothing is integrated."""
        import dataclasses

        if run.reason is not None:
            return result          # timed out or cancelled: nothing to accept
        events = parse_events(run.stdout)
        items = [e["item"] for e in events
                 if e.get("type") == "item.completed" and isinstance(e.get("item"), dict)]
        executed = [i for i in items if i.get("type") in EXECUTED_ITEMS]
        foreign = sorted({str(i.get("type")) for i in items
                          if i.get("type") not in EXECUTED_ITEMS | INERT_ITEMS})
        self._record_refusals(request, executed)
        problems: list[str] = []
        # The session being attested: the stream's thread is the hooks'
        # session (`hooks.session_id_is_thread_id`). Records of any other
        # session of this attempt (a resume that fell back) count for nothing.
        session = next((str(e.get("thread_id")) for e in events
                        if e.get("type") == "thread.started" and e.get("thread_id")), "")
        try:
            armed, completed, bypassed = self._hook_records(request, session)
        except Exception as exc:
            armed, completed, bypassed = False, 0, 0
            problems.append(f"the hook's records cannot be read ({exc})")
        if not session:
            problems.append("the stream names no session to attest")
        if not armed:
            problems.append("the AIDLC hook never armed for this session "
                            "(no hook.armed)")
        if bypassed:
            problems.append(f"{bypassed} tool call(s) ran without the hook's allow "
                            "(policy.bypassed)")
        if len(executed) > completed:
            problems.append(f"the stream shows {len(executed)} executed call(s) and "
                            f"the hook saw {completed} allowed call(s) complete with "
                            "the input it judged")
        if foreign:
            problems.append(f"the stream holds tool items no hook judged: {foreign}")
        usage = dataclasses.replace(result.usage, tool_calls=len(executed))
        if not problems:
            return dataclasses.replace(result, usage=usage)
        return InvocationResult(
            "policy_denied", output=result.output, structured=result.structured,
            usage=usage, degraded=result.degraded, session_id=result.session_id,
            detail="codex-attestation: " + "; ".join(problems)
                   + "; the result is refused and nothing from it is integrated",
            truncated=result.truncated)

    def _hook_records(self, request: InvocationRequest,
                      session: str) -> tuple[bool, int, int]:
        """(armed, completed calls, bypassed calls). Armed and completed are
        this session's; a bypass anywhere in the attempt counts.

        A call counts as completed only once (its `tool_use_id`), and only
        when the hook allowed it in this session and its PostToolUse
        carried the same input (`hook.completed`). An allow whose call never
        reported back offsets nothing."""
        from aidlc.cli.orchestration import ledger as led

        assert self.root is not None
        with led.open_ledger(self.root, request.run_id, create=False) as ledger:
            mine = [e for e in ledger.events_of_type(
                        request.run_id,
                        ("hook.armed", "hook.allowed", "hook.completed", "policy.bypassed"))
                    if e.payload.get("node") == request.node_id
                    and str(e.payload.get("attempt")) == str(request.attempt)]
        ours = [e for e in mine if session and e.payload.get("session_id") == session]
        armed = any(e.type == "hook.armed" for e in ours)
        allowed = {(e.payload.get("tool_use_id"), e.payload.get("digest"))
                   for e in ours if e.type == "hook.allowed"}
        completed = {e.payload.get("tool_use_id") for e in ours
                     if e.type == "hook.completed"
                     and (e.payload.get("tool_use_id"), e.payload.get("digest")) in allowed}
        bypassed = sum(1 for e in mine if e.type == "policy.bypassed")
        return armed, len(completed), bypassed

    def _record_refusals(self, request: InvocationRequest,
                         executed: list[dict[str, Any]]) -> None:
        """Each failed command whose output is an OS refusal, as
        `sandbox.refused` (ADR-007 decision 8). Evidence only: a write the
        recording misses is still refused by the OS."""
        from aidlc.cli.orchestration import ledger as led

        assert self.root is not None
        refused: list[dict[str, Any]] = []
        for item in executed:
            output = str(item.get("aggregated_output") or "")
            if item.get("type") == "command_execution" and item.get("exit_code") not in (0, None) \
                    and _SANDBOX_REFUSAL.search(output):
                refused.append({"node": request.node_id, "attempt": request.attempt,
                                "command": str(item.get("command") or "")[:512],
                                "output": output.strip()[:512]})
        if not refused:
            return
        with suppress(Exception), led.open_ledger(self.root, request.run_id,
                                                  create=False) as ledger:
            for payload in refused:
                ledger.append(request.run_id, "sandbox.refused", payload,
                              node_id=request.node_id, attempt=request.attempt)
                # The denial contract (REQ-AIDLC-023) is `policy.denied`.
                ledger.append(request.run_id, "policy.denied",
                              {"node": request.node_id, "attempt": request.attempt,
                               "agent": request.agent_id, "source": "codex-sandbox",
                               "via": "codex", "tool": "Bash", "operation": "run-command",
                               "resource": payload["command"], "rule": "os-sandbox",
                               "reason": "the OS sandbox refused it: "
                                         + payload["output"][:300]},
                              node_id=request.node_id, attempt=request.attempt)

    # -- interpreting ----------------------------------------------------------

    def _interpret(self, request: InvocationRequest, run: _Run,
                   degraded: list[Degradation]) -> InvocationResult:
        output, truncated = truncate(run.stdout, self._output_limit)
        if run.reason is not None:
            detail = {"timeout": f"deadline of {request.deadline_seconds}s "
                                 "passed; the process tree was killed",
                      "cancelled": "cancelled; the process tree was killed",
                      }.get(run.reason, run.stderr.strip()[-500:])
            return InvocationResult(run.reason, output=output,
                                    usage=Usage(cost_cents=None,
                                                duration_seconds=run.seconds),
                                    degraded=tuple(degraded), detail=detail,
                                    truncated=truncated)

        events = parse_events(run.stdout)
        thread = next((str(e.get("thread_id")) for e in events
                       if e.get("type") == "thread.started" and e.get("thread_id")), "")
        if thread and not _is_safe_name(thread):
            # Provider data: a thread id that is not a safe name is never a
            # path component. The attempt keeps its result; it just cannot
            # be resumed.
            degraded.append(Degradation(
                "session_resume", f"the provider's thread id {thread[:80]!r} is not "
                "a usable session name; a repair will rebuild context"))
            thread = ""
        usage, problems, malformed = event_usage(events, run.seconds)
        # Every unbelievable report disowns the usage claim (Runtime LLD §7),
        # malformed counters included; malformed ones also fail the attempt.
        degraded += [Degradation("reports_usage",
                                 f"usage not believable: {p}; budgets for this "
                                 "attempt are unreliable") for p in (*problems, *malformed)]

        def ended(reason: TerminalReason, detail: str,
                  structured: dict[str, Any] | None = None) -> InvocationResult:
            return InvocationResult(reason, output=output, structured=structured,
                                    usage=usage, degraded=tuple(degraded),
                                    session_id=thread, detail=detail,
                                    truncated=truncated)

        failure = _turn_failure(events)
        if failure is not None or run.returncode:
            tail = failure or (run.stderr.strip()[-500:] or "no turn.failed event")
            return ended("failed", f"codex exited {run.returncode}: {tail}")
        if malformed:
            # Fail closed: a counter that is missing, malformed, or negative
            # cannot be partly trusted. Its usage is not added to the run's
            # token accounting, and the attempt is not integrated.
            return ended("malformed_output",
                         "usage not believable (" + "; ".join(malformed)
                         + "); the attempt's token accounting cannot be trusted")

        message = final_message(events)
        if message is None and run.last_message is not None:
            message = run.last_message
        elif message is not None and run.last_message is not None \
                and message.strip() != run.last_message.strip():
            return ended("malformed_output",
                         "the final agent message and the -o file disagree")
        if message is None:
            return ended("malformed_output", "codex returned no final agent message")
        try:
            structured = json.loads(message)
        except ValueError:
            return ended("malformed_output",
                         "the final agent message is not the schema's JSON object")
        if not isinstance(structured, dict):
            return ended("malformed_output",
                         "the final agent message is not a JSON object")

        _, is_node_result = self.schema(request)
        if is_node_result:
            structured = node_result(structured)
        if is_node_result:
            status = str(structured.get("status", "")).strip().lower()
            if status == "failed":
                reason = str(structured.get("failure") or structured.get("summary")
                             or "the node reported failure")
                return ended("failed", reason[:2000], structured)
            if status != "succeeded":
                return ended("malformed_output",
                             f"NODE_RESULT status {status!r} is not succeeded "
                             "or failed", structured)
        return ended("completed", f"exit {run.returncode}", structured)


# NODE_RESULT as Codex's structured output accepts it (Task 104). The
# provider runs `--output-schema` strictly: every property is required and
# no other is allowed. The first live run failed on NODE_RESULT's optional
# `failure` (`invalid_json_schema`); the double never validated schemas.
# Here `failure` is required but may be `null`, which reads as absent
# (`node_result`). Written out by hand rather than derived: NODE_RESULT is
# the only schema the runner sends, and a request carrying any other JSON
# schema is refused before launch (`codex-schema-unsupported`).
NODE_RESULT_STRICT: dict[str, Any] = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["succeeded", "failed"]},
        "summary": {"type": "string"},
        "failure": {"anyOf": [{"type": "string"}, {"type": "null"}]},
    },
    "required": ["status", "summary", "failure"],
    "additionalProperties": False,
}


def node_result(structured: dict[str, Any]) -> dict[str, Any]:
    """A NODE_RESULT read back from its strict form: `failure: null` is
    the strict form's way of leaving it out."""
    if "failure" in structured and structured["failure"] is None:
        return {k: v for k, v in structured.items() if k != "failure"}
    return structured


def _resume_missing(run: _Run) -> bool:
    """Whether a resume failed because Codex could not find the thread: the
    CLI's own error on stderr, a failing exit, and no turn begun. Never the
    model's words: a turn that started is a session that ran."""
    if run.reason is not None or not run.returncode:
        return False
    if any(e.get("type") == "turn.started" for e in parse_events(run.stdout)):
        return False
    return bool(_RESUME_MISSING.search(run.stderr))


def _executed_items(stdout: str) -> int:
    return sum(1 for e in parse_events(stdout)
               if e.get("type") == "item.completed"
               and isinstance(e.get("item"), dict)
               and e["item"].get("type") in EXECUTED_ITEMS)


# ---------------------------------------------------------------------------
# The --json event stream (profile: exec.event_types, exec.usage_fields)
# ---------------------------------------------------------------------------


def parse_events(stdout: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict):
            out.append(value)
    return out


def final_message(events: list[dict[str, Any]]) -> str | None:
    """The last completed `agent_message`'s text, or None."""
    text = None
    for event in events:
        item = event.get("item")
        if event.get("type") == "item.completed" and isinstance(item, dict) \
                and item.get("type") == "agent_message" and isinstance(item.get("text"), str):
            text = item["text"]
    return text


def _turn_failure(events: list[dict[str, Any]]) -> str | None:
    """The failure message of a `turn.failed`, or None if the turn did not fail."""
    if not any(e.get("type") == "turn.failed" for e in events):
        return None
    for event in events:
        if event.get("type") in ("error", "turn.failed"):
            message = event.get("message") or event.get("error")
            if isinstance(message, dict):
                message = message.get("message")
            if message:
                return str(message)[:500]
    return "turn.failed"


def event_usage(events: list[dict[str, Any]],
                seconds: float) -> tuple[Usage, list[str], list[str]]:
    """(Usage, reasons it is not believable, malformed counters) from the
    `turn.completed` events.

    Tokens in are `input_tokens`, of which cached tokens are a part; tokens
    out are `output_tokens`. Codex reports no cost, so `cost_cents` is None
    (ADR-007 decision 6). The stream counts no tool calls here; the hook's
    records do (Task 103).

    A counter that is missing, not an integer, or negative is *malformed*.
    The caller fails the attempt closed, and the Usage returned then counts
    no tokens at all, never the valid half of a pair. Usage that is merely
    absent or zero is a degradation, not malformed.
    """
    problems: list[str] = []
    malformed: list[str] = []
    completed = [e for e in events if e.get("type") == "turn.completed"]
    if not completed:
        if not _turn_failure(events):
            problems.append("no turn.completed event carried usage")
        return Usage(cost_cents=None, duration_seconds=seconds), problems, malformed
    tokens_in = tokens_out = 0
    for event in completed:
        raw = event.get("usage")
        if not isinstance(raw, dict):
            malformed.append("a turn.completed event carries no usage object")
            continue
        for key in ("input_tokens", "output_tokens"):
            value = raw.get(key)
            if isinstance(value, bool) or not isinstance(value, int):
                malformed.append(f"{key} is missing or not an integer ({value!r})")
            elif value < 0:
                malformed.append(f"{key} is negative ({value})")
            elif key == "input_tokens":
                tokens_in += value
            else:
                tokens_out += value
    if malformed:
        return Usage(cost_cents=None, duration_seconds=seconds), problems, malformed
    if tokens_in + tokens_out == 0:
        problems.append("a completed turn reported zero tokens")
    return Usage(tokens_in=tokens_in, tokens_out=tokens_out, tool_calls=0,
                 cost_cents=None, duration_seconds=seconds), problems, malformed
