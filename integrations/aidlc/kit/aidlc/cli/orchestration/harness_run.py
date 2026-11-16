"""The `claude-code` engine's run: start, resume, arming, and settlement.

A compiled workflow script (`compile_claude.py`) runs inside Claude Code's
Workflow runtime, which gives it no filesystem and no clock. So the script
decides *what to run next*, and everything that must be on the record is
written here — by `aidlc run start|resume --engine claude-code` and by the
policy hook (`aidlc hook <Event>`, Task 75), which calls into this module.

Three rules shape it:

**The ledger decides; the script follows.** Every settlement the runner
makes after an attempt (Runtime LLD §3, §8) — publish outputs, route a
verifier's failure to its producer, retry, exhaust, finish, pause for
approval — is made here from the ledger with the runner's own functions
(`scheduler.classify`, `repair_target`, `should_repair`, `should_retry`,
`plan`). The script makes the same decisions from the same tables; where
the two ever disagree the hook refuses to bind the attempt the script asked
for, and the script stops (fail closed).

**No result counts unless enforcement was armed for it.** Whether Claude
Code runs hooks for Workflow-spawned agents is unverified
(`hooks.fires_for_workflow_agents`). The design does not depend on it: when
the hook binds an attempt of a compiled run it records `hook.armed` (the
event Task 77 uses for headless nodes) and hands the agent a *receipt* —
HMAC-SHA256 under a per-run key of `<run>:<node>:<attempt>:aidlc-<agent>`.
The script refuses any result without the right receipt, and the hook
refuses (as `node.failed`, reason `policy: …`) any success without
`hook.armed` and a matching receipt. With hooks absent nothing is armed,
no receipt exists, and the run stops at its first node with a message
saying so — it never runs unenforced.

**The key never reaches an agent.** It is written to
`aidlc/.runs/<run>/arm.key` (every agent read of `aidlc/.runs/**` and
`**/*.key` is denied by the hook) and passed to the script in its `args`,
which only the main session — the human's — sees. Agents see receipts,
each valid for one attempt of one node.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.9, §3.2, §3.3

Verifies: REQ-AIDLC-012, REQ-AIDLC-016, REQ-AIDLC-017, REQ-AIDLC-022, REQ-AIDLC-031
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import os
import re
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import ledger as led
from aidlc.cli.orchestration import notify
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.schema import Workflow

ENGINE = "claude-code"
ACTOR = "aidlc-hook"
KEY_FILENAME = "arm.key"
ARGS_FILENAME = "harness-args.json"
RECEIPT_HEX = 32
RECEIPT_PREFIX = "AIDLC-ARMED"
KEY_RE = re.compile(r"^[0-9a-f]{64}$")
HARNESS_RUN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


class HarnessRunError(RuntimeError):
    """A claude-code engine run cannot be started, resumed, or settled."""


class OverlapRefused(HarnessRunError):
    """A run may not start: it would write where an active run writes
    (Task 115). `run start` exits 2 on it, as on the early check."""


# ---------------------------------------------------------------------------
# Which runs are compiled-workflow runs
# ---------------------------------------------------------------------------


def requested(events) -> dict[str, Any]:
    """The run's `run.requested` payload ({} when it has none)."""
    for event in events:
        kind = event.type if hasattr(event, "type") else event.get("type")
        if kind == "run.requested":
            payload = event.payload if hasattr(event, "payload") \
                else event.get("payload")
            return dict(payload or {})
    return {}


def is_engine_run(events) -> bool:
    """Whether the run was started by `run start --engine claude-code`."""
    return requested(events).get("engine") == ENGINE


# ---------------------------------------------------------------------------
# The integration commit's subject (Task 131, Harness LLD §2.9.8)
# ---------------------------------------------------------------------------
#
# One rule names every integration commit on both engines (Task 134). It
# lives in `runner.integrate`, imported when it is used so the hook does not
# load the runner on every event; these names are the hook's way to it.


def run_task(events) -> int | None:
    """The task a run integrates under (`runner.integrate.run_task`)."""
    from aidlc.cli.orchestration.runner import integrate as ri

    return ri.run_task(events)


def task_prefix(cfg: dict, task_id: int) -> str:
    """`[identifiers].commit_prefix` as the text a commit of `task_id`
    starts with (`runner.integrate.task_prefix`)."""
    from aidlc.cli.orchestration.runner import integrate as ri

    return ri.task_prefix(cfg, task_id)


def integration_subject(root: Path, events, *, run_id: str, workflow_id: str,
                        node_id: str, attempt: int) -> str:
    """The subject of the commit that integrates a writer's attempt — the
    rule both engines share (`runner.integrate.integration_subject`):
    `Task NN: <workflow> <node> attempt <n> (run <run>)` for a run with a
    task, `aidlc: <run> <node> attempt <n>` for one without, or ungated."""
    from aidlc.cli.orchestration.runner import integrate as ri

    return ri.integration_subject(root, events, run_id=run_id,
                                  workflow_id=workflow_id, node_id=node_id,
                                  attempt=attempt)


