"""Audit verifier (gate: audit / G-AUD).

Checks task closeout and traceability at the end of the lifecycle:

  1. Every task under aidlc/tasks/done/ has a
     `complete (commit <sha>, YYYY-MM-DD)` Status line.
  2. The cited commit SHA is *reachable from HEAD* (not merely present as
     a loose object) — rejects fabricated or dangling SHAs. Degrades to a
     silent skip when git is unavailable or the clone is shallow.
  3. No active task (under aidlc/tasks/, not done/) carries a `complete`
     Status — that means the audit move was forgotten.
  4. Tracker agreement: a done/ task whose tracker row is still unchecked
     is an error; a done/ task absent from the tracker is a warning (it
     may be collapsed in an older <details> block).
  5. Plan closeout: an active plan whose every member task is complete
     should itself be closed (warning).
  6. RTM traceability: when the `rtm` artifact resolves to `required`,
     the configured RTM file (or an RTM-waivers file) must exist.
  7. Declared-deliverable integrity (TSK-3.4): every backticked path in the
     first column of a complete task's `## Files to Create` table must
     exist. Globs (`*`, `?`, `[...]`) and brace sets (`{a,b}`) pass when at
     least one path matches; a trailing `/` demands a directory. A missing
     path is an error unless the task's `## Deviations:` block records it
     as `relocated -> <existing path>`, `deferred -> Task NN` (the task
     file must exist, be open, and list the path), or `dropped: <reason>`.
     Findings are errors prefixed `TSK-3.4:`; the profile's gate state
     decides whether they block (soft gates warn).
  8. Declared-change integrity (TSK-3.5, Task 108): every file a complete
     task's own commits changed is declared under `## Files to Create` or
     `## Files to Modify` (literal, glob, brace set, or directory), or is
     recorded under `## Deviations:` as `added: <reason>`. Bookkeeping
     (tasks, plans, tracker), review records, the prompt log, and the
     task's own handoff manifest are not deliverables and never count.
  9. Waiver expiry (WVR-11.5, Task 108): a complete task fails when one of
     its waivers' Sunset date is earlier than its completion date.
 10. One file for a Trivial task (TSK-3.7, Task 119): a complete task
     declared Trivial fails when its own commits changed more than one
     file, counted as rule 8 counts them (bookkeeping excluded).
  Rules 8, 9, and 10 judge only tasks completed on or after `[audit].since`,
  so a project that adopts them mid-history is not failed for work it
  closed before; without `[audit].since` they are off.
 11. Prompt-log rollup (Task 117): an `info` finding names the sessions in
     aidlc/prompt/sessions/ with no history.md row yet (`aidlc log
     rollup`). Local only: sessions/ is gitignored, so CI never sees one.

Active on standard+ profiles.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.review_scope import bookkeeping_paths, subject_pattern
from aidlc.cli.verifiers._taskwalk import (
    _COMPLETE_RE,
    TaskFile,
    iter_task_files,
    status_line,
)
from aidlc.cli.verifiers.common import (
    Finding,
    git_run,
    is_git_repo,
    is_shallow,
    sha_reachable_from_head,
)
from aidlc.cli.verifiers.task_schema import (
    extract_sections,
    first_nonblank,
    has_block_fields,
    strip_html_comments,
)


def _aidlc_root(root: Path, cfg: dict) -> Path:
    p = Path(cfg["paths"]["aidlc_root"])
    return p if p.is_absolute() else root / p


def _tracker_text(root: Path, cfg: dict) -> str | None:
    path = _aidlc_root(root, cfg) / "task-tracker.md"
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def _tracker_check_findings(
    root: Path, cfg: dict, done_ids: list[int]
) -> list[Finding]:
    """One finding per done/ task whose tracker state disagrees."""
    findings: list[Finding] = []
    tracker = _tracker_text(root, cfg)
    if tracker is None:
        return findings  # no tracker => nothing to reconcile
    for tid in done_ids:
        # Match `- [x] Task N` / `- [ ] Task N` with a word boundary so
        # Task 2 does not match Task 22.
        m = re.search(rf"- \[(?P<box>[ xX])\]\s+Task {tid}\b", tracker)
        if m is None:
            findings.append(Finding(
                level="warning",
                gate="audit",
                message=f"task {tid} is in tasks/done/ but has no tracker row "
                        "(collapsed in an old section, or never tracked)",
                location="aidlc/task-tracker.md",
            ))
        elif m.group("box") == " ":
            findings.append(Finding(
                level="error",
                gate="audit",
                message=f"task {tid} is complete (in tasks/done/) but its "
                        "tracker checkbox is unchecked",
                location="aidlc/task-tracker.md",
            ))
    return findings


def _prompt_log_findings(root: Path) -> list[Finding]:
    """Rule 11: sessions logged locally but not rolled up into history.md."""
    from aidlc.cli.log import unrolled_sessions

    names = unrolled_sessions(root)
    if not names:
        return []
    shown = ", ".join(names[:10]) + (f", and {len(names) - 10} more"
                                     if len(names) > 10 else "")
    return [Finding(
        level="info", gate="audit",
        message=f"{len(names)} prompt-log session(s) not rolled up into "
                f"history.md: {shown} (run `aidlc log rollup`)",
        location="aidlc/prompt/sessions/",
    )]


def _plan_files(root: Path, cfg: dict) -> list[Path]:
    plans_dir = _aidlc_root(root, cfg) / "plans"
    if not plans_dir.exists():
        return []
    return sorted(p for p in plans_dir.glob("plan-*.md"))


def _plan_member_ids(text: str) -> list[int]:
    """Task IDs referenced in a plan's `## Task Breakdown` table."""
    start = text.find("## Task Breakdown")
    if start == -1:
        return []
    nxt = re.search(r"^## ", text[start + 3:], re.MULTILINE)
    body = text[start:start + 3 + nxt.start()] if nxt else text[start:]
    ids: list[int] = []
    for m in re.finditer(r"^\|\s*(\d+)\s*\|", body, re.MULTILINE):
        ids.append(int(m.group(1)))
    return ids


