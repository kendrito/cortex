"""Where a run stops for a human — approvals, questions, gates, pauses.

A node awaiting approval is blocked and the approval is asked for once; a
`kind: pause` node puts its question once; a `kind: gate` node is staffed
by nobody and completed from the record once `aidlc run approve` has
recorded its approval (Task 85). When nothing can start and nothing of this
runner's is in flight, the run pauses and says why.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §3.3,
docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §2.2, §2.4, §3

Verifies: REQ-AIDLC-013, REQ-AIDLC-019
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from aidlc.cli.orchestration import gates
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.runner.claims import ClaimsMixin

if TYPE_CHECKING:
    from aidlc.cli.orchestration.runner import RunOutcome


class CheckpointsMixin(ClaimsMixin):
    """Pause, ask for approval, put a question, pass an approved gate."""

    def _pause(self, plan: sch.Plan, status: st.RunStatus,
               outcome: RunOutcome) -> None:
        """Stop and say why: an approval to grant, or a claim to wait out."""
        reasons: list[str] = []
        for deferral in plan.defer:
            if "approval" in deferral.reason:
                status = self._request_approval(deferral.node_id, status)
            elif deferral.reason == sch.AWAITING_ANSWER:
                status = self._ask_question(deferral.node_id, status)
            reasons.append(f"{deferral.node_id}: {deferral.reason}")

        orphans = sch.running_nodes(status)
        if orphans:
            claims = {c.node_id: c for c in self.claims()}
            for node_id in orphans:
                claim = claims.get(node_id)
                state = claim.state if claim else "missing"
                reasons.append(
                    f"{node_id}: claimed by pid "
                    f"{claim.pid if claim else '?'} ({state}); re-admitted "
                    "once its heartbeat expires — `aidlc run resume` then")

        blocked = "; ".join(reasons) or plan.detail or "nothing can start"
        self._record("run.paused", {"reason": blocked}, run_state="paused")
        outcome.state = "paused"
        outcome.detail = blocked

    def _request_approval(self, node_id: str,
                          status: st.RunStatus) -> st.RunStatus:
        """Block `node_id` on its approval and ask for it — once."""
        node = status.nodes[node_id]
        if node.state == "blocked_on_approval" or node.approved:
            return status
        if node.state in ("pending", "failed"):
            status = self._apply("node.ready", {"node": node_id}, status,
                                 node_id=node_id)
        kind = self.workflow.node(node_id).approval
        status = self._apply(
            "approval.requested",
            {"node": node_id, "approval": kind,
             "grant": f"aidlc run approve {self.run_id} {node_id}"},
            status, node_id=node_id)
        return self._apply("node.blocked",
                           {"node": node_id,
                            "reason": f"awaiting {kind} approval"},
                           status, node_id=node_id)

    def _ask_question(self, node_id: str,
                      status: st.RunStatus) -> st.RunStatus:
        """Put a pause's question to a human — once (Task 113).

        A question that cannot be asked (its input is not `{question,
        options[]}`) blocks the node with the reason, and nothing is asked:
        `run answer` refuses a question that was never put.
        """
        node = status.nodes[node_id]
        if node.state == "blocked_on_approval" or node.approved:
            return status
        if node.state in ("pending", "failed"):
            status = self._apply("node.ready", {"node": node_id}, status,
                                 node_id=node_id)
        asked = gates.read_question(self.root, self.run_id,
                                    self.workflow.node(node_id), store=self.store)
        problem = gates.question_problem(asked)
        if problem:
            return self._apply("node.blocked",
                               {"node": node_id, "reason": f"cannot ask: {problem}"},
                               status, node_id=node_id)
        status = self._apply(
            "question.asked",
            {"node": node_id, "question": asked["question"],
             "options": list(asked["options"]),
             "answer": f"aidlc run answer {self.run_id} {node_id} --choice <option>"},
            status, node_id=node_id)
        return self._apply("node.blocked",
                           {"node": node_id, "reason": sch.AWAITING_ANSWER},
                           status, node_id=node_id)

    def _pass_gates(self) -> list[str]:
        """Complete every approved gate whose inputs exist (Task 85).

        No claim, no attempt, no executor: the human's recorded approval is
        the gate's whole work. The same function completes gates for `aidlc
        run approve` and for the claude-code engine.
        """
        return gates.pass_ready_gates(
            self.ledger, self.root, self.run_id, self.workflow,
            actor="aidlc-runner", store=self.store)