# ---------------------------------------------------------------------------
# Keys and receipts
# ---------------------------------------------------------------------------


def key_path(root: Path, run_id: str) -> Path:
    return led.runs_dir(root) / run_id / KEY_FILENAME


def new_key(root: Path, run_id: str) -> str:
    """Create the run's arming key. Refuses to replace an existing one."""
    path = key_path(root, run_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    key = secrets.token_hex(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(key + "\n")
    return key


def read_key(root: Path, run_id: str) -> str:
    """The run's arming key; raises HarnessRunError when it is unusable."""
    path = key_path(root, run_id)
    try:
        if path.is_symlink() or not path.is_file():
            raise HarnessRunError(f"{path} is missing or not a regular file")
        key = path.read_text(encoding="utf-8")[:128].strip()
    except OSError as exc:
        raise HarnessRunError(f"{path} is unreadable: {exc}") from exc
    if not KEY_RE.match(key):
        raise HarnessRunError(f"{path} does not hold a 64-hex arming key")
    return key


def receipt_message(run_id: str, node_id: str, attempt: int,
                    agent_id: str) -> str:
    """What a receipt authenticates. `agent_id` is the routed AgentSpec id."""
    return f"{run_id}:{node_id}:{attempt}:aidlc-{agent_id}"


def receipt(key: str, run_id: str, node_id: str, attempt: int,
            agent_id: str) -> str:
    """HMAC-SHA256 of `receipt_message`, truncated to 128 bits (32 hex).

    The compiled script computes the same function in plain JavaScript
    (`workflow.js.tmpl`); a test pins the two together.
    """
    mac = hmac.new(bytes.fromhex(key), receipt_message(
        run_id, node_id, attempt, agent_id).encode("utf-8"), hashlib.sha256)
    return mac.hexdigest()[:RECEIPT_HEX]


def armed_notice(run_id: str, node_id: str, attempt: int, token: str) -> str:
    """The text the hook returns to the agent when it arms an attempt."""
    return (f"AIDLC: enforcement is armed for node {node_id} attempt "
            f"{attempt} of run {run_id}. Receipt: {RECEIPT_PREFIX} {token} . "
            f"Put exactly {token} in the `armed` field of your NODE_RESULT. "
            "This one tool call was held only to deliver the receipt; make "
            "the same call again now and continue your task.")


# ---------------------------------------------------------------------------
# Result shape (shared with the compiled script)
# ---------------------------------------------------------------------------


# The JSON Schema every compiled node's `agent()` call passes. Kept here so
# the hook and the compiler agree on field names. Only `type`, `properties`,
# `required`, `enum`, `description`, and `additionalProperties` are used:
# the forms the Task 72/76 probes saw the runtime accept.
NODE_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["succeeded", "failed"],
                   "description": "succeeded only if the node's task is done"},
        "summary": {"type": "string",
                    "description": "what was done, in two or three sentences"},
        "failure": {"type": "string",
                    "description": "when failed: what failed and the evidence"},
        "outputs": {"type": "object",
                    "description": "one entry per output the node produces, "
                                   "keyed by output name"},
        "armed": {"type": "string",
                  "description": "the receipt the AIDLC hook delivered, or "
                                 "an empty string if none arrived"},
    },
    "required": ["status", "summary", "outputs", "armed"],
}


def output_value(result: dict[str, Any], name: str) -> Any:
    """The value published as output `name` of a NODE_RESULT.

    `outputs[name]` when the agent keyed it, else the whole result without
    its receipt — the runner's rule for a structured result (`_output_for`).
    """
    outputs = result.get("outputs")
    if isinstance(outputs, dict) and name in outputs:
        return outputs[name]
    return {k: v for k, v in result.items() if k != "armed"}


def canonical(value: Any) -> str:
    """Canonical JSON: sorted keys, no whitespace, non-ASCII kept.

    The script's `canon()` produces the same text for JSON-native values
    (strings, integers, booleans, null, arrays, objects); floats may format
    differently across the two languages, so digests of float-bearing
    outputs are advisory.
    """
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False)


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def unarmed_reason(ledger: led.Ledger, run_id: str, root: Path,
                   node_id: str, attempt: int, agent_id: str,
                   result: Any) -> str:
    """Why a success of this attempt may not count, or "".

    Both halves of the arming contract: the hook recorded `hook.armed` for
    the attempt, and the result carries that attempt's receipt.
    """
    if not ledger.has_key(run_id, f"hook:armed:{node_id}:{attempt}"):
        return (f"policy: enforcement was never armed for {node_id} attempt "
                f"{attempt}; a result produced under no enforcement is "
                "refused")
    if not isinstance(result, dict):
        return (f"policy: {node_id} attempt {attempt} returned no NODE_RESULT "
                "carrying its receipt; refused")
    try:
        key = read_key(root, run_id)
    except HarnessRunError as exc:
        return f"policy: the run's arming key is unusable ({exc}); refused"
    expected = receipt(key, run_id, node_id, attempt, agent_id)
    if not hmac.compare_digest(str(result.get("armed", "")), expected):
        return (f"policy: {node_id} attempt {attempt} returned a missing or "
                "wrong receipt; refused")
    return ""


