"""`aidlc run` — start, inspect, and recover orchestration runs.

    aidlc run start <workflow>    begin a run
    aidlc run resume <run>        continue a paused or interrupted run
    aidlc run approve <run> <node>        grant a node's human approval
    aidlc run claim <run> <node> <attempt> --agent <id>
                                  bind a harness agent to a node attempt
    aidlc run status <run>        where it got to, and why
    aidlc run watch <run>         one line per event until it ends or waits
    aidlc run events <run>        the log, which is the authority
    aidlc run cancel <run>        stop it, keeping the evidence
    aidlc run recover <run>       release claims whose process is gone
    aidlc run replay <run>        rebuild state from events and verify
    aidlc run verify <run>        re-hash every artifact the run recorded
    aidlc run export <run>        everything, for a support bundle
    aidlc run list                every run in this project; active ones flagged

Every mutation records who asked and why. "The run was cancelled" is not an
answer anyone can act on; "cancelled by alice, superseded by run-42" is.

Exit codes are stable, because a script reads them:
  0  the operation succeeded, or the run reached a successful terminal state
  1  the run failed, was cancelled, or exhausted a budget
  2  usage error
  3  `run watch` only: the run is waiting for a human (an approval, or a
     resume after its session stopped)
  4  `run watch` only: --timeout elapsed while the run was still going

Verifies: REQ-AIDLC-013, REQ-AIDLC-017, REQ-AIDLC-031
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TextIO

from aidlc.cli import config as cfg_mod
from aidlc.cli.orchestration import artifacts as art
from aidlc.cli.orchestration import backends as bk
from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import ledger as led
from aidlc.cli.orchestration import runner as run_mod
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import schema as sc
from aidlc.cli.orchestration import state as st

FAILED_STATES = {"failed", "budget_exhausted", "cancelled"}
# `run watch` exit codes beyond the shared 0/1/2 (module docstring).
WATCH_CHECKPOINT = 3
WATCH_TIMEOUT = 4
WAITING_STATES = frozenset({"paused", "blocked_on_approval"})


def _emit(data: object, fmt: str) -> None:
    if fmt == "json":
        print(json.dumps(data, indent=2, sort_keys=True, default=str))


def _actor(args) -> str:
    """Who asked. Falls back to the OS user rather than to 'unknown'."""
    return (getattr(args, "actor", None)
            or os.environ.get("USER")
            or os.environ.get("USERNAME")
            or "unknown")


def _run_id(args) -> str:
    return getattr(args, "run_id", "")


def _new_run_id(workflow_id: str) -> str:
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S")
    return f"{workflow_id}-{stamp}"


def _load_workflow(root: Path, workflow_id: str) -> sc.Workflow:
    workflows = sc.load_workflows(root)
    if workflow_id not in workflows:
        known = ", ".join(sorted(workflows)) or "(none declared)"
        raise SystemExit(
            f"aidlc run: no workflow {workflow_id!r} in "
            f"{sc.workflows_dir(root)}. Known: {known}")
    return workflows[workflow_id]


def _workflow_for_run(root: Path, ledger: led.Ledger,
                      run_id: str) -> sc.Workflow:
    row = ledger.run_row(run_id)
    if row is None:
        raise SystemExit(f"aidlc run: no run {run_id!r}")
    return _load_workflow(root, row["workflow_id"])


# ---------------------------------------------------------------------------
# start
# ---------------------------------------------------------------------------


class _NoExecutor(Exception):
    """No executor can run this project's nodes. Exit 2, never a fake."""


def _executor(root: Path, args):
    """(executor, name) for `start` / `resume` (Task 77).

    `--dry-run` is the deterministic fake. Otherwise `[orchestration]
    executor` must be `claude-headless` — an explicit opt-in, because it
    spends model tokens — and a `claude` binary must resolve. `auto` (the
    default) never selects a model executor on its own, however installed
    one is. Anything else is a refusal: silently running the fake would
    report success for work nobody did.
    """
    if getattr(args, "dry_run", False):
        from aidlc.cli.executors.fake import FakeExecutor
        return FakeExecutor(), "fake"

    from aidlc.cli.executors import claude as claude_mod

    hint = ("Re-run with --dry-run to exercise the graph with the "
            "deterministic fake executor.")
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        raise _NoExecutor(f"no model executor is available: the config "
                          f"cannot be read ({exc}). {hint}") from exc
    choice = cfg_mod.orchestration_executor(cfg)
    if choice not in cfg_mod.EXECUTORS:
        raise _NoExecutor(f"no model executor is available: "
                          f"[orchestration] executor = {choice!r} is not one "
                          f"of {list(cfg_mod.EXECUTORS)}. {hint}")
    from aidlc.cli.executors import codex as codex_mod

    if choice not in (claude_mod.NAME, codex_mod.NAME):
        raise _NoExecutor(
            f"no model executor is selected: [orchestration] executor = "
            f"{choice!r} does not spend model tokens on its own. Set "
            f'[orchestration] executor = "{claude_mod.NAME}" in '
            f"aidlc/aidlc.config.toml to run nodes as headless Claude "
            f"sessions. {hint}")
    engine = cfg_mod.orchestration_engine(cfg)
    if engine != "aidlc":
        raise _NoExecutor(f"no model executor is available: executor "
                          f"{choice!r} serves the 'aidlc' engine, and this "
                          f"project's engine is {engine!r}. {hint}")
    if choice == codex_mod.NAME:
        codex_binary = codex_mod.resolve_codex(cfg)
        if codex_binary is None:
            raise _NoExecutor(
                f"no model executor is available: [orchestration] executor = "
                f"{choice!r} needs a `codex` binary, and none was found "
                f"(${codex_mod.BIN_ENV}, [review] runner_bin when the reviewer "
                "is codex, PATH). The Codex desktop app's CLI is not on PATH: "
                f"set ${codex_mod.BIN_ENV} to its codex.exe. {hint}")
        if not codex_mod.ENFORCEMENT_READY:
            raise _NoExecutor(
                f"[orchestration] executor = {choice!r} is refused until its "
                "enforcement is built (ADR-007; Task 103): the AIDLC hook, the "
                "read guard, and attestation. Use executor = "
                f'"{claude_mod.NAME}" until then. {hint}')
        executor = codex_mod.CodexExecutor(codex_binary, root=root, config=cfg)
        # Homes a crashed run left behind hold copied logins: reap those of
        # runs that have ended, before this run makes its own (ADR-007
        # decision 3). A live run's are untouched.
        executor.reap_homes()
        return executor, codex_mod.NAME
    binary = claude_mod.resolve_claude(cfg)
    if binary is None:
        raise _NoExecutor(
            f"no model executor is available: [orchestration] executor = "
            f"{choice!r} needs a `claude` binary, and none was found "
            f"(${claude_mod.BIN_ENV}, [review] runner_bin, PATH, "
            f"~/.local/bin). {hint}")
    return (claude_mod.ClaudeExecutor(binary, root=root, config=cfg),
            claude_mod.NAME)


def _resolve_executor(root: Path, args):
    """`_executor`, or (None, "") after printing why there is none."""
    try:
        return _executor(root, args)
    except _NoExecutor as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return None, ""


