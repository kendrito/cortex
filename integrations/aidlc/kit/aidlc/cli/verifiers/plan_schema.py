"""Plan-file schema verifier (gate: planning / G-PLN, plan side).

Walks `aidlc/plans/` and `aidlc/plans/done/` and checks each plan
against the structure documented in templates/plan.md and standards.md
§4.

Checks:
  1. Filename is `plan-<slug>.md`.
  2. Required sections are present (in any order is acceptable for
     plans, unlike tasks).
  3. Status: line uses an allowed value.
  4. Task Breakdown table references real tasks (lookup against
     aidlc/tasks/ + aidlc/tasks/done/).
  5. Plans whose Status is `complete` live under plans/done/.
  6. Plans under plans/done/ have Status: complete (or abandoned).
  7. Swarm Schedule is `Not applicable` only when the count of
     parallelisable tasks is < 3 (heuristic: count rows in Task
     Breakdown whose Dependencies cell is `None`).
  8. The optional `## Milestones` table is well formed (PLN-4.8, Task
     116): every task it names is in this plan's Task Breakdown, every due
     date is a `YYYY-MM-DD` date, no task is in two milestones, no name is
     used twice, and every row has a name and at least one task.

The plan verifier is invoked alongside the task verifier in the
planning gate. This module owns the plan's tables: `task_breakdown_ids`
and `parse_milestones` are what `aidlc status` reads too, so the gate and
the dashboard count the same tasks.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from aidlc.cli.verifiers._taskwalk import (
    extract_section,
    first_nonblank,
    strip_html_comments,
)
from aidlc.cli.verifiers.common import Finding

REQUIRED_SECTIONS = [
    "## Status:",
    "## Overview",
    "## Motivation",
    "## Requirements Covered",
    "## Design References",
    "## Design Decisions",
    "## Task Breakdown",
    "## Execution Order & Dependencies",
    "## Swarm Schedule",
    "## Impact Summary",
    "## Risks & Mitigations",
    "## Resolved Decisions",
]

MILESTONES_SECTION = "## Milestones"
MILESTONE_RULE = "PLN-4.8"

_PLAN_FILE_RE = re.compile(r"^plan-[a-z0-9-]+\.md$")
_STATUS_RE = re.compile(
    r"^(draft"
    r"|active"
    r"|complete\s*\(\d{4}-\d{2}-\d{2}\)"
    r"|abandoned\s*\(\d{4}-\d{2}-\d{2}.*\))\s*$"
)


def _existing_task_ids(root: Path) -> set[int]:
    ids: set[int] = set()
    for sub in (root / "aidlc" / "tasks", root / "aidlc" / "tasks" / "done"):
        if not sub.exists():
            continue
        for p in sub.glob("task-*-*.md"):
            m = re.match(r"^task-(\d+)-", p.name)
            if m:
                ids.add(int(m.group(1)))
    return ids


def _table_rows(body: str) -> list[list[str]]:
    """The cells of each `| ... |` line in a section body."""
    rows: list[list[str]] = []
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("|") or not line.endswith("|"):
            continue
        rows.append([c.strip() for c in line.strip("|").split("|")])
    return rows


def task_breakdown_ids(text: str) -> list[int]:
    """The task ids in a plan's `## Task Breakdown` table, in table order.

    The planning gate and `aidlc status` both count a plan's tasks with
    this, so they agree on what the plan holds.
    """
    body = extract_section(text, "## Task Breakdown") or ""
    out: list[int] = []
    for cells in _table_rows(body):
        m = re.match(r"^(\d+)$", cells[0])
        if m:
            out.append(int(m.group(1)))
    return out


@dataclass(frozen=True)
class Milestone:
    """One row of a plan's `## Milestones` table."""

    name: str
    due: date
    tasks: tuple[int, ...]


_DUE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SEPARATOR_RE = re.compile(r"^:?-+:?$")
_NO_TASKS = frozenset({"", "none", "n/a", "-", "\u2014"})


