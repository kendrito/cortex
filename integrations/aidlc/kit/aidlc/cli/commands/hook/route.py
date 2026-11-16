"""The entry point — which run an event belongs to, and who handles it.

`run` never lets an exception escape: a crash is a DENY for PreToolUse and
a note for every other event. The session events print the resume view;
outside a run every other event is a no-op; inside one, each event is
routed to the active run it belongs to (Task 115) and handled there by a
`_Hook`, or — when nothing ties it to one of several runs — in each.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.6, §2.7.1, §2.8

Verifies: REQ-AIDLC-019, REQ-AIDLC-023, REQ-AIDLC-030
"""

from __future__ import annotations

import argparse
import contextlib
import os
import sys
from pathlib import Path

from aidlc.cli.commands.hook.payload import (
    EVENTS,
    MAX_PAYLOAD_BYTES,
    SESSION_EVENTS,
    SUBJECT_ENV,
    _broken,
    _deny,
    _json_object,
    _note,
    _read_payload,
    cap_session_output,
    crash_exit,
)
from aidlc.cli.commands.hook.policy import PolicyMixin
from aidlc.cli.commands.hook.transcript import _transcript_header


class _Hook(PolicyMixin):
    """One hook invocation: the run, its workflow, registry, and policy.

    One mixin per concern — correlate, respond, policy — assembled here,
    where invocations are opened and dispatched."""


def run(args: argparse.Namespace) -> int:
    event = str(getattr(args, "event", "") or "")
    if event == "codex":
        # The Codex executor's hook (Task 103): its own fail-closed entry,
        # which never raises and answers in JSON (hook_codex.py).
        from aidlc.cli.commands import hook_codex
        return hook_codex.run(args)
    try:
        return _run(event, args)
    except BaseException as exc:
        return crash_exit(event, exc)


def _project(args) -> Path:
    """The main working tree: where run state lives even when the hook runs
    from a linked worktree (where `aidlc/.runs/` does not exist)."""
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.orchestration import harness_policy as hp

    hint = cfg_mod.project_root(getattr(args, "root", None))
    checkout = hp.find_checkout(hint) or hint
    return hp.main_worktree(checkout)


def _human_approval_denial(project: Path, payload: dict) -> str | None:
    """The guard's verdict on one PreToolUse payload (Task 112)."""
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.orchestration import harness_policy as hp

    try:
        reviews = cfg_mod.reviews_dir(cfg_mod.resolved(project), project)
    except cfg_mod.ConfigError:
        reviews = project / "aidlc" / "reviews"
    return hp.human_approval_denial(payload.get("tool_name"),
                                    payload.get("tool_input"), project, reviews)


def _session(event: str, args) -> int:
    """SessionStart / PreCompact (Task 114): print `aidlc resume --brief`,
    capped, for the harness to put in the agent's context. Inside a run or
    not, nothing is judged or recorded, and every failure exits 0 — a hook
    that fails here costs the session its orientation, never its work. A
    directory with no AIDLC config has nothing to resume: silence."""
    with contextlib.suppress(AttributeError, OSError, ValueError):
        sys.stdin.buffer.read(MAX_PAYLOAD_BYTES)    # drained; nothing in it is needed
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.commands import resume

    root = cfg_mod.project_root(getattr(args, "root", None))
    if not cfg_mod.config_path(root).is_file():
        return 0
    try:
        text = resume.view(root, brief=True)
    except Exception as exc:
        return _note(event, f"no resume view ({type(exc).__name__}: {exc}); "
                            "run python aidlc/cli resume")
    data = cap_session_output(text).encode("utf-8")
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is None:
        sys.stdout.write(data.decode("utf-8"))
    else:
        sys.stdout.flush()
        buffer.write(data)
        buffer.flush()
    return 0


