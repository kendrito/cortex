"""Run, node, and attempt state machines, and the reducer that folds events.

Two properties make crash recovery possible and are enforced here rather than
assumed:

**Transitions are total and explicit.** Every legal move is in one table.
An illegal move raises before anything mutates, so a rejected transition
cannot leave half-applied state behind — which is the shape of bug that turns
a resumable run into a corrupted one.

**The reducer is pure.** `fold(events)` depends on nothing but the events, so
replaying the ledger from zero must produce exactly the state a snapshot
claims. That equality is checkable offline, which is what makes "durable"
a testable property rather than a hope.

Budget exhaustion is a **named terminal state**. A state machine with no word
for "I gave up" cannot report it, and the most common failure of an agent loop
is running forever.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3

Verifies: REQ-AIDLC-012, REQ-AIDLC-013
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Any, Literal

RunState = Literal[
    "pending", "running", "paused", "blocked_on_approval",
    "succeeded", "failed", "budget_exhausted", "cancelled",
]
NodeState = Literal[
    "pending", "ready", "blocked_on_approval", "running",
    "succeeded", "failed", "budget_exhausted", "cancelled", "skipped",
]
AttemptState = Literal["running", "succeeded", "failed", "abandoned"]

RUN_TERMINAL: frozenset[str] = frozenset({
    "succeeded", "failed", "budget_exhausted", "cancelled",
})
NODE_TERMINAL: frozenset[str] = frozenset({
    "succeeded", "failed", "budget_exhausted", "cancelled", "skipped",
})

# Legal moves. Anything absent is rejected — an open transition table is a
# state machine that cannot be reasoned about.
RUN_TRANSITIONS: dict[str, frozenset[str]] = {
    "pending": frozenset({"running", "cancelled"}),
    "running": frozenset({"paused", "blocked_on_approval", "succeeded",
                          "failed", "budget_exhausted", "cancelled"}),
    "paused": frozenset({"running", "cancelled"}),
    "blocked_on_approval": frozenset({"running", "cancelled", "failed"}),
    "succeeded": frozenset(),
    "failed": frozenset(),
    "budget_exhausted": frozenset(),
    "cancelled": frozenset(),
}

NODE_TRANSITIONS: dict[str, frozenset[str]] = {
    "pending": frozenset({"ready", "skipped", "cancelled"}),
    "ready": frozenset({"blocked_on_approval", "running", "cancelled",
                        "skipped"}),
    # `blocked_on_approval -> ready` is a granted approval (Task 71): the node
    # waits in `ready` to be admitted like any other, rather than jumping to
    # `running` without a claim.
    "blocked_on_approval": frozenset({"ready", "running", "cancelled",
                                      "failed"}),
    # `running -> ready` is how a bounded repair loop re-admits a node after a
    # recoverable failure; without it the loop would need a second state
    # machine of its own.
    "running": frozenset({"succeeded", "failed", "ready", "cancelled",
                          "budget_exhausted"}),
    "failed": frozenset({"ready", "budget_exhausted", "cancelled"}),
    "succeeded": frozenset(),
    "budget_exhausted": frozenset(),
    "cancelled": frozenset(),
    "skipped": frozenset(),
}

ATTEMPT_TRANSITIONS: dict[str, frozenset[str]] = {
    "running": frozenset({"succeeded", "failed", "abandoned"}),
    "succeeded": frozenset(),
    "failed": frozenset(),
    # An attempt whose process died without recording an outcome. Distinct
    # from `failed`, which means the work was tried and did not work.
    "abandoned": frozenset(),
}


class TransitionError(ValueError):
    """Raised when a transition is not legal. Nothing has mutated."""


def _check(table: dict[str, frozenset[str]], kind: str,
           identity: str, current: str, target: str) -> None:
    if current not in table:
        raise TransitionError(f"{kind} {identity}: unknown state {current!r}")
    if target not in table:
        raise TransitionError(f"{kind} {identity}: unknown target {target!r}")
    if target == current:
        raise TransitionError(
            f"{kind} {identity}: already {current!r}. A duplicate transition "
            "usually means an event was applied twice, which is exactly what "
            "replay must not do."
        )
    if target not in table[current]:
        legal = sorted(table[current]) or ["(terminal)"]
        raise TransitionError(
            f"{kind} {identity}: cannot go {current!r} -> {target!r}; "
            f"legal from {current!r}: {legal}")


def can_transition(table: dict[str, frozenset[str]],
                   current: str, target: str) -> bool:
    return current in table and target in table.get(current, frozenset())


# ---------------------------------------------------------------------------
# State records
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Attempt:
    number: int
    state: AttemptState = "running"
    agent: str = ""
    detail: str = ""


@dataclass(frozen=True)
class NodeStatus:
    id: str
    state: NodeState = "pending"
    attempts: tuple[Attempt, ...] = ()
    outputs: tuple[str, ...] = ()
    detail: str = ""
    # A human granted this node's `approval` (Task 71). Recorded on the node,
    # not inferred from its state, because a grant may arrive before the
    # node is reached and must still be honoured when it is.
    approved: bool = False
    # How many times a verifier sent this node back for repair (Task 71).
    # Each round republishes its outputs, so it keys their idempotency.
    repairs: int = 0

    @property
    def attempt_count(self) -> int:
        return len(self.attempts)

    @property
    def terminal(self) -> bool:
        return self.state in NODE_TERMINAL


@dataclass(frozen=True)
class RunStatus:
    run_id: str
    workflow_id: str
    workflow_version: str
    state: RunState = "pending"
    nodes: dict[str, NodeStatus] = field(default_factory=dict)
    artifacts: dict[str, str] = field(default_factory=dict)  # name -> digest
    detail: str = ""
    seq: int = 0            # the last event folded into this state
    # Set when a run-level budget (tokens, tool calls, cost) ran out. Folded,
    # so a resumed run knows not to admit more work (Task 71).
    exhausted: str = ""

    @property
    def terminal(self) -> bool:
        return self.state in RUN_TERMINAL

    def node(self, node_id: str) -> NodeStatus:
        return self.nodes[node_id]

    def to_dict(self) -> dict[str, Any]:
        """Normalized, order-stable serialization.

        Byte-comparable: two states match only if every node, attempt, and
        artifact matches. That is what makes replay verification meaningful.
        """
        out: dict[str, Any] = {
            "run_id": self.run_id,
            "workflow_id": self.workflow_id,
            "workflow_version": self.workflow_version,
            "state": self.state,
            "detail": self.detail,
            "seq": self.seq,
            "artifacts": dict(sorted(self.artifacts.items())),
            "nodes": {
                node_id: _node_dict(status)
                for node_id, status in sorted(self.nodes.items())
            },
        }
        # Only when set: a snapshot written before these fields existed must
        # still compare equal to a replay of the same log.
        if self.exhausted:
            out["exhausted"] = self.exhausted
        return out


def _node_dict(status: NodeStatus) -> dict[str, Any]:
    out: dict[str, Any] = {
        "state": status.state,
        "detail": status.detail,
        "outputs": list(status.outputs),
        "attempts": [
            {"number": a.number, "state": a.state,
             "agent": a.agent, "detail": a.detail}
            for a in status.attempts
        ],
    }
    if status.approved:
        out["approved"] = True
    if status.repairs:
        out["repairs"] = status.repairs
    return out


# ---------------------------------------------------------------------------
# Transitions
# ---------------------------------------------------------------------------


def start_run(workflow, run_id: str) -> RunStatus:
    """Initial state: every node pending, run pending."""
    return RunStatus(
        run_id=run_id,
        workflow_id=workflow.id,
        workflow_version=workflow.version,
        nodes={node.id: NodeStatus(id=node.id) for node in workflow.nodes},
    )


def transition_run(status: RunStatus, target: RunState, *,
                   detail: str = "") -> RunStatus:
    _check(RUN_TRANSITIONS, "run", status.run_id, status.state, target)
    return replace(status, state=target, detail=detail or status.detail)


def transition_node(status: RunStatus, node_id: str, target: NodeState, *,
                    detail: str = "") -> RunStatus:
    if node_id not in status.nodes:
        raise TransitionError(f"run {status.run_id}: unknown node {node_id!r}")
    node = status.nodes[node_id]
    _check(NODE_TRANSITIONS, "node", node_id, node.state, target)
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, state=target,
                             detail=detail or ("" if target == "ready"
                                               else node.detail))
    return replace(status, nodes=nodes)


def begin_attempt(status: RunStatus, node_id: str, *,
                  agent: str = "") -> RunStatus:
    node = status.nodes[node_id]
    if any(a.state == "running" for a in node.attempts):
        raise TransitionError(
            f"node {node_id}: an attempt is already running. Two concurrent "
            "attempts on one node would race on the same write scope.")
    attempt = Attempt(number=node.attempt_count + 1, agent=agent)
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, attempts=(*node.attempts, attempt))
    return replace(status, nodes=nodes)


def end_attempt(status: RunStatus, node_id: str, outcome: AttemptState, *,
                detail: str = "") -> RunStatus:
    node = status.nodes[node_id]
    if not node.attempts:
        raise TransitionError(f"node {node_id}: no attempt to end")
    current = node.attempts[-1]
    _check(ATTEMPT_TRANSITIONS, "attempt", f"{node_id}#{current.number}",
           current.state, outcome)
    attempts = (*node.attempts[:-1],
                replace(current, state=outcome, detail=detail))
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, attempts=attempts)
    return replace(status, nodes=nodes)


def record_artifact(status: RunStatus, node_id: str, name: str,
                    digest: str) -> RunStatus:
    node = status.nodes[node_id]
    nodes = dict(status.nodes)
    outputs = tuple(dict.fromkeys((*node.outputs, name)))
    nodes[node_id] = replace(node, outputs=outputs)
    artifacts = dict(status.artifacts)
    artifacts[name] = digest
    return replace(status, nodes=nodes, artifacts=artifacts)


def abandon_attempt(status: RunStatus, node_id: str, *, attempt: int | None,
                    detail: str = "") -> RunStatus:
    """A claimed attempt whose process died: `running -> ready`.

    The attempt ends `abandoned` and stays in the list, so it still counts
    against the node's budget — a crash must not refund one. A claim that
    never reached `node.started` changed no state, so abandoning it changes
    none either.
    """
    if node_id not in status.nodes:
        raise TransitionError(f"run {status.run_id}: unknown node {node_id!r}")
    node = status.nodes[node_id]
    if node.state != "running" or not node.attempts:
        return status
    current = node.attempts[-1]
    if current.state != "running" or (attempt is not None
                                      and current.number != int(attempt)):
        return status
    status = end_attempt(status, node_id, "abandoned", detail=detail)
    return transition_node(status, node_id, "ready")


def grant_approval(status: RunStatus, node_id: str) -> RunStatus:
    """Record a human's approval; unblock the node if it was waiting."""
    if node_id not in status.nodes:
        raise TransitionError(f"run {status.run_id}: unknown node {node_id!r}")
    node = status.nodes[node_id]
    if node.terminal or node.state == "running":
        raise TransitionError(
            f"node {node_id}: cannot approve a node that is {node.state!r}")
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, approved=True)
    status = replace(status, nodes=nodes)
    if node.state == "blocked_on_approval":
        status = transition_node(status, node_id, "ready")
    return status


