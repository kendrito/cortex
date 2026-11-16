"""Prompt-log hook handler.

Called by Claude Code's UserPromptSubmit and Stop hooks (configured in
.claude/settings.json) and writes to:

  aidlc/prompt/sessions/<session>.md  # local per-session index (gitignored)
  aidlc/prompt/responses/####.md      # one file per round trip (prompt + response)
  aidlc/prompt/history.md             # versioned index; changes only via `rollup`

`prompt_log.index` picks where a prompt's index row goes (Task 117,
REQ-AIDLC-039): `"session"` (the default) appends it to the session's own
file under sessions/, so logging never modifies a versioned file;
`"history"` keeps the older behaviour of one history.md row per prompt.

Subcommand surface:

  aidlc log prompt        Called by UserPromptSubmit. Allocates the next
                          4-digit ID, appends an index row (see above),
                          writes the prompt body to responses/<id>.md.

  aidlc log response      Called by Stop. Reads the transcript path from
                          the payload, pulls the latest assistant turn,
                          and appends it to the most recent
                          responses/<id>.md.

  aidlc log reconcile     Fill in missing `## Response` sections from a
                          transcript file. Useful after a hook crash.

  aidlc log rollup        Append one history.md row per session not yet in
                          it: session, first and last timestamp, prompt
                          count, and the first prompt's preview. A session
                          already in the index is skipped.

Flags:
  --manual TEXT     Skip stdin; treat TEXT as the prompt or response body.
  --id NNNN         Pair to a specific ID instead of the most recent one.
  --transcript      Path to the transcript file (for reconcile).

The handler is best-effort: a logging failure NEVER blocks the user's
prompt. Errors go to stderr; exit code stays 0.

Auto-redaction is applied per `prompt_log.redact_patterns` from the
config (if config exists). Otherwise built-in defaults handle common
API-key shapes.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

from aidlc.cli.config import PROMPT_LOG_INDEX_MODES
from aidlc.cli.fsutil import atomic_write_text

# Default redaction patterns when no config is loaded.
_DEFAULT_REDACTIONS = [
    r"sk-[a-zA-Z0-9]{40,}",
    r"sk-ant-[a-zA-Z0-9-]{40,}",
    r"AKIA[0-9A-Z]{16}",
    r"ghp_[a-zA-Z0-9]{36}",
    r"glpat-[a-zA-Z0-9_-]{20}",
]


# ---------------------------------------------------------------------------
# Path resolution
# ---------------------------------------------------------------------------


def _project_root(args: argparse.Namespace) -> Path:
    if getattr(args, "root", None):
        return Path(args.root).resolve()
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env:
        return Path(env).resolve()
    return Path.cwd().resolve()


def _prompt_dir(root: Path) -> Path:
    return root / "aidlc" / "prompt"


def _history_file(root: Path) -> Path:
    return _prompt_dir(root) / "history.md"


def _responses_dir(root: Path) -> Path:
    return _prompt_dir(root) / "responses"


def _sessions_dir(root: Path) -> Path:
    return _prompt_dir(root) / "sessions"


# ---------------------------------------------------------------------------
# Session ids (untrusted: they come from the hook payload)
# ---------------------------------------------------------------------------


MANUAL_SESSION = "manual"
_NOT_SESSION_CHAR = re.compile(r"[^A-Za-z0-9-]")
_SESSION_MAX = 64
# Names Windows maps to a device whatever the extension: a session called
# `NUL` would otherwise write its rows to the null device.
_DEVICE_NAMES = frozenset({"CON", "PRN", "AUX", "NUL",
                           *(f"COM{n}" for n in range(1, 10)),
                           *(f"LPT{n}" for n in range(1, 10))})


def session_name(raw: object) -> str:
    """The file stem a session's rows go to under sessions/.

    The id is reduced to `[A-Za-z0-9-]`, so no separator, dot, or drive
    letter survives and the file cannot land outside sessions/. A missing
    id (`--manual`, Codex, a generic harness), or one that reduces to
    nothing, is the `manual` session.
    """
    name = _NOT_SESSION_CHAR.sub("", str(raw or ""))[:_SESSION_MAX]
    if not name or name.upper() in _DEVICE_NAMES:
        return MANUAL_SESSION
    return name


def _session_file(root: Path, name: str) -> Path:
    return _sessions_dir(root) / f"{name}.md"


# ---------------------------------------------------------------------------
# Redaction (loads patterns from config when available)
# ---------------------------------------------------------------------------


def _prompt_log_config(root: Path) -> dict:
    """The `[prompt_log]` table of aidlc.config.toml; {} when unreadable."""
    cfg_path = root / "aidlc" / "aidlc.config.toml"
    if not cfg_path.exists():
        return {}
    try:
        import tomllib
        with cfg_path.open("rb") as f:
            cfg = tomllib.load(f)
    except Exception:
        return {}
    section = cfg.get("prompt_log")
    return section if isinstance(section, dict) else {}


def _index_mode(root: Path) -> str:
    """`prompt_log.index`: "session" unless the config says "history".

    A value `config.validate` rejects falls back to "session", the mode
    that never writes a versioned file.
    """
    mode = _prompt_log_config(root).get("index")
    return mode if mode in PROMPT_LOG_INDEX_MODES else PROMPT_LOG_INDEX_MODES[0]


def _load_redactions(root: Path) -> list[re.Pattern[str]]:
    """Pull redact patterns from aidlc.config.toml; fall back to defaults."""
    patterns = list(_DEFAULT_REDACTIONS)
    extra = _prompt_log_config(root).get("redact_patterns")
    if isinstance(extra, list):
        patterns = [p for p in extra if isinstance(p, str)]
    compiled: list[re.Pattern[str]] = []
    for p in patterns:
        try:
            compiled.append(re.compile(p))
        except re.error:
            continue
    return compiled


def _redact(text: str, patterns: list[re.Pattern[str]]) -> str:
    for pat in patterns:
        text = pat.sub("[REDACTED]", text)
    return text


# ---------------------------------------------------------------------------
# ID allocation
# ---------------------------------------------------------------------------


_ID_RE = re.compile(r"^(\d{4})\.md$")


def _next_id(root: Path) -> str:
    rdir = _responses_dir(root)
    rdir.mkdir(parents=True, exist_ok=True)
    highest = 0
    for p in rdir.iterdir():
        m = _ID_RE.match(p.name)
        if m:
            n = int(m.group(1))
            if n > highest:
                highest = n
    return f"{highest + 1:04d}"


def _latest_id(root: Path) -> str | None:
    rdir = _responses_dir(root)
    if not rdir.exists():
        return None
    highest = 0
    for p in rdir.iterdir():
        m = _ID_RE.match(p.name)
        if m:
            n = int(m.group(1))
            if n > highest:
                highest = n
    return f"{highest:04d}" if highest else None


# ---------------------------------------------------------------------------
# Index tables: the versioned history.md and the local per-session files
# ---------------------------------------------------------------------------

# Each table's column line and the rule under it.
_ROLLUP_COLUMNS = "| Session | First (UTC) | Last (UTC) | Prompts | Prompt preview |"
_ROLLUP_RULE = "|---------|-------------|------------|---------|----------------|"
_PROMPT_COLUMNS = "| #### | Timestamp (UTC) | Session | Prompt preview |"
_PROMPT_RULE = "|------|-----------------|---------|----------------|"
_SESSION_COLUMNS = "| #### | Timestamp (UTC) | Prompt preview |"
_SESSION_RULE = "|------|-----------------|----------------|"

# history.md as `init` scaffolds it (init_cmd._SCRUB_FILES_RESET reuses it).
_HISTORY_HEADER = f"""# Prompt History