def _plan_status(text: str) -> str | None:
    m = re.search(r"^## Status:\s*\n(?:<!--.*?-->\s*\n)?\s*(.+?)\s*$",
                  text, re.MULTILINE | re.DOTALL)
    if m:
        # take the first non-comment line after the heading
        for line in text.split("## Status:", 1)[1].splitlines():
            s = line.strip()
            if not s or s.startswith("<!--") or s.startswith("-->"):
                continue
            return s
    return None


def _plan_closeout_findings(
    root: Path, cfg: dict, done_ids: set[int]
) -> list[Finding]:
    findings: list[Finding] = []
    for plan in _plan_files(root, cfg):
        try:
            text = plan.read_text(encoding="utf-8")
        except OSError:
            continue
        members = _plan_member_ids(text)
        if not members:
            continue
        status = (_plan_status(text) or "").lower()
        if status.startswith("complete") or status.startswith("abandoned"):
            continue
        if all(mid in done_ids for mid in members):
            rel = str(plan.relative_to(root)).replace("\\", "/")
            findings.append(Finding(
                level="warning",
                gate="audit",
                message=f"all {len(members)} member tasks are complete but the "
                        "plan is still active — move it to plans/done/ and mark "
                        "it complete",
                location=rel,
            ))
    return findings


def _rtm_findings(root: Path, cfg: dict) -> list[Finding]:
    if cfg_mod.artifact_state(cfg, "rtm") != "required":
        return []
    paths = cfg.get("paths", {})
    rtm_rel = paths.get("rtm", "docs/verification/RTM.md")
    waivers_rel = paths.get("rtm_waivers", "docs/verification/RTM-waivers.md")
    if (root / rtm_rel).exists() or (root / waivers_rel).exists():
        return []
    return [Finding(
        level="error",
        gate="audit",
        message=f"rtm artifact is required but neither {rtm_rel} nor "
                f"{waivers_rel} exists — regenerate the RTM or record a waiver",
        location=rtm_rel,
    )]


# ---------------------------------------------------------------------------
# Declared-deliverable integrity (TSK-3.4)
# ---------------------------------------------------------------------------

RULE = "TSK-3.4"
_BACKTICK_RE = re.compile(r"`([^`]+)`")
_GLOB_CHARS = ("*", "?", "[")
_SEPARATOR_CELL_RE = re.compile(r":?-{3,}:?")
_RELOCATED_RE = re.compile(r"^relocated\s*->\s*(?P<target>`[^`]+`|[^\s`]+)\s*$")
_DEFERRED_RE = re.compile(r"^deferred\s*->\s*Task\s+(?P<tid>\d+)\s*$")
_DROPPED_RE = re.compile(r"^dropped\s*:\s*(?P<reason>.*?)\s*$")
_ADDED_RE = re.compile(r"^added\s*:\s*(?P<reason>.*?)\s*$")
_TASK_NAME_RE = re.compile(r"^task-(\d+)-[a-z0-9-]+\.md$")


