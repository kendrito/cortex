"""`aidlc resume` — where the work is, and the exact next commands (Task 114).

After `/clear`, a compaction, or a restart, an agent used to rebuild its
position from the instruction file, `aidlc status`, `run list`, the tracker,
and the task files. This command is the one place that answers it. Under
its header, one line names the next milestone when a plan declares one
(Task 116): across active plans, the earliest-due milestone that still has
an open task. Then, in a fixed order:

1. **In-flight tasks** — every task `in_progress` or in `review`, with its
   status and the first blocking finding from the per-task verifiers (the
   design approval precondition, then the review record of each reviewable
   gate), filtered to the task as `aidlc status` filters them: a review
   finding sits on `aidlc/reviews/review-<N>-<gate>.md`, not on the task.
2. **Active runs** — every run in `aidlc/.runs/` that has not ended, with
   its state, engine, and the approval or open question it waits on.
3. **Last sealed review** per in-flight task: gate, verdict, head.
4. **Uncommitted lifecycle files** — tasks, plans, tracker, reviews,
   handoffs, requirements, designs, ADRs, and the RTM, from `git status`.
5. **Next** — the exact commands, split by who runs them. **Agent:** a
   waiting run's resume (`run resume <run>`, or `/aidlc-run --resume <run>`
   on the claude-code engine — `claude --resume <session> "/aidlc-run
   --resume <run>"` while the session that launched the run still holds
   its Workflow journal and this is another one, Task 129). **Human — run
   with `!` or in your own terminal:** a design approval, a node approval,
   a question's answer. The human-only commands appear under that heading
   and nowhere else: the Task 112 guard denies them to the agent, so
   naming one as the agent's next step would be a step it cannot take.
   Finding messages that name one are cut before it.

The view is at most 60 lines (`--brief`, which the Claude Code adapter's
`SessionStart` and `PreCompact` hooks inject: at most 15), and byte-stable
for the same state — nothing in it is a clock: the next milestone carries
its due date and progress, never `OVERDUE` or an age, which only
`aidlc status` reports. `--json` prints the data the
text is rendered from, uncapped. Only the per-task verifiers run, never a
full `aidlc check`, so it stays fast enough for a hook. It never writes, and
never fails because one source is unreadable: that source says so instead.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §3.5.2, §2.6

Verifies: REQ-AIDLC-030
"""

from __future__ import annotations

import argparse
import contextlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from aidlc.cli import config as cfg_mod

SCHEMA_VERSION = 1
MAX_LINES = 60
BRIEF_MAX_LINES = 15

AGENT_HEADING = "Agent"
HUMAN_HEADING = "Human - run with ! or in your own terminal"
FULL_VIEW = "python aidlc/cli resume"

# The commands that create or seal a human approval (ADR-008 decision 4) —
# the words the Task 112 guard reads. Only the Human block names one.
HUMAN_ONLY_RE = re.compile(
    r"\b(?:review\s+(?:approve|attest|init|finalize)|run\s+(?:approve|answer))\b")
_HUMAN_ONLY_PLACEHOLDER = "<a human-only command>"

# Caps on the text view; `--json` is never capped. Chosen so the full view
# cannot pass MAX_LINES (see `_render_full`) and the brief one
# BRIEF_MAX_LINES.
_TASKS_SHOWN, _RUNS_SHOWN, _NODES_SHOWN, _FILES_SHOWN = 6, 3, 2, 5
_AGENT_SHOWN, _HUMAN_SHOWN = 3, 5
_BRIEF_TASKS, _BRIEF_RUNS, _BRIEF_AGENT, _BRIEF_HUMAN = 3, 2, 2, 3
_MESSAGE_CHARS, _BRIEF_MESSAGE_CHARS = 160, 120

_TASK_RE = re.compile(r"task-(\d+)-")
_TITLE_RE = re.compile(r"^#\s*Task\s+\d+\s*:\s*(.+?)\s*$", re.MULTILINE)


# ---------------------------------------------------------------------------
# Text hygiene
# ---------------------------------------------------------------------------


def _scrub(text: str) -> str:
    """Free text (a title, a question) with any human-only command replaced."""
    return HUMAN_ONLY_RE.sub(_HUMAN_ONLY_PLACEHOLDER, text)


def _clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit - 3].rstrip() + "..."


