"""What a run has spent, the ceilings it may not pass, and retry backoff.

Spend is rebuilt from the ledger on every start, so a crash refunds
nothing, and checked after every result rather than predicted before it.
A node that failed transiently waits out its backoff here before the
scheduler may admit it again.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3

Verifies: REQ-AIDLC-013, REQ-AIDLC-014
"""

from __future__ import annotations

from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.runner.claims import _RunRecord


class BudgetMixin(_RunRecord):
    """Usage from the ledger, spend ceilings, and per-node backoff."""

    _not_before: dict[str, float]

    def _usage_from_ledger(self, status: st.RunStatus) -> bud.Usage:
        """What the run has spent, from the log — so a crash refunds nothing.

        Attempts come from the fold (an abandoned attempt counts); tokens,
        tool calls, and cost from the usage each settled attempt recorded;
        the wall clock from the run's active intervals (Task 115) — every
        earlier session's, plus this one's up to its opening event, which
        this session's own clock then continues.
        """
        tokens = tool_calls = cost_cents = 0
        events = self.ledger.events(self.run_id)
        for event in events:
            if event.type not in ("node.succeeded", "node.failed"):
                continue
            spent = event.payload.get("usage") or {}
            tokens += int(spent.get("tokens", 0))
            tool_calls += int(spent.get("tool_calls", 0))
            # null: an executor that reports no cost (ADR-007 decision 6).
            cost_cents += int(spent.get("cost_cents") or 0)
        attempts = {node_id: node.attempt_count
                    for node_id, node in status.nodes.items() if node.attempts}
        return bud.Usage(attempts=attempts, tokens=tokens,
                         tool_calls=tool_calls, cost_cents=cost_cents,
                         prior_seconds=float(bud.consumed_seconds(events)))

    def _check_spend(self, status: st.RunStatus) -> st.RunStatus:
        """Record `budget.exhausted` once, when spend passes a ceiling.

        Checked after every result rather than predicted before it: the next
        attempt's cost is unknown until it has been spent. The fold then
        stops admission, and the run ends once in-flight work settles.
        """
        if status.exhausted:
            return status
        with self._state_lock:
            usage = self.usage
        decision = bud.check_spend(self.limits, usage)
        if decision.allowed:
            return status
        self._record("budget.exhausted",
                     {"scope": "run", "budget": decision.limit,
                      "observed": decision.observed,
                      "ceiling": decision.ceiling,
                      "reason": f"{decision.limit} spent {decision.observed} "
                                f"of {decision.ceiling}"})
        return self.status()

    def _cost_budget_problem(self) -> str:
        """Why this run's cost budget cannot be enforced, or "" (ADR-007
        decision 6). An executor that reports no cost would leave a
        `max_cost_cents` limit unenforced while the run looked bounded."""
        if self.limits.get("max_cost_cents", 0) <= 0:
            return ""
        capabilities = self.executor.capabilities()
        if capabilities.reports_cost:
            return ""
        return (f"cost-budget-unenforceable: the run sets max_cost_cents = "
                f"{self.limits['max_cost_cents']}, and executor "
                f"{capabilities.name!r} reports no cost. Remove the cost "
                "budget (max_tokens still applies), or use an executor that "
                "reports cost.")

    def _backoff(self, node_id: str, delay_seconds: float) -> None:
        with self._state_lock:
            self._not_before[node_id] = self.clock() + max(0.0, delay_seconds)

    def _backing_off(self, node_id: str) -> bool:
        with self._state_lock:
            return self._not_before.get(node_id, 0.0) > self.clock()

    def _next_backoff(self) -> float | None:
        """Seconds until the earliest pending retry is due, or None."""
        now = self.clock()
        with self._state_lock:
            waits = [due - now for due in self._not_before.values()
                     if due > now]
        return min(waits) if waits else None