def _report(outcome: run_mod.RunOutcome, args) -> int:
    # `--json` is documented as `--format json` on start and resume; before
    # Task 78 only the claude-code engine honoured it.
    if _wants_json(args):
        _emit(outcome.to_dict(), "json")
    else:
        print(f"run {outcome.run_id}: {outcome.state}")
        if outcome.detail:
            print(f"  {outcome.detail}")
        print(f"  {outcome.ticks} tick(s), {outcome.invocations} invocation(s), "
              f"{outcome.events} event(s)")
        for degradation in outcome.degradations:
            print(f"  degraded: {degradation}")
        if outcome.state == "paused":
            print(f"  Continue with `aidlc run resume {outcome.run_id}` once "
                  "the reason above is resolved.")
    return 1 if outcome.state in FAILED_STATES else 0


_TASK_NAME_RE = re.compile(r"task-(\d+)-")


def _resolve_task(root: Path, cfg: dict, value: str) -> tuple[Path | None, str]:
    """(the active task file `--task` names, "") or (None, why not).

    Only a task the planning gate judges can stand for a run: a file
    directly under the configured `tasks/` directory (never `done/`, never
    outside the project), the only one with its id. A bare number names
    that file; a path, relative to the project, must be it.
    """
    aidlc_root = Path((cfg.get("paths") or {}).get("aidlc_root") or "aidlc/")
    tasks = (aidlc_root if aidlc_root.is_absolute() else root / aidlc_root) / "tasks"
    named: Path | None = None
    if value.isdigit():
        task_id = int(value)
    else:
        candidate = Path(value)
        candidate = candidate if candidate.is_absolute() else root / candidate
        try:
            rel = candidate.resolve().relative_to(tasks.resolve())
        except (OSError, ValueError):
            return None, (f"{value!r} is not an active task file under "
                          f"{tasks.relative_to(root).as_posix()}/")
        m = _TASK_NAME_RE.match(rel.name)
        if len(rel.parts) != 1 or m is None or not candidate.is_file():
            return None, (f"{value!r} is not an active task file under "
                          f"{tasks.relative_to(root).as_posix()}/ (completed tasks "
                          "in done/ cannot start a run)")
        task_id = int(m.group(1))
        named = candidate.resolve()
    found = sorted(tasks.glob(f"task-{task_id}-*.md")) if tasks.is_dir() else []
    if not found:
        return None, f"no active task {task_id} under {tasks.relative_to(root).as_posix()}/"
    if len(found) > 1:
        names = ", ".join(f.name for f in found)
        return None, f"task id {task_id} is not unique ({names})"
    # Ids are unique across active and done (TSK-3.2): an active file that
    # reuses a completed task's id would borrow that task's approval.
    done = sorted((tasks / "done").glob(f"task-{task_id}-*.md")) \
        if (tasks / "done").is_dir() else []
    if done:
        return None, (f"task id {task_id} already belongs to a completed task "
                      f"({done[0].name}); a new task takes a new id")
    if named is not None and found[0].resolve() != named:
        return None, f"{value!r} is not task {task_id}'s file"
    return found[0], ""


def _start_gate(root: Path, args) -> int | None:
    """Refuse a writing run on a task whose design no human approved.

    ADR-008 decision 5 as amended (Task 113): the human gate for a run is
    its task's design approval, the check G-PLN applies. Returns an exit
    code to stop with, or None to go on. `--allow-ungated` lets a refused
    run start and sets `args.ungated`, which the run records. A dry run
    writes nothing and a read-only workflow needs no task; where the
    profile's precondition is off nothing is checked. A bare task number
    is replaced by its file's path, which the run records.
    """
    from aidlc.cli.verifiers import design_approval

    args.ungated = False
    if getattr(args, "dry_run", False):
        return None
    try:
        workflows = sc.load_workflows(root)
    except sc.WorkflowError:
        return None   # the engine reports a broken workflow, with exit 2
    workflow = workflows.get(args.workflow)
    if workflow is None or not any(node.writes for node in workflow.nodes):
        return None   # the engine reports an unknown workflow itself
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        # As `_check_orchestration_mode`: doctor reports a broken config,
        # and resolving the executor refuses a real run on one.
        return None
    if cfg_mod.design_precondition(cfg) == "off":
        return None
    from aidlc.cli.verifiers._taskwalk import (
        extract_sections,
        first_nonblank,
        task_status_from_text,
    )

    value = str(getattr(args, "task", None) or "")
    path, unresolved = _resolve_task(root, cfg, value) if value else (None, "")
    if not value:
        problem = (f"workflow {workflow.id!r} writes, so its run works under a task "
                   "whose design a human approved: pass --task NN")
    elif path is None:
        problem = unresolved
    else:
        args.task = str(path)
        found = _TASK_NAME_RE.match(path.name)
        assert found is not None        # _resolve_task matched it
        task_id = int(found.group(1))
        text = path.read_text(encoding="utf-8", errors="replace")
        status = task_status_from_text(text)
        scope = first_nonblank(extract_sections(text).get("## Scope Classification", ""))
        if not (status.startswith("in_progress") or status == "review"):
            problem = (f"task {task_id} is {status or 'without a status'}; a run works "
                       "under a task in progress, whose design the planning gate "
                       "has judged")
        elif scope not in ("Trivial", "Standard", "Architectural"):
            problem = (f"task {task_id}'s scope classification is {scope or 'missing'!r}, "
                       "not Trivial, Standard, or Architectural")
        else:
            why = design_approval.task_problem(root, cfg, text, task_id)
            problem = "" if why is None else (
                f"task {task_id}'s design is not approved ({why}); a human "
                f"approves it with: {design_approval.unblock_command(task_id)}")
    if not problem:
        return None
    if getattr(args, "allow_ungated", False):
        args.ungated = True
        print(f"aidlc run: starting ungated (--allow-ungated, recorded): {problem}",
              file=sys.stderr)
        return None
    print(f"aidlc run: {problem}. To start without that approval, pass "
          "--allow-ungated; the run records it.", file=sys.stderr)
    return 2


def _overlap_gate(root: Path, args) -> int | None:
    """Refuse a run that would write where an active run writes (Task 115).

    A project may hold several active runs, on either engine, as long as no
    two may write the same paths: the new workflow's union write scope is
    compared with every non-terminal run's (`ledger.start_refusal`, by
    `scheduler.scopes_overlap`). Returns 2 after naming the conflicting run
    and globs, or None to go on. A dry run writes nothing, so it is not
    checked, and a workflow that cannot be loaded is the engine's to report.

    This is the early answer, before an executor is resolved or a checkout
    created. The one that decides is asked again under the project's
    admission lock, held until the run is recorded (`_cmd_start`,
    `harness_run.start`): two starts launched together may both pass here.
    """
    if getattr(args, "dry_run", False):
        return None
    try:
        workflow = sc.load_workflows(root).get(args.workflow)
    except sc.WorkflowError:
        return None
    if workflow is None:
        return None
    refusal = led.start_refusal(
        root, workflow, exclude=str(getattr(args, "run_id", "") or ""))
    if not refusal:
        return None
    print(f"aidlc run: {refusal}", file=sys.stderr)
    return 2