def _finding_text(message: str) -> str:
    """A finding's message, cut before the first human-only command it names,
    together with the clause that introduces it ("— a human approves it
    with: ..."). Next names the command, under the Human heading."""
    match = HUMAN_ONLY_RE.search(message)
    if not match:
        return message
    head = message[:match.start()]
    for sep in (" — ", " - ", "; ", ": "):
        cut = head.rfind(sep)
        if cut > 0:
            head = head[:cut]
            break
    return head.rstrip(" ,;:-!`(") + " (a human's step: see Next)"


def _cli(command: str) -> str:
    """`aidlc ...` (the notify payload's spelling) as the command to type."""
    return "python aidlc/cli " + command[len("aidlc "):] \
        if command.startswith("aidlc ") else command


# ---------------------------------------------------------------------------
# Collection
# ---------------------------------------------------------------------------


def _in_flight(root: Path, cfg: dict) -> list[dict[str, Any]]:
    from aidlc.cli.verifiers._taskwalk import iter_task_files, task_status_from_text

    out: list[dict[str, Any]] = []
    for task in iter_task_files(root, cfg, include_done=False):
        m = _TASK_RE.match(Path(task.rel).name)
        if not m:
            continue
        status = task_status_from_text(task.text)
        if not (status.startswith("in_progress") or status == "review"):
            continue
        title = _TITLE_RE.search(task.text)
        out.append({"id": int(m.group(1)), "file": task.rel, "status": status,
                    "title": _scrub(title.group(1)) if title else "",
                    "blocking": None, "last_review": None})
    return sorted(out, key=lambda t: t["id"])


def _findings(root: Path, cfg: dict) -> list[Any]:
    """The per-task verifiers' findings, in the order they are judged: the
    design approval precondition, then each reviewable gate's records."""
    from aidlc.cli.verifiers import design_approval, review

    findings = list(design_approval.verify(root, cfg))
    for gate in review.REVIEWABLE_GATES:
        findings.extend(review.verify_gate(root, cfg, gate))
    return findings


def _owns(task: dict[str, Any], location: str | None) -> bool:
    """Whether a finding at `location` is about `task`: its task file, or one
    of its review records."""
    if not location:
        return False
    name = location.replace("\\", "/").rsplit("/", 1)[-1].split(":", 1)[0]
    return name == Path(task["file"]).name or bool(
        re.fullmatch(rf"review-{task['id']}-[a-z]+\.md", name))


def _blocking(tasks: list[dict[str, Any]], findings: list[Any]) -> None:
    for task in tasks:
        first = next((f for f in findings if f.level == "error"
                      and _owns(task, f.location)), None)
        if first is None:
            continue
        name = (first.location or "").replace("\\", "/").rsplit("/", 1)[-1]
        design = first.gate == "planning" or name.startswith(f"review-{task['id']}-design")
        task["blocking"] = {"gate": first.gate, "message": _finding_text(first.message),
                            "location": first.location, "design_approval": design}


def _last_reviews(root: Path, cfg: dict, tasks: list[dict[str, Any]]) -> None:
    """Each task's most recently sealed record (`sealed_at`; gate order breaks
    a tie)."""
    from aidlc.cli.verifiers import review
    from aidlc.cli.verifiers._taskwalk import extract_sections, first_nonblank

    reviews = cfg_mod.reviews_dir(cfg, root)
    for task in tasks:
        best: tuple[str, int] | None = None
        for rank, gate in enumerate(review.REVIEWABLE_GATES):
            path = reviews / f"review-{task['id']}-{gate}.md"
            try:
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            seal = review._seal_fields(text)
            if seal is None:
                continue
            key = (seal.get("sealed_at") or "", rank)
            if best is not None and key <= best:
                continue
            best = key
            verdict = first_nonblank(extract_sections(text).get("## Verdict:", ""))
            task["last_review"] = {"gate": gate, "verdict": verdict.upper() or "?",
                                   "head": (seal.get("head_sha") or "")[:7],
                                   "sealed_at": seal.get("sealed_at") or ""}


