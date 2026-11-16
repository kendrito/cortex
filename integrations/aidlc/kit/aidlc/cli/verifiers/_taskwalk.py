"""Shared helpers for verifiers that walk aidlc/tasks/.

Several verifiers (intake, design_refs, audit, task_schema, plan_schema,
review) need to iterate task files and pull sections and metadata from them.
The walk and every section parser live here once (Task 108): a second copy
of a parser is a second opinion about what a task file says, and two
opinions drift.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$", re.MULTILINE)

# A completed task's status line: `complete (commit <sha>, <YYYY-MM-DD>)`.
# One pattern for every verifier that reads it (audit, integration).
_COMPLETE_RE = re.compile(
    r"^complete\s*\(commit\s+(?P<sha>[0-9a-f]{7,40}),\s*(?P<date>\d{4}-\d{2}-\d{2})\)\s*$"
)


@dataclass(frozen=True)
class TaskFile:
    path: Path           # absolute
    rel: str             # repo-relative, forward-slash
    text: str
    in_done: bool        # True if under tasks/done/


def iter_task_files(root: Path, cfg: dict, *, include_done: bool = True) -> list[TaskFile]:
    """Yield TaskFile records for every task file under aidlc/tasks/."""
    aidlc_root = Path(cfg["paths"]["aidlc_root"])
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    tasks_dir = aidlc_root / "tasks"
    if not tasks_dir.exists():
        return []

    pattern = re.compile(r"^task-\d+-[a-z0-9-]+\.md$")
    out: list[TaskFile] = []

    for f in tasks_dir.glob("task-*.md"):
        if not pattern.match(f.name):
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        out.append(TaskFile(
            path=f,
            rel=str(f.relative_to(root)).replace("\\", "/"),
            text=text,
            in_done=False,
        ))

    if include_done:
        done_dir = tasks_dir / "done"
        if done_dir.exists():
            for f in done_dir.glob("task-*.md"):
                if not pattern.match(f.name):
                    continue
                try:
                    text = f.read_text(encoding="utf-8")
                except OSError:
                    continue
                out.append(TaskFile(
                    path=f,
                    rel=str(f.relative_to(root)).replace("\\", "/"),
                    text=text,
                    in_done=True,
                ))

    return sorted(out, key=lambda t: t.path.name)


def extract_sections(text: str) -> dict[str, str]:
    """Return {heading: body} for every `## heading` in the file.

    A heading is a whole line: `## Status: in_progress` is the heading
    `## Status: in_progress`, not the `## Status:` section with a value.
    """
    out: dict[str, str] = {}
    headings: list[tuple[int, str]] = []  # (start_offset, heading_text)
    for m in HEADING_RE.finditer(text):
        if len(m.group(1)) != 2:  # only `##` level
            continue
        headings.append((m.start(), f"## {m.group(2).strip()}"))
    for i, (start, heading) in enumerate(headings):
        body_start = text.find("\n", start) + 1
        end = headings[i + 1][0] if i + 1 < len(headings) else len(text)
        out[heading] = text[body_start:end]
    return out


def extract_section(text: str, header: str) -> str | None:
    """The body of the `## heading` line equal to `header`, or None.

    Line-anchored: a heading mentioned in prose (or a longer heading that
    starts with the same words) is not the section.
    """
    return extract_sections(text).get(header)


def strip_html_comments(text: str) -> str:
    """Remove `<!-- ... -->` regions, including multi-line ones.

    Used before scanning section bodies for scalar values so that comment
    content sandwiched between a heading and the actual value can't leak
    into the parsed value.
    """
    return re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)


def first_nonblank(body: str) -> str:
    """Return the first non-blank, non-comment line of a section body."""
    cleaned = strip_html_comments(body)
    for raw in cleaned.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("- "):
            return line[2:].strip()
        return line
    return ""


def task_status_from_text(text: str) -> str:
    """Return the first non-blank, non-comment line of `## Status:` for a task.

    Every verifier that reads a task's status uses this, so all of them
    agree (HTML comments are stripped; the value sits on its own line below
    the heading). Returns an empty string when the task has no Status
    section or its body is empty or all comment.
    """
    return first_nonblank(extract_sections(text).get("## Status:", ""))


def status_line(text: str) -> str | None:
    """The task's status value, or None when it has none.

    Same parse as `task_status_from_text`; the None form is for callers that
    report a missing status as its own finding.
    """
    return task_status_from_text(text) or None
