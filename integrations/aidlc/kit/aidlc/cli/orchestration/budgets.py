"""Budgets — limits, usage, and the decision to stop.

A budget is not a suggestion. It is the mechanism that turns "the agent ran
forever" into a recorded terminal state with a reason attached, which is the
difference between a run you can debug and a process you have to kill.

Two rules:

**Every loop is bounded.** There is no unlimited budget. A budget you can set
to zero or infinity is a budget somebody will set to infinity the first time it
is inconvenient.

**Exhaustion is reported before the limit is crossed, not after.** `check()`
answers "may I spend this?", so the run stops at the boundary with its evidence
intact rather than one step past it with a half-finished effect.

**The wall clock is the ledger's, not the process's (Task 115).** A run is
charged for its *active intervals* — from `run.started`, `run.resumed`, or a
resume request to `run.paused`, `run.checkpointed`, or `run.finished`
(`intervals`). Time spent waiting for a human is not charged, and a resumed
run continues the budget its earlier sessions spent instead of starting a
fresh one: `Usage.prior_seconds` carries what the ledger says was spent
before this session, and the session's own monotonic clock adds to it.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3

Verifies: REQ-AIDLC-012, REQ-AIDLC-031
"""

from __future__ import annotations

import time
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

# Every dimension a run can exhaust, with the default and why it exists.
LIMITS: dict[str, int] = {
    # A repair loop that never gives up burns a budget with nothing to show.
    "max_attempts_per_node": 3,
    # ADR-002's default. More concurrency multiplies scope conflicts faster
    # than it multiplies throughput.
    "max_concurrent_nodes": 3,
    # The only bound that still applies when a worker is stuck rather than
    # failing — a hung process reports no tokens and no tool calls.
    "max_wall_clock_seconds": 3600,
    # Cost proxies. Zero means "not tracked by this executor", which is
    # different from "unlimited" — see `check`.
    "max_tokens": 0,
    "max_tool_calls": 0,
    "max_cost_cents": 0,
}

# Dimensions where 0 means "this executor does not report it" rather than
# "no spending allowed". Distinguishing them matters: treating an
# unreported dimension as a zero limit would stop every run instantly.
OPTIONAL_LIMITS = frozenset({"max_tokens", "max_tool_calls", "max_cost_cents"})


class BudgetError(ValueError):
    """Raised when a budget is malformed. Exhaustion is not an error."""


@dataclass(frozen=True)
class Usage:
    """What a run has spent so far."""
    attempts: dict[str, int] = field(default_factory=dict)   # node -> count
    tokens: int = 0
    tool_calls: int = 0
    cost_cents: int = 0
    # `None` rather than 0.0 for "not started": a run whose clock happens to
    # begin at monotonic zero would otherwise never register elapsed time,
    # because 0.0 is falsy. The wall clock is the only bound that catches a
    # worker that is stuck rather than failing, so it must not have a hole.
    started_at: float | None = None
    # Active seconds this run's earlier sessions spent, from the ledger
    # (`consumed_seconds`): a resumed run continues its budget (Task 115).
    prior_seconds: float = 0.0

    def elapsed(self, now: float | None = None) -> float:
        """Active seconds: earlier sessions' plus this session's so far."""
        if self.started_at is None:
            return self.prior_seconds
        return self.prior_seconds + (
            (now if now is not None else time.monotonic()) - self.started_at)

    def with_attempt(self, node_id: str) -> Usage:
        attempts = dict(self.attempts)
        attempts[node_id] = attempts.get(node_id, 0) + 1
        return replace(self, attempts=attempts)

    def with_spend(self, *, tokens: int = 0, tool_calls: int = 0,
                   cost_cents: int = 0) -> Usage:
        return replace(self, tokens=self.tokens + tokens,
                       tool_calls=self.tool_calls + tool_calls,
                       cost_cents=self.cost_cents + cost_cents)

    def to_dict(self) -> dict[str, Any]:
        return {
            "attempts": dict(sorted(self.attempts.items())),
            "tokens": self.tokens, "tool_calls": self.tool_calls,
            "cost_cents": self.cost_cents,
        }