# ---------------------------------------------------------------------------
# Readiness — only the ledger says a node may start (Task 135)
# ---------------------------------------------------------------------------

# The rule of the `policy.denied` the hook records for such an attempt; the
# reason `inputs_not_ready` gives starts with it.
INPUTS_NOT_READY = "inputs-not-ready"


def inputs_not_ready(workflow: Workflow, status: st.RunStatus,
                     node_id: str) -> str:
    """Why the ledger does not show `node_id`'s inputs ready, or "".

    Ready is what the scheduler's fold calls ready (`state.ready_nodes`):
    every node `node_id` depends on has succeeded in `status` — a gate or a
    pause once the ledger shows it passed (`gate.passed`, `pause.passed`),
    which `run approve`, `run answer`, `run resume`, and settlement record
    with no agent as soon as its approval or answer finds its inputs — and
    every input it consumes is on the record now, so an output a repair
    withdrew does not count. Nothing else is read: the script's `args`,
    `completed` above all, never make a node ready (Harness LLD §2.9.3).
    """
    waiting = [f"{dep} ({status.nodes[dep].state})"
               for dep in workflow.dependencies(node_id)
               if status.nodes[dep].state != "succeeded"]
    missing = [name for name in workflow.node(node_id).inputs
               if name not in status.artifacts]
    if waiting:
        why = (f"depends on {', '.join(waiting)}, which the ledger does not "
               "show succeeded (a gate or a pause counts once it has passed)")
    elif missing:
        why = f"consumes {', '.join(missing)}, which the ledger does not hold"
    else:
        return ""
    return (f"{INPUTS_NOT_READY}: node {node_id!r} {why}; no attempt of it "
            "starts until the ledger shows its inputs ready, whatever the "
            "run's args say")


# ---------------------------------------------------------------------------
# Settlement — the runner's decisions, taken from the ledger
# ---------------------------------------------------------------------------


@dataclass
class _Ctx:
    ledger: led.Ledger
    run_id: str
    workflow: Workflow
    root: Path

    def status(self) -> st.RunStatus:
        return st.fold(st.start_run(self.workflow, self.run_id),
                       [e.to_dict() for e in self.ledger.events(self.run_id)])

    def status_and_events(self) -> tuple[st.RunStatus, list[led.Event]]:
        events = self.ledger.events(self.run_id)
        return st.fold(st.start_run(self.workflow, self.run_id),
                       [e.to_dict() for e in events]), events

    def record(self, event_type: str, payload: dict, *, key: str | None = None,
               node_id: str | None = None, attempt: int | None = None,
               run_state: str | None = None) -> bool:
        """Append once; False when `key` was already recorded. The operator
        is told when the run waits or ends (Task 113.4), once per event."""
        try:
            self.ledger.append(self.run_id, event_type, payload,
                               node_id=node_id, attempt=attempt,
                               idempotency_key=key, run_state=run_state)
        except led.LedgerError:
            if key and self.ledger.has_key(self.run_id, key):
                return False
            raise
        if event_type in notify.EVENTS:
            notify.send(self.root, self.ledger, self.run_id, event_type, payload)
        return True


def settle(ledger: led.Ledger, run_id: str, workflow: Workflow, root: Path,
           node_id: str, attempt: int, outcome: str, reason: str,
           result: Any, *, classify_as: str | None = None) -> None:
    """Everything the runner does after an attempt's terminal event.

    Called by the hook right after it records `node.succeeded` or
    `node.failed` for an attempt of a compiled run, so the next attempt the
    script asks for is one the ledger will bind. `classify_as`, when given,
    is the reason the failure is classified by (Task 137: the recorded
    reason may carry a note that must not change the schedule).
    """
    ctx = _Ctx(ledger, run_id, workflow, root)
    if outcome == "succeeded":
        _publish(ctx, node_id, result if isinstance(result, dict) else {})
    else:
        _fail(ctx, node_id, attempt, reason,
              reason if classify_as is None else classify_as)
    advance(ctx)


def _publish(ctx: _Ctx, node_id: str, result: dict[str, Any]) -> None:
    """Store each output by content and record it once (runner `_publish`)."""
    from aidlc.cli.orchestration import artifacts as art

    node = ctx.workflow.node(node_id)
    repairs = ctx.status().nodes[node_id].repairs
    store = art.store_for(ctx.root, ctx.run_id)
    for name in node.outputs:
        key = f"artifact:{ctx.run_id}:{node_id}:{name}"
        if repairs:
            key += f":repair-{repairs}"
        if ctx.ledger.has_key(ctx.run_id, key):
            continue
        # The store locks its own index across processes (Task 85):
        # parallel hook processes, `run approve`, and runner threads all
        # write here.
        ref = store.write(name, canonical(output_value(result, name)),
                          type="json", producer=node_id)
        blob = store.blobs / ref.digest
        try:
            path = blob.relative_to(ctx.root).as_posix()
        except ValueError:
            path = blob.as_posix()
        ctx.record("artifact.written",
                   {"node": node_id, "name": name, "digest": ref.digest,
                    "path": path, "type": ref.type, "size": ref.size,
                    "version": ref.version, "actor": ACTOR},
                   key=key, node_id=node_id)