def _lifecycle_paths(root: Path, cfg: dict) -> list[str]:
    paths = cfg.get("paths") or {}
    aidlc_root = str(paths.get("aidlc_root") or "aidlc/").rstrip("/")
    rels = [f"{aidlc_root}/{name}" for name in
            ("tasks", "plans", "task-tracker.md", "agent-handoffs")]
    with contextlib.suppress(ValueError):      # a reviews dir outside the project
        rels.append(cfg_mod.reviews_dir(cfg, root).relative_to(root).as_posix())
    for key in ("requirements", "design_hld", "design_lld", "adrs", "rtm", "rtm_waivers"):
        value = paths.get(key)
        if isinstance(value, str) and value and not Path(value).is_absolute():
            rels.append(value.rstrip("/"))
    return sorted(set(rels))


def _uncommitted(root: Path, cfg: dict) -> list[dict[str, str]] | None:
    """Uncommitted lifecycle files, or None when git cannot say."""
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "status", "--porcelain=v1", "-z",
             "--untracked-files=all", "--", *_lifecycle_paths(root, cfg)],
            capture_output=True, timeout=15, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    out: dict[str, str] = {}
    entries = proc.stdout.decode("utf-8", "replace").split("\0")
    i = 0
    while i < len(entries):
        entry = entries[i]
        i += 1
        if len(entry) < 4:
            continue
        code, path = entry[:2], entry[3:]
        if code[0] in "RC":
            i += 1              # a rename's source follows; the target counts
        out[path] = code.strip() or "?"
    return [{"status": out[p], "path": p} for p in sorted(out)]


def _waiting_nodes(run_id: str, events: list[Any], checkpoint: dict[str, Any] | None,
                   workflow: Any) -> list[dict[str, Any]]:
    """What each waiting node needs from a human, from the event that asked
    for it, through the same payload the notify command receives."""
    from aidlc.cli.orchestration import notify

    if not checkpoint:
        return []
    out: list[dict[str, Any]] = []
    for node in checkpoint.get("nodes") or []:
        pause = workflow is not None and workflow.node(node).is_pause
        kind = "question.asked" if pause else "approval.requested"
        asked = [e.payload for e in events
                 if e.type == kind and e.payload.get("node") == node]
        payload = notify.payload(run_id, kind, asked[-1] if asked else {"node": node})
        item: dict[str, Any] = {"node": node, "kind": "question" if pause else "approval",
                                "command": _cli(str(payload.get("next_command") or ""))}
        if pause:
            item["question"] = _scrub(str(payload.get("question") or ""))
            item["options"] = [_scrub(str(o)) for o in payload.get("options") or []]
        out.append(item)
    return out


def _run_view(root: Path, ledger: Any, row: dict[str, Any],
              active: set[str]) -> dict[str, Any]:
    from aidlc.cli.commands import run as run_cmd
    from aidlc.cli.orchestration import state as st

    run_id = row["run_id"]
    view: dict[str, Any] = {
        "id": run_id, "workflow": f"{row['workflow_id']}@{row['workflow_version']}",
        "state": row["state"], "engine": None, "active": run_id in active,
        "waiting": None, "nodes": [], "resume": None, "detail": ""}
    raw = ledger.events(run_id)
    engine = run_cmd._engine_of(ledger, run_id)
    view["engine"] = "aidlc" if engine == "aidlc-fake" else engine
    try:
        workflow = run_cmd._workflow_for_run(root, ledger, run_id)
    except (SystemExit, Exception):     # undeclared, or a workflow that fails to load
        view["detail"] = (f"workflow {row['workflow_id']!r} cannot be loaded; "
                          f"python aidlc/cli run status {run_id} says why")
        return view
    status = st.fold(st.start_run(workflow, run_id), [e.to_dict() for e in raw])
    view["state"] = status.state
    if status.terminal:
        return view
    # Task 129: on the claude-code engine, the resume that works from here —
    # back to the launching session while it holds the run's journal.
    waiting = run_cmd.checkpoint(status, run_cmd.session_ended(False, raw),
                                 engine=engine, run_id=run_id, workflow=workflow,
                                 resume=run_cmd.resume_step(root, engine, run_id, raw))
    if waiting:
        view["waiting"] = waiting["kind"]
        view["nodes"] = _waiting_nodes(run_id, raw, waiting, workflow)
        view["resume"] = waiting["next"][-1]
    return view


