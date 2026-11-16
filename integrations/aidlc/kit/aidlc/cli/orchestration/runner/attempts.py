"""One attempt at one node — route, grant, isolate, assemble, invoke.

Each node is equipped by the modules that govern it, in this order, and each
step leaves a record:

    route      routing.route_node      -> node.routed       (who, and why)
    grant      policy.from_spec        -> policy.denied     (tools, never more)
    isolate    workspaces + ownership  -> workspace.prepared
    assemble   agents.context          -> context.assembled (what it was shown)
    invoke     the executor            -> node.heartbeat    (while it runs)

What follows the invocation — verifying and integrating writes, publishing
outputs, settling — is `integrate.py`'s.

**Staffing is checked before anything runs.** A node no agent can serve fails
the run at the start, not at step four with steps one to three already spent.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3, §5, §7,
docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §5

Verifies: REQ-AIDLC-012, REQ-AIDLC-015, REQ-AIDLC-031
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from aidlc.cli.agents import context as ctx
from aidlc.cli.agents import packs as pk
from aidlc.cli.agents import registry as reg
from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.executors.base import (
    CapabilityError,
    InvocationRequest,
    negotiate,
)
from aidlc.cli.orchestration import artifacts as art
from aidlc.cli.orchestration import ownership as own
from aidlc.cli.orchestration import policy as pol
from aidlc.cli.orchestration import routing
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration import workspaces as ws
from aidlc.cli.orchestration.runner.claims import _Heartbeat, _now
from aidlc.cli.orchestration.runner.integrate import (
    IntegrateMixin,
    allows_test_modification,
)
from aidlc.cli.orchestration.runner.workspace import _Refusal
from aidlc.cli.orchestration.schema import Node

if TYPE_CHECKING:
    from aidlc.cli.orchestration.runner import RunOutcome

# A spec's tool -> the brokered operation that grants it. The request speaks
# the spec's vocabulary, because that is what executors declare; the policy
# speaks operations, because that is what it can check. A spec tool with no
# entry here is not brokered, and so is not granted.
TOOL_OPERATIONS: dict[str, str] = {
    "read": "read-file",
    "search": "search",
    "run-tests": "run-tests",
    "run-build": "run-build",
    "review": "post-review",
    "network": "fetch-url",
    "write": "write-file",
}


@dataclass(frozen=True)
class Grant:
    """The tools one node's worker receives, and every refusal behind it."""
    tools: tuple[str, ...]
    denied: tuple[pol.Decision, ...] = ()


def grants(spec: AgentSpec, node: Node) -> Grant:
    """Derive a node's tools from its agent's policy. Least privilege.

    Two narrowings beyond the spec, each closing a gap the spec cannot see:

    - **write needs a node scope.** A writer agent staffing a read-only node
      writes nothing there; granting the tool anyway would let it.
    - **write is checked per declared path.** A node scope reaching a
      protected path (the gate configuration, `.git/`) is refused by the
      policy's deny rules even when the agent's own scope would cover it.

    A node that declares a scope its agent cannot write to gets a refusal
    rather than a smaller grant — silently running a writer read-only
    produces a result that looks complete and changed nothing.
    """
    policy = pol.from_spec(spec)
    tools: list[str] = []
    denied: list[pol.Decision] = []

    for tool in spec.permissions.tools:
        operation = TOOL_OPERATIONS.get(tool)
        if operation is None:
            continue
        if tool == "write":
            if not node.write_scope:
                continue
            refused = [d for d in (policy.check(operation, pattern)
                                   for pattern in node.write_scope)
                       if not d.allowed]
            if refused:
                denied.extend(refused)
                continue
        elif not policy.check(operation, "**").allowed:
            continue
        tools.append(tool)

    if node.write_scope and "write" not in tools and not denied:
        denied.append(pol.Decision(
            False, "write-file", ", ".join(node.write_scope),
            rule="default-deny",
            reason=f"{spec.id} holds no write permission, and node "
                   f"{node.id!r} declares a write scope"))
    return Grant(tuple(sorted(set(tools))), tuple(denied))


