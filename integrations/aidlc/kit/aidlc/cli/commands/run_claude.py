"""`aidlc run start|resume` on the `claude-code` engine (Task 76).

    aidlc run start <workflow> --engine claude-code --json
    aidlc run resume <run> --engine claude-code --json
                     [--harness-run <id> | --from-ledger]

On this engine the run executes inside a Claude Code session, as the saved
Workflow script `.claude/workflows/aidlc-<id>.js`, driven by the
`aidlc-run` skill. These commands do the part a script cannot: create (or
reopen) the run in the ledger, write the run's active marker
(`aidlc/.runs/<run>/active`) the policy hook reads, create the run's
arming key, and print what the skill hands to the Workflow tool —
`{run_id, workflow, args}` (plus `resumeFromRunId` on a resume). Nothing
here runs an agent.

Which session resumes a run (Task 129). Claude Code keeps a Workflow run's
journal inside the session that launched it, and only that session can
resume it with `resumeFromRunId` (`workflow.journal_scope = "session"`,
`workflow.resume_from_other_session = false`). So every launch records the
session it ran in — a `note` "harness launch" naming
`CLAUDE_CODE_SESSION_ID` — and `resume` picks one of three routes
(`route`): the journal, when this session launched the run and its journal
is on disk (`resumeFromRunId`); back to the launching session, when that
session still holds the journal and this is another one (nothing is
recorded; `claude --resume <session>` is the step); otherwise a relaunch
from the ledger here, with the ledger's succeeded nodes and their outputs
in `args.completed` and every other node's attempts in `args.attempted`
(`compile_claude.ledger_seed`), which the script skips or continues
without the journal. `--from-ledger` takes the last route whatever the
session — the skill's fallback when the Workflow tool finds no journal.

Several runs may be active at once (Task 115). `aidlc run start` refuses,
exit 2, a workflow whose write scope overlaps an active run's before this
module is reached, and again — the answer that decides — under the
project's admission lock in `harness_run.start`; `resume` refuses, exit 1,
a run that would resume into an overlapping one (`harness_run.resume`).

Which engine: `--engine`, else `[orchestration] engine`. `--dry-run` is the
`aidlc` engine's fake executor, so `--engine claude-code --dry-run` is a
usage error. A run the claude-code engine started is always resumed by it,
whatever the flags say: continuing it on another engine would run its
remaining nodes somewhere the ledger says they do not run.

Writers' work is integrated by the policy hook (Task 93, ADR-006), so
every workflow runs; `start` needs a git repository with a commit and
creates the run's integration checkout. While the harness profile does not
verify the worktree facts that integration rests on, every workflow is
refused: `start` exits 2 before creating anything, and `resume` exits 1.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.9, §3.2, §3.3

Verifies: REQ-AIDLC-022, REQ-AIDLC-017, REQ-AIDLC-030, REQ-AIDLC-031
"""

from __future__ import annotations

import dataclasses
import json
import os
import re
import sys
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from aidlc.cli import config as cfg_mod
from aidlc.cli.orchestration import harness_run as hr
from aidlc.cli.orchestration import ledger as led

ENGINE = hr.ENGINE
# What a Bash command, and a hook, in a Claude Code session sees as that
# session's id (probe_workflow_resume_session, Task 129).
SESSION_ENV = "CLAUDE_CODE_SESSION_ID"
LAUNCH_NOTE = "harness launch"
JOURNAL_FILENAME = "journal.jsonl"
_SESSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,127}$")
# The profile fact that lets any session resume a Workflow run (Task 129).
OTHER_SESSION_FACT = "workflow.resume_from_other_session"


def _actor(args) -> str:
    return (getattr(args, "actor", None) or os.environ.get("USER")
            or os.environ.get("USERNAME") or "unknown")


def _json(args) -> bool:
    return bool(getattr(args, "json", False)) or getattr(args, "format", "") == "json"


def requested_engine(root: Path, args) -> str:
    """The engine `run start` should use."""
    explicit = getattr(args, "engine", None)
    if explicit:
        return str(explicit)
    if getattr(args, "dry_run", False):
        return "aidlc"
    try:
        return cfg_mod.orchestration_engine(cfg_mod.resolved(root))
    except cfg_mod.ConfigError:
        return "aidlc"


def is_engine_run(root: Path, run_id: str) -> bool:
    """Whether `run_id` was started by the claude-code engine."""
    if not run_id or not led.RUN_ID_RE.match(run_id):
        return False
    try:
        with led.open_ledger(root, run_id, create=False) as ledger:
            return hr.is_engine_run(ledger.events_of_type(run_id, ("run.requested",)))
    except led.LedgerError:
        return False


