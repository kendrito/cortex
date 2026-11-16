"""`aidlc hook <event>` — the Claude Code hook entrypoint (Harness LLD §2.6).

    python "$CLAUDE_PROJECT_DIR/aidlc/cli" hook PreToolUse    (payload on stdin)

The settings that invoke it are written by
`aidlc hooks render --harness claude-code` (`aidlc/cli/claude_settings.py`),
only when the `claude-code` engine is set up — never by a plain install.

One command handles every event so the settings block stays small. What each
event does:

| Event          | Inside an active run                                       |
|----------------|------------------------------------------------------------|
| PreToolUse     | correlate the agent to a node, then allow or DENY the call |
| PostToolUse    | record `file.written` / `message.sent`; from the main      |
|                | session's `Agent` result: a background launch records      |
|                | `agent.launched` (never a completion), a terminal result   |
|                | closes the node (the 2.1.92 `maxTurns` fallback)           |
| SubagentStart  | record `agent.pending` (with the agent's `cwd`)            |
| SubagentStop   | close the agent's node attempt from its final message;     |
|                | on the claude-code engine, integrate a writer's worktree   |
|                | or check a reader's (Task 93)                              |
| Stop           | record `run.checkpointed` when the workflow stopped for    |
|                | approval; fail a launched agent the main session no longer |
|                | lists as a background task (`unobserved_end`, Task 89)     |
| SessionStart   | inside a run or not: print `aidlc resume --brief`, capped  |
| PreCompact     | (Task 114); judge and record nothing; always exit 0        |

**Outside a run it is a no-op** — the session events aside, which print
the resume view in every session. No active-run marker (`aidlc/.runs/<run>/
active`, or the pre-Task 115 `aidlc/.runs/active`) in the main working tree:
exit 0, no output, nothing read beyond those stats. Ordinary interactive
sessions are unaffected.

**Several runs may be active (Task 115).** Each event is routed to its run
from what the event itself carries — the Workflow tool spawns the engine's
agents, so no environment variable can name the run: an agent's existing
`agent.bound` / `agent.claimed` row, its claim command, or the run header
in its prompt; the main session's spawned agent's header; the run skill's
closing JSON (`aidlc_run`) on Stop. With exactly one run active, every
event belongs to it. With several, an event nothing ties to one of them is
judged in each: an unattributed agent's call is judged unbound in every
active run (reads allowed, writes denied, recorded in each), SubagentStart
is recorded in each, and Stop sweeps each for agents that ended unobserved
— never more.

**The main thread is never governed** — with one exception. A tool event
without `agent_id` comes from the session a human is driving; the harness's
own permission prompts govern it. Only subagents are judged. The exception
is a headless node (Task 77, Harness LLD §2.7.1): the headless executor
starts `claude -p` with `AIDLC_HOOK_SUBJECT=<run>:<node>:<attempt>:<agent>`
in its environment and this hook wired through `--settings`. That session
has no human in it; its main thread *is* the node's agent. When the
variable is set the hook judges every PreToolUse as that agent — but only
once the ledger confirms the named attempt is running for that agent, and
it denies everything otherwise. No marker is consulted, nothing is bound or
started (the runner owns that), and every other event is a no-op.

**PreToolUse fails closed.** Inside a run, a malformed payload, an unreadable
marker, a ledger that cannot be opened within `LEDGER_TIMEOUT` seconds, a
policy file that does not validate, or an exception anywhere is a DENY —
exit code 2 with the reason on stderr, the mechanism Claude Code documents as
"block the tool call". No other exit code blocks (any other non-zero is a
non-blocking error, i.e. fail open), so this module never lets an exception
escape `run()`, and `__main__` maps a crash in `hook` to 2 as well. The hook
never prints an "allow" decision: silence and exit 0 leave the harness's own
permission rules in charge.

**Every other event fails open, loudly.** A `PostToolUse` that cannot write
the ledger cannot un-run the tool; it exits 0 with a note on stderr, and the
missing evidence is what `aidlc run verify` reports.

**The package (Task 121).** One module per concern:

    route.py       `run`, the session events, routing to a run, `_Hook`
    payload.py     limits, exit codes, reading the payload
    correlate.py   binding an agent to a node attempt; the run's state
    policy.py      PreToolUse: arm the attempt, allow or deny the call
    respond.py     PostToolUse, SubagentStop, Stop: record, close
    transcript.py  an agent's transcript: header, result, usage

`_Hook` is assembled from the correlate, respond, and policy mixins. Every
name the module `hook.py` defined is importable from here, private ones
included, for one release (see CHANGELOG). `LEDGER_TIMEOUT` is read from
here when it is used, so setting it on this package takes effect.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.6, §3.2, §4

Verifies: REQ-AIDLC-014, REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-023, REQ-AIDLC-030, REQ-AIDLC-031
"""

from __future__ import annotations

from aidlc.cli.commands.hook.correlate import (
    Binding,
)
from aidlc.cli.commands.hook.payload import (
    AGENT_LAUNCHED,
    AGENT_TERMINAL,
    DENY_EXIT,
    DIGEST_MAX_BYTES,
    EVENTS,
    HOOK_ACTOR,
    LEDGER_TIMEOUT,
    MAX_PAYLOAD_BYTES,
    SESSION_EVENTS,
    SESSION_OUTPUT_MAX_BYTES,
    SESSION_OUTPUT_MAX_LINES,
    SUBJECT_ENV,
    TRANSCRIPT_HEAD_BYTES,
    TRANSCRIPT_MAX_BYTES,
    UNOBSERVED_END,
    _broken,
    _deny,
    _int,
    _json_object,
    _note,
    _read_payload,
    cap_session_output,
    crash_exit,
)
from aidlc.cli.commands.hook.respond import (
    _FAILURE,
    _SUCCESS,
    node_outcome,
)
from aidlc.cli.commands.hook.route import (
    _bound_in,
    _dispatch,
    _each_run,
    _headless,
    _Hook,
    _human_approval_denial,
    _project,
    _route,
    _run,
    _session,
    _Unloadable,
    run,
)
from aidlc.cli.commands.hook.transcript import (
    _digest,
    _file_digest,
    _first_user_text,
    _locate_transcript,
    _message_text,
    _subagent_transcript,
    _transcript_header,
    _transcript_path,
    _transcript_tail,
    _workflow_framed_turns,
)

__all__ = [
    "DENY_EXIT", "EVENTS", "crash_exit", "node_outcome", "run",
]

# Every other name the module `hook.py` defined, kept importable from
# here for one release (Task 121). Not part of `__all__`.
_COMPAT = (
    _bound_in, _broken, _deny, _digest, _dispatch, _each_run, _FAILURE,
    _file_digest, _first_user_text, _headless, _Hook, _human_approval_denial,
    _int, _json_object, _locate_transcript, _message_text, _note, _project,
    _read_payload, _route, _run, _session, _subagent_transcript, _SUCCESS,
    _transcript_header, _transcript_path, _transcript_tail, _Unloadable,
    _workflow_framed_turns, AGENT_LAUNCHED, AGENT_TERMINAL, Binding,
    cap_session_output, DIGEST_MAX_BYTES, HOOK_ACTOR, LEDGER_TIMEOUT,
    MAX_PAYLOAD_BYTES, SESSION_EVENTS, SESSION_OUTPUT_MAX_BYTES,
    SESSION_OUTPUT_MAX_LINES, SUBJECT_ENV, TRANSCRIPT_HEAD_BYTES,
    TRANSCRIPT_MAX_BYTES, UNOBSERVED_END,
)
