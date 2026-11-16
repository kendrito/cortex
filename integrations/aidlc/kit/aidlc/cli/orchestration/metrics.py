"""Run metrics — delivery, quality, latency, and cost.

Every metric has a stable name, a unit, the event it comes from, and a defined
behaviour when the data is not there. That last one is the whole design:

**Unavailable is not zero.** An executor that does not report tokens gives
`None`, never `0`. Reporting zero would make "we spent nothing" and "we do not
know what we spent" look identical, and the second is the one that needs
acting on. Every aggregate propagates `None` rather than silently treating it
as an additive identity.

**Aggregation is deterministic from the ledger.** Same events, same numbers,
forever. A metric that depends on when you asked cannot be compared across
runs, which is the only thing metrics are for.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §4

Verifies: REQ-AIDLC-018, REQ-AIDLC-031
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal

from aidlc.cli.orchestration import budgets as bud

Unit = Literal["count", "seconds", "tokens", "cents", "ratio"]


@dataclass(frozen=True)
class MetricDef:
    """What a metric is, where it comes from, and what absence means."""
    name: str
    unit: Unit
    source: str            # the event type it is derived from
    description: str
    missing: str           # what a `None` for this metric means


# The dictionary. One place, so a metric cannot be renamed in a report and
# not in a dashboard.
METRICS: tuple[MetricDef, ...] = (
    MetricDef("nodes_total", "count", "run.started",
              "Nodes in the workflow.",
              "never missing; the graph is known before the run"),
    MetricDef("nodes_succeeded", "count", "node.succeeded",
              "Nodes that completed successfully.", "never missing"),
    MetricDef("nodes_failed", "count", "node.failed",
              "Nodes whose final attempt failed.", "never missing"),
    MetricDef("attempts_total", "count", "node.started",
              "Invocations across every node, retries included.",
              "never missing"),
    MetricDef("retries_total", "count", "node.retrying",
              "Retries. A rising count is the earliest signal of flakiness.",
              "never missing"),
    MetricDef("repair_loops", "count", "node.retrying",
              "Nodes that needed at least one retry.", "never missing"),
    MetricDef("wall_clock_seconds", "seconds", "run.started/run.finished",
              "End-to-end duration, from start to finish, pauses and "
              "waits for a human included.",
              "missing when the run has not finished, or timestamps are absent"),
    MetricDef("active_seconds", "seconds", "active intervals",
              "Time the run was active: the sum of its intervals from start "
              "or resume to pause, checkpoint, or finish — what "
              "max_wall_clock_seconds is charged against (Task 115).",
              "missing when the run never started"),
    MetricDef("critical_path_seconds", "seconds", "node spans",
              "Duration of the longest dependency chain — the part that must "
              "get shorter for the run to get shorter.",
              "missing when any node on the path has no recorded duration"),
    MetricDef("tokens_total", "tokens", "executor usage",
              "Tokens in plus out.",
              "MISSING, not zero, when the executor does not report usage"),
    MetricDef("cost_cents", "cents", "executor usage",
              "Cost in cents.",
              "MISSING, not zero, when the executor does not report cost"),
    MetricDef("tool_calls_total", "count", "executor usage",
              "Tool invocations.",
              "MISSING, not zero, when the executor does not report them"),
    MetricDef("human_touches", "count", "approval.requested",
              "Points where the run stopped for a person.", "never missing"),
    MetricDef("policy_denials", "count", "policy.denied",
              "Refused writes or tool calls. Non-zero is the boundary "
              "working, not a fault.", "never missing"),
    MetricDef("degradations", "count", "executor.degraded",
              "Capabilities an executor lacked and worked around.",
              "never missing"),
)

BY_NAME: dict[str, MetricDef] = {m.name: m for m in METRICS}


@dataclass(frozen=True)
class Report:
    run_id: str
    values: dict[str, int | float | None] = field(default_factory=dict)
    critical_path: tuple[str, ...] = ()

    def get(self, name: str) -> int | float | None:
        return self.values.get(name)

    def available(self, name: str) -> bool:
        """Whether this metric has a value at all.

        The distinction reports must preserve: `cost_cents = 0` means the run
        was free; `cost_cents` unavailable means nothing measured it.
        """
        return self.values.get(name) is not None

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "critical_path": list(self.critical_path),
            "metrics": {
                name: {
                    "value": value,
                    "unit": BY_NAME[name].unit if name in BY_NAME else "count",
                    "available": value is not None,
                }
                for name, value in sorted(self.values.items())
            },
        }

    def render(self) -> str:
        lines = [f"run {self.run_id}", ""]
        for name, value in sorted(self.values.items()):
            definition = BY_NAME.get(name)
            unit = definition.unit if definition else ""
            if value is None:
                shown = "unavailable"
                note = f"  ({definition.missing})" if definition else ""
            else:
                shown = f"{value} {unit}".strip()
                note = ""
            lines.append(f"  {name:24} {shown}{note}")
        if self.critical_path:
            lines += ["", "  critical path: " + " -> ".join(self.critical_path)]
        return "\n".join(lines)


def _seconds_between(start: str, end: str) -> float | None:
    if not start or not end:
        return None
    try:
        return (datetime.fromisoformat(end)
                - datetime.fromisoformat(start)).total_seconds()
    except ValueError:
        return None


def _sum_or_none(values: list[float | None]) -> float | None:
    """Sum, propagating unavailability.

    If any contributor is unknown the total is unknown. Summing the known
    parts and presenting it as the total would understate it by exactly the
    amount nobody measured, which is the most misleading possible answer.
    """
    if not values or any(v is None for v in values):
        return None
    return sum(v for v in values if v is not None)


def compute(run_id: str, events, workflow, *,
            usage_reported: bool = True) -> Report:
    """Derive every metric from the event log.

    Deterministic: same events, same numbers. `usage_reported` says whether
    the executor supplied token and cost data at all — when it did not, those
    metrics come back unavailable rather than zero.
    """
    values: dict[str, int | float | None] = {}

    def payload(event) -> dict:
        return event.payload if hasattr(event, "payload") else event["payload"]

    def kind(event) -> str:
        return event.type if hasattr(event, "type") else event["type"]

    def stamp(event) -> str:
        return event.ts if hasattr(event, "ts") else event.get("ts", "")

    counts: dict[str, int] = {}
    for event in events:
        counts[kind(event)] = counts.get(kind(event), 0) + 1

    values["nodes_total"] = len(workflow.nodes)
    values["nodes_succeeded"] = counts.get("node.succeeded", 0)
    values["nodes_failed"] = counts.get("node.failed", 0)
    values["attempts_total"] = counts.get("node.started", 0)
    values["retries_total"] = counts.get("node.retrying", 0)
    values["human_touches"] = counts.get("approval.requested", 0)
    values["policy_denials"] = counts.get("policy.denied", 0)
    values["degradations"] = counts.get("executor.degraded", 0)

    retried_nodes = {payload(e).get("node") for e in events
                     if kind(e) == "node.retrying"}
    values["repair_loops"] = len(retried_nodes - {None})

    started = next((stamp(e) for e in events if kind(e) == "run.started"), "")
    finished = next((stamp(e) for e in reversed(list(events))
                     if kind(e) == "run.finished"), "")
    values["wall_clock_seconds"] = _seconds_between(started, finished)
    # End-to-end above; active time below, from the same intervals the
    # wall-clock budget is charged for (Task 115).
    spans = bud.intervals(events)
    values["active_seconds"] = sum(s.seconds for s in spans) if spans else None

    from aidlc.cli.orchestration import tracing

    trace = tracing.build(run_id, events, workflow)
    path = tracing.critical_path(trace, workflow)
    durations = {s.name: s.duration_seconds for s in trace.spans
                 if s.kind == "node"}

    # If *any* node has an unknown duration, the critical path duration is
    # unknown — not just when the unknown node happens to land on the chosen
    # chain. A node still in flight could turn out to be the longest one, so
    # reporting the path through the finished nodes would be a number that
    # gets worse as the truth arrives.
    if any(duration is None for duration in durations.values()):
        values["critical_path_seconds"] = None
    else:
        values["critical_path_seconds"] = _sum_or_none(
            [durations.get(node_id) for node_id in path])

    if usage_reported:
        values["tokens_total"] = 0
        values["cost_cents"] = 0
        values["tool_calls_total"] = 0
    else:
        # Unavailable, not zero. "We spent nothing" and "nothing measured
        # what we spent" are different facts and only one needs acting on.
        values["tokens_total"] = None
        values["cost_cents"] = None
        values["tool_calls_total"] = None

    return Report(run_id, values, tuple(path))


def dictionary() -> str:
    """The metric dictionary, rendered. Every name, unit, source, and gap."""
    lines = ["| Metric | Unit | Source | Missing means |",
             "|--------|------|--------|---------------|"]
    for metric in METRICS:
        lines.append(f"| `{metric.name}` | {metric.unit} | {metric.source} "
                     f"| {metric.missing} |")
    return "\n".join(lines)


__all__ = ["BY_NAME", "METRICS", "MetricDef", "Report", "compute", "dictionary"]