def wants(root: Path, action: str, args) -> bool:
    """Whether `aidlc run <action>` belongs to this module."""
    if action == "start":
        return requested_engine(root, args) == ENGINE
    if action == "resume":
        return getattr(args, "engine", None) == ENGINE or \
            is_engine_run(root, str(getattr(args, "run_id", "") or ""))
    return False


# ---------------------------------------------------------------------------
# The launching session, and how a run resumes (Task 129)
# ---------------------------------------------------------------------------


def current_session(env: Mapping[str, str] | None = None) -> str:
    """The Claude Code session this command runs in, or "" outside one."""
    value = str((os.environ if env is None else env).get(SESSION_ENV) or "").strip()
    return value if _SESSION_RE.match(value) else ""


def projects_dir(env: Mapping[str, str] | None = None) -> Path:
    """Where Claude Code keeps its sessions: `$CLAUDE_CONFIG_DIR/projects`,
    else `~/.claude/projects`."""
    base = (os.environ if env is None else env).get("CLAUDE_CONFIG_DIR")
    return (Path(base) if base else Path.home() / ".claude") / "projects"


def journal_path(session: str, harness_run: str,
                 env: Mapping[str, str] | None = None) -> Path | None:
    """The journal of Workflow run `harness_run` inside `session`, when it is
    on disk: `<project>/<session>/subagents/workflows/<run>/journal.jsonl`
    under any project directory (`workflow.journal_scope = "session"`)."""
    if not (_SESSION_RE.match(session) and hr.HARNESS_RUN_RE.match(harness_run)):
        return None
    try:
        projects = sorted(p for p in projects_dir(env).iterdir() if p.is_dir())
    except OSError:
        return None
    for project in projects:
        candidate = project / session / "subagents" / "workflows" / harness_run / \
            JOURNAL_FILENAME
        if candidate.is_file():
            return candidate
    return None


@dataclasses.dataclass(frozen=True)
class LastLaunch:
    """The run's latest launch: the session it ran in ("" when it recorded
    none, as a run started before Task 129 did) and the Workflow run it
    started or continued ("" while none is on record)."""
    session: str
    harness_run: str


def last_launch(events: Iterable[Any]) -> LastLaunch:
    """A launch note sets the session and the Workflow run it resumed (none
    for a start or a relaunch from the ledger); a later Stop checkpoint
    names the Workflow run that launch ran in."""
    session = harness = ""
    for event in events:
        if event.type == "note" and event.payload.get("note") == LAUNCH_NOTE:
            session = str(event.payload.get("session") or "")
            harness = str(event.payload.get("resume_from") or "")
        elif event.type == "run.checkpointed":
            value = str(event.payload.get("harness_run") or "")
            if hr.HARNESS_RUN_RE.match(value):
                harness = value
    return LastLaunch(session, harness)


@dataclasses.dataclass(frozen=True)
class Route:
    """How a resume continues the run: "journal" (resumeFromRunId
    `harness_run`, here), "session" (in `session`, which holds the
    journal), or "ledger" (a relaunch here without the journal).
    `unsure`: a journal route that may find no journal (the launch recorded
    no session)."""
    kind: str
    session: str = ""
    harness_run: str = ""
    why: str = ""
    unsure: bool = False


def _any_session_resumes(root: Path) -> bool:
    from aidlc.cli import harness_profile as hp

    try:
        profile = hp.load_profile(hp.profile_path(root))
    except hp.ProfileError:
        return False
    return hp.get_fact(profile, OTHER_SESSION_FACT) is True


def route(root: Path, events: Iterable[Any], *, current: str,
          explicit: str = "", from_ledger: bool = False,
          env: Mapping[str, str] | None = None) -> Route:
    """Where a resume of this run goes (Harness LLD §2.9.2), in order:
    `--from-ledger`; `--harness-run`; no Workflow run on record (ledger);
    a harness that resumes from any session (journal); a launch that
    recorded no session — try the journal, and the skill relaunches from
    the ledger if the Workflow tool finds none; the launching session's
    journal gone (ledger); this session is it (journal); else that one."""
    if from_ledger:
        return Route("ledger", why="--from-ledger relaunches it here")
    if explicit:
        return Route("journal", current, explicit, "--harness-run names it")
    last = last_launch(events)
    if not last.harness_run:
        return Route("ledger", why="no Workflow run of its last launch is on record")
    if _any_session_resumes(root):
        return Route("journal", current, last.harness_run,
                     "the harness resumes a Workflow run from any session")
    if not last.session:
        return Route("journal", current, last.harness_run,
                     "its launching session is not on record; if the Workflow "
                     "tool finds no journal, run this again with --from-ledger",
                     unsure=True)
    if journal_path(last.session, last.harness_run, env) is None:
        return Route("ledger", why=f"session {last.session}, which launched "
                                   f"{last.harness_run}, no longer holds its journal")
    if current == last.session:
        return Route("journal", current, last.harness_run,
                     "this session launched it and holds its journal")
    return Route("session", last.session, last.harness_run,
                 f"session {last.session} launched it and holds the journal of "
                 f"{last.harness_run}, which no other session can resume")