def pass_gate(status: RunStatus, node_id: str) -> RunStatus:
    """Complete an approved gate (Task 85): `-> succeeded`, no attempt.

    Like `reopen_for_repair`, deliberately not in the transition table: a
    task reaches `succeeded` only through an attempt, and only a recorded
    `gate.passed` — written for a `kind: gate` node once a human approved it
    — may take a node there without one. The reducer cannot see node kinds,
    so the approval is what it checks.
    """
    if node_id not in status.nodes:
        raise TransitionError(f"run {status.run_id}: unknown node {node_id!r}")
    node = status.nodes[node_id]
    if not node.approved:
        raise TransitionError(
            f"node {node_id}: a gate that is not approved cannot pass")
    if node.terminal or node.attempts:
        raise TransitionError(
            f"node {node_id}: cannot pass a gate that is {node.state!r}"
            + (" or has attempts" if node.attempts else ""))
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, state="succeeded", detail="")
    return replace(status, nodes=nodes)


def reopen_for_repair(status: RunStatus, node_id: str, *,
                      detail: str = "") -> RunStatus:
    """Send a succeeded producer back for repair (Runtime LLD §8).

    The one way out of `succeeded`, and deliberately not in the transition
    table: only a verifier's recorded failure may take it. The producer's
    outputs are withdrawn so whatever consumes them — the verifier — waits
    for the repaired version instead of re-checking the broken one.
    """
    if node_id not in status.nodes:
        raise TransitionError(f"run {status.run_id}: unknown node {node_id!r}")
    node = status.nodes[node_id]
    if node.state != "succeeded":
        raise TransitionError(
            f"node {node_id}: only a succeeded node can be reopened for "
            f"repair; it is {node.state!r}")
    nodes = dict(status.nodes)
    nodes[node_id] = replace(node, state="ready", detail=detail, outputs=(),
                             repairs=node.repairs + 1)
    artifacts = {name: digest for name, digest in status.artifacts.items()
                 if name not in node.outputs}
    return replace(status, nodes=nodes, artifacts=artifacts)