def _fail(ctx: _Ctx, node_id: str, attempt: int, reason: str,
          classify_as: str) -> None:
    """Repair, retry, or exhaust — `Runner._fail` over the ledger."""
    status = ctx.status()
    failure_class = sch.classify(classify_as)
    producer = sch.repair_target(ctx.workflow, node_id)
    if producer and failure_class in sch.REPAIRABLE:
        decision = sch.should_repair(ctx.workflow, status, node_id, producer)
        if not decision.retry:
            _exhaust(ctx, node_id, decision.reason, reason, ran_out=True)
            return
        if status.nodes[producer].state == "succeeded":
            ctx.record("node.repair_requested",
                       {"node": producer, "verifier": node_id,
                        "failure": {"node": node_id, "attempt": attempt,
                                    "reason": reason,
                                    "failure_class": failure_class},
                        "reason": decision.reason, "actor": ACTOR},
                       key=f"settle:repair:{producer}:{node_id}:{attempt}",
                       node_id=producer)
        ctx.record("node.retrying",
                   {"node": node_id,
                    "reason": f"waiting for {producer} to repair: "
                              f"{decision.reason}",
                    "delay_seconds": 0, "actor": ACTOR},
                   key=f"settle:retry:{node_id}:{attempt}", node_id=node_id)
        return

    decision = sch.should_retry(ctx.workflow, status, node_id, reason,
                                explicit=failure_class)
    if decision.retry:
        # No backoff: the script has no clock. The next wave is the delay.
        ctx.record("node.retrying",
                   {"node": node_id, "reason": decision.reason,
                    "delay_seconds": 0, "actor": ACTOR},
                   key=f"settle:retry:{node_id}:{attempt}", node_id=node_id)
        return
    ran_out = (decision.failure_class in sch.RETRYABLE
               and status.nodes[node_id].attempt_count
               >= ctx.workflow.budget("max_attempts_per_node", node_id))
    _exhaust(ctx, node_id, decision.reason, reason, ran_out=ran_out)


def _exhaust(ctx: _Ctx, node_id: str, why: str, last_failure: str, *,
             ran_out: bool) -> None:
    recorded = ctx.record(
        "node.budget_exhausted",
        {"node": node_id,
         "reason": f"{why}; last failure: {last_failure}" if last_failure
                   else why,
         "last_failure": last_failure, "actor": ACTOR},
        key=f"settle:exhaust:{node_id}", node_id=node_id)
    if recorded and ran_out:
        ctx.record("budget.exhausted",
                   {"scope": "node", "node": node_id,
                    "budget": "max_attempts_per_node",
                    "observed": ctx.status().nodes[node_id].attempt_count,
                    "ceiling": ctx.workflow.budget("max_attempts_per_node",
                                                   node_id),
                    "reason": why, "last_failure": last_failure},
                   node_id=node_id)


def _limits(workflow: Workflow) -> dict[str, int]:
    """The workflow's budgets, as `scheduler.plan` normalizes them."""
    return bud.normalize({
        name: workflow.budget(name)
        for name in ("max_attempts_per_node", "max_concurrent_nodes",
                     "max_wall_clock_seconds")})


def advance(ctx: _Ctx) -> None:
    """Pass approved gates, then finish the run or pause it for approval,
    when `plan` says so.

    The wall clock is the ledger's (Task 115): `Usage` is seeded with the
    run's active intervals so far, so the budget counts every session and
    no wait for a human. Once it is spent, a run-scoped `budget.exhausted`
    is recorded here — the hook binds nothing new after it — and the run
    ends `budget_exhausted` when nothing is still running.
    """
    from aidlc.cli.orchestration import gates

    limits = _limits(ctx.workflow)
    while True:
        status, events = ctx.status_and_events()
        if status.terminal:
            return
        running = sch.running_nodes(status)
        usage = bud.Usage(attempts={n: s.attempt_count
                                    for n, s in status.nodes.items()
                                    if s.attempts},
                          prior_seconds=float(bud.consumed_seconds(events)))
        plan = sch.plan(ctx.workflow, status, usage, limits)
        clock = bud.check_wall_clock(limits, usage)
        if not clock.allowed and not status.exhausted:
            ctx.record("budget.exhausted",
                       {"scope": "run", "budget": clock.limit,
                        "observed": clock.observed, "ceiling": clock.ceiling,
                        "reason": clock.reason, "actor": ACTOR},
                       key="settle:exhausted:wall-clock")
        if not plan.pass_gates:
            break
        # A gate approved before it was reached passes as soon as its
        # inputs exist (Task 85): the script passes it from `args` at the
        # same point, so the ledger must already show it done.
        if not gates.pass_ready_gates(ctx.ledger, ctx.root, ctx.run_id,
                                      ctx.workflow, actor=ACTOR):
            return
    if plan.terminal:
        if running:
            return
        if ctx.record("run.finished",
                      {"state": plan.terminal, "reason": plan.detail,
                       "actor": ACTOR},
                      key="settle:finished", run_state=plan.terminal):
            release_marker(ctx.root, ctx.run_id)
            _release_workspaces(ctx, succeeded=plan.terminal == "succeeded")
        return
    if plan.admit or running or not plan.defer:
        return
    if all(sch.awaiting_human(d) for d in plan.defer):
        _pause_for_approval(ctx, plan, status)


