"""`aidlc status` — a read-only process dashboard.

Surfaces, in one place: the active profile, each gate's resolved state,
the active tasks with their status lines, the oldest `in_progress` task and
its age, active plans with a member-task completion rollup and each
milestone's progress (Task 116), the runs in `aidlc/.runs/` that have not
ended and what each waits on (Task 114, read as `aidlc resume` reads them),
and tracker drift (active tasks missing a tracker row). `--format json`
emits the same payload for tooling/agents. `aidlc resume` is the view that
also says what blocks each task and what to run next.

Progress is judged `as_of` a date, today unless a caller fixes it: a
milestone is `OVERDUE` when its due date is before that date and one of its
tasks is not done, where done means archived in `tasks/done/`. Overdue is
reported here, never a gate finding. A plan's tasks and milestones are read
with the planning gate's own parse (`verifiers/plan_schema.py`); a plan
whose `## Milestones` fails PLN-4.8 is shown as invalid, with `milestones`
null in the JSON.

This is observability, not enforcement — it never fails. Gate *findings*
come from `aidlc check`; tracker/closeout *errors* come from the audit
gate. This command just shows the current shape of the work.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path
from typing import Any

from aidlc.cli import config as cfg_mod
from aidlc.cli import gates as gates_mod
from aidlc.cli.verifiers import plan_schema
from aidlc.cli.verifiers.task_schema import task_status_from_text

INVALID_MILESTONES = ("milestones invalid "
                      "(python aidlc/cli check --gate planning says why)")
_STARTED_RE = re.compile(r"^in_progress\s*\((\d{4}-\d{2}-\d{2})\)")


def _aidlc_root(root: Path, cfg: dict) -> Path:
    p = Path(cfg["paths"]["aidlc_root"])
    return p if p.is_absolute() else root / p


def _active_tasks(aidlc_root: Path) -> list[dict]:
    tasks_dir = aidlc_root / "tasks"
    out: list[dict] = []
    if not tasks_dir.exists():
        return out
    for f in sorted(tasks_dir.glob("task-*.md")):
        m = re.match(r"task-(\d+)-", f.name)
        if not m:
            continue
        try:
            status = task_status_from_text(f.read_text(encoding="utf-8"))
        except OSError:
            status = ""
        out.append({"id": int(m.group(1)), "file": f.name, "status": status or "?"})
    return out


def _done_ids(aidlc_root: Path) -> set[int]:
    done = aidlc_root / "tasks" / "done"
    ids: set[int] = set()
    if done.exists():
        for f in done.glob("task-*.md"):
            m = re.match(r"task-(\d+)-", f.name)
            if m:
                ids.add(int(m.group(1)))
    return ids


def _milestone_view(milestone: plan_schema.Milestone, done_ids: set[int],
                    today: date | None) -> dict[str, Any]:
    complete = sum(1 for t in milestone.tasks if t in done_ids)
    view: dict[str, Any] = {
        "name": milestone.name, "due": milestone.due.isoformat(),
        "tasks": list(milestone.tasks), "complete": complete,
        "members": len(milestone.tasks)}
    if today is not None:
        view["overdue"] = milestone.due < today and complete < len(milestone.tasks)
    return view


def _active_plans(aidlc_root: Path, done_ids: set[int],
                  today: date | None = None) -> list[dict]:
    plans_dir = aidlc_root / "plans"
    out: list[dict] = []
    if not plans_dir.exists():
        return out
    for f in sorted(plans_dir.glob("plan-*.md")):
        try:
            text = f.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):   # `resume` reads plans too; never fatal
            continue
        members = plan_schema.task_breakdown_ids(text)
        if not members:
            continue
        complete = sum(1 for m in members if m in done_ids)
        milestones, problems = plan_schema.parse_milestones(text)
        out.append({
            "file": f.name, "members": len(members), "complete": complete,
            "milestones": None if problems else [
                _milestone_view(m, done_ids, today) for m in milestones]})
    return out


def plan_progress(root: Path, cfg: dict, today: date | None = None) -> list[dict]:
    """Each active plan's progress: `file`, done/total (`complete`,
    `members`), and `milestones` — per milestone its `name`, `due`
    (ISO date), `tasks`, and done/total; None when the section fails
    PLN-4.8. Done means archived in `tasks/done/`. Only when `today` is
    given does a milestone carry `overdue`: due strictly before `today` with
    a task not done. `aidlc resume` calls it without `today`, so its view
    holds no clock."""
    aidlc_root = _aidlc_root(root, cfg)
    return _active_plans(aidlc_root, _done_ids(aidlc_root), today)


def _in_progress_age(active: list[dict], today: date) -> tuple[dict | None, list[int]]:
    """The oldest `in_progress` task by its status-line start date, with its
    age in days on `today`, and the `in_progress` tasks with no date (never
    guessed). Ties go to the lower task id."""
    oldest: tuple[date, int, dict] | None = None
    undated: list[int] = []
    for t in active:
        if not t["status"].startswith("in_progress"):
            continue
        m = _STARTED_RE.match(t["status"])
        try:
            since = date.fromisoformat(m.group(1)) if m else None
        except ValueError:
            since = None
        if since is None:
            undated.append(t["id"])
            continue
        if oldest is None or (since, t["id"]) < oldest[:2]:
            oldest = (since, t["id"], t)
    if oldest is None:
        return None, sorted(undated)
    since, tid, task = oldest
    return ({"id": tid, "file": task["file"], "since": since.isoformat(),
             "age_days": (today - since).days}, sorted(undated))


def _tracker_drift(aidlc_root: Path, active: list[dict]) -> list[int]:
    tracker = aidlc_root / "task-tracker.md"
    try:
        text = tracker.read_text(encoding="utf-8")
    except OSError:
        return []
    missing = []
    for t in active:
        if not re.search(rf"Task {t['id']}\b", text):
            missing.append(t["id"])
    return missing


def _collect(root: Path, cfg: dict, today: date | None = None) -> dict:
    today = today or date.today()
    aidlc_root = _aidlc_root(root, cfg)
    gate_reg = gates_mod.load_gates(root)
    gate_states = {
        g.id: cfg_mod.gate_state(cfg, key)
        for key, g in gate_reg.items()
    }
    active = _active_tasks(aidlc_root)
    from aidlc.cli.verifiers import design_approval
    waiting = {f.location for f in design_approval.verify(root, cfg)}
    for t in active:
        t["awaiting_design_approval"] = any(
            loc and loc.endswith(t["file"]) for loc in waiting)
    done_ids = _done_ids(aidlc_root)
    oldest, undated = _in_progress_age(active, today)
    from aidlc.cli.commands.resume import collect_runs
    return {
        "profile": cfg.get("profile"),
        "as_of": today.isoformat(),
        "gates": gate_states,
        "active_tasks": active,
        "oldest_in_progress": oldest,
        "undated_in_progress": undated,
        "active_plans": _active_plans(aidlc_root, done_ids, today),
        "active_runs": collect_runs(root),
        "done_task_count": len(done_ids),
        "tracker_missing_rows": _tracker_drift(aidlc_root, active),
    }


def _run_waiting(run: dict) -> str:
    """What a run waits on, in a few words: its first waiting node, or why."""
    nodes = run.get("nodes") or []
    if nodes:
        first = nodes[0]
        what = "question" if first.get("kind") == "question" else "approval"
        more = f" (+{len(nodes) - 1} more)" if len(nodes) > 1 else ""
        return f"  [{what} at {first['node']}{more}]"
    if run.get("waiting"):
        return f"  [{run['waiting']}]"
    return "  [unreadable]" if run.get("state") == "unreadable" else ""


def _milestone_lines(plan: dict) -> list[str]:
    milestones = plan.get("milestones", [])
    if milestones is None:
        return [f"    {INVALID_MILESTONES}"]
    return [f"    {m['name']}: due {m['due']}, {m['complete']}/{m['members']} tasks complete"
            + ("  OVERDUE" if m.get("overdue") else "") for m in milestones]


def _render(data: dict) -> str:
    lines = [f"AIDLC status — profile: {data['profile']}", ""]
    lines.append("Gates:")
    for gid, state in data["gates"].items():
        lines.append(f"  {gid:<7} {state}")
    lines.append("")
    lines.append(f"Active tasks ({len(data['active_tasks'])}):")
    for t in data["active_tasks"]:
        mark = "  [awaiting design approval]" if t.get("awaiting_design_approval") else ""
        lines.append(f"  Task {t['id']:<4} {t['status']:<40} {t['file']}{mark}")
    if not data["active_tasks"]:
        lines.append("  (none)")
    oldest = data.get("oldest_in_progress")
    if oldest:
        days = oldest["age_days"]
        lines.append(f"Oldest in_progress: Task {oldest['id']} since {oldest['since']}, "
                     f"{days} day{'' if days == 1 else 's'} as of {data['as_of']}")
    if data.get("undated_in_progress"):
        ids = ", ".join(f"Task {i}" for i in data["undated_in_progress"])
        lines.append(f"Undated in_progress: {ids}")
    lines.append("")
    lines.append(f"Active plans ({len(data['active_plans'])}):")
    for p in data["active_plans"]:
        lines.append(f"  {p['file']}: {p['complete']}/{p['members']} tasks complete")
        lines += _milestone_lines(p)
    if not data["active_plans"]:
        lines.append("  (none)")
    lines.append("")
    runs = data.get("active_runs") or []
    lines.append(f"Active runs ({len(runs)}):")
    for run in runs:
        flag = "  active" if run.get("active") else ""
        lines.append(f"  {run['id']:<36} {run['state']:<20} {run['workflow']}"
                     f"{flag}{_run_waiting(run)}")
    if not runs:
        lines.append("  (none)")
    lines.append("")
    lines.append(f"Completed tasks archived: {data['done_task_count']}")
    if data["tracker_missing_rows"]:
        ids = ", ".join(str(i) for i in data["tracker_missing_rows"])
        lines.append(f"Tracker drift: active task(s) with no tracker row: {ids}")
    return "\n".join(lines) + "\n"


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc status: {exc}", file=sys.stderr)
        return 2
    data = _collect(root, cfg)
    if getattr(args, "format", "text") == "json":
        print(json.dumps({"schema_version": 1, **data}, indent=2))
    else:
        sys.stdout.write(_render(data))
    return 0