def _cmd_start(root: Path, args) -> int:
    workflow = _load_workflow(root, args.workflow)
    run_id = args.run_id or _new_run_id(workflow.id)
    executor, name = _resolve_executor(root, args)
    if executor is None:
        return 2

    snapshot = None
    if name == "codex-headless":
        snapshot = _codex_full_access(root, args)
        if snapshot is None:
            return 2
    task = getattr(args, "task", None) or ""
    with contextlib.ExitStack() as stack:
        # Task 115: the overlap check that decides and the `run.requested`
        # every later check reads are one step under the project's
        # admission lock, so two starts launched together cannot both pass.
        # It is released before any node runs. A dry run writes nothing and
        # is not checked, but its request is recorded under the lock too:
        # until it is, its run would read as a writer.
        with led.admission_lock(root):
            if not getattr(args, "dry_run", False):
                refusal = led.start_refusal(root, workflow, exclude=run_id)
                if refusal:
                    print(f"aidlc run: {refusal}", file=sys.stderr)
                    return 2
            runner = stack.enter_context(run_mod.Runner(
                root, workflow, executor, run_id=run_id,
                task=Path(task) if task else None))
            runner.ledger.create_run(run_id, workflow.id, workflow.version)
            requested = {"actor": _actor(args), "reason": args.reason or "",
                         "task": task, "executor": name,
                         # Task 115: what this run writes, for the overlap
                         # check every later `run start` and `run resume`
                         # makes.
                         "write_scope": led.workflow_scope(workflow)}
            if getattr(args, "ungated", False):
                requested["ungated"] = True
            runner._record("run.requested", requested)
            if snapshot is not None:
                runner._record("codex.full_access", snapshot)
        outcome = runner.run()
    return _report(outcome, args)


def _codex_full_access(root: Path, args) -> dict | None:
    """The run's `full_access` snapshot (ADR-007 decision 7), or None after
    printing why the run is refused.

    Read from HEAD's committed config, never the working tree. When it
    differs from the value the last Codex run in this project ran with
    (none: `[]`), `run start` refuses until the operator passes
    `--confirm-full-access` on this run, naming who was added or removed.
    """
    from aidlc.cli.executors import codex as codex_mod

    try:
        committed = codex_mod.committed_full_access(root)
    except ValueError as exc:
        print(f"aidlc run: codex-full-access-changed: {exc}", file=sys.stderr)
        return None
    previous = codex_mod.last_confirmed_full_access(root)
    added, removed = codex_mod.full_access_change(committed, previous)
    confirmed = bool(getattr(args, "confirm_full_access", False))
    if (added or removed) and not confirmed:
        print("aidlc run: codex-full-access-changed: [orchestration.codex] "
              f"full_access in HEAD's {codex_mod.CONFIG_FILE} is "
              f"{sorted(committed)}; the last Codex run here ran with "
              f"{sorted(previous)} (added {added or 'none'}, removed "
              f"{removed or 'none'}). An agent with full access runs with no OS "
              "sandbox. Re-run with --confirm-full-access to accept it.",
              file=sys.stderr)
        return None
    if added or removed:
        codex_mod.record_confirmed_full_access(root, committed)
    head = ""
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        head = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                              capture_output=True, text=True, timeout=30).stdout.strip()
    return {"agents": sorted(committed), "source": f"HEAD:{codex_mod.CONFIG_FILE}",
            "commit": head, "confirmed": bool(added or removed),
            "actor": _actor(args)}


def _requested_task(ledger: led.Ledger, run_id: str) -> Path | None:
    """The task file a run was started under, for its repair policy."""
    for event in ledger.events(run_id):
        if event.type == "run.requested" and event.payload.get("task"):
            return Path(str(event.payload["task"]))
    return None


def _cmd_resume(root: Path, args) -> int:
    """Continue a paused or interrupted run from its log.

    Expired claims are abandoned and their nodes re-admitted; granted
    approvals are admitted; completed nodes are not run again. Resuming a
    finished run changes nothing. A run that would write where another
    active run writes is refused, exit 1, before anything is recorded
    (Task 115): the check and the resume note are one step under the
    project's admission lock, and the runner checks again, under it, when
    it records `run.resumed`.
    """
    run_id = _run_id(args)
    executor, name = _resolve_executor(root, args)
    if executor is None:
        return 2
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        task = _requested_task(ledger, run_id)
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        if not status.terminal:
            with led.admission_lock(root):
                refusal = led.resume_refusal(root, run_id, workflow=workflow)
                if refusal:
                    print(f"aidlc run: cannot resume {run_id}: {refusal}",
                          file=sys.stderr)
                    return 1
                # Who asked. A finished run is left exactly as it was. The
                # request opens the run's next active interval (Task 115).
                ledger.append(run_id, "note",
                              {"note": "resume requested",
                               "actor": _actor(args),
                               "reason": getattr(args, "reason", None) or "",
                               "executor": name})
    with run_mod.Runner(root, workflow, executor, run_id=run_id,
                        task=task) as runner:
        try:
            outcome = runner.run()
        except run_mod.RunnerError as exc:
            print(f"aidlc run: cannot resume {run_id}: {exc}", file=sys.stderr)
            return 1
    return _report(outcome, args)


# ---------------------------------------------------------------------------
# approve / claim
# ---------------------------------------------------------------------------


def _cmd_approve(root: Path, args) -> int:
    """Record a human's approval of one node (`approval.granted`).

    Idempotent: approving an approved node is a no-op, so a script that
    retries does not fail. The approval does not run anything by itself —
    `aidlc run resume` does, which keeps "who decided" and "what ran"
    separate on the record.

    A `kind: gate` node (Task 85) is different only in that there is
    nothing to run: the approval is its whole work, so a gate that has been
    reached is completed here (`gate.passed`, its approval artifact). One
    approved before it is reached passes when its inputs exist.
    """
    from aidlc.cli.orchestration import gates
    run_id = _run_id(args)
    node_id = str(args.node)
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        if node_id not in status.nodes:
            print(f"aidlc run: workflow {workflow.id!r} has no node "
                  f"{node_id!r}", file=sys.stderr)
            return 2
        node = workflow.node(node_id)
        if node.is_pause:
            print(f"aidlc run: node {node_id!r} is a pause; answer it with "
                  f"`aidlc run answer {run_id} {node_id} --choice <option>`",
                  file=sys.stderr)
            return 2
        if not node.approval:
            print(f"aidlc run: node {node_id!r} does not require approval",
                  file=sys.stderr)
            return 2
        current = status.nodes[node_id]
        if current.approved:
            granted = [e.payload for e in ledger.events_of_type(
                run_id, ("approval.granted",)) if e.payload.get("node") == node_id]
            _approval_report(args, run_id, node_id, changed=False,
                             approver=granted[-1].get("approver", "") if granted else "")
            return 0
        if status.terminal or current.terminal or current.state == "running":
            print(f"aidlc run: cannot approve {node_id!r}: the run is "
                  f"{status.state} and the node is {current.state}",
                  file=sys.stderr)
            return 1
        approver = _approver(root, args)
        if approver is None:
            return 2
        ledger.append(run_id, "approval.granted",
                      {"node": node_id, "approval": node.approval,
                       "approver": approver[0], "attested": approver[1],
                       "reason": getattr(args, "reason", None) or ""},
                      node_id=node_id,
                      idempotency_key=f"approval:{node_id}")
        passed = (gates.pass_ready_gates(ledger, root, run_id, workflow,
                                         actor=approver[0])
                  if node.is_gate else [])
    _approval_report(args, run_id, node_id, changed=True, approver=approver[0],
                     passed=node_id in passed)
    return 0


