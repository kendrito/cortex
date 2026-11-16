"""The local orchestration loop — claim, route, equip, invoke, record, recover.

One tick: ask the scheduler what to admit, claim it, hand it to a worker
thread, record what happened. Repeat until the run reaches a terminal state.

The whole design question is *where the record is written relative to the
effect*, because that ordering is what a crash tests:

**Record the claim before invoking.** A crash after the invocation but before
the claim would leave an effect nobody knows about, and the resumed run would
do it again. Recording first can only ever leave a claim with no effect, which
is recoverable — the attempt is visibly abandoned.

**A claim carries a heartbeat, and the heartbeat beats.** Restart has to tell
four states apart: completed, actively running elsewhere, expired, and
uncertain. A timer thread refreshes the claim while the worker runs, so "still
running" and "died mid-attempt" stop looking identical: a resumed run abandons
an expired claim — the attempt still counts — and re-admits the node.

**Idempotency keys gate external effects.** The ledger refuses a key it has
already seen, so replaying an invocation cannot repeat its effect. That refusal
is the mechanism; everything else here is bookkeeping around it.

Each node is equipped by the modules that govern it, in this order, and each
step leaves a record:

    route      routing.route_node      -> node.routed       (who, and why)
    grant      policy.from_spec        -> policy.denied     (tools, never more)
    isolate    workspaces + ownership  -> workspace.prepared
    assemble   agents.context          -> context.assembled (what it was shown)
    invoke     the executor            -> node.heartbeat    (while it runs)
    verify     ownership.verify_writes -> policy.denied     (what it touched)
    integrate  workspaces.integrate    -> workspace.integrated
    publish    ArtifactStore + Mailbox -> artifact.written, message.sent

**Staffing is checked before anything runs.** A node no agent can serve fails
the run at the start, not at step four with steps one to three already spent.

**Writers are isolated; readers see what the run integrated.** A node with a
write scope gets its own worktree and a scope lock. A read-only node runs in
place until the run has an integration checkout; from then on it gets a
checkout of the integration tip (`mode: snapshot`, Task 91) — a verifier
that re-ran the tests in the project root examined the code the run started
from, never the repair it was checking. The snapshot is the reader's own: a
concurrent integration cannot change the files under it, and anything it
writes is found by the same write-set check as a writer's (`policy.denied`,
`node-read-only`), fails the node, and stays in the snapshot as evidence —
never on the integration branch. An unchanged snapshot is removed.

**Admitted nodes run concurrently, up to `max_concurrent_nodes`** (Task 71).
The coordinating thread plans, claims, and starts each node — so the claim is
on the record before a worker exists — and a bounded pool of worker threads
does the rest. Each worker thread opens its own ledger connection; SQLite
serializes the appends, so `seq` stays a total order. Git plumbing (worktree
creation, integration, removal) is serialized behind one lock because every
worktree shares the repository's refs and object database; the model or
executor work, which is where the time goes, runs in parallel. Overlapping
write scopes never run together: the scheduler serializes them first.

**A failure goes back to the node that can fix it** (Runtime LLD §8). A failed
verifier routes its failure to the producer of what it checked, with the
failure attached; the verifier waits for the repaired output. A repair
attempt may not write test paths unless the task carries a
`## Test Modification:` block — a loop that can edit its own oracle
terminates for the wrong reason.

**A gate is never run** (Task 85). A `kind: gate` node is staffed by nobody
and invoked on no executor: the run pauses for its approval, and once
`aidlc run approve` has recorded one the gate is completed from the record
(`gates.pass_ready_gates`) — by `run approve` itself, or on the next tick.

**The package (Task 121).** One module per concern, each a mixin of
`Runner`, which this module assembles and drives:

    claims.py       the record (`_record`, `_apply`), claims, heartbeats,
                    recovery
    checkpoints.py  pauses, approvals, questions, gates
    budget.py       spend from the ledger, ceilings, backoff
    workspace.py    scope locks, worktrees, snapshots, the integration
                    checkout
    attempts.py     staffing, grants, and one attempt end to end
    integrate.py    verify and apply writes, publish, settle, repair

Every name the module `runner.py` defined is importable from here, private
ones included, for one release (see CHANGELOG). `_within` is read from here
when it is used, so setting it on this package takes effect.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3, §5-§8,
docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §5,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §3.5

Verifies: REQ-AIDLC-011, REQ-AIDLC-012, REQ-AIDLC-013, REQ-AIDLC-014,
REQ-AIDLC-015, REQ-AIDLC-016, REQ-AIDLC-017, REQ-AIDLC-019, REQ-AIDLC-031
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.agents import packs as pk
from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.executors.base import Executor
from aidlc.cli.orchestration import artifacts as art
from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import ledger as led
from aidlc.cli.orchestration import mailbox as mb
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.runner.attempts import (
    TOOL_OPERATIONS,
    AttemptsMixin,
    Grant,
    _listing,
    _routed_payload,
    grants,
)
from aidlc.cli.orchestration.runner.checkpoints import CheckpointsMixin
from aidlc.cli.orchestration.runner.claims import (
    CLAIM_TTL_SECONDS,
    HEARTBEATS_PER_TTL,
    Claim,
    ClaimState,
    _Heartbeat,
    _now,
    _within,
)
from aidlc.cli.orchestration.runner.integrate import (
    TEST_MODIFICATION_HEADING,
    TEST_PATHS,
    _output_for,
    _relative,
    allows_test_modification,
)
from aidlc.cli.orchestration.runner.workspace import (
    INTEGRATION_WORKSPACE,
    Isolation,
    _attempt_name,
    _Refusal,
    _same_directory,
)
from aidlc.cli.orchestration.schema import Workflow


class RunnerError(RuntimeError):
    """Raised when a run cannot be staffed or equipped as asked."""


@dataclass
class RunOutcome:
    run_id: str
    state: str
    detail: str = ""
    ticks: int = 0
    invocations: int = 0
    events: int = 0
    degradations: list[str] = field(default_factory=list)
    integration_branch: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id, "state": self.state, "detail": self.detail,
            "ticks": self.ticks, "invocations": self.invocations,
            "events": self.events, "degradations": self.degradations,
            "integration_branch": self.integration_branch,
        }


class Runner(AttemptsMixin, CheckpointsMixin):
    """Drives one run to a terminal state.

    One coordinating thread and a pool of at most `max_concurrent_nodes`
    workers. The coordinator owns every scheduling decision and the claim
    that precedes each attempt; workers own everything from routing to
    settling one attempt. Shared state has exactly one lock per concern —
    usage, git, the artifact index, scope locks, repair routing — and none is
    held while an executor runs.

    The behaviour lives in mixins, one per concern (see the package
    docstring); this class sets the state they share and runs the loop.
    """

    def __init__(self, root: Path, workflow: Workflow, executor: Executor, *,
                 run_id: str, ledger: led.Ledger | None = None,
                 limits: dict[str, int] | None = None,
                 clock=time.monotonic,
                 sleep: Callable[[float], None] = time.sleep,
                 registry: dict[str, AgentSpec] | None = None,
                 packs: dict[str, pk.Pack] | None = None,
                 isolation: Isolation = "auto",
                 claim_ttl_seconds: float = CLAIM_TTL_SECONDS,
                 heartbeat_seconds: float | None = None,
                 task: Path | None = None) -> None:
        self.root = root
        self.workflow = workflow
        self.executor = executor
        self.run_id = run_id
        self.clock = clock
        self._sleep = sleep
        self.limits = limits or bud.normalize({
            "max_attempts_per_node": workflow.budget("max_attempts_per_node"),
            "max_concurrent_nodes": workflow.budget("max_concurrent_nodes"),
            "max_wall_clock_seconds": workflow.budget("max_wall_clock_seconds"),
        })
        self._owns_ledger = ledger is None
        self._ledger = ledger or led.open_ledger(root, run_id)
        self.usage = bud.Usage()

        self.run_root = led.runs_dir(root) / run_id
        self.store = art.store_for(root, run_id)
        self._mailbox = mb.Mailbox(self._ledger, run_id, workflow)
        if isolation not in ("auto", "worktree", "in-place"):
            raise RunnerError(f"unknown isolation mode {isolation!r}")
        self.isolation = isolation
        self.claim_ttl_seconds = claim_ttl_seconds
        self.heartbeat_seconds = (
            heartbeat_seconds if heartbeat_seconds is not None
            else max(claim_ttl_seconds / HEARTBEATS_PER_TTL, 1.0))
        self.task = Path(task) if task else None

        # Resolved once per run, lazily: constructing a Runner to inspect
        # claims must not require a loadable registry.
        self._registry = registry
        self._packs = packs
        self._assignments = None
        self._mode = None
        self._mode_reason = ""
        self._integration = None
        self._degradation_noted = False

        # Concurrency (Task 71). A worker thread's ledger and mailbox live in
        # thread-local storage; the coordinator uses the ones opened here.
        self._local = threading.local()
        self._state_lock = threading.Lock()     # usage, outcome, backoff
        self._git_lock = threading.RLock()      # worktrees, integration
        self._store_lock = threading.RLock()    # the artifact index
        self._scope_lock = threading.Lock()     # scope lock files
        self._repair_lock = threading.Lock()    # reopening a producer
        self._not_before = {}

    def close(self) -> None:
        if self._owns_ledger:
            self._ledger.close()

    def __enter__(self) -> Runner:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -- lifecycle ---------------------------------------------------------


    def start(self) -> st.RunStatus:
        """Bring the run to `running`, and rebuild what it has spent.

        The runner owns `pending -> running` whatever else is in the log:
        `aidlc run start` records `run.requested` before the runner exists,
        and keying `run.started` on an empty log skipped it for every
        CLI-started run. A paused run is resumed on the record.

        A run that is resumed — paused, waiting for approval, or left
        running by a process that died — first re-checks that no other
        active run writes where it writes (Task 115), the rule `run start`
        applies: raises `RunnerError` naming the run and its globs. The
        check and `run.resumed` are one step under the project's admission
        lock (`ledger.admission_lock`), released before any node runs.

        The wall clock continues from the ledger: `Usage.prior_seconds` is
        what the run's active intervals so far add up to (Task 115).
        """
        if self.ledger.run_row(self.run_id) is None:
            self.ledger.create_run(self.run_id, self.workflow.id,
                                   self.workflow.version)
        status = self.status()
        if status.state == "pending":
            started: dict[str, Any] = {"workflow": self.workflow.id,
                                       "version": self.workflow.version}
            # Started without an approved task (ADR-008 decision 5, Task
            # 113): `run start --allow-ungated` asked for it on the request.
            if any(e.payload.get("ungated") for e in self.ledger.events_of_type(
                    self.run_id, ("run.requested",))):
                started["ungated"] = True
            self._record("run.started", started, run_state="running")
        elif not status.terminal:
            with led.admission_lock(self.root):
                refusal = led.resume_refusal(self.root, self.run_id,
                                             workflow=self.workflow)
                if refusal:
                    raise RunnerError(refusal)
                if status.state in ("paused", "blocked_on_approval"):
                    self._record("run.resumed", {"from": status.state},
                                 run_state="running")
        status = self.status()
        self.usage = bud.start(self._usage_from_ledger(status),
                               now=self.clock())
        return status


    def run(self, *, max_ticks: int = 1000) -> RunOutcome:
        """Drive the run to completion. `max_ticks` is a last-resort stop.

        Every real limit lives in the budget; `max_ticks` exists so a defect
        in the loop itself cannot hang a machine. A tick is one planning
        pass: admit what may start, then wait for a worker to finish or a
        backoff to expire.
        """
        outcome = RunOutcome(self.run_id, "running")
        status = self.start()

        if status.terminal:
            # Resuming a finished run changes nothing — not even the log.
            outcome.state = status.state
            outcome.detail = status.detail
            outcome.events = len(self.ledger.events(self.run_id))
            return outcome

        problem = self._staffing_problem() or self._cost_budget_problem()
        if problem:
            # Before any node runs: discovering at step four that nothing
            # can do it wastes steps one to three and leaves partial writes.
            self._record("run.finished",
                         {"state": "failed", "reason": problem},
                         run_state="failed")
            outcome.state = "failed"
            outcome.detail = problem
            outcome.events = len(self.ledger.events(self.run_id))
            return outcome

        # A resumed run first abandons the claims of attempts that died with
        # their process, so their nodes are re-admitted rather than left
        # `running` with nobody running them.
        self.recover()

        inflight: dict[Future, str] = {}
        pool = ThreadPoolExecutor(
            max_workers=max(1, self.limits["max_concurrent_nodes"]),
            thread_name_prefix="aidlc-node")
        try:
            for _ in range(max_ticks):
                outcome.ticks += 1
                status = self._check_spend(self.status())
                plan = sch.plan(self.workflow, status, self.usage,
                                self.limits, now=self.clock())

                if plan.pass_gates:
                    # A gate runs no agent: an approved one is completed
                    # from the record, here on the coordinating thread,
                    # and the run plans again with its output present.
                    self._pass_gates()
                    continue

                if plan.terminal:
                    if inflight:
                        # Work in flight finishes and is recorded before the
                        # run is called; a result already paid for is kept.
                        self._reap(inflight)
                        continue
                    self._finish(plan, outcome)
                    break

                busy = set(inflight.values())
                admit = [a for a in plan.admit
                         if a.node_id not in busy
                         and not self._backing_off(a.node_id)]

                if not admit and not inflight:
                    delay = self._next_backoff()
                    if delay is not None:
                        self._sleep(delay)
                        continue
                    # Nothing can start and nothing of ours is running: a
                    # human gate, or a claim this runner cannot release yet.
                    # Stop rather than spin — a loop that burns ticks waiting
                    # for a human is a loop that hides the wait.
                    self._pause(plan, status, outcome)
                    break

                for admission in admit:
                    status = self._admit(admission, status)
                    future = pool.submit(self._attempt_on_worker, admission,
                                         status, outcome)
                    inflight[future] = admission.node_id
                self._reap(inflight, timeout=self._next_backoff())
            else:
                outcome.state = "failed"
                outcome.detail = f"exceeded {max_ticks} ticks without settling"
        finally:
            # Never leave a worker running un-joined, even on a defect.
            pool.shutdown(wait=True)
            # An executor that holds something for the run while this
            # process drives it (the Codex read guard, ADR-007 decision 5)
            # lets go now, whether the run finished, paused, or failed.
            release = getattr(self.executor, "release_run", None)
            if callable(release):
                try:
                    release(self.run_id)
                except Exception as exc:  # recorded; the run's state stands
                    self._note(outcome, f"executor release failed: {exc}")
                    self._record("executor.degraded",
                                 {"capability": "release_run",
                                  "fallback": str(exc)})

        outcome.events = len(self.ledger.events(self.run_id))
        return outcome

    def _reap(self, inflight: dict[Future, str], *,
              timeout: float | None = None) -> None:
        """Wait for a worker to finish (or `timeout`), and collect it.

        `result()` re-raises a worker's unexpected exception here, on the
        coordinating thread, rather than losing it in the pool.
        """
        if not inflight:
            return
        done, _ = wait(list(inflight), timeout=timeout,
                       return_when=FIRST_COMPLETED)
        for future in done:
            inflight.pop(future)
            future.result()

    def _finish(self, plan: sch.Plan, outcome: RunOutcome) -> None:
        finished = {"state": plan.terminal, "reason": plan.detail}
        if plan.terminal == "succeeded" and self._integration:
            finished["integration_branch"] = self._integration.branch
        self._record("run.finished", finished, run_state=plan.terminal)
        outcome.state = plan.terminal
        outcome.detail = plan.detail
        with self._git_lock:
            self._close_integration(outcome,
                                    succeeded=(plan.terminal == "succeeded"))
        # An executor that kept per-attempt state for repairs (the Codex
        # executor's retained homes, ADR-007 decision 3) releases it now.
        # A cleanup failure is recorded, never swallowed: those homes hold
        # copied credentials.
        settle = getattr(self.executor, "settle_run", None)
        if callable(settle):
            try:
                settle(self.run_id)
            except Exception as exc:  # recorded below; the run is already over
                self._note(outcome, f"executor cleanup failed: {exc}")
                self._record("executor.degraded",
                             {"capability": "settle_run", "fallback": str(exc)})



__all__ = [
    "CLAIM_TTL_SECONDS", "HEARTBEATS_PER_TTL", "INTEGRATION_WORKSPACE",
    "TEST_MODIFICATION_HEADING", "TEST_PATHS", "TOOL_OPERATIONS",
    "Claim", "Grant", "Isolation", "RunOutcome", "Runner", "RunnerError",
    "allows_test_modification", "grants",
]

# Every other name the module `runner.py` defined, kept importable from
# here for one release (Task 121). Not part of `__all__`.
_COMPAT = (
    ClaimState, _Heartbeat, _Refusal, _attempt_name, _listing, _now,
    _output_for, _relative, _routed_payload, _same_directory, _within,
)