Versioned index of the prompts logged in this repository, one row per session. Prompts are recorded in the local `sessions/` index; only `aidlc log rollup` adds rows here. See [`README.md`](README.md) for schema and conventions. Full prompt + response bodies live in [`responses/`](responses/).

{_ROLLUP_COLUMNS}
{_ROLLUP_RULE}
"""

# history.md when `prompt_log.index = "history"` creates it.
_PROMPT_HISTORY_HEADER = f"""# Prompt History

Index of every prompt logged in this repository, one row per prompt (`prompt_log.index = "history"`). See [`README.md`](README.md) for schema and conventions. Full prompt + response bodies live in [`responses/`](responses/).

{_PROMPT_COLUMNS}
{_PROMPT_RULE}
"""

_SESSION_HEADER = """# Session {name}

Local index of one session's prompts; gitignored. `aidlc log rollup` adds the session to `history.md` as one row.

{columns}
{rule}
"""

_CELL_SPLIT = re.compile(r"(?<!\\)\|")
_ID_CELL = re.compile(r"\d{4,}")


def _cells(line: str) -> list[str] | None:
    """A markdown table row's cells (an escaped `\\|` stays in its cell);
    None for anything that is not a row, the rule line included."""
    s = line.strip()
    if len(s) < 2 or not (s.startswith("|") and s.endswith("|")) or set(s) <= set("|-: "):
        return None
    return [c.strip() for c in _CELL_SPLIT.split(s)[1:-1]]


def _last_columns(text: str) -> str | None:
    """The column line of the last index table in `text`, if any."""
    last = None
    for line in text.splitlines():
        if line.strip() in (_ROLLUP_COLUMNS, _PROMPT_COLUMNS):
            last = line.strip()
    return last


def _open_table(path: Path, header: str, columns: str, rule: str) -> None:
    """Make `path` end in a `columns` table, so the row appended next lands
    under the right header: a missing file gets `header`; a file whose last
    table has other columns (the index mode changed) gets a new table."""
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(path, header, encoding="utf-8")
        return
    text = path.read_text(encoding="utf-8")
    if _last_columns(text) == columns:
        return
    lead = "" if not text or text.endswith("\n") else "\n"
    with path.open("a", encoding="utf-8") as f:
        f.write(f"{lead}\n{columns}\n{rule}\n")


def _append_history_row(root: Path, ident: str, ts: str, session: str, preview: str) -> None:
    """`prompt_log.index = "history"`: one versioned row per prompt."""
    h = _history_file(root)
    _open_table(h, _PROMPT_HISTORY_HEADER, _PROMPT_COLUMNS, _PROMPT_RULE)
    with h.open("a", encoding="utf-8") as f:
        f.write(f"| {ident} | {ts} | {session} | {preview} |\n")


def _append_session_row(root: Path, name: str, ident: str, ts: str, preview: str) -> None:
    """`prompt_log.index = "session"`: one row in the session's local file."""
    path = _session_file(root, name)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(path, _SESSION_HEADER.format(
            name=name, columns=_SESSION_COLUMNS, rule=_SESSION_RULE), encoding="utf-8")
    with path.open("a", encoding="utf-8") as f:
        f.write(f"| {ident} | {ts} | {preview} |\n")