def exhaust_budget(status: RunStatus, payload: dict[str, Any]) -> RunStatus:
    """A run-level budget ran out: remember it so nothing new is admitted.

    A node-level exhaustion is carried by `node.budget_exhausted`; its
    `budget.exhausted` record is evidence and changes nothing here.
    """
    if payload.get("scope", "run") != "run" or status.exhausted:
        return status
    reason = str(payload.get("reason") or payload.get("budget") or "budget")
    return replace(status, exhausted=reason)


def ready_nodes(workflow, status: RunStatus) -> list[str]:
    """Nodes whose inputs are all satisfied and which are not terminal.

    Readiness is *only* about inputs. Concurrency limits and scope conflicts
    are the scheduler's business (Task 53) — mixing them in here would make
    the reducer depend on scheduling policy and stop being replayable. A
    node waiting on approval is ready in this sense; whether it may start is
    the scheduler's question.
    """
    out: list[str] = []
    for node in workflow.nodes:
        current = status.nodes[node.id]
        if current.state not in ("pending", "ready", "failed",
                                 "blocked_on_approval"):
            continue
        if all(name in status.artifacts for name in node.inputs):
            out.append(node.id)
    return out


def is_exhausted(workflow, status: RunStatus, node_id: str) -> bool:
    node = status.nodes[node_id]
    return node.attempt_count >= workflow.budget("max_attempts_per_node", node_id)