def _approver(root: Path, args) -> tuple[str, bool] | None:
    """(who, attested) for `run approve` / `run answer` — derived, never typed
    (Task 112); None after saying why there is none."""
    from aidlc.cli.commands import review as review_cmd
    try:
        return review_cmd.derive_identity(
            root, getattr(args, "actor", None),
            unattested=bool(getattr(args, "unattested", False)))
    except review_cmd.IdentityError as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return None


# What leads an option's id: an option written `id — description` (or with
# an ASCII ` - `) can be answered by the id alone (Task 130).
_OPTION_ID_SEPARATORS = (" — ", " - ")


def option_id(option: str) -> str:
    """The id an option leads with — the text before its first ` — ` or
    ` - ` — or "" when it has neither."""
    cuts = [at for at in (option.find(sep) for sep in _OPTION_ID_SEPARATORS) if at > 0]
    return option[:min(cuts)].strip() if cuts else ""


def numbers_name_options(options: list[str]) -> bool:
    """Whether an option may be named by its 1-based position. Not when an
    option is itself a bare number: its text and a position would name
    different options, so numbering is off and a number means only the
    option written that way (Task 130)."""
    return not any(o.strip().isascii() and o.strip().isdigit() for o in options)


def match_choice(choice: str, options: list[str]) -> tuple[str | None, str]:
    """The option `run answer --choice` names, and "" — or None and why it
    names none. In order: the whole option; its id, when no other option
    leads with the same one; its 1-based number, unless an option is itself
    a number (`numbers_name_options`). An id two options share, or a number
    that is another option's id, is refused, never guessed (Task 130)."""
    if choice in options:
        return choice, ""
    named = [option for option in options if choice and option_id(option) == choice]
    if len(named) > 1:
        return None, (f"{choice!r} is the id of {len(named)} options; answer with "
                      f"a number or a whole option:")
    numbered = (options[int(choice) - 1]
                if numbers_name_options(options) and choice.isascii() and choice.isdigit()
                and 1 <= int(choice) <= len(options)
                else None)
    if named and numbered is not None and numbered != named[0]:
        # A number that is also another option's id: the numbered list the
        # human reads and the id disagree, so refuse rather than guess.
        return None, (f"{choice!r} is option {choice}'s number and another option's "
                      f"id; answer with a whole option:")
    if named:
        return named[0], ""
    if numbered is not None:
        return numbered, ""
    return None, (f"{choice!r} is not one of {options}; answer with a number, "
                  f"an id, or a whole option:")


def option_handles(options: list[str]) -> list[str]:
    """What names each option for `--choice` besides its number: its id when
    the id names that option, else the whole option."""
    return [handle if handle and match_choice(handle, options)[0] == option else option
            for option, handle in ((o, option_id(o)) for o in options)]


def _cmd_answer(root: Path, args) -> int:
    """Record a human's answer to a pause node's question (Task 113).

    Idempotent like `run approve`: the first answer stands, and answering
    again is a no-op that says so. The question must have been put
    (`question.asked`) and the choice must name one of its options — the
    whole option, its id, or its number (`match_choice`, Task 130); the
    ledger records the whole option. A pause
    that has been reached completes here (`pause.passed`, its answer
    artifact); `aidlc run resume` continues the run.
    """
    from aidlc.cli.orchestration import gates
    run_id = _run_id(args)
    node_id = str(getattr(args, "node", None) or getattr(args, "node_flag", None) or "")
    choice = str(args.choice)
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        if node_id not in {n.id for n in workflow.nodes} \
                or not workflow.node(node_id).is_pause:
            print(f"aidlc run: workflow {workflow.id!r} has no pause node "
                  f"{node_id!r}", file=sys.stderr)
            return 2
        key = f"answer:{node_id}"
        if ledger.has_key(run_id, key):
            given = str(next((e.payload.get("choice") for e in ledger.events_of_type(
                run_id, ("question.answered",)) if e.payload.get("node") == node_id),
                "") or "")
            _answer_report(args, run_id, node_id, given, changed=False)
            return 0
        asked = [e.payload for e in ledger.events_of_type(run_id, ("question.asked",))
                 if e.payload.get("node") == node_id]
        if not asked:
            print(f"aidlc run: {node_id!r} has not asked its question yet; "
                  f"`aidlc run resume {run_id}` reaches it", file=sys.stderr)
            return 2
        options = [str(o) for o in asked[-1].get("options") or []]
        option, why = match_choice(choice, options)
        if option is None:
            print(f"aidlc run: {why}", file=sys.stderr)
            numbered = numbers_name_options(options)
            for number, offered in enumerate(options, 1):
                print(f"  {number}. {offered}" if numbered else f"  - {offered}",
                      file=sys.stderr)
            return 2
        choice = option
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        if status.terminal:
            print(f"aidlc run: the run is {status.state}", file=sys.stderr)
            return 1
        answerer = _approver(root, args)
        if answerer is None:
            return 2
        ledger.append(run_id, "question.answered",
                      {"node": node_id, "choice": choice, "actor": answerer[0],
                       "attested": answerer[1],
                       "reason": getattr(args, "reason", None) or ""},
                      node_id=node_id, idempotency_key=key)
        gates.pass_ready_gates(ledger, root, run_id, workflow, actor=answerer[0])
    _answer_report(args, run_id, node_id, choice, changed=True)
    return 0


def _answer_report(args, run_id: str, node_id: str, choice: str, *,
                   changed: bool) -> None:
    if getattr(args, "format", "text") == "json":
        _emit({"run_id": run_id, "node": node_id, "choice": choice,
               "changed": changed}, "json")
        return
    verb = "answered" if changed else "was already answered"
    print(f"run {run_id}: {node_id} {verb} ({choice!r}). Continue with "
          f"`aidlc run resume {run_id}`.")


def _approval_report(args, run_id: str, node_id: str, *, changed: bool,
                     approver: str = "", passed: bool = False) -> None:
    if args.format == "json":
        _emit({"run_id": run_id, "node": node_id, "changed": changed,
               "approver": approver, "gate_passed": passed,
               "next": f"aidlc run resume {run_id}"}, args.format)
        return
    if changed:
        print(f"run {run_id}: {node_id} approved by {approver}.")
        if passed:
            print(f"  {node_id} is a gate: it has passed.")
        print(f"  Continue with `aidlc run resume {run_id}`.")
    else:
        print(f"run {run_id}: {node_id} was already approved; nothing to do.")