def _is_separator(cells: list[str]) -> bool:
    filled = [c for c in cells if c]
    return bool(filled) and all(_SEPARATOR_CELL_RE.fullmatch(c) for c in filled)


def _table_rows(body: str) -> list[list[str]]:
    """Cells of every markdown-table data row in `body`.

    A table's first row is a header only when the row after it is a
    `|---|` separator. A headerless table keeps every row, and a table that
    opens with a separator loses nothing but the separator.
    """
    blocks: list[list[list[str]]] = []
    current: list[list[str]] = []
    for raw in body.splitlines():
        line = raw.strip()
        if not line.startswith("|"):
            if current:
                blocks.append(current)
                current = []
            continue
        current.append([c.strip() for c in line.strip("|").split("|")])
    if current:
        blocks.append(current)

    rows: list[list[str]] = []
    for block in blocks:
        start = 2 if len(block) >= 2 and _is_separator(block[1]) \
            and not _is_separator(block[0]) else 0
        rows.extend(r for r in block[start:] if not _is_separator(r))
    return rows


def declared_deliverables(text: str) -> list[str]:
    """Backticked paths from the first column of `## Files to Create`."""
    body = extract_sections(strip_html_comments(text)).get("## Files to Create")
    if body is None:
        return []
    out: list[str] = []
    for cells in _table_rows(body):
        for tok in _BACKTICK_RE.findall(cells[0] if cells else ""):
            tok = tok.strip()
            if tok and tok not in out:
                out.append(tok)
    return out


def expand_braces(pattern: str) -> list[str]:
    """Expand shell-style `{a,b}` sets; several and nested sets allowed.

    A brace group without a top-level comma (`{x}`) stays literal.
    """
    depth = 0
    start = -1
    for i, ch in enumerate(pattern):
        if ch == "{":
            if depth == 0:
                start = i
            depth += 1
        elif ch == "}" and depth:
            depth -= 1
            if depth:
                continue
            parts: list[str] = []
            buf, d = "", 0
            for c in pattern[start + 1:i]:
                if c == "," and d == 0:
                    parts.append(buf)
                    buf = ""
                    continue
                d += (c == "{") - (c == "}")
                buf += c
            parts.append(buf)
            if len(parts) < 2:
                continue
            head, tail = pattern[:start], pattern[i + 1:]
            out: list[str] = []
            for part in parts:
                out.extend(expand_braces(head + part + tail))
            return out
    return [pattern]


def path_problem(pattern: str) -> str | None:
    """Why `pattern` is not a repository-relative path, or None if it is.

    Absolute paths, drive letters, backslashes, and `..` segments are
    refused: a deliverable must name a place inside this repository, spelled
    the same way on every platform.
    """
    for alt in expand_braces(pattern.strip()):
        if not alt.strip("/"):
            return "is empty"
        if "\\" in alt:
            return "contains a backslash; use forward slashes"
        if alt.startswith("/") or re.match(r"^[A-Za-z]:", alt) \
                or Path(alt).is_absolute():
            return "is absolute; deliverables are repository-relative"
        if ".." in alt.split("/"):
            return "contains a '..' segment"
    return None


def _exact(root: Path, rel: str) -> Path | None:
    """`root / rel` when every component exists with exactly this spelling.

    Comparing each component against its parent's listing makes a
    case-insensitive filesystem (Windows, macOS) agree with Linux CI.
    """
    current = root
    for part in rel.split("/"):
        if part in ("", "."):
            continue
        try:
            names = os.listdir(current)
        except OSError:
            return None
        if part not in names:
            return None
        current = current / part
    return current


def _glob(root: Path, rel: str) -> list[Path]:
    # `case_sensitive` exists from 3.12. The version branch (rather than a
    # TypeError fallback) is what lets mypy check this at python_version 3.11;
    # on 3.11 the exact-case post-filter below still enforces case.
    try:
        if sys.version_info >= (3, 12):
            found = list(root.glob(rel, case_sensitive=True))
        else:
            found = list(root.glob(rel))
    except (ValueError, NotImplementedError):
        return []
    out: list[Path] = []
    for match in found:
        relative = match.relative_to(root).as_posix()
        if _exact(root, relative) is not None:
            out.append(match)
    return out