def _session_summary(path: Path) -> tuple[str, str, int, str] | None:
    """(first, last, prompts, first preview) of a session file; None if empty."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    rows = [c for c in map(_cells, text.splitlines())
            if c is not None and len(c) == 3 and _ID_CELL.fullmatch(c[0])]
    if not rows:
        return None
    stamps = [r[1] for r in rows]
    return min(stamps), max(stamps), len(rows), rows[0][2]


def rolled_up_sessions(root: Path) -> set[str]:
    """Sessions that already have a row in a history.md rollup table."""
    h = _history_file(root)
    try:
        text = h.read_text(encoding="utf-8")
    except OSError:
        return set()
    names: set[str] = set()
    in_rollup = False
    for line in text.splitlines():
        if line.strip() in (_ROLLUP_COLUMNS, _PROMPT_COLUMNS):
            in_rollup = line.strip() == _ROLLUP_COLUMNS
            continue
        cells = _cells(line)
        if in_rollup and cells is not None and len(cells) == 5:
            names.add(cells[0])
    return names


def unrolled_sessions(root: Path) -> list[str]:
    """Sessions with logged prompts and no history.md row yet, by name."""
    d = _sessions_dir(root)
    if not d.is_dir():
        return []
    done = rolled_up_sessions(root)
    return sorted(p.stem for p in d.glob("*.md")
                  if p.is_file() and p.stem not in done
                  and _session_summary(p) is not None)


# ---------------------------------------------------------------------------
# Response file IO
# ---------------------------------------------------------------------------


def _response_path(root: Path, ident: str) -> Path:
    return _responses_dir(root) / f"{ident}.md"


def _write_prompt(
    root: Path,
    ident: str,
    *,
    timestamp: str,
    session: str,
    cwd: str,
    model: str,
    prompt_body: str,
) -> None:
    p = _response_path(root, ident)
    p.parent.mkdir(parents=True, exist_ok=True)
    body = f"""# Prompt {ident}

**Timestamp:** {timestamp}
**Session:** {session}
**Working directory:** {cwd}
**Model:** {model}

## Prompt