def collect_runs(root: Path) -> list[dict[str, Any]]:
    """Every run in `aidlc/.runs/` that has not ended — the run listing, as
    `run list` reads it — with what it waits on. `active` says whether the
    run holds an active-run marker (the runs the Claude Code hook routes
    to). A ledger that cannot be read is listed as unreadable."""
    import sqlite3

    from aidlc.cli.orchestration import ledger as led
    from aidlc.cli.orchestration import state as st

    directory = led.runs_dir(root)
    if not directory.is_dir():
        return []
    active: set[str] = set()
    if led.any_active_run(root):
        try:
            active = set(led.active_runs(root))
        except led.LedgerError:
            active = set()
    out: list[dict[str, Any]] = []
    for run_dir in sorted(directory.iterdir(), key=lambda p: p.name):
        path = run_dir / led.LEDGER_FILENAME
        if not path.is_file():
            continue
        try:
            with led.Ledger(path, create=False) as ledger:
                for row in ledger.runs():
                    if row["state"] in st.RUN_TERMINAL:
                        continue
                    try:
                        view = _run_view(root, ledger, row, active)
                    except Exception as exc:    # a log the fold refuses, say
                        view = _unreadable(
                            row["run_id"], row["state"], active,
                            f"its log cannot be read: {type(exc).__name__}: {exc}",
                            f"{row['workflow_id']}@{row['workflow_version']}")
                    if view["state"] not in st.RUN_TERMINAL:
                        out.append(view)
        except (led.LedgerError, sqlite3.DatabaseError) as exc:
            out.append(_unreadable(run_dir.name, "unreadable", active,
                                   f"its ledger cannot be read: {exc}"))
    return out


def _unreadable(run_id: str, state: str, active: set[str], detail: str,
                workflow: str = "?") -> dict[str, Any]:
    return {"id": run_id, "workflow": workflow, "state": state, "engine": None,
            "active": run_id in active, "waiting": None, "nodes": [],
            "resume": None, "detail": detail}


def _next(tasks: list[dict[str, Any]], runs: list[dict[str, Any]]) -> dict[str, list[str]]:
    agent: list[str] = []
    human: list[str] = []
    for task in tasks:
        block = task.get("blocking") or {}
        if block.get("design_approval"):
            human.append(f"python aidlc/cli review approve --task {task['id']} --gate design")
    for run in runs:
        human.extend(n["command"] for n in run["nodes"] if n.get("command"))
        if run.get("resume") and run["resume"] not in agent:
            agent.append(run["resume"])
    return {"agent": agent, "human": human}


def _next_milestone(root: Path, cfg: dict) -> dict[str, Any] | None:
    """Across active plans, the milestone with the earliest due date that
    still has an open task — ties to the plan file name, then table order —
    or None. From `status.plan_progress` called without `today`, so it
    carries no overdue flag and the view stays byte-stable (Task 116)."""
    from aidlc.cli.commands.status import plan_progress

    best: tuple[str, str, int] | None = None
    found: dict[str, Any] | None = None
    for plan in plan_progress(root, cfg):
        for order, m in enumerate(plan.get("milestones") or []):
            if m["complete"] >= m["members"]:
                continue
            key = (m["due"], plan["file"], order)
            if best is None or key < best:
                best = key
                found = {"plan": plan["file"], "name": _scrub(m["name"]),
                         "due": m["due"], "complete": m["complete"],
                         "members": m["members"]}
    return found


def collect(root: Path, cfg: dict) -> dict[str, Any]:
    tasks = _in_flight(root, cfg)
    if tasks:
        _blocking(tasks, _findings(root, cfg))
        _last_reviews(root, cfg, tasks)
    runs = collect_runs(root)
    return {"schema_version": SCHEMA_VERSION, "profile": cfg.get("profile"),
            "next_milestone": _next_milestone(root, cfg),
            "tasks": tasks, "runs": runs, "uncommitted": _uncommitted(root, cfg),
            "next": _next(tasks, runs)}


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------


def _more(total: int, shown: int, indent: str) -> list[str]:
    return [f"{indent}... and {total - shown} more ({FULL_VIEW} --json lists all)"] \
        if total > shown else []