class AttemptsMixin(IntegrateMixin):
    """Staff the workflow, then claim, equip, and invoke one node at a time."""

    heartbeat_seconds: float
    _registry: dict[str, AgentSpec] | None
    _packs: dict[str, pk.Pack] | None
    _assignments: dict[str, routing.Assignment] | None

    # -- staffing ----------------------------------------------------------

    def assignments(self) -> dict[str, routing.Assignment]:
        """Route every node once per run. Raises `RoutingError` if any
        node cannot be staffed — naming all of them, not the first."""
        if self._assignments is None:
            if self._registry is None:
                self._registry = reg.load_registry(self.root)
            if self._packs is None:
                self._packs = pk.load_packs(self.root)
            self._assignments = routing.route(self.workflow, self._registry)
        return self._assignments

    def spec(self, agent_id: str) -> AgentSpec:
        self.assignments()
        assert self._registry is not None
        return self._registry[agent_id]

    def _staffing_problem(self) -> str:
        try:
            self.assignments()
        except (routing.RoutingError, reg.RegistryError, pk.PackError) as exc:
            return f"the workflow cannot be staffed: {exc}"
        return ""

    # -- one node ----------------------------------------------------------

    def _execute(self, admission: sch.Admission, status: st.RunStatus,
                 outcome: RunOutcome) -> st.RunStatus:
        """Claim, start, and run one attempt on the calling thread."""
        status = self._admit(admission, status)
        return self._attempt(admission, status, outcome)

    def _admit(self, admission: sch.Admission,
               status: st.RunStatus) -> st.RunStatus:
        """Claim and start a node. Runs on the coordinating thread, so the
        claim is on the record before any worker exists."""
        node_id = admission.node_id
        assignment = self.assignments()[node_id]
        spec = self.spec(assignment.agent_id)

        if status.nodes[node_id].state == "pending":
            status = self._apply("node.ready", {"node": node_id}, status)

        # Claim first. A crash after invoking but before recording would
        # leave an effect nobody knows about; recording first can only leave
        # a claim with no effect, which is visibly recoverable.
        self._record("node.claimed",
                     {"node": node_id, "attempt": admission.attempt,
                      "pid": os.getpid(), "heartbeat_at": _now()},
                     node_id=node_id, attempt=admission.attempt)

        self._record("node.routed", _routed_payload(assignment, spec),
                     node_id=node_id, attempt=admission.attempt)

        status = self._apply("node.started",
                             {"node": node_id, "agent": spec.id,
                              "agent_version": spec.version},
                             status, node_id=node_id,
                             attempt=admission.attempt)
        with self._state_lock:
            self.usage = self.usage.with_attempt(node_id)
        return status

    def _attempt_on_worker(self, admission: sch.Admission,
                           status: st.RunStatus,
                           outcome: RunOutcome) -> st.RunStatus:
        with self._worker_connection():
            return self._attempt(admission, status, outcome)

    def _attempt(self, admission: sch.Admission, status: st.RunStatus,
                 outcome: RunOutcome) -> st.RunStatus:
        """Equip, invoke, verify, integrate, and settle one started attempt.

        Everything that touches shared resources — the heartbeat, the scope
        lock, git — is finished *before* the attempt is settled. The settling
        event is what the coordinator plans from, so once it is on the
        record nothing of this attempt may still be holding anything.
        """
        node_id = admission.node_id
        node = self.workflow.node(node_id)
        spec = self.spec(self.assignments()[node_id].agent_id)
        spent: dict[str, int | None] = {}
        heartbeat = _Heartbeat(self._ledger.path, self.run_id, node_id,
                               admission.attempt,
                               self.heartbeat_seconds).start()
        locked = False
        snapshot: ws.Workspace | None = None
        try:
            try:
                grant = grants(spec, node)
                if grant.denied:
                    for decision in grant.denied:
                        self._deny(node_id, admission.attempt,
                                   decision.operation, decision.resource,
                                   decision.rule, decision.reason)
                    raise _Refusal(
                        "policy: refused by policy — "
                        + "; ".join(f"{d.operation} {d.resource}: {d.reason}"
                                    for d in grant.denied),
                        "policy")

                workspace: ws.Workspace | None = None
                cwd = self.root
                if node.write_scope:
                    self._lock(node, admission.attempt)
                    locked = True
                    workspace = self._prepare_workspace(
                        node, admission.attempt, outcome)
                    if workspace is not None:
                        cwd = workspace.path
                else:
                    # A reader examines what the run integrated, never the
                    # base it started from (Task 91).
                    snapshot = self._prepare_snapshot(node, admission.attempt)
                    if snapshot is not None:
                        cwd = snapshot.path

                # Content only when the worker cannot read the files itself:
                # a request carrying the repository's bytes is a request
                # carrying its secrets, and a worker that can read needs only
                # the list. An executor without file access still serves a
                # reader — the bundle *is* the read, done here under the same
                # deny rules — and that substitution is recorded.
                file_access = "read" in self.executor.capabilities().tools
                tools = grant.tools
                if not file_access and "read" in tools:
                    tools = tuple(t for t in tools if t != "read")
                    self._note(outcome, f"{node_id}: read unavailable; "
                                        "context delivered inline")
                    self._record("executor.degraded",
                                 {"node": node_id, "capability": "read",
                                  "fallback": "context delivered inline"},
                                 node_id=node_id)
                with_content = not (file_access and "read" in grant.tools)
                bundle = self._assemble(node, spec, cwd, with_content,
                                        admission.attempt)
                with self._store_lock:
                    context = (bundle.content if with_content
                               else _listing(bundle, self.store))

                failure = self._repair_failure(node_id)
                repair = bool(failure)
                request = InvocationRequest(
                    run_id=self.run_id, node_id=node_id,
                    attempt=admission.attempt, agent_id=spec.id,
                    instructions=self._instructions(node, failure),
                    context=context,
                    tools=tools, write_scope=node.write_scope,
                    cwd=str(cwd), context_manifest=bundle.manifest(),
                    idempotency_key=f"{self.run_id}:{node_id}:"
                                    f"{admission.attempt}",
                    session_id=self._resume_session(node_id) if repair else "",
                    failure=failure,
                )

                try:
                    degradations = negotiate(self.executor, request)
                except CapabilityError as exc:
                    raise _Refusal(str(exc), "permanent") from exc
                for degradation in degradations:
                    self._note(outcome, str(degradation))
                    self._record("executor.degraded",
                                 {"node": node_id,
                                  "capability": degradation.capability,
                                  "fallback": degradation.fallback},
                                 node_id=node_id)

                result = self.executor.invoke(request)
                # What the executor fell back to *during* the attempt — a
                # session it could not resume, usage it does not believe —
                # is recorded like what negotiation predicted before it.
                for degradation in result.degraded:
                    self._note(outcome, f"{node_id}: {degradation.capability} "
                                        f"unavailable; {degradation.fallback}")
                    self._record("executor.degraded",
                                 {"node": node_id,
                                  "capability": degradation.capability,
                                  "fallback": degradation.fallback,
                                  "attempt": admission.attempt},
                                 node_id=node_id)
                # A cost of None is recorded as null, never 0: the
                # executor reported no price (ADR-007 decision 6). Totals
                # add only the costs that were reported.
                spent = {
                    "tokens": result.usage.tokens_in + result.usage.tokens_out,
                    "tool_calls": result.usage.tool_calls,
                    "cost_cents": result.usage.cost_cents,
                }
                with self._state_lock:
                    outcome.invocations += 1
                    self.usage = self.usage.with_spend(
                        tokens=result.usage.tokens_in + result.usage.tokens_out,
                        tool_calls=result.usage.tool_calls,
                        cost_cents=result.usage.cost_cents or 0)

                if result.ok and workspace is not None:
                    self._integrate(node, spec, admission.attempt, workspace,
                                    repair=repair)
                if snapshot is not None:
                    # Whatever the result: a read-only node that wrote broke
                    # its grant even when it also failed.
                    checked, snapshot = snapshot, None
                    self._check_snapshot(node, admission.attempt, checked)
            finally:
                heartbeat.stop()
                if snapshot is not None:
                    # Refused or crashed before the check: removed only if
                    # it is unchanged, so a write stays as evidence.
                    self._discard_snapshot(snapshot)
                if locked:
                    with self._scope_lock:
                        own.release(self.run_root, node_id)
            return self._settle(node, admission, result, status, spent)

        except _Refusal as refusal:
            return self._fail(node, admission, status, refusal.reason,
                              explicit=refusal.failure_class, usage=spent)
        except (ctx.ContextError, ws.WorkspaceError, own.OwnershipError,
                art.ArtifactError) as exc:
            return self._fail(node, admission, status, str(exc),
                              explicit="permanent", usage=spent)

    def _instructions(self, node: Node, failure: dict[str, Any]) -> str:
        """The node's task, and on a repair the failure it must address.

        The failure goes in the text as well as in `request.failure`: an
        executor that reads only instructions must still be told.
        """
        text = node.summary or f"Complete node {node.id}."
        if not failure:
            return text
        text += (f"\n\nFailure to address (reported by {failure.get('node')} "
                 f"on attempt {failure.get('attempt')}):\n"
                 f"{failure.get('reason', '')}")
        if not allows_test_modification(self.task):
            text += ("\n\nThis is a repair attempt: test paths are read-only. "
                     "Fix the code, not the test that caught it.")
        return text

    def _repair_failure(self, node_id: str) -> dict[str, Any]:
        """The failure a pending repair of `node_id` was asked to fix."""
        events = self.ledger.events(self.run_id)
        last_success = max((e.seq for e in events
                            if e.type == "node.succeeded"
                            and e.payload.get("node") == node_id), default=0)
        requests = [e for e in events
                    if e.type == "node.repair_requested"
                    and e.payload.get("node") == node_id
                    and e.seq > last_success]
        return dict(requests[-1].payload.get("failure") or {}) if requests \
            else {}

    def _resume_session(self, node_id: str) -> str:
        """The producer's own session, when the executor can resume one."""
        if not self.executor.capabilities().session_resume:
            return ""
        sessions = [e.payload.get("session_id", "")
                    for e in self.ledger.events(self.run_id)
                    if e.type == "node.succeeded"
                    and e.payload.get("node") == node_id]
        return next((s for s in reversed(sessions) if s), "")

    # -- equipping ---------------------------------------------------------

    def _assemble(self, node: Node, spec: AgentSpec, cwd: Path,
                  with_content: bool, attempt: int) -> ctx.Bundle:
        """Assemble what the worker is shown, and record what it was.

        Inputs come through the artifact store, which re-hashes before it
        returns — a worker never acts on an input that changed underneath it.
        """
        assert self._packs is not None
        resolution = pk.resolve_for(spec, self._packs)

        inputs: list[tuple[str, str]] = []
        unavailable: list[str] = []
        with self._store_lock:
            for name in node.inputs:
                ref = self.store.latest(name)
                if ref is None or not self.store.readable_by(ref, node.inputs):
                    unavailable.append(name)
                    continue
                inputs.append((f"artifact:{name}@{ref.digest[:12]}",
                               self.store.read_text(ref)))

        bundle = ctx.assemble(
            cwd, spec, packs=resolution.packs, selectors=node.write_scope,
            artifacts=tuple(inputs), with_content=with_content)

        manifest = bundle.manifest()
        self._record("context.assembled",
                     {"node": node.id, **manifest,
                      "with_content": with_content,
                      "root": "worktree" if cwd != self.root else "project",
                      "missing_packs": list(resolution.missing),
                      "incompatible_packs": list(resolution.incompatible),
                      "unavailable_inputs": unavailable},
                     node_id=node.id, attempt=attempt)
        return bundle


def _routed_payload(assignment: routing.Assignment,
                    spec: AgentSpec) -> dict[str, Any]:
    """Who was chosen, and every candidate's score and reason."""
    return {
        "node": assignment.node_id,
        "agent": assignment.agent_id,
        "agent_version": spec.version,
        "pinned": any(c.reason.startswith("pinned")
                      for c in assignment.candidates),
        "tied_with": list(assignment.tied_with),
        "candidates": [
            {"agent": c.agent_id, "score": c.score, "accepted": c.accepted,
             "reason": c.reason}
            for c in assignment.candidates],
    }


def _listing(bundle: ctx.Bundle, store: art.ArtifactStore) -> str:
    """The manifest as a reading list, for a worker that can read files."""
    lines = [f"Context {bundle.digest} for {bundle.agent_id}: "
             f"{bundle.used_bytes}/{bundle.budget_bytes} bytes selected."]
    for entry in bundle.included:
        where = entry.path
        if entry.origin == "artifact":
            name = entry.path.split(":", 1)[1].split("@", 1)[0]
            ref = store.latest(name)
            if ref is not None:
                where = f"{entry.path} -> {store.blobs / ref.digest}"
        lines.append(f"  {where}  sha256:{entry.digest}")
    return "\n".join(lines)