def session_step(session: str, run_id: str) -> str:
    """The step that resumes a run in the session that holds its journal."""
    return f'claude --resume {session} "/aidlc-run --resume {run_id}"'


def resume_step(root: Path, run_id: str, events: Iterable[Any],
                env: Mapping[str, str] | None = None) -> str:
    """What resumes the run from where this is asked: the launching session
    while it holds the journal and this is another one, else the skill."""
    chosen = route(root, events, current=current_session(env), env=env)
    if chosen.kind == "session":
        return session_step(chosen.session, run_id)
    return f"/aidlc-run --resume {run_id}"


def _record_launch(root: Path, run_id: str, *, session: str, resume_from: str,
                   kind: str, actor: str) -> None:
    with led.open_ledger(root, run_id, create=False) as ledger:
        ledger.append(run_id, "note",
                      {"note": LAUNCH_NOTE, "session": session,
                       "resume_from": resume_from, "route": kind,
                       "actor": actor, "engine": ENGINE})


def _route_for(root: Path, run_id: str, *, current: str, explicit: str,
               from_ledger: bool) -> Route:
    """The route for a run that can be resumed. A run that cannot (none,
    another engine's, or finished) goes on to `harness_run.resume`, which
    refuses it with the reason."""
    from aidlc.cli.orchestration import schema as sc
    from aidlc.cli.orchestration import state as st

    if not led.RUN_ID_RE.match(run_id):
        return Route("ledger")
    try:
        with led.open_ledger(root, run_id, create=False) as ledger:
            row = ledger.run_row(run_id)
            events = ledger.events(run_id) if row is not None else []
    except led.LedgerError:
        return Route("ledger")
    workflow = sc.load_workflows(root).get(row["workflow_id"]) if row else None
    if workflow is None or not hr.is_engine_run(events) or st.fold(
            st.start_run(workflow, run_id), [e.to_dict() for e in events]).terminal:
        return Route("ledger")
    return route(root, events, current=current, explicit=explicit,
                 from_ledger=from_ledger)


def _from_ledger(root: Path, launch: hr.Launch, why: str) -> hr.Launch:
    """The launch with the ledger's seed in `args` and no `resumeFromRunId`."""
    from aidlc.cli.orchestration import compile_claude as cc
    from aidlc.cli.orchestration import schema as sc
    from aidlc.cli.orchestration import state as st

    with led.open_ledger(root, launch.run_id, create=False) as ledger:
        row = ledger.run_row(launch.run_id)
        events = ledger.events(launch.run_id)
    assert row is not None              # harness_run.resume found it
    workflow = sc.load_workflows(root)[row["workflow_id"]]
    status = st.fold(st.start_run(workflow, launch.run_id),
                     [e.to_dict() for e in events])
    seed = cc.ledger_seed(root, launch.run_id, workflow, status, events)
    note = (f"Relaunched from the ledger ({why}): call the Workflow tool "
            "without resumeFromRunId; the script skips every node in "
            "args.completed and runs the rest.")
    return dataclasses.replace(launch, args={**launch.args, **seed},
                               resume_from="", notes=(note,))


def _print_elsewhere(run_id: str, chosen: Route, args) -> None:
    """Resume in the launching session: nothing is recorded or launched."""
    step = session_step(chosen.session, run_id)
    instead = (f"python aidlc/cli run resume {run_id} --engine claude-code "
               "--from-ledger")
    if _json(args):
        print(json.dumps({"run_id": run_id, "resume_in_session": chosen.session,
                          "harness_run": chosen.harness_run, "next": step,
                          "notes": [f"{chosen.why}. Nothing was recorded. To "
                                    f"relaunch it here from the ledger instead: "
                                    f"{instead}"]},
                         indent=2, sort_keys=True))
        return
    print(f"run {run_id}: resume it in the Claude Code session that launched "
          f"it, which holds its Workflow journal ({chosen.harness_run}):")
    print(f"  {step}")
    print(f"  (or relaunch it here from the ledger: {instead})")