def _run(event: str, args) -> int:
    from aidlc.cli.orchestration import ledger as led

    if event not in EVENTS:
        return 0            # an event this kit does not handle is not ours
    subject = os.environ.get(SUBJECT_ENV)
    if subject is not None:
        return _headless(event, subject, args)
    if event in SESSION_EVENTS:
        return _session(event, args)
    project = _project(args)
    in_run = led.any_active_run(project)
    payload: dict | None = None
    problem = ""
    if event == "PreToolUse":
        # The main-session guard (Task 112, ADR-008 decision 4) holds in
        # every session, inside a run or not, for the main thread and every
        # agent: no AI agent creates or seals a human approval.
        payload, problem = _read_payload(event)
        if payload is not None:
            denial = _human_approval_denial(project, payload)
            if denial:
                return _deny(denial)
        elif not in_run:
            # What the guard cannot read it cannot judge: fail closed.
            return _deny(f"{problem}; the human-approval guard cannot "
                         "judge this call (ADR-008 decision 4)")
    if not in_run:
        return 0            # outside a run: the no-op path

    if payload is None and event != "PreToolUse":
        payload, problem = _read_payload(event)
    if payload is None:
        return _broken(event, problem)

    from aidlc.cli.orchestration import harness_policy as hp

    agent_id = payload.get("agent_id")
    if agent_id is not None and (not isinstance(agent_id, str)
                                 or not hp.AGENT_ID_RE.match(agent_id)):
        return _broken(event, "payload agent_id is malformed")
    if event == "PreToolUse" and agent_id is None:
        return 0            # the main thread is never governed

    try:
        active = led.active_runs(project)
    except led.LedgerError as exc:
        return _broken(event, f"the active-run marker is unusable: {exc}")
    if not active:          # removed between the stat and the read
        return _broken(event, "the active-run marker vanished")
    try:
        run_id = _route(project, event, payload, active)
    except _Unloadable as exc:
        return _broken(event, str(exc))
    if run_id is None:
        return _each_run(project, event, payload, active)
    return _dispatch(project, run_id, payload, event)


class _Unloadable(Exception):
    """An active run's ledger could not be read while routing an event."""


def _bound_in(project: Path, agent_id: str, active: list[str]) -> list[str]:
    """The active runs holding an `agent.bound` / `agent.claimed` row for
    `agent_id`. Raises `_Unloadable` naming a run whose ledger cannot be
    read: the event may belong to it."""
    from aidlc.cli.commands import hook as package
    from aidlc.cli.orchestration import ledger as led

    out: list[str] = []
    for run_id in active:
        try:
            # Read from the package when called: that is where a test sets it.
            with led.open_ledger(project, run_id, create=False,
                                 timeout=package.LEDGER_TIMEOUT) as ledger:
                rows = ledger.events_of_type(run_id,
                                             ("agent.bound", "agent.claimed"))
        except Exception as exc:
            raise _Unloadable(f"cannot load run {run_id}: "
                              f"{type(exc).__name__}: {exc}") from None
        if any(e.payload.get("agent") == agent_id for e in rows):
            out.append(run_id)
    return out


def _route(project: Path, event: str, payload: dict,
           active: list[str]) -> str | None:
    """The active run this event belongs to (Task 115), or None when
    several are active and nothing in the event ties it to one.

    One active run: every event is its. Otherwise, in order: the agent's
    binding row in a run's ledger, its claim command, the run header in its
    own transcript; for the main session, the header in a spawned agent's
    prompt or that agent's binding row, and on Stop the run skill's closing
    JSON (`aidlc_run`). Only an active run is ever chosen.
    """
    if len(active) == 1:
        return active[0]
    from aidlc.cli.orchestration import harness_policy as hp

    agent_id = payload.get("agent_id")
    tool_input = payload.get("tool_input")
    if isinstance(agent_id, str):
        bound = _bound_in(project, agent_id, active)
        if len(bound) > 1:
            raise _Unloadable(f"agent {agent_id} is bound in several active "
                              f"runs ({', '.join(bound)})")
        if bound:
            return bound[0]
        if event == "PreToolUse" and payload.get("tool_name") == "Bash" \
                and isinstance(tool_input, dict):
            claim = hp.parse_claim(tool_input.get("command"))
            if claim is not None and claim.run_id in active:
                return claim.run_id
        header = _transcript_header(payload, agent_id)[0]
        if header is not None and header.run_id in active:
            return str(header.run_id)
        return None
    if event == "PostToolUse" and payload.get("tool_name") in hp.SPAWN_TOOLS:
        header = hp.parse_header(tool_input.get("prompt")) \
            if isinstance(tool_input, dict) else None
        if header is not None and header.run_id in active:
            return str(header.run_id)
        response = payload.get("tool_response")
        spawned = response.get("agentId") if isinstance(response, dict) else None
        if isinstance(spawned, str) and hp.AGENT_ID_RE.match(spawned):
            bound = _bound_in(project, spawned, active)
            if len(bound) == 1:
                return bound[0]
        return None
    if event == "Stop":
        result = _json_object(str(payload.get("last_assistant_message") or ""))
        named = result.get("aidlc_run") if isinstance(result, dict) else None
        if isinstance(named, str) and named in active:
            return named
    return None