@dataclass(frozen=True)
class Decision:
    """Whether spending is allowed, and the evidence either way."""
    allowed: bool
    limit: str = ""
    observed: int = 0
    ceiling: int = 0
    reason: str = ""

    def __bool__(self) -> bool:
        return self.allowed


ALLOWED = Decision(allowed=True)


def normalize(raw: dict[str, Any] | None, *,
              source: str = "<budgets>") -> dict[str, int]:
    """Validate a budget mapping, filling defaults for anything unset."""
    out = dict(LIMITS)
    for key, value in (raw or {}).items():
        if key not in LIMITS:
            raise BudgetError(
                f"{source}: unknown budget {key!r}; known: {sorted(LIMITS)}")
        if not isinstance(value, int) or isinstance(value, bool):
            raise BudgetError(f"{source}: {key} must be an integer, got {value!r}")
        if value < 0:
            raise BudgetError(f"{source}: {key} must not be negative")
        if value == 0 and key not in OPTIONAL_LIMITS:
            raise BudgetError(
                f"{source}: {key} must be positive. Zero would end the run "
                "before it started, which is a confusing way to say 'off'.")
        out[key] = value
    return out


def check_attempt(limits: dict[str, int], usage: Usage,
                  node_id: str) -> Decision:
    """May `node_id` start another attempt?"""
    ceiling = limits["max_attempts_per_node"]
    observed = usage.attempts.get(node_id, 0)
    if observed >= ceiling:
        return Decision(
            False, "max_attempts_per_node", observed, ceiling,
            f"node {node_id!r} has used {observed} of {ceiling} attempts")
    return ALLOWED


def check_wall_clock(limits: dict[str, int], usage: Usage,
                     now: float | None = None) -> Decision:
    ceiling = limits["max_wall_clock_seconds"]
    observed = int(usage.elapsed(now))
    if observed >= ceiling:
        return Decision(
            False, "max_wall_clock_seconds", observed, ceiling,
            f"run has been going {observed}s of {ceiling}s (active time, "
            "counted across every start and resume)")
    return ALLOWED


def check_spend(limits: dict[str, int], usage: Usage, *,
                tokens: int = 0, tool_calls: int = 0,
                cost_cents: int = 0) -> Decision:
    """May the run spend this much more?

    Asked *before* spending, so exhaustion stops at the boundary with the
    evidence intact rather than one step past it with a half-finished effect.
    """
    for key, observed, delta in (
        ("max_tokens", usage.tokens, tokens),
        ("max_tool_calls", usage.tool_calls, tool_calls),
        ("max_cost_cents", usage.cost_cents, cost_cents),
    ):
        ceiling = limits[key]
        if ceiling == 0:
            continue  # not tracked by this executor
        if observed + delta > ceiling:
            return Decision(
                False, key, observed, ceiling,
                f"{key} would reach {observed + delta} of {ceiling}")
    return ALLOWED


def check_all(limits: dict[str, int], usage: Usage, node_id: str, *,
              now: float | None = None) -> Decision:
    """Every limit relevant to admitting one attempt, cheapest first."""
    for decision in (check_wall_clock(limits, usage, now),
                     check_attempt(limits, usage, node_id),
                     check_spend(limits, usage)):
        if not decision.allowed:
            return decision
    return ALLOWED


def start(usage: Usage | None = None, *, now: float | None = None) -> Usage:
    return replace(usage or Usage(),
                   started_at=now if now is not None else time.monotonic())


# ---------------------------------------------------------------------------
# The wall clock, from the ledger (Task 115)
# ---------------------------------------------------------------------------