{prompt_body.rstrip()}
"""
    atomic_write_text(p, body, encoding="utf-8")


def _append_response(root: Path, ident: str, response_body: str) -> None:
    p = _response_path(root, ident)
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(p,
            f"# Prompt {ident}\n\n## Prompt\n\n_(no prompt captured)_\n",
            encoding="utf-8",
        )
    existing = p.read_text(encoding="utf-8")
    if "## Response" in existing:
        return  # already filled in; never double-write
    atomic_write_text(p, existing + f"\n## Response\n\n{response_body.rstrip()}\n",
                      encoding="utf-8")


# ---------------------------------------------------------------------------
# Payload parsing
# ---------------------------------------------------------------------------


def _read_payload(manual: str | None) -> dict:
    if manual is not None:
        return {"prompt": manual, "response": manual}
    if sys.stdin.isatty():
        return {}
    raw = sys.stdin.read().strip()
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {}


def _extract_prompt(payload: dict) -> str:
    for key in ("prompt", "user_prompt", "message"):
        v = payload.get(key)
        if isinstance(v, str) and v.strip():
            return v
    return ""


def _latest_assistant_text(transcript_path: str) -> str:
    p = Path(transcript_path)
    if not p.exists():
        return ""
    last_assistant: dict | None = None
    try:
        with p.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                role = rec.get("role") or rec.get("type")
                if role == "assistant":
                    last_assistant = rec
    except OSError:
        return ""
    if not last_assistant:
        return ""
    content = last_assistant.get("content") or last_assistant.get("message", {}).get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                t = block.get("text")
                if isinstance(t, str):
                    parts.append(t)
        return "\n\n".join(parts)
    return ""


# ---------------------------------------------------------------------------
# Subcommand handlers
# ---------------------------------------------------------------------------


def _handle_prompt(args: argparse.Namespace, root: Path) -> int:
    payload = _read_payload(args.manual)
    text = _extract_prompt(payload) if args.manual is None else (args.manual or "")
    if not text.strip():
        return 0

    redactions = _load_redactions(root)
    text = _redact(text, redactions)

    ident = _next_id(root)
    ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    session = str(payload.get("session_id") or payload.get("session") or "")
    cwd = str(payload.get("cwd") or os.getcwd())
    model = str(payload.get("model") or os.environ.get("CLAUDE_MODEL", ""))

    # Every whitespace run is one space, line breaks of any kind included:
    # a CRLF prompt left a bare "\r" that split the row when read back.
    preview = " ".join(text.split()).replace("|", "\\|")
    if len(preview) > 80:
        preview = preview[:77] + "..."

    _write_prompt(
        root,
        ident,
        timestamp=ts,
        session=session or "-",
        cwd=cwd,
        model=model or "-",
        prompt_body=text,
    )
    if _index_mode(root) == "history":
        _append_history_row(root, ident, ts, session or "-", preview)
    else:
        _append_session_row(root, session_name(session), ident, ts, preview)
    return 0


def _handle_response(args: argparse.Namespace, root: Path) -> int:
    payload = _read_payload(args.manual)

    if args.manual is not None:
        body = args.manual or ""
    else:
        body = ""
        # Claude Code's Stop hook puts the final assistant text directly in
        # the payload — prefer that over transcript parsing because it's
        # immediate and avoids race conditions where the JSONL hasn't been
        # flushed yet.
        for key in ("last_assistant_message", "response", "assistant_response", "text"):
            v = payload.get(key)
            if isinstance(v, str) and v.strip():
                body = v
                break
        # Fall back to scanning the transcript file (for harnesses that don't
        # include the assistant text in the payload).
        if not body:
            tp = payload.get("transcript_path") or payload.get("transcript")
            if isinstance(tp, str) and tp:
                body = _latest_assistant_text(tp)

    if not body.strip():
        return 0

    body = _redact(body, _load_redactions(root))

    ident = args.id or _latest_id(root)
    if not ident:
        ident = _next_id(root)

    _append_response(root, ident, body)
    return 0


def _handle_reconcile(args: argparse.Namespace, root: Path) -> int:
    if not args.transcript:
        print("aidlc log reconcile: --transcript is required", file=sys.stderr)
        return 2
    body = _latest_assistant_text(args.transcript)
    if not body.strip():
        print("aidlc log reconcile: no assistant text found in transcript", file=sys.stderr)
        return 1
    body = _redact(body, _load_redactions(root))
    ident = args.id or _latest_id(root)
    if not ident:
        print("aidlc log reconcile: no responses/ entries to reconcile", file=sys.stderr)
        return 1
    _append_response(root, ident, body)
    return 0


def _handle_rollup(args: argparse.Namespace, root: Path) -> int:
    """Append one history.md row per session not yet in it (REQ-AIDLC-039).

    The only command that changes the versioned index. A session already
    in the index is skipped, so a second rollup adds nothing.
    """
    pending: list[tuple[str, str, int, str, str]] = []
    for name in unrolled_sessions(root):
        summary = _session_summary(_session_file(root, name))
        if summary is not None:
            first, last, count, preview = summary
            pending.append((first, name, count, last, preview))
    if not pending:
        print("aidlc log rollup: every session is already in history.md")
        return 0
    h = _history_file(root)
    _open_table(h, _HISTORY_HEADER, _ROLLUP_COLUMNS, _ROLLUP_RULE)
    with h.open("a", encoding="utf-8") as f:
        f.write("".join(f"| {name} | {first} | {last} | {count} | {preview} |\n"
                        for first, name, count, last, preview in sorted(pending)))
    print(f"aidlc log rollup: added {len(pending)} session row(s) to "
          "aidlc/prompt/history.md")
    return 0


def run(args: argparse.Namespace) -> int:
    """Entry point dispatched from aidlc/cli/__main__.py."""
    root = _project_root(args)
    if args.action == "prompt":
        return _handle_prompt(args, root)
    if args.action == "response":
        return _handle_response(args, root)
    if args.action == "reconcile":
        return _handle_reconcile(args, root)
    if args.action == "rollup":
        return _handle_rollup(args, root)
    print(f"aidlc log: unknown action {args.action!r}", file=sys.stderr)
    return 2