# ---------------------------------------------------------------------------
# Reducer
# ---------------------------------------------------------------------------

# Event type -> how it changes state. Kept as data so the ledger and the
# reducer cannot disagree about what an event means.
_HANDLERS = {
    "run.started": lambda s, p: transition_run(s, "running"),
    "run.paused": lambda s, p: transition_run(s, "paused",
                                              detail=p.get("reason", "")),
    "run.resumed": lambda s, p: transition_run(s, "running"),
    "run.finished": lambda s, p: transition_run(s, p["state"],
                                                detail=p.get("reason", "")),
    "node.ready": lambda s, p: transition_node(s, p["node"], "ready"),
    "node.blocked": lambda s, p: transition_node(
        s, p["node"], "blocked_on_approval", detail=p.get("reason", "")),
    "node.approved": lambda s, p: transition_node(s, p["node"], "running"),
    # Task 71. The approval service's grant; `node.approved` above is kept
    # only so a ledger that ever recorded it still replays.
    "approval.granted": lambda s, p: grant_approval(s, p["node"]),
    # Task 85. An approved `kind: gate` node completes without an attempt.
    "gate.passed": lambda s, p: pass_gate(s, p["node"]),
    # Task 113. A human's answer to a `kind: pause` node is recorded as its
    # grant, and the answered pause completes as a gate does.
    "question.answered": lambda s, p: grant_approval(s, p["node"]),
    "pause.passed": lambda s, p: pass_gate(s, p["node"]),
    "node.abandoned": lambda s, p: abandon_attempt(
        s, p["node"], attempt=p.get("attempt"), detail=p.get("reason", "")),
    "node.repair_requested": lambda s, p: reopen_for_repair(
        s, p["node"], detail=f"repairing a failure in {p.get('verifier', '')}"),
    "budget.exhausted": exhaust_budget,
    "node.started": lambda s, p: transition_node(
        begin_attempt(s, p["node"], agent=p.get("agent", "")),
        p["node"], "running"),
    "node.succeeded": lambda s, p: transition_node(
        end_attempt(s, p["node"], "succeeded"), p["node"], "succeeded"),
    "node.failed": lambda s, p: transition_node(
        end_attempt(s, p["node"], "failed", detail=p.get("reason", "")),
        p["node"], "failed", detail=p.get("reason", "")),
    "node.retrying": lambda s, p: transition_node(s, p["node"], "ready"),
    "node.cancelled": lambda s, p: transition_node(s, p["node"], "cancelled"),
    "node.skipped": lambda s, p: transition_node(s, p["node"], "skipped"),
    "node.budget_exhausted": lambda s, p: transition_node(
        s, p["node"], "budget_exhausted", detail=p.get("reason", "")),
    "artifact.written": lambda s, p: record_artifact(
        s, p["node"], p["name"], p.get("digest", "")),
}

