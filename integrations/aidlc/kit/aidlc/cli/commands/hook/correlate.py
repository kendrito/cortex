"""Which node attempt an agent's event belongs to, in the run it is in.

One `_Hook` is one invocation against one run: its ledger, workflow,
registry, and policy file. An agent is bound to a node attempt by an
`agent.bound` / `agent.claimed` row — from its claim command or the run
header in its prompt — and only an attempt the ledger says may start is
ever bound or started. The same record says what kind of run this is (a
compiled workflow, harness worktrees) and which worktree an attempt was
pinned to.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.8, §2.9

Verifies: REQ-AIDLC-014, REQ-AIDLC-031
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Self

from aidlc.cli.commands.hook.payload import HOOK_ACTOR
from aidlc.cli.commands.hook.transcript import _transcript_header


@dataclass(frozen=True)
class Binding:
    node_id: str
    attempt: int
    via: str


class _HookState:
    """One hook invocation: the run, its workflow, registry, and policy."""

    def __init__(self, project: Path, run_id: str, payload: dict,
                 event: str, ledger, workflow, registry, policy_file) -> None:
        self.project = project
        self.run_id = run_id
        self.payload = payload
        self.event = event
        self.ledger = ledger
        self.workflow = workflow
        self.registry = registry
        self.policy_file = policy_file
        self._events: list | None = None
        self._status = None

    @classmethod
    def open(cls, project: Path, run_id: str, payload: dict,
             event: str) -> Self:
        from aidlc.cli.agents import registry as reg
        from aidlc.cli.commands import hook as package
        from aidlc.cli.orchestration import ledger as led
        from aidlc.cli.orchestration import policy as pol
        from aidlc.cli.orchestration import schema as sc

        # Read from the package when called: that is where a test sets it.
        ledger = led.open_ledger(project, run_id, create=False,
                                 timeout=package.LEDGER_TIMEOUT)
        try:
            row = ledger.run_row(run_id)
            if row is None:
                raise led.LedgerError(f"the ledger has no run {run_id!r}")
            workflows = sc.load_workflows(project)
            if row["workflow_id"] not in workflows:
                raise sc.WorkflowError(
                    f"workflow {row['workflow_id']!r} is not declared")
            workflow = workflows[row["workflow_id"]]
            registry = reg.load_registry(project)
            policy_file = pol.load_project_policy(project)
        except BaseException:
            ledger.close()
            raise
        return cls(project, run_id, payload, event, ledger, workflow,
                   registry, policy_file)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.ledger.close()

    # -- state --------------------------------------------------------------

    def events(self) -> list:
        if self._events is None:
            self._events = self.ledger.events(self.run_id)
        return self._events

    def status(self):
        from aidlc.cli.orchestration import state as st

        if self._status is None:
            self._status = st.fold(st.start_run(self.workflow, self.run_id),
                                   [e.to_dict() for e in self.events()])
        return self._status

    def _invalidate(self) -> None:
        self._events = None
        self._status = None

    def append(self, event_type: str, payload: dict, *, node_id=None,
               attempt=None, key: str | None = None) -> bool:
        """Append; False when the idempotency key was already recorded."""
        from aidlc.cli.orchestration import ledger as led

        try:
            self.ledger.append(self.run_id, event_type, payload,
                               node_id=node_id, attempt=attempt,
                               idempotency_key=key)
        except led.LedgerError:
            if key and self.ledger.has_key(self.run_id, key):
                return False
            raise
        finally:
            self._invalidate()
        return True


class CorrelateMixin(_HookState):
    """Bind agents to node attempts; read what the run recorded about them."""

    def binding_for(self, agent_id: str) -> Binding | None:
        for event in self.ledger.events_of_type(
                self.run_id, ("agent.bound", "agent.claimed")):
            if event.payload.get("agent") == agent_id:
                try:
                    return Binding(str(event.payload["node"]),
                                   int(event.payload["attempt"]),
                                   "claim" if event.type == "agent.claimed"
                                   else str(event.payload.get("via", "header")))
                except (KeyError, TypeError, ValueError):
                    return None
        return None

    def holder_of(self, node_id: str, attempt: int) -> str | None:
        for event in self.ledger.events_of_type(
                self.run_id, ("agent.bound", "agent.claimed")):
            p = event.payload
            if p.get("node") == node_id and str(p.get("attempt")) == str(attempt):
                return str(p.get("agent", ""))
        return None

    def routed_spec_id(self, node_id: str) -> str:
        from aidlc.cli.orchestration import routing

        return routing.route_node(self.workflow.node(node_id),
                                  self.registry).agent_id

    # -- binding ------------------------------------------------------------

    def bindable(self, node_id: str, attempt: int,
                 agent_type: Any) -> str | None:
        """Why this agent may not take this node attempt, or None."""
        from aidlc.cli.orchestration import harness_policy as hp

        status = self.status()
        if status.terminal:
            return f"run {self.run_id} is {status.state}"
        if status.exhausted:
            # Task 115: a spent run-level budget (the wall clock, recorded
            # by settlement) admits nothing new; work in flight finishes.
            return (f"run {self.run_id} has exhausted its budget "
                    f"({status.exhausted}); no new attempt starts")
        if node_id not in status.nodes:
            return f"workflow {self.workflow.id!r} has no node {node_id!r}"
        if self.workflow.node(node_id).is_pause:
            # Task 113: a pause is a question for a human; no agent answers it.
            return (f"node {node_id!r} is a pause: no agent runs it; it "
                    "completes only through `aidlc run answer`")
        if self.workflow.node(node_id).is_gate:
            # Task 85: a gate is a human decision. No agent is ever bound
            # to it, so none is ever armed and no receipt for it exists.
            return (f"node {node_id!r} is a human approval gate: no agent "
                    "runs it; it completes only through `aidlc run approve`")
        try:
            expected = hp.AGENT_TYPE_PREFIX + self.routed_spec_id(node_id)
        except Exception as exc:
            return f"node {node_id!r} cannot be routed: {exc}"
        if agent_type != expected:
            return (f"node {node_id!r} is staffed by {expected!r}; this agent "
                    f"is {agent_type!r}")
        node = status.nodes[node_id]
        if node.state not in ("pending", "ready", "failed"):
            return f"node {node_id!r} is {node.state}, not startable"
        if self.workflow.node(node_id).approval and not node.approved:
            return (f"node {node_id!r} requires {self.workflow.node(node_id).approval}"
                    " approval, which has not been granted")
        if attempt != node.attempt_count + 1:
            return (f"attempt {attempt} is not the next attempt of "
                    f"{node_id!r} (next is {node.attempt_count + 1})")
        limit = self.workflow.budget("max_attempts_per_node", node_id)
        if attempt > limit:
            return f"node {node_id!r} has used its {limit} attempts"
        if self.workflow_run():
            # Task 135: a compiled run's script dispatches from the `args`
            # the main session hands it; only the ledger says this node's
            # inputs are there (Harness LLD §2.9.3).
            from aidlc.cli.orchestration import harness_run as hr

            return hr.inputs_not_ready(self.workflow, status, node_id) or None
        return None

    def bind(self, agent_id: str, agent_type: Any, node_id: str,
             attempt: int, via: str) -> tuple[Binding | None, str]:
        why = self.bindable(node_id, attempt, agent_type)
        if why:
            return None, why
        recorded = self.append(
            "agent.bound",
            {"node": node_id, "attempt": attempt, "agent": agent_id,
             "agent_type": agent_type, "via": via, "actor": HOOK_ACTOR},
            node_id=node_id, attempt=attempt,
            key=f"claim:{node_id}:{attempt}")
        if not recorded:
            holder = self.holder_of(node_id, attempt)
            if holder != agent_id:
                return None, (f"{node_id} attempt {attempt} is already held "
                              f"by agent {holder}")
        return Binding(node_id, attempt, via), ""

    def ensure_started(self, binding: Binding, agent_id: str,
                       agent_type: Any) -> str | None:
        """Make the bound attempt `running`, or say why it cannot be."""
        status = self.status()
        node = status.nodes.get(binding.node_id)
        if node is None:
            return f"node {binding.node_id!r} is not in this run"
        last = node.attempts[-1] if node.attempts else None
        if last is not None and last.number == binding.attempt:
            if last.state == "running":
                return None
            return (f"attempt {binding.attempt} of {binding.node_id!r} is "
                    f"already {last.state}")
        why = self.bindable(binding.node_id, binding.attempt, agent_type)
        if why:
            return why
        spec_id = str(agent_type)[len("aidlc-"):]
        if node.state != "ready":
            self.append("node.ready", {"node": binding.node_id},
                        node_id=binding.node_id, attempt=binding.attempt,
                        key=f"hook:ready:{binding.node_id}:{binding.attempt}")
        self.append("node.started",
                    {"node": binding.node_id, "agent": spec_id,
                     "harness_agent": agent_id, "via": binding.via},
                    node_id=binding.node_id, attempt=binding.attempt,
                    key=f"hook:start:{binding.node_id}:{binding.attempt}")
        return None

    def transcript_header(self, agent_id: str):
        """(header or None, why there is none) from the agent's own
        transcript (`_transcript_header`)."""
        return _transcript_header(self.payload, agent_id)

    # -- what kind of run, and its worktrees (Tasks 76, 93) ------------------

    def workflow_run(self) -> bool:
        """Whether this run was started by `run start --engine claude-code`."""
        from aidlc.cli.orchestration import harness_run as hr

        return hr.is_engine_run(self.events())

    def isolated(self) -> bool:
        """Whether this run integrates through harness worktrees."""
        from aidlc.cli.orchestration import harness_run as hr
        from aidlc.cli.orchestration import harness_workspace as hw

        return hr.requested(self.events()).get("isolation") == hw.ISOLATION

    def prepared_for(self, binding: Binding):
        """The harness worktree prepared for this attempt, or None."""
        from aidlc.cli.orchestration import harness_workspace as hw

        for event in self.ledger.events_of_type(self.run_id,
                                                ("workspace.prepared",)):
            p = event.payload
            if p.get("harness") and p.get("node") == binding.node_id \
                    and str(p.get("attempt")) == str(binding.attempt):
                return hw.Prepared(Path(str(p["path"])), str(p["base"]),
                                   str(p.get("harness_branch") or ""),
                                   str(p.get("mode") or ""),
                                   str(p.get("created") or ""))
        return None

    def trusted_config(self, key: str = "git_config") -> list[str] | None:
        """The command-executing git configuration `run start` recorded, as
        seen from the project (`git_config`) or from the integration
        checkout (`integration_git_config`). None: none recorded — every
        arm and close then fails closed."""
        for event in self.ledger.events_of_type(self.run_id,
                                                ("workspace.prepared",)):
            if event.payload.get("mode") == "integration":
                value = event.payload.get(key)
                return list(value) if isinstance(value, list) else None
        return None

    def _start_cwd(self, agent_id: str) -> Any:
        for event in self.ledger.events_of_type(self.run_id, ("agent.pending",)):
            if event.payload.get("agent") == agent_id and "cwd" in event.payload:
                return event.payload["cwd"]
        return None
