"""The DAG scheduler — readiness, admission, retry, cancellation.

Dependency readiness, not linear waves. A node runs when its inputs exist and
nothing else is holding the paths it writes.

Three rules do the work:

**Overlapping write scopes are serialized, never merged.** Computed on
normalized glob prefixes, and *conservative*: when the answer is unclear, the
scheduler assumes overlap. A false serialization costs latency; a false
parallelization costs a corrupted tree, discovered later, by someone else.

**Retry is a classification, not a reflex.** A transient failure gets another
attempt with backoff; a permanent one does not. Retrying a permanent failure
three times is three times the cost for the same answer, and it buries the
real error under two duplicates.

**Cancellation propagates without abandoning evidence.** A cancelled run marks
its nodes and stops admitting — it does not delete workspaces or truncate the
log, because the run you cancelled is the one you most want to read afterwards.

**A gate is passed, never admitted** (Task 85). A ready `kind: gate` node
waits for its human approval like any approval node; once approved it is
listed in `Plan.pass_gates` for the caller to complete from the record —
it takes no slot, no claim, and no attempt, because no agent runs it.

Fairness: among equally ready nodes, the one that has waited longest goes
first. Without it, a node that keeps losing an admission race can starve
behind a stream of newly ready siblings.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3

Verifies: REQ-AIDLC-012, REQ-AIDLC-015, REQ-AIDLC-016
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Literal

from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.schema import Workflow

# Why a failure happened, and therefore whether trying again could help.
FailureClass = Literal["transient", "permanent", "policy", "unknown"]

# Retryable classes. `unknown` is retried once — the alternative is treating
# every unclassified failure as permanent, which turns one flaky command into
# a failed run.
RETRYABLE: frozenset[str] = frozenset({"transient", "unknown"})

# Backoff, in seconds, by attempt number. Bounded and explicit rather than
# exponential-to-infinity: the attempt budget is the real limit, and a
# schedule you can read is a schedule you can reason about.
BACKOFF_SECONDS: tuple[int, ...] = (0, 2, 8, 30)


@dataclass(frozen=True)
class Admission:
    """One node the scheduler is willing to start now."""
    node_id: str
    attempt: int
    reason: str = ""


@dataclass(frozen=True)
class Deferral:
    """A ready node that is not being started, and why.

    Every deferral carries its reason so `why is nothing happening?` is
    answerable from the scheduler's output rather than by adding logging.
    """
    node_id: str
    reason: str
    blocking: tuple[str, ...] = ()


@dataclass(frozen=True)
class Plan:
    """What the scheduler decided on one tick."""
    admit: tuple[Admission, ...] = ()
    defer: tuple[Deferral, ...] = ()
    terminal: str = ""            # set when the run should stop
    detail: str = ""
    # Approved gates whose inputs exist (Task 85). The caller completes
    # them (`gates.pass_ready_gates`) and plans again before admitting
    # anything, so both engines pass a gate at the same point.
    pass_gates: tuple[str, ...] = ()

    @property
    def idle(self) -> bool:
        return not self.admit


@dataclass(frozen=True)
class RetryDecision:
    retry: bool
    delay_seconds: int = 0
    reason: str = ""
    failure_class: FailureClass = "unknown"

    def __bool__(self) -> bool:
        return self.retry


# ---------------------------------------------------------------------------
# Scope overlap
# ---------------------------------------------------------------------------


def _prefix(pattern: str) -> str:
    """The fixed directory prefix of a glob, for overlap comparison."""
    normalized = pattern.replace("\\", "/").strip("/")
    parts: list[str] = []
    for part in PurePosixPath(normalized).parts:
        if any(ch in part for ch in "*?["):
            break
        parts.append(part)
    return "/".join(parts)


def scopes_overlap(a, b) -> bool:
    """Whether two write scopes could touch the same file.

    Conservative by construction. Case-insensitive, because a scheduler that
    parallelizes `Src/**` against `src/**` is correct on Linux and corrupts a
    tree on macOS or Windows.
    """
    if not a or not b:
        return False
    for left in a:
        left_prefix = _prefix(left).lower()
        for right in b:
            right_prefix = _prefix(right).lower()
            # An empty prefix means the pattern starts with a wildcard and
            # could match anywhere. Assume it collides.
            if not left_prefix or not right_prefix:
                return True
            if (left_prefix == right_prefix
                    or left_prefix.startswith(right_prefix + "/")
                    or right_prefix.startswith(left_prefix + "/")):
                return True
    return False


def conflict_groups(workflow: Workflow) -> list[tuple[str, ...]]:
    """Writer nodes partitioned by transitive write-scope overlap (Task 76).

    Two writers share a group when `scopes_overlap` links them directly or
    through other writers — the connected components of the overlap graph,
    each in declaration order, groups ordered by their first node. A
    read-only node is in no group. Coarser than the pairwise rule `plan`
    admits by: two members need not overlap each other. The Claude Code
    workflow compiler gave each group one mutex until Task 84, which
    serialized writers that `plan` runs together; it now locks each edge
    of `overlap_edges` instead.
    """
    writers = [n.id for n in workflow.nodes if n.write_scope]
    parent = {node_id: node_id for node_id in writers}

    def find(node_id: str) -> str:
        while parent[node_id] != node_id:
            parent[node_id] = parent[parent[node_id]]
            node_id = parent[node_id]
        return node_id

    for i, left in enumerate(writers):
        for right in writers[i + 1:]:
            if scopes_overlap(workflow.node(left).write_scope,
                              workflow.node(right).write_scope):
                parent[find(right)] = find(left)
    groups: dict[str, list[str]] = {}
    for node_id in writers:
        groups.setdefault(find(node_id), []).append(node_id)
    return [tuple(members) for members in groups.values()]


def overlap_edges(workflow: Workflow) -> list[tuple[str, str]]:
    """Every pair of writers whose write scopes overlap (Task 84).

    The edges of the overlap graph, in one canonical order: each pair is
    `(earlier, later)` by declaration order, and pairs are sorted by the
    earlier node's position, then the later's. This is exactly the relation
    `plan` refuses to admit together, and nothing coarser. The Claude Code
    workflow compiler gives each edge one lock, and a node takes the locks
    of all its edges in this order, so no two nodes can each hold a lock
    the other is waiting for.
    """
    writers = [n for n in workflow.nodes if n.write_scope]
    return [(left.id, right.id)
            for i, left in enumerate(writers)
            for right in writers[i + 1:]
            if scopes_overlap(left.write_scope, right.write_scope)]


def conflicts(workflow: Workflow, node_id: str,
              running: list[str]) -> list[str]:
    """Running nodes whose write scope overlaps `node_id`'s."""
    scope = workflow.node(node_id).write_scope
    if not scope:
        return []
    return [
        other for other in running
        if other != node_id
        and scopes_overlap(scope, workflow.node(other).write_scope)
    ]


