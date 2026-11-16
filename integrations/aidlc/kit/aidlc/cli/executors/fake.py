"""A deterministic, scripted executor.

Exists so the runtime can be tested without a model. Every contract test, every
fault-injection case, and every evaluation run drives this — which means its
behaviour has to be *exactly* specified, not approximately convincing.

Determinism is the whole value. The same script and the same request produce
the same result, forever, on every machine. A "realistic" fake that varies is
a fake that makes failures unreproducible, which is worse than no fake at all.

Verifies: REQ-AIDLC-012
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from aidlc.cli.executors.base import (
    Degradation,
    ExecutorCapabilities,
    InvocationRequest,
    InvocationResult,
    TerminalReason,
    Usage,
    truncate,
)


@dataclass
class Script:
    """What the fake should do for one node.

    `outcomes` is consumed in order across attempts, so "fail once then
    succeed" — the flake case the repair loop exists for — is expressible
    without any randomness.
    """
    outcomes: list[TerminalReason] = field(default_factory=lambda: ["completed"])
    output: str = "ok"
    structured: dict[str, Any] | None = None
    detail: str = ""
    usage: Usage = field(default_factory=Usage)
    delay_seconds: float = 0.0

    def outcome_for(self, attempt: int) -> TerminalReason:
        if not self.outcomes:
            return "completed"
        index = min(attempt - 1, len(self.outcomes) - 1)
        return self.outcomes[index]


class FakeExecutor:
    """Scripted executor. Records every request it received."""

    def __init__(self, scripts: dict[str, Script] | None = None, *,
                 name: str = "fake",
                 structured_output: bool = True,
                 session_resume: bool = False,
                 cancellation: bool = True,
                 reports_usage: bool = True,
                 reports_cost: bool | None = None,
                 tools: frozenset[str] | None = None,
                 output_limit: int = 100_000) -> None:
        self.scripts = scripts or {}
        self.calls: list[InvocationRequest] = []
        self.cancelled: list[tuple[str, str]] = []
        self._output_limit = output_limit
        self._capabilities = ExecutorCapabilities(
            name=name,
            structured_output=structured_output,
            session_resume=session_resume,
            streaming=False,
            cancellation=cancellation,
            reports_usage=reports_usage,
            # Unless told otherwise, the fake prices what it counts.
            reports_cost=reports_usage if reports_cost is None else reports_cost,
            tools=tools if tools is not None else frozenset({
                "read", "write", "run-tests", "run-build", "search", "review",
            }),
        )

    def capabilities(self) -> ExecutorCapabilities:
        return self._capabilities

    def invoke(self, request: InvocationRequest) -> InvocationResult:
        self.calls.append(request)
        script = self.scripts.get(request.node_id, Script())

        if script.delay_seconds:
            time.sleep(script.delay_seconds)

        reason = script.outcome_for(request.attempt)
        output, was_truncated = truncate(script.output, self._output_limit)

        degraded: list[Degradation] = []
        structured = script.structured
        if (structured is None and request.expect_schema
                and self._capabilities.structured_output):
            # Asked for a typed result and able to give one. A fixture that
            # declares the capability and never exercises it makes the
            # certification probe untestable.
            structured = {"schema": request.expect_schema, "ok": True}
        if structured is not None and not self._capabilities.structured_output:
            degraded.append(Degradation(
                "structured_output", "returned prose instead"))
            structured = None

        return InvocationResult(
            reason=reason,
            output=output,
            structured=structured if reason == "completed" else None,
            usage=script.usage,
            degraded=tuple(degraded),
            detail=script.detail,
            truncated=was_truncated,
            session_id=request.session_id,
        )

    def cancel(self, run_id: str, node_id: str) -> bool:
        self.cancelled.append((run_id, node_id))
        return self._capabilities.cancellation


__all__ = ["FakeExecutor", "Script"]