def _cmd_claim(root: Path, args) -> int:
    """Bind a harness agent to one node attempt (`agent.claimed`).

    The harness's correlation fallback (Harness LLD §3.2): when a subagent's
    run header cannot be read, the agent claims its node itself. Single use
    per (run, node, attempt) — a second claimant is refused and the first
    named — because two agents believing they own one attempt is the race
    the claim exists to prevent.
    """
    run_id = _run_id(args)
    node_id = str(args.node)
    attempt = int(args.attempt)
    agent = str(getattr(args, "agent", "") or "").strip()
    if attempt < 1:
        print("aidlc run: attempt numbers start at 1", file=sys.stderr)
        return 2
    if not agent:
        print("aidlc run: --agent names the claimant", file=sys.stderr)
        return 2
    if agent == "self":
        # Only the policy hook can say who "self" is (it records the claim
        # under the harness-attested agent id and intercepts the command).
        # Reaching the CLI means no hook intercepted it: record nothing, so
        # the single-use claim is not burned under the name "self".
        print("aidlc run: `--agent self` reached the CLI, so the AIDLC hook "
              "did not intercept it: hooks are not running for this agent. "
              "Nothing was recorded. Stop and report that enforcement is "
              "absent.", file=sys.stderr)
        return 1

    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        if node_id not in status.nodes:
            print(f"aidlc run: workflow {workflow.id!r} has no node "
                  f"{node_id!r}", file=sys.stderr)
            return 2
        if status.terminal:
            print(f"aidlc run: run {run_id} is already {status.state}",
                  file=sys.stderr)
            return 1
        holder = _claimant(ledger, run_id, node_id, attempt)
        if holder is None:
            try:
                ledger.append(run_id, "agent.claimed",
                              {"node": node_id, "attempt": attempt,
                               "agent": agent, "actor": _actor(args),
                               "claimed_at": datetime.now(UTC).isoformat(
                                   timespec="seconds")},
                              node_id=node_id, attempt=attempt,
                              idempotency_key=f"claim:{node_id}:{attempt}")
            except led.LedgerError:
                # Lost a race with a concurrent claim: report the winner.
                holder = _claimant(ledger, run_id, node_id, attempt)
    if holder is not None:
        print(f"aidlc run: {node_id} attempt {attempt} is already claimed by "
              f"{holder}", file=sys.stderr)
        return 1

    if args.format == "json":
        _emit({"run_id": run_id, "node": node_id, "attempt": attempt,
               "agent": agent, "claimed": True}, args.format)
    else:
        print(f"run {run_id}: {node_id} attempt {attempt} claimed by {agent}")
    return 0


def _claimant(ledger: led.Ledger, run_id: str, node_id: str,
              attempt: int) -> str | None:
    # `agent.bound` (Task 75) is the hook binding an agent from its run
    # header. It shares the `claim:` idempotency key, so a claim after a
    # binding must name the bound agent as the holder, not report success.
    for event in ledger.events(run_id):
        if (event.type in ("agent.claimed", "agent.bound")
                and event.payload.get("node") == node_id
                and int(event.payload.get("attempt", 0)) == attempt):
            return str(event.payload.get("agent", ""))
    return None


# ---------------------------------------------------------------------------
# status / events / list
# ---------------------------------------------------------------------------


def _wants_json(args) -> bool:
    return getattr(args, "format", "") == "json" or bool(getattr(args, "json", False))


def _engine_of(ledger: led.Ledger, run_id: str) -> str:
    """`claude-code`, `aidlc`, or `aidlc-fake` (a `--dry-run` run, whose
    resume needs `--dry-run` again)."""
    from aidlc.cli.orchestration import harness_run as hr

    requested = ledger.events_of_type(run_id, ("run.requested",))
    if hr.is_engine_run(requested):
        return hr.ENGINE
    if requested and requested[0].payload.get("executor") == "fake":
        return "aidlc-fake"
    return "aidlc"


# Events that mean a run is moving again after its claude-code session
# ended: an operator resumed it, or an attempt started, was bound, or was
# armed. Everything else the hook records after the Stop hook's checkpoint —
# SubagentStart's `agent.pending` for any subagent, `agent.unattributed`,
# Task 89's `node.failed` for an agent that ended unobserved, the
# settlement that follows it — is not progress, and leaves it checkpointed.
_PROGRESS = frozenset({"run.resumed", "run.started", "node.started",
                       "agent.bound", "agent.claimed", "hook.armed"})


def session_ended(ended: bool, events: list[led.Event]) -> bool:
    """Whether the run's last claude-code session is over, after `events`.

    `ended` is the answer before them, so a watch can fold batches. A
    `run.checkpointed` sets it; a resume request (`note` "resume
    requested", written by `run resume` on either engine) or any `_PROGRESS`
    event clears it. Decided by what the events mean, never by which came
    last.
    """
    for event in events:
        if event.type == "run.checkpointed":
            ended = True
        elif event.type in _PROGRESS or (
                event.type == "note"
                and event.payload.get("note") == "resume requested"):
            ended = False
    return ended


def resume_step(root: Path, engine: str, run_id: str,
                events: list[led.Event]) -> str | None:
    """The claude-code engine's resume, from where this is asked (Task 129):
    `claude --resume <session> "/aidlc-run --resume <run>"` while the
    session that launched the run holds its Workflow journal and this is
    another one, else `/aidlc-run --resume <run>`. None on other engines."""
    if engine != "claude-code":
        return None
    from aidlc.cli.commands import run_claude

    return run_claude.resume_step(root, run_id, events)


def checkpoint(status: st.RunStatus, ended: bool, *, engine: str,
               run_id: str, workflow: sc.Workflow | None = None,
               resume: str | None = None) -> dict[str, Any] | None:
    """What a waiting run is waiting for, and the commands that move it on.

    None while the run is going or finished. A run is waiting when it is
    paused (an approval, on either engine) or when its claude-code session
    ended (`ended`, from `session_ended`) — the Stop hook recorded
    `run.checkpointed` and nothing since has resumed or started work; only
    a resume continues it. `resume` is the claude-code engine's resume
    step (`resume_step`); without it, `/aidlc-run --resume <run>`.
    """
    if status.terminal:
        return None
    if engine == "claude-code":
        step = resume or f"/aidlc-run --resume {run_id}"
    elif engine == "aidlc-fake":
        step = f"python aidlc/cli run resume {run_id} --dry-run"
    else:
        step = f"python aidlc/cli run resume {run_id}"
    if status.state in WAITING_STATES:
        nodes = sorted(n for n, node in status.nodes.items()
                       if node.state == "blocked_on_approval" and not node.approved)
        pauses = {n for n in nodes if workflow is not None and workflow.node(n).is_pause}
        steps = [f"python aidlc/cli run answer {run_id} {n} --choice <option>"
                 if n in pauses else f"python aidlc/cli run approve {run_id} {n}"
                 for n in nodes]
        kind = "question" if pauses else ("approval" if nodes else "paused")
        return {"kind": kind, "nodes": nodes, "next": [*steps, step]}
    if ended:
        return {"kind": "session-ended", "nodes": [], "next": [step]}
    return None