def _release_workspaces(ctx: _Ctx, *, succeeded: bool) -> None:
    """Task 93: after a success, remove the integration checkout (its
    branch is the run's result, for a human to merge). Harness worktrees
    are the harness's to remove: the hook restores each clean one at its
    close (`harness_workspace.restore`), and failed attempts' stay as
    evidence. A checkout that cannot be removed yet is recorded, never
    fatal: the run is already over."""
    from aidlc.cli.orchestration import harness_workspace as hw

    events = ctx.ledger.events(ctx.run_id)
    if requested(events).get("isolation") != hw.ISOLATION:
        return
    try:
        start = next((e.payload for e in events
                      if e.type == "workspace.prepared"
                      and e.payload.get("mode") == "integration"), {})
        trusted = start.get("integration_git_config")
        kept = hw.release(ctx.root, ctx.run_id, succeeded=succeeded,
                          trusted_integration=trusted
                          if isinstance(trusted, list) else None)
    except Exception as exc:        # never fail a finished run
        kept = [f"release failed: {exc}"]
    ctx.record("workspace.released",
               {"integration_branch": hw.integration_branch(ctx.run_id),
                "integration_removed": succeeded and not any(
                    hw.INTEGRATION in k for k in kept),
                "kept": kept, "actor": ACTOR},
               key="settle:released")


def _pause_for_approval(ctx: _Ctx, plan: sch.Plan,
                        status: st.RunStatus) -> None:
    """Block each approval node and ask for it once, and put each pause's
    question once (`Runner._pause`, Task 113)."""
    from aidlc.cli.orchestration import gates

    reasons: list[str] = []
    for deferral in plan.defer:
        node_id = deferral.node_id
        node = status.nodes[node_id]
        reasons.append(f"{node_id}: {deferral.reason}")
        if node.state == "blocked_on_approval" or node.approved:
            continue
        kind = ctx.workflow.node(node_id).approval
        if node.state in ("pending", "failed"):
            ctx.record("node.ready", {"node": node_id},
                       key=f"settle:ready:{node_id}:{status.seq}",
                       node_id=node_id)
        if deferral.reason == sch.AWAITING_ANSWER:
            asked = gates.read_question(ctx.root, ctx.run_id,
                                        ctx.workflow.node(node_id))
            problem = gates.question_problem(asked)
            if problem is None:
                ctx.record("question.asked",
                           {"node": node_id, "question": asked["question"],
                            "options": list(asked["options"]),
                            "answer": f"aidlc run answer {ctx.run_id} {node_id} "
                                      "--choice <option>"},
                           key=f"settle:question:{node_id}", node_id=node_id)
            ctx.record("node.blocked",
                       {"node": node_id, "reason": sch.AWAITING_ANSWER if problem is None
                        else f"cannot ask: {problem}"},
                       key=f"settle:blocked:{node_id}", node_id=node_id)
            continue
        ctx.record("approval.requested",
                   {"node": node_id, "approval": kind,
                    "grant": f"aidlc run approve {ctx.run_id} {node_id}"},
                   key=f"settle:approval:{node_id}", node_id=node_id)
        ctx.record("node.blocked",
                   {"node": node_id, "reason": f"awaiting {kind} approval"},
                   key=f"settle:blocked:{node_id}", node_id=node_id)
    if ctx.status().state == "running":
        ctx.record("run.paused", {"reason": "; ".join(reasons)},
                   run_state="paused")


def release_marker(root: Path, run_id: str) -> None:
    """Remove this run's active marker (`aidlc/.runs/<run>/active`, and the
    pre-Task 115 `aidlc/.runs/active` when it names this run). Every other
    run's marker is left alone."""
    try:
        led.clear_active_run(root, run_id)
    except led.LedgerError:
        return


# ---------------------------------------------------------------------------
# Start and resume (`aidlc run start|resume --engine claude-code`)
# ---------------------------------------------------------------------------


@dataclass
class Launch:
    """What the run skill hands to the Workflow tool."""
    run_id: str
    workflow: str                 # the saved workflow's name, aidlc-<id>
    args: dict[str, Any]
    resume_from: str = ""         # the harness's run id to resume, if known
    notes: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"run_id": self.run_id,
                               "workflow": self.workflow, "args": self.args}
        if self.resume_from:
            out["resumeFromRunId"] = self.resume_from
        if self.notes:
            out["notes"] = list(self.notes)
        return out