def _print(launch: hr.Launch, args, verb: str) -> None:
    if _json(args):
        print(json.dumps(launch.to_dict(), indent=2, sort_keys=True))
        return
    print(f"run {launch.run_id}: {verb} on the claude-code engine.")
    print("  In a Claude Code session: /aidlc-run "
          + (f"--resume {launch.run_id}" if verb == "resumed"
             else launch.workflow.removeprefix("aidlc-")))
    print(f"  (the skill calls the saved workflow {launch.workflow!r} with "
          "this run's args; `--json` prints them)")
    for note in launch.notes:
        print(f"  note: {note}")


def start(root: Path, args) -> int:
    from aidlc.cli.orchestration import compile_claude as cc
    from aidlc.cli.orchestration import schema as sc

    if getattr(args, "dry_run", False):
        print("aidlc run: --dry-run exercises the graph with the fake executor "
              "on the 'aidlc' engine; it cannot be combined with --engine "
              "claude-code", file=sys.stderr)
        return 2
    workflows = sc.load_workflows(root)
    if args.workflow not in workflows:
        known = ", ".join(sorted(workflows)) or "(none declared)"
        print(f"aidlc run: no workflow {args.workflow!r}. Known: {known}",
              file=sys.stderr)
        return 2
    workflow = workflows[args.workflow]
    # Refused before anything is created — a usage error, like naming a
    # workflow the engine does not run (Task 93: the harness facts the
    # hook's integration rests on are unverified).
    problems = cc.integration_problems(root)
    if problems:
        print(f"aidlc run: {cc.refusal(workflow.id, problems)}", file=sys.stderr)
        return 2
    run_id = args.run_id or \
        f"{workflow.id}-{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}"
    if not led.RUN_ID_RE.match(run_id):
        print(f"aidlc run: run id {run_id!r} is not [A-Za-z0-9._-]",
              file=sys.stderr)
        return 2
    try:
        launch = hr.start(root, workflow, run_id=run_id, actor=_actor(args),
                          reason=getattr(args, "reason", None) or "",
                          task=getattr(args, "task", None) or "",
                          ungated=bool(getattr(args, "ungated", False)))
    except hr.OverlapRefused as exc:
        # Another start was admitted first (Task 115): the same refusal,
        # and exit code, as the early check's.
        print(f"aidlc run: {exc}", file=sys.stderr)
        return 2
    except hr.HarnessRunError as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return 1
    _record_launch(root, run_id, session=current_session(), resume_from="",
                   kind="start", actor=_actor(args))
    _print(launch, args, "started")
    return 0


def resume(root: Path, args) -> int:
    from aidlc.cli.orchestration import compile_claude as cc

    if getattr(args, "dry_run", False):
        print("aidlc run: this run belongs to the claude-code engine; "
              "--dry-run cannot continue it", file=sys.stderr)
        return 2
    harness_run = str(getattr(args, "harness_run", None) or "")
    if harness_run and not hr.HARNESS_RUN_RE.match(harness_run):
        print(f"aidlc run: --harness-run {harness_run!r} is not a Workflow run id",
              file=sys.stderr)
        return 2
    from_ledger = bool(getattr(args, "from_ledger", False))
    if harness_run and from_ledger:
        print("aidlc run: --harness-run resumes from a Workflow journal and "
              "--from-ledger relaunches without one; pass one of them",
              file=sys.stderr)
        return 2
    run_id = str(args.run_id)
    session = current_session()
    chosen = _route_for(root, run_id, current=session, explicit=harness_run,
                        from_ledger=from_ledger)
    if chosen.kind == "session":
        _print_elsewhere(run_id, chosen, args)
        return 0
    try:
        launch = hr.resume(root, run_id, actor=_actor(args),
                           reason=getattr(args, "reason", None) or "",
                           harness_run=chosen.harness_run
                           if chosen.kind == "journal" else "")
        if chosen.kind == "ledger":
            launch = _from_ledger(root, launch, chosen.why)
        elif chosen.unsure:
            launch = dataclasses.replace(launch, notes=(
                *launch.notes, f"Resuming {chosen.harness_run}: {chosen.why}."))
    except (hr.HarnessRunError, led.LedgerError, cc.CompileError) as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return 1
    _record_launch(root, run_id, session=session, resume_from=launch.resume_from,
                   kind=chosen.kind, actor=_actor(args))
    _print(launch, args, "resumed")
    return 0


__all__ = ["ENGINE", "LAUNCH_NOTE", "SESSION_ENV", "LastLaunch", "Route",
           "current_session", "is_engine_run", "journal_path", "last_launch",
           "projects_dir", "requested_engine", "resume", "resume_step",
           "route", "session_step", "start", "wants"]