def path_pattern_exists(root: Path, pattern: str, *, kind: str | None = None) -> bool:
    """True when `pattern` matches at least one existing path under `root`.

    `pattern` may be a literal path, a glob, a brace set, or a directory
    (trailing `/`). A literal existing path wins before any glob
    interpretation, so `app/[id]/page.tsx` is found as written. `kind`
    forces the match to be a `"file"` or a `"dir"`; otherwise a trailing
    `/` requires a directory and anything else accepts either.
    """
    if path_problem(pattern) is not None:
        return False
    for alt in expand_braces(pattern.strip()):
        want = kind or ("dir" if alt.endswith("/") else None)
        rel = alt.rstrip("/")
        literal = _exact(root, rel)
        matches = [literal] if literal is not None else (
            _glob(root, rel) if any(ch in rel for ch in _GLOB_CHARS) else [])
        for m in matches:
            if want == "dir" and m.is_dir():
                return True
            if want == "file" and m.is_file():
                return True
            if want is None and m.exists():
                return True
    return False


def _find_task(root: Path, cfg: dict, tid: int) -> tuple[Path, bool] | None:
    """(path, in_done) of task NN, or None."""
    tasks_dir = _aidlc_root(root, cfg) / "tasks"
    for d, in_done in ((tasks_dir, False), (tasks_dir / "done", True)):
        if not d.is_dir():
            continue
        for f in sorted(d.glob("task-*.md")):
            m = _TASK_NAME_RE.match(f.name)
            if m and int(m.group(1)) == tid:
                return f, in_done
    return None


def parse_deviations(text: str) -> tuple[dict[str, str], list[str]]:
    """Return ({declared path: disposition}, [shape problems]).

    `## Deviations:` is a table `| Declared | Disposition | Notes |`: the
    first cell is the backticked path exactly as declared, the second is
    exactly one disposition, and the Notes column is optional free text.
    """
    body = extract_sections(strip_html_comments(text)).get("## Deviations:")
    if body is None:
        return {}, []
    entries: dict[str, str] = {}
    problems: list[str] = []
    for cells in _table_rows(body):
        toks = _BACKTICK_RE.findall(cells[0]) if cells else []
        if len(cells) < 2 or len(toks) != 1:
            problems.append(
                f"malformed deviation row {' | '.join(cells)!r} — expected "
                "'| `<declared path>` | <disposition> | <notes> |'")
            continue
        declared = toks[0].strip()
        if declared in entries:
            problems.append(f"duplicate deviation entry for {declared!r}")
            continue
        entries[declared] = cells[1].strip()
    return entries, problems


def _owns(target_declared: list[str], path: str) -> bool:
    """True when a later task's Files to Create takes ownership of `path`.

    A literal match always owns it. A deferred directory (`dir/`) is also
    owned by a declared path inside it, because delivering any file there
    is what delivering the directory means.
    """
    if path in target_declared:
        return True
    return path.endswith("/") and any(
        p.startswith(path) and p != path for p in target_declared)


def _disposition_problem(root: Path, cfg: dict, declared: str,
                         disposition: str) -> str | None:
    """None when the disposition is well-formed and its evidence resolves."""
    m = _RELOCATED_RE.match(disposition)
    if m:
        target = m.group("target").strip().strip("`").strip()
        if target in (".", "./"):
            return f"{declared!r} relocated to {target!r}, which names no deliverable"
        problem = path_problem(target)
        if problem:
            return f"{declared!r} relocated to {target!r}, which {problem}"
        kind = "dir" if declared.endswith("/") else "file"
        if not path_pattern_exists(root, target, kind=kind):
            if kind == "file" and path_pattern_exists(root, target, kind="dir"):
                return (f"{declared!r} relocated to directory {target!r} — a "
                        "declared file must relocate to a file")
            return f"{declared!r} relocated to {target!r}, which does not exist"
        return None
    m = _DEFERRED_RE.match(disposition)
    if m:
        tid = int(m.group("tid"))
        found = _find_task(root, cfg, tid)
        if found is None:
            return f"{declared!r} deferred to Task {tid}, which has no task file"
        path, in_done = found
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            return f"{declared!r} deferred to Task {tid}, whose task file is unreadable"
        status = (status_line(text) or "").strip()
        if in_done or status.startswith(("complete", "abandoned")):
            return (f"{declared!r} deferred to Task {tid}, which is already "
                    f"closed ({status or 'in done/'}) — the promise can no "
                    "longer be kept")
        if not _owns(declared_deliverables(text), declared):
            return (f"{declared!r} deferred to Task {tid}, whose "
                    "'## Files to Create' does not list it")
        return None
    m = _DROPPED_RE.match(disposition)
    if m:
        if not m.group("reason"):
            return f"{declared!r} dropped without a reason"
        return None
    return (f"{declared!r} has malformed disposition {disposition!r} — expected "
            "exactly one of 'relocated -> <path>', 'deferred -> Task NN', "
            "'dropped: <reason>', 'added: <reason>'")