def preflight(root: Path, workflow: Workflow) -> tuple[Any, list[str]]:
    """(compiled script, problems) — what must hold before a run starts.

    The saved workflow must be current byte for byte (the runtime refuses a
    CRLF script, and a stale one would dispatch a graph the ledger does not
    hold); every routed agent must be rendered; the policy hooks must be
    wired. Anything rendered now is invisible to the session that is already
    running (agent and workflow registries are session-start snapshots), so
    every problem ends in "start a new session".
    """
    from aidlc.cli import claude_settings as cs
    from aidlc.cli.orchestration import compile_claude as cc

    problems: list[str] = []
    try:
        compiled = cc.compile_workflow(root, workflow)
    except cc.UnsafeWorkflow as exc:            # Task 93: no render fixes it
        return None, [str(exc)]
    except cc.CompileError as exc:
        return None, [f"workflow {workflow.id!r} does not compile: {exc}"]
    path = root / compiled.rel
    try:
        on_disk = path.read_bytes() if path.is_file() else None
    except OSError:
        on_disk = None
    if on_disk is None:
        problems.append(f"{compiled.rel} is not rendered")
    elif b"\r" in on_disk:
        problems.append(f"{compiled.rel} has CRLF line endings, which the "
                        "Workflow runtime refuses; re-render it and add "
                        "`.claude/workflows/*.js text eol=lf` to .gitattributes")
    elif on_disk != compiled.content.encode("utf-8"):
        problems.append(f"{compiled.rel} is stale (the workflow, registry, or "
                        "compiler changed since it was rendered)")
    for agent in sorted(set(compiled.agents.values())):
        rel = f".claude/agents/aidlc-{agent}.md"
        if not (root / rel).is_file():
            problems.append(f"{rel} is not rendered")
    try:
        if cs.render_file(cs.default_settings_path(root), write=False).changed:
            problems.append(".claude/settings.json does not wire the AIDLC "
                            "policy hooks")
    except cs.SettingsError as exc:
        problems.append(f".claude/settings.json cannot be checked: {exc}")
    return compiled, problems


FIX_HINT = ("Run `python aidlc/cli agents render --adapter claude-code --native "
            "--apply` and `python aidlc/cli workflows render --target "
            "claude-code --apply`, then start a NEW Claude Code session "
            "(rendered agents and saved workflows are only discovered at "
            "session start) and run /aidlc-run again.")


def _context_manifests(root: Path, workflow: Workflow,
                       agents: dict[str, str]) -> dict[str, list[str]]:
    """Per node: the authorized paths and digests context assembly selects.

    No content (Harness LLD §3.2): the agent reads what it needs itself, and
    the hook judges each read. A node whose context cannot be assembled
    gets an empty manifest and a note in its prompt rather than failing the
    start — the agent can still read inside its policy.
    """
    from aidlc.cli.agents import context as ctx
    from aidlc.cli.agents import packs as pk
    from aidlc.cli.agents import registry as reg

    try:
        registry = reg.load_registry(root)
        packs = pk.load_packs(root)
    except (reg.RegistryError, pk.PackError):
        return {}
    out: dict[str, list[str]] = {}
    for node in workflow.nodes:
        spec = registry.get(agents.get(node.id, ""))
        if spec is None:            # a gate has no agent and no context
            continue
        try:
            resolution = pk.resolve_for(spec, packs)
            bundle = ctx.assemble(root, spec, packs=resolution.packs,
                                  selectors=node.write_scope, artifacts=(),
                                  with_content=False)
        except (ctx.ContextError, pk.PackError, OSError):
            continue
        out[node.id] = [f"{e.path} sha256:{e.digest[:16]}"
                        for e in bundle.included]
    return out


def _record_start(root: Path, workflow: Workflow, run_id: str, *, actor: str,
                  reason: str, task: str, compiled: Any, integration: Any,
                  trusted: tuple[str, ...],
                  trusted_integration: tuple[str, ...],
                  ungated: bool = False) -> None:
    """Create the run in the ledger: requested, started, its integration
    checkout with the trusted git configuration, and the first settlement
    (a run may start at a gate)."""
    from aidlc.cli.orchestration import harness_workspace as hw

    with led.open_ledger(root, run_id) as ledger:
        ledger.create_run(run_id, workflow.id, workflow.version)
        requested: dict[str, Any] = {"actor": actor, "reason": reason, "task": task,
                     "engine": ENGINE, "script": compiled.rel,
                     "workflow_digest": compiled.digest,
                     "isolation": hw.ISOLATION,
                     # Task 115: what this run writes, for the overlap check
                     # every later `run start` and `run resume` makes.
                     "write_scope": led.workflow_scope(workflow)}
        started: dict[str, Any] = {"workflow": workflow.id,
                                   "version": workflow.version, "engine": ENGINE}
        if ungated:   # ADR-008 decision 5: no approved task (Task 113)
            requested["ungated"] = started["ungated"] = True
        ledger.append(run_id, "run.requested", requested)
        ledger.append(run_id, "run.started", started, run_state="running")
        ledger.append(run_id, "workspace.prepared",
                      {"node": None, "mode": "integration",
                       "path": str(integration.path),
                       "branch": integration.branch,
                       "base": integration.base_commit,
                       # The command-executing git configuration every
                       # arm and close is checked against (Task 93 review).
                       "git_config": list(trusted),
                       # ... and as git sees it from the integration
                       # checkout, where the hook commits and cherry-picks.
                       "integration_git_config": list(trusted_integration),
                       "actor": ACTOR})
        # A run that starts at a gate waits for it on the record, as the
        # runner's first tick does: no agent will run, so no hook would.
        advance(_Ctx(ledger, run_id, workflow, root))


