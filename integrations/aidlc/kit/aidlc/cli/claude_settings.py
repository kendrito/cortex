"""Merge the AIDLC hook wiring into `.claude/settings.json` (Task 75).

The settings file is the user's. AIDLC owns exactly one thing in it: the hook
groups that run `aidlc/cli hook <Event>`. Rendering replaces those groups and
changes **no other byte** — not a key's order, not its whitespace, not a user
hook sitting next to ours.

**Why the marker is the command, not a key.** JSON has no comments, so the
"marker" that bounds the managed region has to be data. Two candidates:

- an extra key such as `"aidlc-managed": true` on each hook group. Claude
  Code validates settings against a schema, and its documentation is silent
  on unknown keys inside hook groups; if a harness version rejected the key,
  it could drop the group — or the whole file — and enforcement would be off
  with nothing to say so. A marker that can disable the thing it marks fails
  open.
- the hook's own command line. Every managed group is exactly
  `{"matcher"?: ..., "hooks": [{"type": "command", "command":
  "python \\"$CLAUDE_PROJECT_DIR/aidlc/cli\\" hook <Event>"}]}`, and a
  command that invokes `aidlc/cli … hook <Event>` is recognisable by
  construction. It cannot be rejected by the harness, because it is what the
  harness runs.

So a group is **managed** when every hook in it is a command matching
`MANAGED_COMMAND_RE`. A user group that mixes its own hook with ours is a
conflict and rendering refuses, naming it, rather than editing inside a
group the user wrote.

**Why a span-tracking parser.** `json.loads` + `json.dumps` would reformat
the whole file. This module parses once to learn *where* each value sits,
then edits the text: it removes managed group spans (with their separating
comma) and inserts freshly rendered groups at the end of each event's array.
Rendering is idempotent — `render(render(x)) == render(x)` — and the result is
checked, after the edit, to equal the input with managed groups removed plus
the managed groups appended; a mismatch raises rather than writes.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.4, §2.6

Verifies: REQ-AIDLC-023, REQ-AIDLC-030
"""

from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_text

# Events wired, and whether the group carries `"matcher": "*"` — mirrored
# from the Task 72 probe configuration, which is what was observed to fire
# (tool events matched with "*"; lifecycle events without a matcher).
MANAGED_EVENTS: tuple[tuple[str, bool], ...] = (
    ("PreToolUse", True),
    ("PostToolUse", True),
    ("SubagentStart", False),
    ("SubagentStop", False),
    ("Stop", False),
    # Task 114: both print `aidlc resume --brief` into the agent's context.
    # No matcher, so SessionStart also fires for the `compact` source — the
    # verbatim injection after a compaction (harness profile,
    # hooks.compact_session_start_stdout_in_context).
    ("SessionStart", False),
    ("PreCompact", False),
)

# `$CLAUDE_PROJECT_DIR`, not a relative path: a relative `aidlc/cli` would
# run whichever copy the hook's working directory holds — for an agent in a
# worktree, a copy the agent may be able to edit.
COMMAND_TEMPLATE = '{python} "$CLAUDE_PROJECT_DIR/aidlc/cli" hook {event}'

# The interpreter command, from `[hooks].python` (Task 109). A command, not an
# absolute path: `.claude/settings.json` is committed, and a path from one
# machine would break every other clone. `aidlc doctor` runs it and fails
# --strict when it is not Python 3.11+.
DEFAULT_PYTHON = "python"

# PreToolUse is the policy hook, so it must fail closed. A missing
# interpreter exits 127, which Claude Code treats as a non-blocking error —
# the call would run unjudged. `|| exit 2` turns every failure to start or
# finish the hook into a block (Task 109).
FAIL_CLOSED_EVENTS = frozenset({"PreToolUse"})
FAIL_CLOSED_SUFFIX = " || exit 2"

MANAGED_COMMAND_RE = re.compile(
    r"""aidlc/cli["']?\s+hook\s+"""
    r"(?:PreToolUse|PostToolUse|SubagentStart|SubagentStop|Stop|SessionStart"
    r"|PreCompact)"
    r"(?:\s*\|\|\s*exit\s+2)?\s*$")


class SettingsError(ValueError):
    """The settings file cannot be merged safely. Nothing is written."""


def managed_command(event: str, python: str = DEFAULT_PYTHON) -> str:
    command = COMMAND_TEMPLATE.format(python=python, event=event)
    return command + FAIL_CLOSED_SUFFIX if event in FAIL_CLOSED_EVENTS else command