def _deliverable_findings(root: Path, cfg: dict, task: TaskFile) -> list[Finding]:
    """Every TSK-3.4 finding for one complete task; each message starts
    with the rule ID so callers can select them."""
    findings: list[Finding] = []
    declared = declared_deliverables(task.text)
    entries, problems = parse_deviations(task.text)

    def err(message: str) -> None:
        findings.append(Finding(level="error", gate="audit",
                                message=f"{RULE}: {message}", location=task.rel))

    for p in problems:
        err(p)
    for path, disposition in entries.items():
        added = _ADDED_RE.match(disposition)
        if added:
            # `added:` records a file the task changed without declaring it
            # (TSK-3.5); it names no declared deliverable by definition.
            if path in declared:
                err(f"{path!r} is declared under '## Files to Create'; "
                    "'added:' is for files the task changed but did not declare")
            elif not added.group("reason"):
                err(f"{path!r} added without a reason")
            continue
        if path not in declared:
            err(f"deviation names {path!r}, which is not declared under "
                "'## Files to Create'")
            continue
        problem = _disposition_problem(root, cfg, path, disposition)
        if problem:
            err(problem)
    for path in declared:
        if path in entries:
            continue
        problem = path_problem(path)
        if problem:
            err(f"declared deliverable {path!r} {problem}")
            continue
        if path_pattern_exists(root, path):
            continue
        err(f"declared deliverable {path!r} does not exist — build it or "
            "record it under '## Deviations:'")
    return findings


# ---------------------------------------------------------------------------
# Declared-change integrity (TSK-3.5) and waiver expiry (WVR-11.5) — Task 108
# ---------------------------------------------------------------------------

CHANGE_RULE = "TSK-3.5"
WAIVER_RULE = "WVR-11.5"
TRIVIAL_RULE = "TSK-3.7"
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_SUNSET_RE = re.compile(r"(?im)^\s*\**Sunset\**\s*:\s*(\d{4}-\d{2}-\d{2})")
_WAIVER_HEADINGS = ("## Requirements Waiver:", "## Design Waiver:",
                    "## Test Waiver:", "## Review Waiver:")


def audit_since(cfg: dict) -> str | None:
    """`[audit].since` as YYYY-MM-DD, or None when unset (rules 8-10 off)."""
    value = (cfg.get("audit") or {}).get("since")
    return value if isinstance(value, str) and _DATE_RE.fullmatch(value) else None


def declared_paths(text: str, heading: str) -> list[str]:
    """Backticked paths in the first column of one `## Files to ...` table."""
    body = extract_sections(strip_html_comments(text)).get(heading) or ""
    out: list[str] = []
    for cells in _table_rows(body):
        for tok in _BACKTICK_RE.findall(cells[0] if cells else ""):
            tok = tok.strip()
            if tok and " " not in tok and tok not in out:
                out.append(tok)
    return out


def _declared_patterns(text: str) -> list[str]:
    """Backticked paths in the first column of Files to Create / Modify."""
    out: list[str] = []
    for heading in ("## Files to Create", "## Files to Modify"):
        out += [tok for tok in declared_paths(text, heading) if tok not in out]
    return out


def _glob_re(pattern: str) -> re.Pattern[str]:
    """Segment-aware glob: `*` and `?` stay inside one path segment, `**`
    crosses them — so a declared `src/*.py` does not cover `src/deep/x.py`."""
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        elif pattern[i] == "[" and "]" in pattern[i + 1:]:
            # A class matches one character of a segment, never `/`; the
            # shell's `[!...]` negation is the regex's `[^...]`.
            j = pattern.index("]", i + 1)
            body = pattern[i + 1:j].replace("\\", "\\\\")
            if body.startswith("!"):
                out.append("[^/" + body[1:] + "]")
            else:
                out.append("(?![/])[" + body + "]")
            i = j + 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out))


def _covers(root: Path, pattern: str, path: str) -> bool:
    """True when declared `pattern` names changed `path`."""
    for alt in expand_braces(pattern.strip()):
        alt = alt.strip()
        if not alt:
            continue
        if alt.endswith("/"):
            if path.startswith(alt):
                return True
            continue
        if any(ch in alt for ch in _GLOB_CHARS):
            if _glob_re(alt).fullmatch(path):
                return True
            continue
        if path == alt:
            return True
        if path.startswith(alt + "/") and (root / alt).is_dir():
            return True
    return False