def start(root: Path, workflow: Workflow, *, run_id: str, actor: str,
          reason: str, task: str, ungated: bool = False) -> Launch:
    """Create the run, arm it, write its active marker, return the launch.

    Other runs may be active (Task 115): each has its own marker, and the
    hook routes every event to its run. Whether this run's write scope
    overlaps an active one's is asked by `aidlc run start` before this is
    called, and decided here: under the project's admission lock, held from
    that check to the run's `run.requested`, so two starts launched together
    cannot both pass (`OverlapRefused`, creating nothing).
    """
    compiled, problems = preflight(root, workflow)
    if problems:
        raise HarnessRunError("the claude-code engine is not set up for "
                              f"{workflow.id!r}: " + "; ".join(problems)
                              + ". " + FIX_HINT)
    assert compiled is not None
    from aidlc.cli.orchestration import harness_workspace as hw
    from aidlc.cli.orchestration import workspaces as ws

    # Task 93: every agent's harness worktree is reset to this checkout's
    # tip and every writer integrated onto it (ADR-006). Created before the
    # run exists, so a project that cannot have one starts nothing.
    try:
        trusted = hw.exec_config(root)
        integration = hw.create_integration(root, run_id)
    except (hw.HarnessWorkspaceError, ws.WorkspaceError) as exc:
        raise HarnessRunError(f"cannot start {run_id}: {exc}") from exc
    try:
        trusted_integration = hw.exec_config(integration.path)
    except hw.HarnessWorkspaceError as exc:
        with contextlib.suppress(Exception):
            ws.remove(root, led.runs_dir(root) / run_id, integration, force=True)
        raise HarnessRunError(f"cannot start {run_id}: {exc}") from exc
    try:
        with led.admission_lock(root):
            refusal = led.start_refusal(root, workflow, exclude=run_id)
            if refusal:
                raise OverlapRefused(refusal)
            _record_start(root, workflow, run_id, actor=actor, reason=reason,
                          task=task, compiled=compiled,
                          integration=integration, trusted=trusted,
                          trusted_integration=trusted_integration,
                          ungated=ungated)
    except BaseException:
        # No run exists, so nothing would ever release its checkout: undo
        # it, so the same run id can be started again.
        with contextlib.suppress(Exception):
            ws.remove(root, led.runs_dir(root) / run_id, integration, force=True)
        raise
    key = new_key(root, run_id)
    stored = {"run_id": run_id, "digest": compiled.digest,
              "context": _context_manifests(root, workflow, compiled.agents)}
    args_path = led.runs_dir(root) / run_id / ARGS_FILENAME
    atomic_write_text(args_path, json.dumps(stored, indent=2, sort_keys=True) + "\n",
                         encoding="utf-8")
    led.write_active_run(root, run_id)
    return Launch(run_id, compiled.name,
                  {**stored, "key": key, "approved": [], "abandoned": {}})


def resume(root: Path, run_id: str, *, actor: str, reason: str,
           harness_run: str = "") -> Launch:
    """Continue a compiled run from its ledger.

    Attempts the hook started and never closed belong to a harness session
    that ended; they are abandoned — and still count, as in `Runner.recover`
    — so the script's next attempt of that node is one the hook will bind.
    Granted approvals and abandoned attempts go to the script in `args`;
    everything else is the same `args` the run started with, so the
    harness's resume cache replays every completed agent.

    Before anything is recorded or its marker rewritten, the run re-checks
    that no other active run writes where it writes (Task 115): a paused run
    never resumes into an overlapping one. The check, the resume note,
    `run.resumed`, and the marker are one step under the project's
    admission lock (`ledger.admission_lock`); nothing here runs a node.
    """
    with led.admission_lock(root):
        return _resume(root, run_id, actor=actor, reason=reason,
                       harness_run=harness_run)