def _cmd_status(root: Path, args) -> int:
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        raw = ledger.events(run_id)
        events = [e.to_dict() for e in raw]
        status = st.fold(st.start_run(workflow, run_id), events)
        engine = _engine_of(ledger, run_id)
        ungated = any(e.payload.get("ungated") for e in
                      ledger.events_of_type(run_id, ("run.requested",)))
    waiting = checkpoint(status, session_ended(False, raw), engine=engine,
                         run_id=run_id, workflow=workflow,
                         resume=resume_step(root, engine, run_id, raw))
    # Task 115: the wall clock is the sum of the run's active intervals, so
    # it counts every session and no wait for a human.
    budget = bud.wall_clock_report(workflow.budget("max_wall_clock_seconds"),
                                   bud.consumed_seconds(raw))

    if _wants_json(args):
        # Read-only and cheap: one fold of the log, no write. `checkpoint`,
        # `engine`, and `budget` sit beside the state (never inside it:
        # `replay` compares the state against snapshots byte for byte).
        payload = status.to_dict()
        payload["engine"] = "aidlc" if engine == "aidlc-fake" else engine
        payload["checkpoint"] = waiting
        payload["budget"] = budget
        if ungated:
            payload["ungated"] = True
        _emit(payload, "json")
        return 1 if status.state in FAILED_STATES else 0

    print(f"run {run_id} — {status.state}")
    if status.detail:
        print(f"  {status.detail}")
    if waiting:
        print(f"  waiting ({waiting['kind']}): " + "; then ".join(waiting["next"]))
    print(f"  workflow {status.workflow_id}@{status.workflow_version}")
    print(f"  wall clock: {budget['consumed_seconds']}s consumed, "
          f"{budget['remaining_seconds']}s remaining of "
          f"{budget['max_wall_clock_seconds']}s (active time only)")
    if ungated:
        print("  ungated: started without an approved task (--allow-ungated)")
    print(f"  {len(events)} event(s), through seq {status.seq}\n")
    for node_id, node in sorted(status.nodes.items()):
        attempts = f"{node.attempt_count} attempt(s)" if node.attempts else ""
        detail = f" — {node.detail}" if node.detail else ""
        print(f"  {node_id:20} {node.state:20} {attempts}{detail}")
    if status.artifacts:
        print("\n  artifacts:")
        for name in sorted(status.artifacts):
            print(f"    {name}")
    return 1 if status.state in FAILED_STATES else 0


# ---------------------------------------------------------------------------
# watch (Task 78, Harness LLD §3.5)
# ---------------------------------------------------------------------------


_DETAIL_KEYS = ("reason", "state", "rule", "note", "detail", "via")


def _watch_line(event: led.Event, fmt: str) -> str:
    """One event, one line. JSON lines carry the event as `run events
    --format json` does; text lines stay ASCII so any console shows them."""
    if fmt == "json":
        return json.dumps(event.to_dict(), sort_keys=True, default=str,
                          separators=(",", ":"))
    subject = ""
    node = event.node_id or event.payload.get("node")
    if node:
        subject = f" {node}"
        if event.attempt:
            subject += f"#{event.attempt}"
    detail = next((str(event.payload[k]) for k in _DETAIL_KEYS
                   if event.payload.get(k) not in (None, "")), "")
    detail = " ".join(detail.split())[:120]
    line = f"{event.seq:>5} {event.ts} {event.type}{subject}"
    if detail:
        line += f" ({detail})"
    return line.encode("ascii", "replace").decode("ascii")


def _watch_end(run_id: str, status: st.RunStatus, reason: str, code: int,
               waiting: dict[str, Any] | None, fmt: str) -> str:
    if fmt == "json":
        return json.dumps({"watch": "end", "run_id": run_id,
                           "state": status.state, "reason": reason,
                           "exit": code, "checkpoint": waiting,
                           "detail": status.detail}, sort_keys=True,
                          separators=(",", ":"))
    line = f"watch: run {run_id} {status.state} ({reason}, exit {code})"
    if waiting:
        line += ": next " + "; then ".join(waiting["next"])
    elif status.detail:
        line += f": {' '.join(status.detail.split())[:200]}"
    return line.encode("ascii", "replace").decode("ascii")


def watch(root: Path, run_id: str, *, since: int = 0, interval: float = 2.0,
          timeout: float = 0.0, fmt: str = "text", out: TextIO | None = None,
          sleep: Callable[[float], None] = time.sleep,
          clock: Callable[[], float] = time.monotonic) -> int:
    """Print every event after `since`, one flushed line each, until the run
    ends (0 succeeded, 1 failed/cancelled/exhausted), waits for a human
    (`WATCH_CHECKPOINT`), or `timeout` seconds pass (`WATCH_TIMEOUT`).

    Read-only: it polls the ledger every `interval` seconds and never
    writes, so any number of watchers can follow one run. Made for a
    harness `Monitor` tool, which surfaces each output line as it arrives;
    the last line always says why the watch ended and what to run next.

    The ledger is opened for each poll and closed before the sleep: a
    watch can last hours, and a handle held that long would pin the
    database file (Windows refuses to rename or remove it) and hold back
    WAL checkpoints for the writers it is watching.
    """
    stream = out if out is not None else sys.stdout
    deadline = clock() + timeout if timeout > 0 else None
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        engine = _engine_of(ledger, run_id)
        backlog = ledger.events(run_id, until=since) if since > 0 else []
    status = st.fold(st.start_run(workflow, run_id),
                     [e.to_dict() for e in backlog])
    ended = session_ended(False, backlog)
    cursor = since
    while True:
        with led.open_ledger(root, run_id, create=False) as ledger:
            fresh = ledger.events(run_id, since=cursor)
        for event in fresh:
            print(_watch_line(event, fmt), file=stream, flush=True)
        if fresh:
            cursor = fresh[-1].seq
            status = st.fold(status, [e.to_dict() for e in fresh])
            ended = session_ended(ended, fresh)
        waiting = checkpoint(status, ended, engine=engine, run_id=run_id,
                             workflow=workflow)
        if status.terminal:
            code = 1 if status.state in FAILED_STATES else 0
            reason = "terminal"
        elif waiting is not None:
            code, reason = WATCH_CHECKPOINT, "checkpoint"
            if engine == "claude-code":     # Task 129: from where it is asked
                with led.open_ledger(root, run_id, create=False) as ledger:
                    every = ledger.events(run_id)
                waiting = checkpoint(status, ended, engine=engine, run_id=run_id,
                                     workflow=workflow,
                                     resume=resume_step(root, engine, run_id, every))
        elif deadline is not None and clock() >= deadline:
            code, reason = WATCH_TIMEOUT, "timeout"
        else:
            sleep(interval)
            continue
        print(_watch_end(run_id, status, reason, code, waiting, fmt),
              file=stream, flush=True)
        return code


def _cmd_watch(root: Path, args) -> int:
    interval = float(getattr(args, "interval", 2.0))
    timeout = float(getattr(args, "timeout", 0.0))
    since = int(getattr(args, "since", 0))
    if interval <= 0 or timeout < 0 or since < 0:
        print("aidlc run: --interval must be > 0; --timeout and --since "
              "must be >= 0", file=sys.stderr)
        return 2
    return watch(root, _run_id(args), since=since, interval=interval,
                 timeout=timeout, fmt="json" if _wants_json(args) else "text")


def _cmd_events(root: Path, args) -> int:
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        events = ledger.events(run_id, since=args.since)

    if args.format == "json":
        _emit([e.to_dict() for e in events], args.format)
        return 0
    for event in events:
        node = f" {event.node_id}" if event.node_id else ""
        print(f"  {event.seq:>4}  {event.ts}  {event.type}{node}")
    return 0


def _cmd_list(root: Path, args) -> int:
    directory = led.runs_dir(root)
    rows: list[dict] = []
    if directory.is_dir():
        for run_dir in sorted(directory.iterdir()):
            path = run_dir / led.LEDGER_FILENAME
            if not path.exists():
                continue
            with led.Ledger(path, create=False) as ledger:
                rows.extend(ledger.runs())
    # Task 115: every run holding an active marker — the runs the Claude
    # Code hook routes to — is flagged; a project may hold several.
    try:
        active = set(led.active_runs(root))
    except led.LedgerError as exc:
        active = set()
        print(f"aidlc run: an active-run marker is unusable: {exc}",
              file=sys.stderr)
    for row in rows:
        row["active"] = row["run_id"] in active

    if args.format == "json":
        _emit(rows, args.format)
        return 0
    if not rows:
        print("No runs. `aidlc run start <workflow>` begins one.")
        return 0
    for row in rows:
        flag = "  active" if row["active"] else ""
        print(f"  {row['run_id']:36} {row['state']:18} "
              f"{row['workflow_id']}@{row['workflow_version']}{flag}")
    return 0