# ---------------------------------------------------------------------------
# Scheduling
# ---------------------------------------------------------------------------


def running_nodes(status: st.RunStatus) -> list[str]:
    return sorted(n.id for n in status.nodes.values() if n.state == "running")


def plan(workflow: Workflow, status: st.RunStatus, usage: bud.Usage,
         limits: dict[str, int] | None = None, *,
         now: float | None = None) -> Plan:
    """Decide what to admit on this tick.

    Pure: same workflow, state, and usage produce the same plan. That is what
    lets a scheduling decision be replayed and explained after the fact.
    """
    limits = limits or bud.normalize({
        "max_attempts_per_node": workflow.budget("max_attempts_per_node"),
        "max_concurrent_nodes": workflow.budget("max_concurrent_nodes"),
        "max_wall_clock_seconds": workflow.budget("max_wall_clock_seconds"),
    })

    if status.terminal:
        return Plan(terminal=status.state, detail="run is already terminal")

    clock = bud.check_wall_clock(limits, usage, now)
    if not clock.allowed:
        return Plan(terminal="budget_exhausted", detail=clock.reason)

    running = running_nodes(status)

    # A spent run-level budget stops admission; work already in flight is
    # left to finish, because abandoning it would lose a result already
    # paid for. The run ends once nothing is running.
    if status.exhausted:
        if running:
            return Plan(detail=f"budget exhausted ({status.exhausted}); "
                               f"waiting for {', '.join(running)}")
        return Plan(terminal="budget_exhausted", detail=status.exhausted)

    ready = st.ready_nodes(workflow, status)
    ready = [n for n in ready if status.nodes[n].state != "running"]

    if not ready and not running:
        return Plan(**_settle(workflow, status))

    admit: list[Admission] = []
    defer: list[Deferral] = []
    gates: list[str] = []
    claimed = list(running)
    slots = limits["max_concurrent_nodes"] - len(running)

    for node_id in _fair_order(workflow, status, ready):
        node = workflow.node(node_id)

        if node.is_gate and status.nodes[node_id].approved:
            gates.append(node_id)
            continue

        # A pause (Task 113) waits for its answer, then passes as a gate does.
        if node.is_pause:
            if status.nodes[node_id].approved:
                gates.append(node_id)
            else:
                defer.append(Deferral(node_id, AWAITING_ANSWER))
            continue

        if node.approval and not status.nodes[node_id].approved:
            defer.append(Deferral(node_id, f"awaiting {node.approval} approval"))
            continue

        attempt = bud.check_attempt(limits, usage, node_id)
        if not attempt.allowed:
            defer.append(Deferral(node_id, attempt.reason))
            continue

        blocking = conflicts(workflow, node_id, claimed)
        if blocking:
            defer.append(Deferral(
                node_id,
                "write scope overlaps a running node; serializing",
                tuple(blocking)))
            continue

        if slots <= 0:
            defer.append(Deferral(
                node_id,
                f"at the concurrency limit of {limits['max_concurrent_nodes']}"))
            continue

        admit.append(Admission(
            node_id, usage.attempts.get(node_id, 0) + 1,
            "inputs satisfied, scope clear"))
        claimed.append(node_id)
        slots -= 1

    if gates:
        # Passing a gate changes what is ready; admit nothing until the
        # caller has passed them and planned again.
        return Plan(defer=tuple(defer), pass_gates=tuple(gates),
                    detail=f"passing approved gate(s) {', '.join(gates)}")

    if not admit and not running:
        blocked = "; ".join(f"{d.node_id}: {d.reason}" for d in defer)
        # Waiting for a human is not exhaustion. Reporting it as
        # `budget_exhausted` would be a materially wrong diagnosis — the
        # operator would go looking for a runaway loop instead of an approval
        # request. Leave the run non-terminal and let the caller pause.
        if defer and all(awaiting_human(d) for d in defer):
            waits_on = ("approval" if all(_awaiting_approval(d) for d in defer)
                        else "a human")
            return Plan(defer=tuple(defer),
                        detail=f"waiting on {waits_on} — {blocked}")
        # Otherwise nothing can start and nothing is in flight: the run is
        # genuinely stuck, and saying so beats sitting at "in progress".
        return Plan(defer=tuple(defer), terminal="budget_exhausted",
                    detail=f"no node can be admitted — {blocked}")

    return Plan(admit=tuple(admit), defer=tuple(defer))