def _waiting_text(node: dict[str, Any], limit: int) -> str:
    """What a waiting node needs, in at most `limit` characters. A question's
    options are numbered, each shown by the id `run answer --choice` takes
    for it, or whole when it has none (Task 130); a long question is clipped
    first, down to a third of the line, so the options stay in view."""
    if node["kind"] != "question":
        return _clip(f"approval at {node['node']}", limit)
    from aidlc.cli.commands import run as run_cmd

    options = [str(o) for o in node.get("options") or []]
    handles = run_cmd.option_handles(options)
    # Numbered only where a number names an option: not when an option is
    # itself a number (`run.numbers_name_options`).
    shown = ([f"{n}. {h}" for n, h in enumerate(handles, 1)]
             if run_cmd.numbers_name_options(options) else handles)
    listed = " ".join(" | ".join(shown).split())
    head, tail = f"question at {node['node']}: ", f" (options: {listed or 'no options'})"
    room = max(limit - len(head) - len(tail), (limit - len(head)) // 3)
    return _clip(head + _clip(str(node.get("question", "")), room) + tail, limit)


def _run_line(run: dict[str, Any]) -> str:
    flag = ", active" if run.get("active") else ""
    engine = f"engine {run['engine']}{flag}" if run.get("engine") else flag.lstrip(", ")
    return f"  {run['id']}  {run['workflow']}  {run['state']}" + (f"  ({engine})" if engine else "")


def _run_detail(run: dict[str, Any]) -> list[str]:
    if run.get("detail"):
        return [f"    {_clip(run['detail'], _MESSAGE_CHARS)}"]
    nodes = run.get("nodes") or []
    if not nodes:
        if run.get("waiting") == "session-ended":
            return ["    its Claude Code session ended mid-run; resume it"]
        if run.get("waiting") == "paused":
            return ["    paused; resume it"]
        return []
    if len(nodes) > _NODES_SHOWN:
        return [f"    {_waiting_text(nodes[0], _MESSAGE_CHARS)}",
                f"    ... and {len(nodes) - 1} more waiting node(s)"]
    return [f"    {_waiting_text(n, _MESSAGE_CHARS)}" for n in nodes]


def _render_full(data: dict[str, Any]) -> list[str]:
    """At most MAX_LINES: header 2, plus 1 for the next milestone; tasks
    1+2*6+1 and a blank; runs 1+3*3+1 and a blank; reviews 1+6 and a blank;
    files 1+5+1 and a blank; Next 1+(1+3+1)+(1+5+1) — 59."""
    tasks, runs = data["tasks"], data["runs"]
    lines = [f"AIDLC resume - profile: {data.get('profile')}"]
    milestone = data.get("next_milestone")
    if milestone:
        lines.append(f"Next milestone: {_clip(milestone['name'], 70)} ({milestone['plan']}) "
                     f"due {milestone['due']}, {milestone['complete']}/"
                     f"{milestone['members']} tasks complete")
    lines.append("")

    lines.append(f"In-flight tasks ({len(tasks)}):")
    for task in tasks[:_TASKS_SHOWN]:
        title = f"  {_clip(task['title'], 70)}" if task.get("title") else ""
        lines.append(f"  Task {task['id']}  {task['status']}{title}")
        block = task.get("blocking")
        lines.append(f"    blocked at {block['gate']}: {_clip(block['message'], _MESSAGE_CHARS)}"
                     if block else "    not blocked by a gate finding")
    lines += _more(len(tasks), _TASKS_SHOWN, "  ") or ([] if tasks else ["  (none)"])
    lines.append("")

    lines.append(f"Active runs ({len(runs)}):")
    for run in runs[:_RUNS_SHOWN]:
        lines.append(_run_line(run))
        lines += _run_detail(run)
    lines += _more(len(runs), _RUNS_SHOWN, "  ") or ([] if runs else ["  (none)"])
    lines.append("")

    lines.append("Last sealed review:")
    for task in tasks[:_TASKS_SHOWN]:
        last = task.get("last_review")
        lines.append(f"  Task {task['id']}  " + (
            f"{last['gate']} {last['verdict']}, head {last['head'] or '?'}, "
            f"sealed {last['sealed_at'][:10] or '?'}" if last else "none sealed"))
    if not tasks:
        lines.append("  (no task in flight)")
    lines.append("")

    files = data.get("uncommitted")
    if files is None:
        lines += ["Uncommitted lifecycle files:", "  (git cannot say: not a git work tree)"]
    else:
        lines.append(f"Uncommitted lifecycle files ({len(files)}):")
        lines += [f"  {f['status']:>2} {f['path']}" for f in files[:_FILES_SHOWN]]
        lines += _more(len(files), _FILES_SHOWN, "  ") or ([] if files else ["  (none)"])
    lines.append("")

    nxt = data["next"]
    lines.append("Next:")
    lines.append(f"  {AGENT_HEADING} (a run that waits on a human resumes after the human's step):")
    lines += [f"    {c}" for c in nxt["agent"][:_AGENT_SHOWN]]
    lines += _more(len(nxt["agent"]), _AGENT_SHOWN, "    ") or \
        ([] if nxt["agent"] else ["    (no run to resume)"])
    lines.append(f"  {HUMAN_HEADING}:")
    lines += [f"    {c}" for c in nxt["human"][:_HUMAN_SHOWN]]
    lines += _more(len(nxt["human"]), _HUMAN_SHOWN, "    ") or \
        ([] if nxt["human"] else ["    (nothing waits on a human)"])
    return lines


def _render_brief(data: dict[str, Any]) -> list[str]:
    """At most BRIEF_MAX_LINES: header 1; tasks 1+3; runs 1+2; Agent 1+2;
    Human 1+3 — 15. What does not fit is counted in its heading."""
    tasks, runs, nxt = data["tasks"], data["runs"], data["next"]

    def heading(name: str, total: int, shown: int) -> str:
        extra = f", {shown} shown" if total > shown else ""
        return f"{name} ({total}{extra}):"

    files = data.get("uncommitted")
    dirty = "" if not files else f"; {len(files)} uncommitted lifecycle file(s)"
    lines = [f"AIDLC resume (brief{dirty}) - the full view: {FULL_VIEW}"]
    lines.append(heading("In-flight tasks", len(tasks), _BRIEF_TASKS))
    for task in tasks[:_BRIEF_TASKS]:
        block = task.get("blocking")
        state = (f"blocked at {block['gate']}: {_clip(block['message'], _BRIEF_MESSAGE_CHARS)}"
                 if block else "not blocked")
        lines.append(f"  Task {task['id']} {task['status']} - {state}")
    lines.append(heading("Active runs", len(runs), _BRIEF_RUNS))
    for run in runs[:_BRIEF_RUNS]:
        nodes = run.get("nodes") or []
        why = (_waiting_text(nodes[0], _BRIEF_MESSAGE_CHARS) if nodes
               else run.get("waiting") or "")
        lines.append(f"  {run['id']} {run['state']}" + (f" - {why}" if why else ""))
    lines.append(heading(AGENT_HEADING, len(nxt["agent"]), _BRIEF_AGENT))
    lines += [f"  {c}" for c in nxt["agent"][:_BRIEF_AGENT]]
    lines.append(heading(HUMAN_HEADING, len(nxt["human"]), _BRIEF_HUMAN))
    lines += [f"  {c}" for c in nxt["human"][:_BRIEF_HUMAN]]
    return lines


def render(data: dict[str, Any], *, brief: bool = False) -> str:
    """The text view of `collect`'s data — the same for the data read back
    from `--json`."""
    lines = _render_brief(data) if brief else _render_full(data)
    limit = BRIEF_MAX_LINES if brief else MAX_LINES
    if len(lines) > limit:      # the caps above make this unreachable
        lines = [*lines[:limit - 1], f"... ({FULL_VIEW} --json lists all)"]
    return "\n".join(lines) + "\n"


def view(root: Path, *, brief: bool = False) -> str:
    """The rendered view for the project at `root` (the session hooks' entry
    point). Raises `ConfigError` when the config cannot be read."""
    return render(collect(root, cfg_mod.resolved(root)), brief=brief)


def _write(text: str) -> None:
    try:
        sys.stdout.write(text)
    except UnicodeEncodeError:  # a console that cannot show a title's characters
        sys.stdout.write(text.encode("ascii", "replace").decode("ascii"))


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc resume: {exc}", file=sys.stderr)
        return 2
    data = collect(root, cfg)
    if getattr(args, "json", False):
        _write(json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
    else:
        _write(render(data, brief=bool(getattr(args, "brief", False))))
    return 0


__all__ = ["BRIEF_MAX_LINES", "HUMAN_HEADING", "HUMAN_ONLY_RE", "MAX_LINES",
           "collect", "collect_runs", "render", "run", "view"]