def managed_group(event: str, matcher: bool,
                  python: str = DEFAULT_PYTHON) -> dict[str, Any]:
    group: dict[str, Any] = {}
    if matcher:
        group["matcher"] = "*"
    group["hooks"] = [{"type": "command", "command": managed_command(event, python)}]
    return group


def is_managed_hook(hook: Any) -> bool:
    return (isinstance(hook, dict) and hook.get("type") == "command"
            and isinstance(hook.get("command"), str)
            and bool(MANAGED_COMMAND_RE.search(hook["command"])))


def classify_group(group: Any) -> str:
    """"managed", "user", or "mixed"."""
    hooks = group.get("hooks") if isinstance(group, dict) else None
    if not isinstance(hooks, list) or not hooks:
        return "user"
    flags = [is_managed_hook(h) for h in hooks]
    if all(flags):
        return "managed"
    return "mixed" if any(flags) else "user"


# ---------------------------------------------------------------------------
# A JSON parser that remembers where things are
# ---------------------------------------------------------------------------


@dataclass
class Span:
    kind: str                     # "object" | "array" | "scalar"
    start: int
    end: int                      # exclusive
    value: Any = None
    members: list[tuple[str, int, Span]] = field(default_factory=list)
    items: list[Span] = field(default_factory=list)

    def member(self, key: str) -> Span | None:
        for name, _kstart, span in self.members:
            if name == key:
                return span
        return None


_WS = " \t\r\n"


class _Parser:
    def __init__(self, text: str) -> None:
        self.text = text
        self.pos = 0

    def fail(self, message: str) -> SettingsError:
        line = self.text.count("\n", 0, self.pos) + 1
        return SettingsError(f"settings JSON, line {line}: {message}")

    def ws(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos] in _WS:
            self.pos += 1

    def value(self) -> Span:
        self.ws()
        if self.pos >= len(self.text):
            raise self.fail("unexpected end of input")
        ch = self.text[self.pos]
        if ch == "{":
            return self.obj()
        if ch == "[":
            return self.arr()
        return self.scalar()

    def obj(self) -> Span:
        start = self.pos
        self.pos += 1
        span = Span("object", start, start)
        seen: set[str] = set()
        self.ws()
        if self.text.startswith("}", self.pos):
            self.pos += 1
            span.end = self.pos
            return span
        while True:
            self.ws()
            if not self.text.startswith('"', self.pos):
                raise self.fail("expected a quoted key")
            kstart = self.pos
            key = self.scalar().value
            if key in seen:
                raise self.fail(f"duplicate key {key!r} — ambiguous (the "
                                "harness keeps the last); refusing to merge")
            seen.add(key)
            self.ws()
            if not self.text.startswith(":", self.pos):
                raise self.fail("expected ':'")
            self.pos += 1
            span.members.append((key, kstart, self.value()))
            self.ws()
            if self.text.startswith(",", self.pos):
                self.pos += 1
                continue
            if self.text.startswith("}", self.pos):
                self.pos += 1
                span.end = self.pos
                return span
            raise self.fail("expected ',' or '}'")

    def arr(self) -> Span:
        start = self.pos
        self.pos += 1
        span = Span("array", start, start)
        self.ws()
        if self.text.startswith("]", self.pos):
            self.pos += 1
            span.end = self.pos
            return span
        while True:
            span.items.append(self.value())
            self.ws()
            if self.text.startswith(",", self.pos):
                self.pos += 1
                continue
            if self.text.startswith("]", self.pos):
                self.pos += 1
                span.end = self.pos
                return span
            raise self.fail("expected ',' or ']'")

    def scalar(self) -> Span:
        decoder = json.JSONDecoder()
        try:
            value, end = decoder.raw_decode(self.text, self.pos)
        except ValueError as exc:
            raise self.fail(f"invalid value ({exc.args[0]})") from None
        if isinstance(value, (dict, list)):
            raise self.fail("unexpected container")
        span = Span("scalar", self.pos, end, value=value)
        self.pos = end
        return span


def parse(text: str) -> Span:
    parser = _Parser(text)
    root = parser.value()
    parser.ws()
    if parser.pos != len(text):
        raise parser.fail("trailing content after the top-level value")
    if root.kind != "object":
        raise SettingsError("settings JSON must be an object")
    return root


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------


def _line_indent(text: str, pos: int) -> str:
    line_start = text.rfind("\n", 0, pos) + 1
    line = text[line_start:pos]
    return line[:len(line) - len(line.lstrip(" \t"))]