def _due_date(cell: str) -> date | None:
    value = cell.strip("`").strip()
    if not _DUE_RE.match(value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def parse_milestones(text: str) -> tuple[list[Milestone], list[str]]:
    """A plan's milestones, and what is wrong with its `## Milestones` table.

    The section is optional: absent, empty, or `None` declares no
    milestones. HTML comments are ignored, so the template's example is not
    a row. A row is `| <name> | <YYYY-MM-DD> | <task ids, comma-separated> |`,
    the form of the Task Breakdown's Dependencies column; the header and
    separator rows are skipped. A problem (PLN-4.8) is a task not in this
    plan's Task Breakdown, a due date that does not parse, a task in two
    milestones, a name used twice (case and spacing aside), or a row with
    no name or no tasks. Rows whose name and date parse are returned even
    when there are problems; a caller that finds a problem treats the whole
    table as invalid.
    """
    body = extract_section(text, MILESTONES_SECTION)
    if body is None:
        return [], []
    breakdown = set(task_breakdown_ids(text))
    milestones: list[Milestone] = []
    problems: list[str] = []
    names: set[str] = set()
    owner: dict[int, str] = {}
    rows = _table_rows(strip_html_comments(body))
    separator = [all(_SEPARATOR_RE.match(c) for c in cells) for cells in rows]
    for i, cells in enumerate(rows):
        header = (i + 1 < len(rows) and separator[i + 1]) or cells[0].lower() == "milestone"
        if separator[i] or header:
            continue
        name = cells[0]
        due_cell = cells[1] if len(cells) > 1 else ""
        tasks_cell = cells[2] if len(cells) > 2 else ""
        if not name:
            problems.append("a milestone row has no name")
            continue
        key = " ".join(name.split()).casefold()
        if key in names:
            problems.append(f"milestone name {name!r} is used twice")
        names.add(key)
        due = _due_date(due_cell)
        if due is None:
            problems.append(f"milestone {name!r} has due date {due_cell!r}, "
                            "which is not a date (YYYY-MM-DD)")
        tokens = [t.strip() for t in tasks_cell.split(",")]
        if all(t.lower() in _NO_TASKS for t in tokens):
            problems.append(f"milestone {name!r} lists no tasks")
            continue
        tasks: list[int] = []
        for token in tokens:
            if not token:
                continue
            if not re.fullmatch(r"[0-9]+", token):
                problems.append(f"milestone {name!r} names {token!r}, which is not a "
                                "task id in this plan's Task Breakdown")
                continue
            tid = int(token)
            if tid in tasks:
                continue
            tasks.append(tid)
            if tid not in breakdown:
                problems.append(f"milestone {name!r} names task {tid}, which is not "
                                "in this plan's Task Breakdown")
            if tid in owner:
                problems.append(f"task {tid} is in milestone {owner[tid]!r} and in "
                                f"milestone {name!r}; a task belongs to at most one "
                                "milestone")
            else:
                owner[tid] = name
        if due is not None:
            milestones.append(Milestone(name=name, due=due, tasks=tuple(tasks)))
    return milestones, problems


def _count_parallel_tasks(body: str) -> int:
    """Approximate count of parallelisable tasks (Dependencies == None)."""
    count = 0
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("|") or not line.endswith("|"):
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        if len(cells) < 2:
            continue
        # Skip header / separator
        if cells[0].lower() in ("task", "---", ""):
            continue
        if not re.match(r"^\d+$", cells[0]):
            continue
        deps = cells[-1] if cells else ""
        if deps.lower() in ("none", "n/a", ""):
            count += 1
    return count


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    aidlc_root = Path(cfg["paths"].get("aidlc_root", "aidlc/"))
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root

    plans_dir = aidlc_root / "plans"
    if not plans_dir.exists():
        return findings  # plan tracking is optional

    candidates = list(plans_dir.glob("plan-*.md"))
    done_dir = plans_dir / "done"
    if done_dir.exists():
        candidates.extend(done_dir.glob("plan-*.md"))
    if not candidates:
        return findings

    task_ids = _existing_task_ids(root)

    for plan_file in sorted(candidates):
        rel = str(plan_file.relative_to(root)).replace("\\", "/")
        in_done = plan_file.parent.name == "done"

        if not _PLAN_FILE_RE.match(plan_file.name):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="plan filename does not match plan-<slug>.md",
                location=rel,
            ))
            continue

        try:
            text = plan_file.read_text(encoding="utf-8")
        except OSError as exc:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"could not read plan: {exc}",
                location=rel,
            ))
            continue

        # Required sections
        missing = [s for s in REQUIRED_SECTIONS if s not in text]
        if missing:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"missing required section(s): {', '.join(missing)}",
                location=rel,
            ))

        status_body = extract_section(text, "## Status:") or ""
        status_value = first_nonblank(status_body)
        if status_value and not _STATUS_RE.match(status_value):
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"malformed Status value {status_value!r}; expected "
                        "draft | active | complete (YYYY-MM-DD) | "
                        "abandoned (YYYY-MM-DD, reason)",
                location=rel,
            ))

        # Done-vs-status alignment
        if in_done and status_value and not (status_value.startswith("complete") or
                status_value.startswith("abandoned")):
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"plan in done/ has Status {status_value!r}; "
                        "expected complete or abandoned",
                location=rel,
            ))
        if not in_done and status_value and status_value.startswith("complete"):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="active plan has Status: complete — should be in plans/done/",
                location=rel,
            ))

        # Task references
        tb_body = extract_section(text, "## Task Breakdown") or ""
        cited = task_breakdown_ids(text)
        for tid in cited:
            if tid not in task_ids:
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message=f"Task Breakdown references task {tid} but no "
                            f"task-{tid}-*.md exists under aidlc/tasks/",
                    location=rel,
                ))

        # Swarm schedule expectation
        ss_body = extract_section(text, "## Swarm Schedule") or ""
        ss_first = first_nonblank(ss_body)
        parallel_count = _count_parallel_tasks(tb_body)
        if parallel_count >= 3 and ss_first.lower().startswith("not applicable"):
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"plan has {parallel_count} parallelisable tasks "
                        "(Dependencies = None); Swarm Schedule cannot be "
                        "'Not applicable'",
                location=rel,
            ))

        # Milestones (PLN-4.8, Task 116)
        for problem in parse_milestones(text)[1]:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"{MILESTONE_RULE}: {problem}",
                location=rel,
            ))

    return findings