def _each_run(project: Path, event: str, payload: dict,
              active: list[str]) -> int:
    """An event nothing ties to one of several active runs (Task 115).

    PreToolUse: the agent is judged in every active run — unbound in each,
    since no run binds it — and denied if any run denies. SubagentStart:
    recorded in each (the cwd a later arm checks). Stop: each run is swept
    for agents that ended unobserved, which needs this session's own launch
    record; no checkpoint is recorded without the run skill naming its run.
    Anything else has nothing to record: no run binds the agent.
    """
    if event not in ("PreToolUse", "SubagentStart", "Stop"):
        return 0
    code = 0
    for run_id in active:
        try:
            hook = _Hook.open(project, run_id, payload, event)
        except Exception as exc:
            if event == "PreToolUse":
                return _broken(event, f"cannot load run {run_id}: "
                                      f"{type(exc).__name__}: {exc}")
            _note(event, f"cannot load run {run_id}: {exc}; nothing recorded")
            continue
        with hook:
            if event == "PreToolUse":
                code = max(code, hook.pre_tool_use())
                continue
            try:
                if event == "SubagentStart":
                    hook.subagent_start()
                else:
                    hook._close_unobserved_ends()
            except Exception as exc:
                _note(event, f"run {run_id}: {type(exc).__name__}: {exc}")
    return code


def _dispatch(project: Path, run_id: str, payload: dict, event: str) -> int:
    """Handle one event against the one run it belongs to."""
    try:
        hook = _Hook.open(project, run_id, payload, event)
    except Exception as exc:
        return _broken(event, f"cannot load run {run_id}: "
                              f"{type(exc).__name__}: {exc}")
    with hook:
        handler = {
            "PreToolUse": hook.pre_tool_use,
            "PostToolUse": hook.post_tool_use,
            "SubagentStart": hook.subagent_start,
            "SubagentStop": hook.subagent_stop,
            "Stop": hook.stop,
        }[event]
        if event == "PreToolUse":
            return handler()
        try:
            return handler()
        except Exception as exc:
            return _note(event, f"{type(exc).__name__}: {exc}")


def _headless(event: str, raw_subject: str, args) -> int:
    """A PreToolUse from a headless node's session (Harness LLD §2.7.1).

    Fail closed at every step: a malformed subject, a payload that cannot be
    read, a ledger that cannot be opened, or a subject the ledger does not
    confirm is a DENY. Only PreToolUse is wired by the executor; any other
    event carrying a subject records nothing.
    """
    if event != "PreToolUse":
        return 0
    from aidlc.cli.orchestration import harness_policy as hp

    subject = hp.parse_subject(raw_subject)
    if subject is None:
        return _deny(f"{SUBJECT_ENV} is set but is not "
                     "<run>:<node>:<attempt>:<agent> — failing closed for a "
                     "headless AIDLC node")
    payload, problem = _read_payload(event)
    if payload is None:
        return _deny(f"{problem} — failing closed for headless node "
                     f"{subject.node_id}")
    project = _project(args)
    try:
        hook = _Hook.open(project, subject.run_id, payload, event)
    except Exception as exc:
        return _deny(f"cannot load run {subject.run_id} for headless node "
                     f"{subject.node_id}: {type(exc).__name__}: {exc} — "
                     "failing closed")
    with hook:
        return hook.pre_tool_use_headless(subject)