def _resume(root: Path, run_id: str, *, actor: str, reason: str,
            harness_run: str) -> Launch:
    """`resume`, under the admission lock."""
    from aidlc.cli.orchestration import compile_claude as cc
    from aidlc.cli.orchestration import schema as sc

    with led.open_ledger(root, run_id, create=False) as ledger:
        row = ledger.run_row(run_id)
        if row is None:
            raise HarnessRunError(f"no run {run_id!r}")
        events = ledger.events(run_id)
        if not is_engine_run(events):
            raise HarnessRunError(
                f"run {run_id} was not started by the claude-code engine; "
                f"resume it with `python aidlc/cli run resume {run_id}`")
        workflow = sc.load_workflows(root).get(row["workflow_id"])
        if workflow is None:
            raise HarnessRunError(f"workflow {row['workflow_id']!r} is no "
                                  "longer declared")
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in events])
        if status.terminal:
            raise HarnessRunError(f"run {run_id} is already {status.state}; "
                                  "there is nothing to resume")
        refusal = led.resume_refusal(root, run_id, workflow=workflow)
        if refusal:
            raise HarnessRunError(f"cannot resume {run_id}: {refusal}")
        compiled, problems = preflight(root, workflow)
        if compiled is None:
            raise HarnessRunError(f"cannot resume {run_id}: "
                                  + "; ".join(problems))
        if compiled is not None and compiled.digest != \
                requested(events).get("workflow_digest"):
            problems.append("the workflow or its routing changed since the "
                            "run started, so the saved script no longer "
                            "matches this run's graph")
        if problems:
            raise HarnessRunError(f"cannot resume {run_id}: "
                                  + "; ".join(problems) + ". " + FIX_HINT)
        ledger.append(run_id, "note",
                      {"note": "resume requested", "actor": actor,
                       "reason": reason, "engine": ENGINE})
        for node_id, node in sorted(status.nodes.items()):
            last = node.attempts[-1] if node.attempts else None
            if node.state == "running" and last is not None \
                    and last.state == "running":
                ledger.append(run_id, "node.abandoned",
                              {"node": node_id, "attempt": last.number,
                               "reason": "the harness session running it "
                                         f"ended; resumed by {actor}"},
                              node_id=node_id, attempt=last.number)
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        if status.state == "paused":
            ledger.append(run_id, "run.resumed", {"from": "paused"},
                          run_state="running")
        # Settle the run from the record before the script runs, exactly
        # as the AIDLC runner plans its first tick after `run.resumed`
        # (Task 85): pass any approved gate whose inputs exist (the script
        # passes it from `args.approved`, and the hook binds the nodes after
        # it only if the ledger agrees), then finish the run if nothing is
        # left — a final gate `run approve` already passed is the common
        # case — or pause it again for an approval still missing. Whether
        # this call passed a gate itself does not matter: `run approve` may
        # have passed it. If the run finishes here, the marker is released
        # and the script replays to the same end.
        advance(_Ctx(ledger, run_id, workflow, root))
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        recorded = ""
        for event in ledger.events_of_type(run_id, ("run.checkpointed",)):
            value = str(event.payload.get("harness_run") or "")
            if HARNESS_RUN_RE.match(value):
                recorded = value
        # The script passes an answered pause from `args.answers` (Task 113);
        # the first answer stands, as `run answer` keeps it.
        answers: dict[str, str] = {}
        for event in ledger.events_of_type(run_id, ("question.answered",)):
            node_id = str(event.payload.get("node") or "")
            if node_id and node_id not in answers:
                answers[node_id] = str(event.payload.get("choice") or "")
    key = read_key(root, run_id)
    args_path = led.runs_dir(root) / run_id / ARGS_FILENAME
    try:
        stored = json.loads(args_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HarnessRunError(f"{args_path} is unreadable: {exc}") from exc
    approved = sorted(n for n, s in status.nodes.items() if s.approved)
    abandoned = {n: [a.number for a in s.attempts if a.state == "abandoned"]
                 for n, s in sorted(status.nodes.items())
                 if any(a.state == "abandoned" for a in s.attempts)}
    if not status.terminal:
        led.write_active_run(root, run_id)
    chosen = harness_run or recorded
    notes: tuple[str, ...] = ()
    if not chosen:
        notes = ("No harness run id is recorded for this run. Pass the "
                 "Workflow runId as resumeFromRunId (see /workflows) so "
                 "completed agents replay from cache; without it they run "
                 "again, the hook refuses to re-bind finished nodes, and the "
                 "script stops.",)
    return Launch(run_id, cc.script_name(workflow.id),
                  {**stored, "key": key, "approved": approved,
                   "abandoned": abandoned,
                   **({"answers": answers} if answers else {})},
                  resume_from=chosen, notes=notes)


__all__ = [
    "ARGS_FILENAME", "ENGINE", "FIX_HINT", "KEY_FILENAME",
    "NODE_RESULT_SCHEMA", "RECEIPT_PREFIX",
    "HarnessRunError", "Launch", "OverlapRefused",
    "advance", "armed_notice", "canonical", "digest", "integration_subject",
    "is_engine_run", "key_path", "new_key", "output_value", "preflight",
    "read_key", "receipt", "receipt_message", "release_marker", "requested",
    "resume", "run_task", "settle", "start", "task_prefix", "unarmed_reason",
]