# ---------------------------------------------------------------------------
# cancel / recover
# ---------------------------------------------------------------------------


def _cmd_cancel(root: Path, args) -> int:
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        events = [e.to_dict() for e in ledger.events(run_id)]
        status = st.fold(st.start_run(workflow, run_id), events)

        if status.terminal:
            # Idempotent: cancelling a finished run is a no-op, not an error.
            # A script that retries must not fail the second time.
            if args.format != "json":
                print(f"run {run_id} is already {status.state}; nothing to do.")
            else:
                _emit({"run_id": run_id, "state": status.state,
                       "changed": False}, args.format)
            return 0

        reason = args.reason or "cancelled by operator"
        cancelled = sch.cancel(workflow, status, reason=reason)
        for node_id, node in sorted(cancelled.nodes.items()):
            if status.nodes[node_id].state != node.state:
                ledger.append(run_id, "node.cancelled",
                              {"node": node_id, "reason": reason},
                              node_id=node_id)
        finished = {"state": "cancelled", "reason": reason, "actor": _actor(args)}
        ledger.append(run_id, "run.finished", finished, run_state="cancelled")
        from aidlc.cli.orchestration import notify
        notify.send(root, ledger, run_id, "run.finished", finished)
    # A cancelled claude-code run must stop steering the policy hook (Task 76).
    from aidlc.cli.orchestration import harness_run
    harness_run.release_marker(root, run_id)

    if args.format == "json":
        _emit({"run_id": run_id, "state": "cancelled", "changed": True,
               "reason": reason}, args.format)
    else:
        print(f"run {run_id}: cancelled — {reason}")
        print("  Workspaces and the ledger are kept; the run you cancelled is "
              "the one you most want to read.")
    return 0


def _cmd_recover(root: Path, args) -> int:
    run_id = _run_id(args)
    from aidlc.cli.executors.fake import FakeExecutor

    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        runner = run_mod.Runner(root, workflow, FakeExecutor(), run_id=run_id,
                                ledger=ledger)
        claims = runner.claims()
        released = runner.recover() if args.apply else []

    by_state: dict[str, list[str]] = {}
    for claim in claims:
        by_state.setdefault(claim.state, []).append(claim.node_id)

    if args.format == "json":
        _emit({"claims": [c.__dict__ for c in claims],
               "released": released, "applied": bool(args.apply)}, args.format)
        return 0

    print(f"run {run_id} claims:\n")
    for state in ("completed", "active", "expired", "uncertain"):
        nodes = by_state.get(state, [])
        if nodes:
            print(f"  {state:10} {', '.join(nodes)}")
    if by_state.get("uncertain"):
        print("\n  Uncertain claims are reported, never released "
              "automatically: releasing one could duplicate work that is "
              "still in flight.")
    if args.apply:
        print(f"\n  Released {len(released)} expired claim(s).")
    elif by_state.get("expired"):
        print("\n  Dry run. Re-run with --apply to release expired claims.")
    return 0


# ---------------------------------------------------------------------------
# workflows / explain
# ---------------------------------------------------------------------------


def _cmd_workflows(root: Path, args) -> int:
    workflows = sc.load_workflows(root)
    if args.format == "json":
        _emit([{"id": w.id, "version": w.version, "summary": w.summary,
                "nodes": [n.id for n in w.nodes], "source": w.source}
               for w in workflows.values()], args.format)
        return 0
    if not workflows:
        print(f"No workflows in {sc.workflows_dir(root)}.")
        return 0
    for workflow in workflows.values():
        print(f"  {workflow.id}@{workflow.version}  ({len(workflow.nodes)} nodes)")
        if workflow.summary:
            print(f"      {workflow.summary}")
    return 0


def _cmd_explain(root: Path, args) -> int:
    """Show which specialist would run each node, and why.

    Every rejection carries its reason. An unexplained routing decision is
    one nobody can argue with, and the argument is how a bad rule is found.
    Each node's required tools are shown; a gate is shown as a gate — it is
    staffed by nobody, which is not a routing failure.
    """
    from aidlc.cli.agents import registry as reg_mod
    from aidlc.cli.orchestration import routing

    workflow = _load_workflow(root, args.workflow)
    registry = reg_mod.load_registry(root)

    if args.format == "json":
        payload: list[dict] = []
        for node in workflow.nodes:
            if node.runs_no_agent:
                payload.append({"node": node.id, "kind": node.kind,
                                "approval": node.approval, "agent": None})
                continue
            try:
                assignment = routing.route_node(node, registry)
                payload.append({
                    "node": node.id, "kind": node.kind,
                    "capability": node.capability,
                    "requires_tools": list(node.requires_tools),
                    "agent": assignment.agent_id,
                    "tied_with": list(assignment.tied_with),
                    "candidates": [
                        {"agent": c.agent_id, "score": c.score,
                         "accepted": c.accepted, "reason": c.reason}
                        for c in assignment.candidates],
                })
            except routing.RoutingError as exc:
                payload.append({"node": node.id, "kind": node.kind,
                                "capability": node.capability,
                                "requires_tools": list(node.requires_tools),
                                "agent": None, "error": str(exc)})
        _emit(payload, args.format)
        return 0 if all(p.get("agent") or p["kind"] in ("gate", "pause")
                        for p in payload) else 1

    print(routing.explain(workflow, registry))
    if any(node.writes for node in workflow.nodes):
        print("\nThis workflow writes: `run start` needs --task NN whose design a "
              "human approved (ADR-008 decision 5), unless the profile's design "
              "precondition is off or --allow-ungated is passed and recorded.")
    return 0 if not routing.validate(workflow, registry) else 1


# ---------------------------------------------------------------------------
# replay / export
# ---------------------------------------------------------------------------


def _cmd_replay(root: Path, args) -> int:
    """Rebuild state from events and compare against the snapshot.

    A mismatch is a defect in the reducer, not in the data: the log is what
    actually happened.
    """
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        workflow = _workflow_for_run(root, ledger, run_id)
        events = [e.to_dict() for e in ledger.events(run_id)]
        replayed = st.fold(st.start_run(workflow, run_id), events)
        snapshot = ledger.latest_snapshot(run_id)
        problems = ledger.verify(run_id)

    matched: bool | None = None
    if snapshot is not None:
        matched = replayed.to_dict() == snapshot[1]

    if args.format == "json":
        _emit({"run_id": run_id, "events": len(events),
               "state": replayed.state, "snapshot_matched": matched,
               "problems": problems}, args.format)
    else:
        print(f"run {run_id}: replayed {len(events)} event(s) -> "
              f"{replayed.state}")
        if matched is None:
            print("  No snapshot to compare against; the log is the authority.")
        elif matched:
            print("  Snapshot matches the replayed state.")
        else:
            print("  MISMATCH: the snapshot disagrees with the log. The log is "
                  "authoritative — this is a reducer defect, not bad data.")
        for problem in problems:
            print(f"  problem: {problem}")
    return 1 if problems or matched is False else 0