AWAITING_ANSWER = "awaiting an answer"


def _awaiting_approval(deferral: Deferral) -> bool:
    return "approval" in deferral.reason


def awaiting_human(deferral: Deferral) -> bool:
    """Waiting on a person — an approval or a pause's answer — not on work."""
    return _awaiting_approval(deferral) or deferral.reason == AWAITING_ANSWER


def _settle(workflow: Workflow, status: st.RunStatus) -> dict:
    """Nothing ready, nothing running: decide how the run ended."""
    states = {n.state for n in status.nodes.values()}
    if states <= {"succeeded", "skipped"}:
        return {"terminal": "succeeded", "detail": "every node completed"}
    failed = sorted(n.id for n in status.nodes.values()
                    if n.state in ("failed", "budget_exhausted"))
    if failed:
        return {"terminal": "failed",
                "detail": f"terminal failures in {failed}"}
    return {"terminal": "failed",
            "detail": "no node is ready and none is running"}


def _fair_order(workflow: Workflow, status: st.RunStatus,
                ready: list[str]) -> list[str]:
    """Longest-waiting first, then a stable tiebreak.

    Without this, a node that keeps losing an admission race starves behind a
    stream of newly ready siblings. The tiebreak is a hash rather than the
    declaration order so no node is permanently favoured by where its author
    happened to put it.
    """
    return sorted(ready, key=lambda node_id: fair_key(
        status.run_id, node_id, status.nodes[node_id].attempt_count))


