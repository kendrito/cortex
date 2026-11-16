"""An agent's own transcript — where it is, its prompt header, its result.

A Task-tool subagent's transcript is `<session>/subagents/agent-<id>.jsonl`;
a Workflow agent's is one directory further down (Task 86). Only the first
user turn — or a Workflow agent's framed turns — is read for the run header
that binds the agent, and only the tail for its structured result and
usage. Every read is bounded, and an unreadable or ambiguous transcript
yields nothing — never a guess.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.8

Verifies: REQ-AIDLC-014, REQ-AIDLC-031
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

from aidlc.cli.commands.hook.payload import (
    DIGEST_MAX_BYTES,
    TRANSCRIPT_HEAD_BYTES,
    TRANSCRIPT_MAX_BYTES,
    _int,
)


def _transcript_header(payload: dict, agent_id: str):
    """(header or None, why there is none) from the agent's own transcript:
    a Task-tool subagent's first user message (Task 75), or a Workflow
    agent's computed-task turn (Task 86). Used to bind an agent and, with
    several runs active, to route its events (Task 115)."""
    from aidlc.cli.orchestration import harness_policy as hp

    path, layout, why = _locate_transcript(payload, agent_id)
    if path is None:
        return None, why
    if layout == "workflow":
        header = hp.parse_workflow_header(_workflow_framed_turns(path))
    else:
        header = hp.parse_header(_first_user_text(path))
    return header, "" if header else \
        "no run header in its prompt and no claim"


def _transcript_path(raw: Any) -> Path | None:
    if not isinstance(raw, str) or not raw.endswith(".jsonl") \
            or not os.path.isabs(raw):
        return None
    return Path(raw)


def _subagent_transcript(payload: dict, agent_id: str) -> Path | None:
    """`<transcript_path minus .jsonl>/subagents/agent-<id>.jsonl` — the
    layout Task 72 observed (not a documented contract)."""
    parent = _transcript_path(payload.get("transcript_path"))
    if parent is None:
        return None
    return parent.with_suffix("") / "subagents" / f"agent-{agent_id}.jsonl"


def _locate_transcript(payload: dict,
                       agent_id: str) -> tuple[Path | None, str, str]:
    """(path, layout, why-not) of the agent's own transcript (Task 86).

    The Task-tool path first: anything there, even unreadable, is the
    Task-tool layout. Otherwise exactly one
    `<session>/subagents/workflows/<workflow run>/agent-<agent_id>.jsonl`
    — the layout a Workflow-spawned agent's transcript has (harness profile
    `workflow.agent_transcript_layout`). No match, or several, is no
    transcript: never a guess. Names are compared exactly; no glob pattern
    is built from the payload.
    """
    task_path = _subagent_transcript(payload, agent_id)
    if task_path is None:
        return None, "", "the payload has no usable transcript_path"
    if os.path.lexists(task_path):
        return task_path, "task", ""
    name = task_path.name
    matches: list[Path] = []
    try:
        with os.scandir(task_path.parent / "workflows") as entries:
            for entry in entries:
                if entry.is_dir(follow_symlinks=False):
                    candidate = Path(entry.path) / name
                    if os.path.lexists(candidate):
                        matches.append(candidate)
    except OSError:
        matches = []
    if len(matches) == 1:
        return matches[0], "workflow", ""
    if matches:
        return None, "", (f"{len(matches)} Workflow transcripts match its "
                          "agent id; refusing to choose")
    return None, "", "no transcript of its prompt was found and no claim"


def _message_text(message: Any) -> str:
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(b.get("text", "")) for b in content
                         if isinstance(b, dict) and b.get("type") == "text")
    return ""


def _first_user_text(path: Path) -> str:
    """The first user message of a transcript — the prompt the agent was
    given. Only the first: later user turns carry tool results, which are
    content the agent read, not instructions it was given."""
    try:
        with path.open("rb") as handle:
            head = handle.read(TRANSCRIPT_HEAD_BYTES)
    except OSError:
        return ""
    for line in head.decode("utf-8", errors="replace").splitlines():
        try:
            entry = json.loads(line)
        except ValueError:
            # Unreadable before the first user message (a prompt longer
            # than the bounded read, or a damaged file): give up rather
            # than skip ahead, where the next "user" entry is a tool result.
            return ""
        if not isinstance(entry, dict) or entry.get("type") != "user":
            continue
        message = entry.get("message")
        if isinstance(message, dict) and message.get("role") == "user":
            return _message_text(message)
        return ""
    return ""


def _workflow_framed_turns(path: Path) -> list[str]:
    """The texts of the user turns a Workflow agent's harness wrote before
    the agent's first message (Task 86): the relayed request and the
    computed task. Reading stops at the first assistant entry, at the first
    user turn carrying anything but text (a tool result is content the agent
    read), and at the first unparseable entry (never skipped past).
    `isMeta` turns (skill preloads) and non-message entries are passed
    over, never returned."""
    try:
        with path.open("rb") as handle:
            head = handle.read(TRANSCRIPT_HEAD_BYTES)
    except OSError:
        return []
    turns: list[str] = []
    # Split on LF bytes only: JSON text may hold a raw U+2028 or U+0085,
    # which str.splitlines would treat as line ends.
    for line in head.split(b"\n"):
        try:
            entry = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError:
            break
        if not isinstance(entry, dict):
            break
        kind = entry.get("type")
        if kind == "assistant":
            break
        if kind != "user":
            continue
        message = entry.get("message")
        if not isinstance(message, dict) or message.get("role") != "user":
            break
        content = message.get("content")
        if isinstance(content, list) and not all(
                isinstance(b, dict) and b.get("type") == "text"
                for b in content):
            break
        if entry.get("isMeta"):
            continue
        turns.append(_message_text(message))
    return turns


def _transcript_tail(path: Path) -> tuple[Any, dict]:
    """(last StructuredOutput input, summed usage) from a subagent
    transcript. Bounded; an unreadable transcript yields (None, {})."""
    structured = None
    usage = {"input_tokens": 0, "output_tokens": 0, "tool_calls": 0}
    try:
        if path.stat().st_size > TRANSCRIPT_MAX_BYTES:
            return None, {}
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None, {}
    seen = False
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict) or entry.get("type") != "assistant":
            continue
        message = entry.get("message") or {}
        if not isinstance(message, dict):
            continue
        spent = message.get("usage")
        if isinstance(spent, dict):
            seen = True
            usage["input_tokens"] += _int(spent.get("input_tokens"))
            usage["output_tokens"] += _int(spent.get("output_tokens"))
        for block in message.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                usage["tool_calls"] += 1
                if block.get("name") == "StructuredOutput":
                    structured = block.get("input")
    if seen:
        usage["tokens"] = usage["input_tokens"] + usage["output_tokens"]
    return structured, (usage if seen else {})


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _file_digest(path: Path) -> str:
    try:
        if not path.is_file() or path.stat().st_size > DIGEST_MAX_BYTES:
            return ""
        return _digest(path.read_bytes())
    except OSError:
        return ""