def _commit_paths(root: Path) -> list[tuple[str, str, list[str]]] | None:
    """(sha, subject, changed paths) for every non-merge commit reachable from HEAD."""
    r = git_run(root, "log", "--no-merges", "--name-only", "--format=%x1e%H%x1f%s",
                "HEAD")
    if r is None or r[0] != 0:
        return None
    out: list[tuple[str, str, list[str]]] = []
    for chunk in r[1].split("\x1e"):
        lines = [ln.strip() for ln in chunk.splitlines()]
        if not lines or not lines[0]:
            continue
        sha, _sep, subject = lines[0].partition("\x1f")
        out.append((sha, subject, [ln for ln in lines[1:] if ln]))
    return out


def _relative_to_root(root: Path, path: Path, fallback: str) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix().rstrip("/")
    except ValueError:
        return fallback


def _not_deliverables(root: Path, cfg: dict, tid: int) -> tuple[str, ...]:
    """Path prefixes a task changes without delivering anything."""
    aidlc_rel = _relative_to_root(root, _aidlc_root(root, cfg), "aidlc")
    reviews_rel = _relative_to_root(root, cfg_mod.reviews_dir(cfg, root),
                                    f"{aidlc_rel}/reviews")
    prefixes = [p.rstrip("/") for p in bookkeeping_paths(root, cfg)]
    prefixes += [reviews_rel, f"{aidlc_rel}/prompt"]
    prefixes += [f"{aidlc_rel}/agent-handoffs/task-{tid}.{ext}"
                 for ext in ("json", "yml", "yaml")]
    return tuple(prefixes)


def _is_under(path: str, prefixes: tuple[str, ...]) -> bool:
    return any(path == p or path.startswith(p + "/") for p in prefixes)


def changed_deliverables(root: Path, cfg: dict, tid: int,
                         history: list[tuple[str, str, list[str]]]) -> set[str]:
    """Files task `tid`'s own commits changed, bookkeeping excluded.

    The one changed-file set TSK-3.5 (declared) and TSK-3.7 (one file for a
    Trivial task) both judge: commits whose subject carries the task's
    prefix, minus task files, plans, the tracker, review records, the prompt
    log, and the task's own handoff manifest.
    """
    pattern = subject_pattern(cfg, tid)
    skip = _not_deliverables(root, cfg, tid)
    changed: set[str] = set()
    for _sha, subject, paths in history:
        if pattern.match(subject):
            changed.update(p for p in paths if not _is_under(p, skip))
    return changed


def _change_findings(root: Path, cfg: dict, task: TaskFile, tid: int,
                     changed: set[str]) -> list[Finding]:
    if not changed:
        return []
    entries, _problems = parse_deviations(task.text)
    covered = _declared_patterns(task.text) + [
        path for path, disp in entries.items() if _ADDED_RE.match(disp)]
    undeclared = sorted(p for p in changed
                        if not any(_covers(root, d, p) for d in covered))
    if not undeclared:
        return []
    return [Finding(
        level="error", gate="audit",
        message=(f"{CHANGE_RULE}: task {tid}'s commits change file(s) it did not "
                 f"declare: {', '.join(undeclared)} — declare them under "
                 "'## Files to Create' / '## Files to Modify', or record each "
                 "under '## Deviations:' as 'added: <reason>'"),
        location=task.rel)]


def _trivial_findings(task: TaskFile, tid: int, changed: set[str]) -> list[Finding]:
    """TSK-3.7: a completed Trivial task changed exactly one file."""
    scope = first_nonblank(
        extract_sections(strip_html_comments(task.text)).get("## Scope Classification", ""))
    if scope != "Trivial" or len(changed) <= 1:
        return []
    return [Finding(
        level="error", gate="audit",
        message=(f"{TRIVIAL_RULE}: task {tid} is declared Trivial but its commits "
                 f"changed {len(changed)} files: {', '.join(sorted(changed))} — a "
                 "Trivial task changes one file; a change that needs more is "
                 "Standard scope"),
        location=task.rel)]


def _waiver_findings(task: TaskFile, completed: str) -> list[Finding]:
    sections = extract_sections(strip_html_comments(task.text))
    out: list[Finding] = []
    for heading in _WAIVER_HEADINGS:
        m = _SUNSET_RE.search(sections.get(heading) or "")
        if m and m.group(1) < completed:
            name = heading.strip("#: ")
            out.append(Finding(
                level="error", gate="audit",
                message=(f"{WAIVER_RULE}: {name} expired on {m.group(1)}, before "
                         f"the task completed on {completed} — the work outlived "
                         "the waiver; renew it (new Date, Sunset, and approver) "
                         "or meet the requirement it waived"),
                location=task.rel))
    return out