def fair_key(run_id: str, node_id: str, attempts: int) -> tuple[int, str]:
    """The admission order key: more prior attempts first (it has waited
    through more ticks), then a hash of the run and node. Exported so the
    compiled Claude Code workflow orders a tick exactly like `plan`."""
    digest = hashlib.sha256(f"{run_id}:{node_id}".encode()).hexdigest()
    return (-attempts, digest)


# ---------------------------------------------------------------------------
# Retry
# ---------------------------------------------------------------------------


# Keyword markers, checked in this order; the first class with a match wins.
# Data rather than code so the Claude Code workflow compiler (Task 76) emits
# the same table into its scripts: a harness-native run must classify a
# failure exactly as this runner does, or the two engines disagree about
# whether to retry.
CLASSIFY_MARKERS: tuple[tuple[FailureClass, tuple[str, ...]], ...] = (
    ("transient", ("timeout", "timed out", "connection reset", "temporarily",
                   "rate limit", "429", "503", "unavailable", "deadlock",
                   "resource temporarily")),
    ("policy", ("permission denied", "not permitted", "forbidden", "policy",
                "unauthorized", "refused by policy", "outside its scope")),
    ("permanent", ("syntax error", "assertion", "not found", "no such file",
                   "invalid", "does not exist", "unsupported",
                   # Task 93: the hook reports a conflict by reason alone;
                   # the runner classifies its own as permanent explicitly.
                   "integration conflict")),
)


def classify(reason: str, *, explicit: FailureClass | None = None
             ) -> FailureClass:
    """Classify a failure from its reason, unless the caller already knows.

    Deliberately small and keyword-driven. A clever classifier that is wrong
    is worse than an obvious one that is sometimes unsure, because `unknown`
    has a defined behaviour and a wrong confident answer does not.
    """
    if explicit:
        return explicit
    lowered = reason.lower()
    for failure_class, markers in CLASSIFY_MARKERS:
        if any(word in lowered for word in markers):
            return failure_class
    return "unknown"


def should_retry(workflow: Workflow, status: st.RunStatus, node_id: str,
                 reason: str, *, explicit: FailureClass | None = None,
                 idempotent: bool = True) -> RetryDecision:
    """Whether to re-admit `node_id`, and after how long.

    Structured and replay-stable: same inputs, same decision, so a retry can
    be explained from the log rather than reconstructed from memory.
    """
    failure_class = classify(reason, explicit=explicit)
    attempts = status.nodes[node_id].attempt_count
    ceiling = workflow.budget("max_attempts_per_node", node_id)

    if failure_class not in RETRYABLE:
        return RetryDecision(
            False, reason=f"{failure_class} failure — another attempt would "
                          "produce the same answer and bury this one",
            failure_class=failure_class)

    if not idempotent:
        return RetryDecision(
            False, reason="the node's effects are not idempotent; retrying "
                          "could apply them twice",
            failure_class=failure_class)

    if attempts >= ceiling:
        return RetryDecision(
            False, reason=f"attempt budget exhausted ({attempts}/{ceiling})",
            failure_class=failure_class)

    delay = BACKOFF_SECONDS[min(attempts, len(BACKOFF_SECONDS) - 1)]
    return RetryDecision(
        True, delay_seconds=delay,
        reason=f"{failure_class} failure, attempt {attempts + 1} of {ceiling}",
        failure_class=failure_class)