def _dump(value: Any, indent: str, unit: str, newline: str) -> str:
    """`value` as indented JSON whose first line starts at the cursor and
    whose continuation lines are indented from `indent`."""
    if unit == "":
        # A single-line file stays single-line.
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    width = 2 if unit == "\t" else len(unit)
    body = json.dumps(value, indent=width, ensure_ascii=False)
    if unit == "\t":
        body = re.sub(rf"(?m)^(?: {{{width}}})+",
                      lambda m: "\t" * (len(m.group(0)) // width), body)
    lines = body.split("\n")
    return newline.join([lines[0]] + [indent + ln for ln in lines[1:]])


def _unit(text: str) -> str:
    """The file's indentation step: a tab, the smallest space run, or ""
    for a file written on one line."""
    if "\n" not in text.strip():
        return ""
    if re.search(r"\n\t", text):
        return "\t"
    runs = [len(m.group(1)) for m in re.finditer(r"\n( +)\S", text)]
    return " " * (min(runs) if runs else 2)


def _remove_items(text: str, array: Span, drop: list[int]) -> str:
    """Remove items (by index) from `array`, with their separators."""
    keep = [i for i in range(len(array.items)) if i not in drop]
    if not drop:
        return text
    if not keep:
        return text[:array.start + 1] + text[array.end - 1:]
    edits: list[tuple[int, int]] = []
    for i in drop:
        item = array.items[i]
        later = [j for j in keep if j > i]
        if later:
            # Up to the next kept item: the item, its comma, the whitespace.
            edits.append((item.start, array.items[later[0]].start))
        else:
            # Last kept item before it: from its end, taking the comma.
            earlier = max(j for j in keep if j < i)
            edits.append((array.items[earlier].end, item.end))
    # Overlapping ranges merge; apply right to left.
    merged: list[tuple[int, int]] = []
    for start, end in sorted(edits):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    for start, end in reversed(merged):
        text = text[:start] + text[end:]
    return text


def _strip_managed(text: str) -> str:
    """Remove every managed group. Refuses on a mixed group."""
    root = parse(text)
    hooks = root.member("hooks")
    if hooks is None:
        return text
    if hooks.kind != "object":
        raise SettingsError("settings `hooks` must be an object")
    edits: list[tuple[Span, list[int]]] = []
    for event, _kstart, array in hooks.members:
        if array.kind != "array":
            continue
        drop: list[int] = []
        for index, item in enumerate(array.items):
            group = json.loads(text[item.start:item.end])
            kind = classify_group(group)
            if kind == "mixed":
                raise SettingsError(
                    f"hooks.{event}[{index}] mixes an AIDLC-managed hook "
                    "with your own. Move your hook into a separate group; "
                    "rendering does not edit inside a group you wrote.")
            if kind == "managed":
                drop.append(index)
        if drop:
            edits.append((array, drop))
    for array, drop in sorted(edits, key=lambda e: -e[0].start):
        text = _remove_items(text, array, drop)
    return text


def _append_member(text: str, obj: Span, key: str, value: Any,
                   unit: str, newline: str) -> str:
    """Insert `"key": value` as the last member of `obj`."""
    sep = ":" if unit == "" else ": "
    if obj.members:
        last = obj.members[-1]
        indent = _line_indent(text, last[1])
        rendered = f"{json.dumps(key)}{sep}{_dump(value, indent, unit, newline)}"
        insert_at = last[2].end
        return text[:insert_at] + f",{newline}{indent}{rendered}" + text[insert_at:]
    outer = _line_indent(text, obj.start)
    indent = outer + unit
    rendered = f"{json.dumps(key)}{sep}{_dump(value, indent, unit, newline)}"
    return (text[:obj.start + 1] + f"{newline}{indent}{rendered}{newline}{outer}"
            + text[obj.end - 1:])


def _append_items(text: str, array: Span, values: list[Any], unit: str,
                  newline: str) -> str:
    if array.items:
        indent = _line_indent(text, array.items[-1].start)
        chunk = "".join(f",{newline}{indent}{_dump(v, indent, unit, newline)}"
                        for v in values)
        insert_at = array.items[-1].end
        return text[:insert_at] + chunk + text[insert_at:]
    outer = _line_indent(text, array.start)
    indent = outer + unit
    chunk = f",{newline}{indent}".join(_dump(v, indent, unit, newline)
                                        for v in values)
    return (text[:array.start + 1] + f"{newline}{indent}{chunk}{newline}{outer}"
            + text[array.end - 1:])


def _insert_managed(text: str, python: str = DEFAULT_PYTHON) -> str:
    unit = _unit(text)
    newline = "" if unit == "" else ("\r\n" if "\r\n" in text else "\n")
    root = parse(text)
    hooks = root.member("hooks")
    if hooks is None:
        value = {event: [managed_group(event, m, python)] for event, m in MANAGED_EVENTS}
        return _append_member(text, root, "hooks", value, unit, newline)
    if hooks.kind != "object":
        raise SettingsError("settings `hooks` must be an object")
    # Right to left, so earlier offsets stay valid: first extend existing
    # arrays (latest first), then append missing events to the object.
    present = {event: span for event, _k, span in hooks.members}
    for event, span in present.items():
        if event in dict(MANAGED_EVENTS) and span.kind != "array":
            raise SettingsError(f"settings hooks.{event} must be an array")
    for event, matcher in sorted(
            (e for e in MANAGED_EVENTS if e[0] in present),
            key=lambda e: -present[e[0]].start):
        text = _append_items(text, present[event],
                             [managed_group(event, matcher, python)], unit, newline)
    missing = [(e, m) for e, m in MANAGED_EVENTS if e not in present]
    for event, matcher in missing:
        current = parse(text).member("hooks")
        assert current is not None      # present above; only extended since
        text = _append_member(text, current, event,
                              [managed_group(event, matcher, python)], unit, newline)
    return text


def _expected(before: Any, python: str = DEFAULT_PYTHON) -> Any:
    """What the parsed result must equal: the input with managed groups
    removed and the managed groups appended to each event."""
    data = copy.deepcopy(before) if before is not None else {}
    hooks = data.setdefault("hooks", {})
    for event in list(hooks):
        if isinstance(hooks[event], list):
            hooks[event] = [g for g in hooks[event]
                            if classify_group(g) != "managed"]
    for event, matcher in MANAGED_EVENTS:
        hooks.setdefault(event, []).append(managed_group(event, matcher, python))
    return data


def render(text: str | None, *, python: str = DEFAULT_PYTHON) -> str:
    """The settings text with the AIDLC hook groups in place.

    `None` (no file) renders a minimal file holding only the hooks block.
    Raises SettingsError instead of producing anything it cannot verify.
    """
    bom = ""
    if text is not None and text.startswith("\ufeff"):
        bom, text = "\ufeff", text[1:]
    if text is None or not text.strip():
        # No file yet: nothing to preserve, so write it readably.
        return bom + json.dumps(_expected({}, python), indent=2) + "\n"
    try:
        before = json.loads(text)
    except ValueError as exc:
        raise SettingsError(f"settings JSON does not parse: {exc}") from exc
    if not isinstance(before, dict):
        raise SettingsError("settings JSON must be an object")
    result = _insert_managed(_strip_managed(text), python)
    try:
        after = json.loads(result)
    except ValueError as exc:  # pragma: no cover - a bug in this module
        raise SettingsError(f"render produced invalid JSON: {exc}") from exc
    if after != _expected(before, python):  # pragma: no cover - a bug in this module
        raise SettingsError("render verification failed; nothing written")
    return bom + result


@dataclass(frozen=True)
class FileResult:
    """What rendering one settings file did, or would do."""
    path: Path
    changed: bool
    written: bool


def render_file(path: Path, *, write: bool,
                python: str = DEFAULT_PYTHON) -> FileResult:
    """Render the managed hooks into the settings file at `path`.

    The one entry point for callers: `aidlc hooks render --harness
    claude-code`, and the claude-code engine's own render/start steps
    (Tasks 74 and 76). A missing file is created only when `write` is set.
    Raises SettingsError (and writes nothing) when the file cannot be merged.
    """
    try:
        before = path.read_text(encoding="utf-8") if path.exists() else None
    except OSError as exc:
        raise SettingsError(f"{path}: cannot read: {exc}") from exc
    after = render(before, python=python)
    changed = after != before
    if write and changed:
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(path, after, newline="")
    return FileResult(path, changed, write and changed)


def default_settings_path(root: Path) -> Path:
    return root / ".claude" / "settings.json"


def strip(text: str) -> str:
    """The settings text with every AIDLC-managed hook group removed."""
    return _strip_managed(text)


__all__ = [
    "COMMAND_TEMPLATE", "DEFAULT_PYTHON", "FAIL_CLOSED_EVENTS", "FAIL_CLOSED_SUFFIX",
    "MANAGED_COMMAND_RE", "MANAGED_EVENTS",
    "FileResult", "SettingsError", "classify_group", "default_settings_path",
    "is_managed_hook", "managed_command", "managed_group", "parse", "render",
    "render_file", "strip",
]