def _completion_findings(root: Path, cfg: dict,
                         completed: list[tuple[TaskFile, int, str, str]],
                         git_usable: bool) -> list[Finding]:
    since = audit_since(cfg)
    if since is None or not completed:
        return []
    judged = [(t, tid, d, sha) for t, tid, d, sha in completed if d >= since]
    earlier = len(completed) - len(judged)
    findings: list[Finding] = []
    if earlier:
        findings.append(Finding(
            level="info", gate="audit",
            message=f"{earlier} task(s) completed before [audit].since ({since}) "
                    f"are not judged by {CHANGE_RULE} / {WAIVER_RULE} / "
                    f"{TRIVIAL_RULE}"))
    history = _commit_paths(root) if git_usable and judged else None
    if judged and history is None:
        findings.append(Finding(
            level="info", gate="audit",
            message=f"{CHANGE_RULE} / {TRIVIAL_RULE} skipped: git history "
                    "unavailable or shallow"))
    for task, tid, date, sha in judged:
        findings.extend(_waiver_findings(task, date))
        if history is not None:
            changed = changed_deliverables(root, cfg, tid, history)
            findings.extend(_change_findings(root, cfg, task, tid, changed))
            findings.extend(_trivial_findings(task, tid, changed))
            findings.extend(_record_findings(root, cfg, task, tid, sha, history))
    return findings


# ---------------------------------------------------------------------------
# Review before completion (REV-14.11) — Task 111, ADR-008 decision 3
# ---------------------------------------------------------------------------

RECORD_RULE = "REV-14.11"
_REVIEWABLE = ("design", "implementation", "validation", "integration")


def required_gates(cfg: dict, task_text: str, tid: int) -> tuple[list[str], set[str]]:
    """(gates a completed task needs a record for, gates whose record must be human)."""
    gates: list[str] = []
    if cfg_mod.artifact_state(cfg, "review") == "required":
        gates = list(_REVIEWABLE)
    human = {g for g in cfg_mod.review_human_gates(cfg) if g in _REVIEWABLE}
    scope = first_nonblank(extract_sections(task_text).get("## Scope Classification", ""))
    precondition = cfg_mod.design_precondition(cfg)
    if (scope in ("Standard", "Architectural") and precondition != "off"
            and tid >= cfg_mod.design_precondition_from_task(cfg)
            and (precondition == "record" or scope == "Architectural")):
        human.add("design")
    for g in sorted(human):
        if g not in gates:
            gates.append(g)
    return gates, human


def _is_ancestor_of(root: Path, sha: str, head: str) -> bool:
    r = git_run(root, "merge-base", "--is-ancestor", sha, head)
    return r is not None and r[0] == 0