# Events that carry information but do not change run state. Listed so an
# unknown type is still an error — a silently ignored event is a state
# divergence nobody notices until replay disagrees.
_INERT = frozenset({
    "message.sent", "message.acknowledged", "policy.denied",
    "executor.degraded", "approval.requested", "note",
    # Runner bookkeeping. These record *who is responsible* for a node and
    # when they last checked in; they do not move the state machine, which
    # `node.started` / `node.failed` already do.
    "node.claimed", "node.heartbeat",
    # A harness agent bound to a node attempt by `aidlc run claim` (Task
    # 71). Who is doing the work is provenance, not a transition.
    "agent.claimed",
    # Provenance: who asked for this run and why. Carries no state, but
    # "cancelled by alice, superseded by run-42" is the answer somebody will
    # need later and cannot reconstruct.
    "run.requested",
    # How a node was staffed and equipped (Task 70). Evidence, not state:
    # the routed agent reaches the attempt through `node.started`, and what
    # the worker was shown, where it ran, and what it integrated change no
    # transition. Ledgers written before these existed simply lack them, so
    # they replay to the same state; nothing about them needs migrating.
    "node.routed", "context.assembled",
    "workspace.prepared", "workspace.integrated",
    # Task 93 (claude-code engine): a read-only attempt's harness worktree
    # was found unchanged, and the run's worktrees were released at its end.
    "workspace.checked", "workspace.released",
    # Written by the Claude Code hook (Task 75, Harness LLD §2.6). Who a
    # harness agent is and what it touched are provenance; the transitions
    # they lead to are recorded as ordinary `node.*` events. Additive: a
    # ledger written before these existed replays to the same state.
    "agent.pending",        # SubagentStart: seen, not yet tied to a node
    "agent.bound",          # tied to a node attempt by its run header
    "agent.unattributed",   # inside a run, tied to nothing; writes denied
    "usage.reported",       # tokens / tool calls / time for one agent
    "file.written",         # a path and digest an agent wrote in-scope
    "run.checkpointed",     # the harness workflow stopped for approval
    # Task 89: the main session launched a bound agent in the background
    # (2.1.286). Evidence for the hook's Stop sweep, not a transition: the
    # attempt is started by `node.started` and closed by `node.*`.
    "agent.launched",
    # Written by the same hook for a headless node (Task 77): enforcement
    # ran for this attempt. Evidence the executor checks, not a transition.
    "hook.armed",
    # The Codex hook and executor (Task 103, ADR-007 decisions 4 and 8): a
    # call the hook allowed, one that ran without an allow, a command the
    # OS sandbox refused, and the run's full-access snapshot. Evidence the
    # executor's attestation reads, not transitions.
    "hook.allowed", "hook.completed", "policy.bypassed", "sandbox.refused",
    "codex.full_access",
    # Task 113: the operator's notify command failed. Evidence only — a
    # run's state never depends on whether anyone was told about it.
    "notify.failed",
    # Task 113: a pause put its question to a human. Evidence, like
    # `approval.requested`; `node.blocked` is the transition.
    "question.asked",
})


def apply_event(status: RunStatus, event: dict[str, Any]) -> RunStatus:
    """Fold one event. Pure: same state and event, same result."""
    kind = event.get("type", "")
    payload = event.get("payload") or {}
    seq = int(event.get("seq", status.seq))

    if kind in _INERT:
        return replace(status, seq=seq)

    handler = _HANDLERS.get(kind)
    if handler is None:
        raise TransitionError(
            f"unknown event type {kind!r}. An event the reducer ignores is a "
            "state divergence nobody notices until replay disagrees.")
    return replace(handler(status, payload), seq=seq)


def fold(initial: RunStatus, events: list[dict[str, Any]]) -> RunStatus:
    """Replay `events` onto `initial`. The authority for run state."""
    status = initial
    for event in events:
        status = apply_event(status, event)
    return status


__all__ = [
    "ATTEMPT_TRANSITIONS", "NODE_TERMINAL", "NODE_TRANSITIONS",
    "RUN_TERMINAL", "RUN_TRANSITIONS",
    "Attempt", "NodeStatus", "RunStatus", "TransitionError",
    "abandon_attempt", "apply_event", "begin_attempt", "can_transition",
    "end_attempt", "exhaust_budget", "fold", "grant_approval", "is_exhausted",
    "pass_gate",
    "ready_nodes", "record_artifact", "reopen_for_repair", "start_run",
    "transition_node", "transition_run",
]