_CONTENT_HASH = re.compile(r"^[0-9a-f]{64}$")


def _cmd_verify(root: Path, args) -> int:
    """Re-hash every artifact the run recorded against its stored bytes.

    The ledger says what a node produced; this checks the bytes still say
    the same. A digest recorded before artifacts were content-addressed
    (Task 70) names no bytes and cannot be re-hashed — it is reported as
    legacy rather than failed, because failing it would fail every run
    recorded before the change for something no one can now fix.
    """
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        events = ledger.events(run_id)
        written = [e.payload for e in events if e.type == "artifact.written"]
        problems = ledger.verify(run_id)
    gaps = hook_gaps(events)

    store = art.store_for(root, run_id)
    verified: list[str] = []
    legacy: list[str] = []
    failures: list[str] = []
    for payload in written:
        name = str(payload.get("name", ""))
        digest = str(payload.get("digest", ""))
        if not _CONTENT_HASH.match(digest):
            legacy.append(name)
            continue
        try:
            ref = next((r for r in store.versions(name) if r.digest == digest),
                       None)
            if ref is None:
                failures.append(f"{name}: {digest[:12]} is not in the "
                                "artifact index")
                continue
            store.read(ref)
        except art.ArtifactError as exc:
            failures.append(f"{name}: {exc}")
            continue
        verified.append(name)

    if args.format == "json":
        _emit({"run_id": run_id, "verified": verified, "legacy": legacy,
               "failures": failures, "problems": problems,
               "hook_gaps": gaps}, args.format)
    else:
        print(f"run {run_id}: {len(verified)} artifact(s) re-hashed and "
              "matched")
        for name in legacy:
            print(f"  legacy: {name} was recorded without a content hash")
        for failure in failures:
            print(f"  FAILED: {failure}")
        for problem in problems:
            print(f"  problem: {problem}")
        for gap in gaps:
            print(f"  note: {gap}")
    return 1 if failures or problems else 0


def hook_gaps(events) -> list[str]:
    """What the Claude Code hook could not account for (Task 75).

    Reported, never failed: a record-only hook event that could not reach
    the ledger fails open by design (Harness LLD §2.6), and this is where
    that shows up. An attempt the hook started but never closed, an attempt
    it failed because its agent ended unobserved (Task 89), and an agent
    that acted inside the run without being tied to a node, are all
    evidence a reviewer should see.
    """
    gaps: list[str] = []
    started: dict[tuple[str, int], str] = {}
    closed: set[tuple[str, int]] = set()
    for event in events:
        node, attempt = event.payload.get("node"), event.attempt
        if event.type == "node.started" and event.payload.get("harness_agent"):
            started[(str(node), int(attempt or 0))] = str(
                event.payload["harness_agent"])
        elif event.type in ("node.succeeded", "node.failed",
                            "node.abandoned", "node.cancelled"):
            # A cancel names no attempt: it ends whichever was running.
            if attempt is None:
                closed.update(key for key in started if key[0] == str(node))
            else:
                closed.add((str(node), int(attempt)))
            if event.type == "node.failed" \
                    and event.payload.get("source") == "unobserved-end":
                # Task 89: closed by the hook's Stop sweep — the agent ended
                # without a SubagentStop, so its result was never seen.
                gaps.append(f"{node} attempt {attempt}: agent "
                            f"{event.payload.get('harness_agent')} ended "
                            "without a SubagentStop (unobserved_end); "
                            "failed closed")
        elif event.type == "agent.unattributed":
            gaps.append(f"agent {event.payload.get('agent')} acted without a "
                        f"node: {event.payload.get('reason', '')}")
    for (node, attempt), agent in sorted(started.items()):
        if (node, attempt) not in closed:
            gaps.append(f"{node} attempt {attempt} was started by agent "
                        f"{agent} and never closed")
    return gaps


def _cmd_export(root: Path, args) -> int:
    run_id = _run_id(args)
    with led.open_ledger(root, run_id, create=False) as ledger:
        payload = ledger.export(run_id)
    _emit(payload, "json")   # always JSON: this is a bundle, not a report
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


_HANDLERS = {
    "start": _cmd_start,
    "resume": _cmd_resume,
    "approve": _cmd_approve,
    "answer": _cmd_answer,
    "claim": _cmd_claim,
    "status": _cmd_status,
    "watch": _cmd_watch,
    "events": _cmd_events,
    "list": _cmd_list,
    "cancel": _cmd_cancel,
    "recover": _cmd_recover,
    "replay": _cmd_replay,
    "verify": _cmd_verify,
    "export": _cmd_export,
    "workflows": _cmd_workflows,
    "explain": _cmd_explain,
}


# Only `start` executes. Everything else — inspecting, replaying, cancelling,
# recovering a crashed run's claims — stays available whatever the configured
# mode. A run recorded before somebody turned orchestration off is still
# evidence, and releasing its stale locks is cleanup, not execution.
_EXECUTING_ACTIONS = frozenset({"start", "resume"})


def _check_orchestration_mode(root) -> None:
    """Refuse a mode that is not implemented, and refuse `off` for execution."""
    try:
        resolved = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        return                      # doctor reports a broken config; not here
    mode = str((resolved.get("orchestration") or {}).get("mode", "off"))
    bk.validate_mode(mode)
    # An unknown engine is refused, never run on the default engine instead:
    # that run would execute somewhere the config says it does not (Task 73;
    # Task 76 made `claude-code` runnable).
    engine_problem = cfg_mod.engine_problem(resolved)
    if engine_problem:
        raise bk.BackendError(engine_problem)
    if mode == "off":
        raise bk.BackendError(
            "orchestration.mode is 'off', so runs do not execute here. Set it "
            "to 'local' in aidlc.config.toml, or install the orchestrated "
            "adoption mode with `aidlc init --mode orchestrated`.")


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    action = str(getattr(args, "run_cmd", "") or "")
    handler = _HANDLERS.get(action)
    if handler is None:
        print(f"aidlc run: pick a subcommand: {', '.join(sorted(_HANDLERS))}",
              file=sys.stderr)
        return 2
    # A refused mode must fail here, not three layers down after a run row
    # exists. `distributed` is refused rather than silently treated as local:
    # the second produces a run that behaves differently and says nothing.
    if action in _EXECUTING_ACTIONS:
        try:
            _check_orchestration_mode(root)
        except bk.BackendError as exc:
            print(f"aidlc run: {exc}", file=sys.stderr)
            return 2

    if action == "start":
        refused = _start_gate(root, args)
        if refused is None:
            try:
                refused = _overlap_gate(root, args)
            except led.LedgerError as exc:
                print(f"aidlc run: {exc}", file=sys.stderr)
                return 1
        if refused is not None:
            return refused

    try:
        # The claude-code engine (Task 76) creates or reopens the run for a
        # Claude Code session to execute; it never runs a node here.
        from aidlc.cli.commands import run_claude
        if action in _EXECUTING_ACTIONS and run_claude.wants(root, action, args):
            return (run_claude.start if action == "start"
                    else run_claude.resume)(root, args)
        return handler(root, args)
    except led.LedgerError as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return 1
    except sc.WorkflowError as exc:
        print(f"aidlc run: {exc}", file=sys.stderr)
        return 2