def _record_findings(root: Path, cfg: dict, task: TaskFile, tid: int, completed_sha: str,
                     history: list[tuple[str, str, list[str]]]) -> list[Finding]:
    """A completed task's required records: present, APPROVE, human where it
    must be, and fresh at completion — every later task commit that changed
    reviewed content is an ancestor of the record's sealed head, and a design
    record matches the design the task last gave itself before completing
    (`design_judged_rev`: other tasks' later edits are theirs)."""
    from aidlc.cli.review_scope import (
        DESIGN_SCOPE_VERSION,
        design_judged_rev,
        design_scope_hash,
        subject_pattern,
    )
    from aidlc.cli.verifiers.review import (
        _seal_fields,
        attestation_problem,
        seal_problem,
        seal_scope_version,
    )

    # A complete review waiver excuses the records, as it does at review
    # (REV-14.6); one missing a field excuses nothing.
    waiver = extract_sections(task.text).get("## Review Waiver:", "")
    if has_block_fields(waiver, ("Reason", "Approver", "Date", "Sunset")):
        return []
    gates, human = required_gates(cfg, task.text, tid)
    if not gates:
        return []
    out: list[Finding] = []

    def err(message: str) -> None:
        out.append(Finding(level="error", gate="audit",
                           message=f"{RECORD_RULE}: {message}", location=task.rel))

    pattern = subject_pattern(cfg, tid)
    skip = _not_deliverables(root, cfg, tid)
    reviewed_commits = [sha for sha, subject, paths in history
                        if pattern.match(subject)
                        and any(not _is_under(p, skip) for p in paths)]
    for gate in gates:
        rec = cfg_mod.reviews_dir(cfg, root) / f"review-{tid}-{gate}.md"
        if not rec.is_file():
            err(f"task {tid} completed without a sealed {gate} review record")
            continue
        text = rec.read_text(encoding="utf-8", errors="replace")
        seal = _seal_fields(text)
        sections = extract_sections(text)
        verdict = first_nonblank(sections.get("## Verdict:", "")).upper()
        if seal is None:
            err(f"task {tid}'s {gate} review record is not sealed")
            continue
        # The record is read from `done/` here, where the review verifier
        # no longer looks: a record edited after sealing must fail here too.
        problem = seal_problem(text, seal)
        if problem:
            err(f"task {tid}'s {gate} {problem}")
            continue
        if verdict != "APPROVE":
            err(f"task {tid} completed with a {gate} review that says {verdict or 'nothing'}")
            continue
        mode = re.search(r"(?im)^\s*-\s*mode:\s*(\S+)", sections.get("## Reviewer", ""))
        if gate in human and (not mode or mode.group(1).lower() != "human"):
            err(f"task {tid}'s {gate} gate needs a human record; a machine review "
                "does not satisfy it")
            continue
        unattested = attestation_problem(cfg, sections, seal) if gate in human else None
        if unattested:
            err(f"task {tid}'s {gate} gate: {unattested}")
            continue
        version = seal_scope_version(seal)
        if version == DESIGN_SCOPE_VERSION:
            rev = design_judged_rev(root, cfg, tid, seal.get("head_sha"),
                                    upto=completed_sha) or completed_sha
            at_completion = design_scope_hash(root, cfg, tid, rev=rev)
            if at_completion is not None and at_completion != seal.get("diff_sha256"):
                err(f"task {tid} completed on a design that differs from the one its "
                    "design record approved")
            continue
        head = (seal.get("head_sha") or "").strip()
        later = [sha[:12] for sha in reviewed_commits
                 if head and not _is_ancestor_of(root, sha, head)]
        if later:
            err(f"task {tid}'s {gate} review was sealed before commit(s) "
                f"{', '.join(later)} changed what it reviewed")
    return out


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    tasks = iter_task_files(root, cfg, include_done=True)
    if not tasks:
        findings.append(Finding(level="info", gate="audit", message="no task files"))
        return findings

    git_ok = is_git_repo(root)
    shallow = git_ok and is_shallow(root)
    if git_ok and shallow:
        findings.append(Finding(
            level="info",
            gate="audit",
            message="shallow clone — commit-reachability checks skipped",
        ))

    done_ids: list[int] = []
    completed: list[tuple[TaskFile, int, str, str]] = []

    for t in tasks:
        status = status_line(t.text)
        if status is None:
            findings.append(Finding(
                level="error", gate="audit",
                message="missing or malformed Status line", location=t.rel,
            ))
            continue

        if status.startswith("complete"):
            findings.extend(_deliverable_findings(root, cfg, t))

        if t.in_done:
            m = _COMPLETE_RE.match(status)
            if not m:
                findings.append(Finding(
                    level="error", gate="audit",
                    message=f"task in done/ but Status is {status!r}, expected "
                            "'complete (commit <sha>, YYYY-MM-DD)'",
                    location=t.rel,
                ))
                continue
            mid = re.search(r"task-(\d+)-", Path(t.rel).name)
            if mid:
                done_ids.append(int(mid.group(1)))
                completed.append((t, int(mid.group(1)), m.group("date"), m.group("sha")))
            if git_ok and not shallow:
                reachable = sha_reachable_from_head(root, m.group("sha"))
                if reachable is False:
                    findings.append(Finding(
                        level="error", gate="audit",
                        message=f"cited commit {m.group('sha')} is not reachable "
                                "from HEAD (fabricated, dangling, or on an "
                                "unmerged branch)",
                        location=t.rel,
                    ))
        else:
            if status.startswith("complete"):
                findings.append(Finding(
                    level="error", gate="audit",
                    message="active task has Status: complete — should be in tasks/done/",
                    location=t.rel,
                ))

    findings.extend(_tracker_check_findings(root, cfg, done_ids))
    findings.extend(_plan_closeout_findings(root, cfg, set(done_ids)))
    findings.extend(_rtm_findings(root, cfg))
    findings.extend(_completion_findings(root, cfg, completed,
                                         git_ok and not shallow))
    findings.extend(_prompt_log_findings(root))

    return findings