# Events that open an active interval. A resume request is the `note` both
# engines' `run resume` records first ("resume requested").
OPENING_EVENTS = frozenset({"run.started", "run.resumed"})
RESUME_NOTE = "resume requested"
# Events that close one: the run waits for a human, its harness session
# stopped, or it ended.
CLOSING_EVENTS = frozenset({"run.paused", "run.checkpointed", "run.finished"})


@dataclass(frozen=True)
class Interval:
    """One stretch of a run's life that its wall-clock budget is charged for."""
    start: str              # the opening event's `ts`
    end: str                # the closing event's `ts`, else the last event's
    closed_by: str = ""     # the closing event's type; "" when none closed it

    @property
    def seconds(self) -> int:
        return _seconds(self.start, self.end)

    def to_dict(self) -> dict[str, Any]:
        return {"start": self.start, "end": self.end,
                "closed_by": self.closed_by, "seconds": self.seconds}


def _field(event: Any, name: str) -> Any:
    if isinstance(event, dict):
        return event.get(name)
    return getattr(event, name, None)


def _seconds(start: str, end: str) -> int:
    """Whole seconds from `start` to `end`. 0 when either is unreadable, or
    when the clocks of the two processes that wrote them disagree so far
    that the end precedes the start."""
    try:
        delta = (datetime.fromisoformat(end)
                 - datetime.fromisoformat(start)).total_seconds()
    except (TypeError, ValueError):
        return 0
    return max(0, round(delta))


def opens_interval(event: Any) -> bool:
    kind = _field(event, "type")
    if kind in OPENING_EVENTS:
        return True
    payload = _field(event, "payload")
    return kind == "note" and isinstance(payload, dict) \
        and payload.get("note") == RESUME_NOTE


def closes_interval(event: Any) -> bool:
    return _field(event, "type") in CLOSING_EVENTS


def intervals(events: Iterable[Any]) -> list[Interval]:
    """A run's active intervals, in ledger order.

    `events` are ledger events (`Event`, or its `to_dict()` form) in `seq`
    order: the order comes from the sequence and only the durations from
    each event's `ts`, so clocks that differ between processes can shorten
    an interval, never reorder one. An interval opens at `run.started`,
    `run.resumed`, or a resume request, and closes at `run.paused`,
    `run.checkpointed`, or `run.finished`. One still open when the next
    opening arrives belonged to a session that ended without saying so (a
    crash): it closes at the last event before that opening — a heartbeat
    included, which is how a live session keeps extending its interval. One
    still open at the end of the log runs to the last event. Events recorded
    while no interval is open — an answer or an approval given while the run
    is paused — open nothing.
    """
    out: list[Interval] = []
    start = ""
    last = ""
    for event in events:
        ts = str(_field(event, "ts") or "")
        if opens_interval(event):
            if start:
                out.append(Interval(start, last or start))
            start = ts
        elif start and closes_interval(event):
            out.append(Interval(start, ts, str(_field(event, "type"))))
            start = ""
        last = ts or last
    if start:
        out.append(Interval(start, last or start))
    return out


def consumed_seconds(events: Iterable[Any]) -> int:
    """The active seconds a run has spent, from its ledger."""
    return sum(interval.seconds for interval in intervals(events))


def wall_clock_report(ceiling: int, consumed: int) -> dict[str, int]:
    """The wall-clock budget, as `run status` shows it."""
    return {"max_wall_clock_seconds": ceiling, "consumed_seconds": consumed,
            "remaining_seconds": max(0, ceiling - consumed)}


__all__ = [
    "ALLOWED", "CLOSING_EVENTS", "LIMITS", "OPENING_EVENTS",
    "OPTIONAL_LIMITS", "RESUME_NOTE",
    "BudgetError", "Decision", "Interval", "Usage",
    "check_all", "check_attempt", "check_spend", "check_wall_clock",
    "closes_interval", "consumed_seconds", "intervals", "normalize",
    "opens_interval", "start", "wall_clock_report",
]