# ---------------------------------------------------------------------------
# Repair routing (Runtime LLD §8)
# ---------------------------------------------------------------------------

# A verifier is a read-only node of one of these capabilities. It changes
# nothing, so when it fails the fix is somebody else's: the node that wrote
# what it checked.
VERIFY_CAPABILITIES: frozenset[str] = frozenset({"testing"})

# Failure classes a verifier routes back to its producer. `transient` is not
# one: a verifier that timed out learned nothing about the code, and blaming
# the producer would spend its attempt on nothing — it is retried in place.
# `policy` is not one either: that failure is the verifier's own.
REPAIRABLE: frozenset[str] = frozenset({"permanent", "unknown"})


def repair_target(workflow: Workflow, node_id: str) -> str | None:
    """The producer a failed `node_id` routes back to, or None.

    The `repair_of` edge is derived, never declared — the same rule as every
    other edge. A node has one when it is a verifier (read-only, a verifying
    capability) and exactly one *writing* node produces what it consumes.
    With two candidate producers the failure cannot be attributed from the
    graph alone, and guessing would repair the wrong code; that verifier is
    retried in place like any other node.
    """
    node = workflow.node(node_id)
    if node.runs_no_agent or node.write_scope \
            or node.capability not in VERIFY_CAPABILITIES:
        return None
    producers = workflow.producers
    writers = sorted({producers[name] for name in node.inputs
                      if name in producers
                      and workflow.node(producers[name]).write_scope})
    return writers[0] if len(writers) == 1 else None


def should_repair(workflow: Workflow, status: st.RunStatus, verifier: str,
                  producer: str) -> RetryDecision:
    """Whether a failed `verifier` may send its failure to `producer` again.

    Both budgets bound the loop: the producer's attempts (each repair is one)
    and the verifier's (each re-check is one). Attempts are counted from the
    ledger, so a crash mid-repair does not reset either.
    """
    for node_id in (producer, verifier):
        used = status.nodes[node_id].attempt_count
        ceiling = workflow.budget("max_attempts_per_node", node_id)
        if used >= ceiling:
            return RetryDecision(
                False, reason=f"repair budget exhausted: {node_id} has used "
                              f"{used} of {ceiling} attempts",
                failure_class="permanent")
    used = status.nodes[producer].attempt_count
    ceiling = workflow.budget("max_attempts_per_node", producer)
    return RetryDecision(
        True, reason=f"routing the failure to {producer} for repair, attempt "
                     f"{used + 1} of {ceiling}",
        failure_class="permanent")


# ---------------------------------------------------------------------------
# Cancellation
# ---------------------------------------------------------------------------


def cancel(workflow: Workflow, status: st.RunStatus, *,
           reason: str = "cancelled") -> st.RunStatus:
    """Cancel every non-terminal node, then the run.

    Evidence is left alone: workspaces stay, the log is not truncated. The run
    you cancelled is the one you most want to read afterwards.
    """
    for node in workflow.nodes:
        current = status.nodes[node.id]
        if current.terminal:
            continue
        if current.attempts and current.attempts[-1].state == "running":
            status = st.end_attempt(status, node.id, "abandoned",
                                    detail=reason)
        status = st.transition_node(status, node.id, "cancelled",
                                    detail=reason)
    if not status.terminal:
        status = st.transition_run(status, "cancelled", detail=reason)
    return status


__all__ = [
    "BACKOFF_SECONDS", "CLASSIFY_MARKERS", "REPAIRABLE", "RETRYABLE",
    "VERIFY_CAPABILITIES",
    "Admission", "Deferral", "Plan", "RetryDecision",
    "cancel", "classify", "conflict_groups", "conflicts", "fair_key",
    "overlap_edges", "plan", "repair_target",
    "running_nodes", "scopes_overlap", "should_repair", "should_retry",
]
