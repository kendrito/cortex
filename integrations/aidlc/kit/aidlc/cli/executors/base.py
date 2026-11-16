"""The executor contract — the only place a provider is known.

Everything above this line reasons about capabilities; everything below it
talks to something specific. That separation is what keeps the core
provider-neutral, and it survives only if nothing leaks upward.

Two rules make it survive:

**Capability negotiation, not feature assumption.** An executor declares what
it supports. A workflow needing something it lacks fails *explicitly*, at
admission, with both sides named — rather than half-working and producing a
worse result that looks like a normal one.

**Degradation is recorded, never silent.** When an executor falls back — text
instead of structured output, rebuilt context instead of a resumed session —
it says so, and the run keeps the record. An executor that quietly produced a
worse answer is indistinguishable from one that worked, which is how a
provider regression goes unnoticed for a month.

Credentials are injected here and nowhere else. They do not enter context,
artifacts, or events.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §7

Verifies: REQ-AIDLC-012, REQ-AIDLC-019
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

# Why an invocation ended. Closed, because a caller must be able to decide
# what to do next without parsing prose.
TerminalReason = Literal[
    "completed",        # the worker finished and produced a result
    "failed",           # it ran and did not succeed
    "timeout",          # the deadline passed
    "cancelled",        # something asked it to stop
    "policy_denied",    # it tried something its permissions forbid
    "unavailable",      # the executor itself could not run
    "malformed_output",  # it produced something unparseable
]

# Reasons that mean "the work might succeed on another try". Kept next to the
# taxonomy so the two cannot drift apart.
RETRYABLE_REASONS = frozenset({"timeout", "unavailable"})


class ExecutorError(RuntimeError):
    """Raised when an executor cannot be used as asked."""


class CapabilityError(ExecutorError):
    """Raised when a required capability is absent. Never silently degraded."""


@dataclass(frozen=True)
class ExecutorCapabilities:
    """What an executor can actually do.

    Everything defaults to *off*. An executor that forgets to declare a
    capability is treated as lacking it, which produces an explicit refusal
    rather than a silent assumption that happens to be wrong.
    """
    name: str
    structured_output: bool = False
    session_resume: bool = False
    streaming: bool = False
    cancellation: bool = False
    # Token counters (ADR-007 decision 6). Cost is a separate claim: an
    # executor whose provider reports tokens but no price declares
    # `reports_usage` without `reports_cost`.
    reports_usage: bool = False
    reports_cost: bool = False
    tools: frozenset[str] = field(default_factory=frozenset)

    def supports(self, capability: str) -> bool:
        return bool(getattr(self, capability, False))

    def missing(self, required) -> list[str]:
        return sorted(c for c in required if not self.supports(c))


@dataclass(frozen=True)
class InvocationRequest:
    """Everything a worker needs, and nothing it does not."""
    run_id: str
    node_id: str
    attempt: int
    agent_id: str
    instructions: str
    # What the worker should know. Content only when the executor cannot
    # read files itself; otherwise a listing of the manifest's paths, so the
    # repository's bytes are not copied into a request they need not be in.
    context: str = ""
    tools: tuple[str, ...] = ()
    write_scope: tuple[str, ...] = ()
    # Where the worker runs: its own worktree when it writes, the project
    # root when it only reads. Empty means "the executor's own default".
    cwd: str = ""
    # Provenance of `context` — paths, sizes, and digests, never content.
    # The answer to "why did the agent not know X?" is in here.
    context_manifest: dict[str, Any] = field(default_factory=dict)
    deadline_seconds: int = 300
    # Makes an external effect recordable exactly once, so replaying an
    # invocation cannot repeat it.
    idempotency_key: str = ""
    session_id: str = ""
    # Set on a repair attempt (Runtime LLD §8): the verifier's structured
    # failure — which node, which attempt, what it said. Empty otherwise.
    # The same text is appended to `instructions` for executors that only
    # read those.
    failure: dict[str, Any] = field(default_factory=dict)
    expect_schema: str = ""       # for structured output
    env: dict[str, str] = field(default_factory=dict)

    def require(self, capabilities: ExecutorCapabilities) -> None:
        """Refuse before starting if the executor cannot do what is asked."""
        unsupported = sorted(set(self.tools) - set(capabilities.tools))
        if unsupported:
            raise CapabilityError(
                f"{capabilities.name} does not provide tool(s) {unsupported} "
                f"required by node {self.node_id!r}. Running without them "
                "would produce a result that looks complete and is not."
            )
        if self.expect_schema and not capabilities.structured_output:
            raise CapabilityError(
                f"{capabilities.name} cannot return structured output, which "
                f"node {self.node_id!r} requires ({self.expect_schema})."
            )


@dataclass(frozen=True)
class Usage:
    tokens_in: int = 0
    tokens_out: int = 0
    tool_calls: int = 0
    # None: the executor reported no cost (ADR-007 decision 6). Recorded as
    # null, never as 0 — "free" and "unpriced" are different facts.
    cost_cents: int | None = 0
    duration_seconds: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "tokens_in": self.tokens_in, "tokens_out": self.tokens_out,
            "tool_calls": self.tool_calls, "cost_cents": self.cost_cents,
            "duration_seconds": round(self.duration_seconds, 3),
        }


@dataclass(frozen=True)
class Degradation:
    """A capability the executor did not have, and what it did instead."""
    capability: str
    fallback: str

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.capability} unavailable; {self.fallback}"


@dataclass(frozen=True)
class InvocationResult:
    """What came back. Always a result — never a raised provider exception.

    Provider failures are values, not exceptions, so a run records them and
    decides what to do rather than unwinding through the scheduler.
    """
    reason: TerminalReason
    output: str = ""
    structured: dict[str, Any] | None = None
    usage: Usage = field(default_factory=Usage)
    degraded: tuple[Degradation, ...] = ()
    session_id: str = ""
    detail: str = ""
    truncated: bool = False

    @property
    def ok(self) -> bool:
        return self.reason == "completed"

    @property
    def retryable(self) -> bool:
        return self.reason in RETRYABLE_REASONS

    def to_dict(self) -> dict[str, Any]:
        return {
            "reason": self.reason,
            "detail": self.detail,
            "truncated": self.truncated,
            "usage": self.usage.to_dict(),
            "degraded": [{"capability": d.capability, "fallback": d.fallback}
                         for d in self.degraded],
            "structured": self.structured,
        }


@runtime_checkable
class Executor(Protocol):
    """What every executor implements. Deliberately small.

    A large interface is a large surface for providers to diverge on; the
    contract tests in `tests/test_executors.py` run this same suite against
    every implementation.
    """

    def capabilities(self) -> ExecutorCapabilities: ...

    def invoke(self, request: InvocationRequest) -> InvocationResult: ...

    def cancel(self, run_id: str, node_id: str) -> bool: ...


def negotiate(executor: Executor, request: InvocationRequest,
              *, required: tuple[str, ...] = ()) -> list[Degradation]:
    """Check an executor against a request before invoking it.

    Returns the degradations the caller should expect and record. Raises
    `CapabilityError` for anything the request *requires* — the distinction
    is the point: a missing nice-to-have is recorded, a missing requirement
    is refused.
    """
    capabilities = executor.capabilities()
    request.require(capabilities)

    missing = capabilities.missing(required)
    if missing:
        raise CapabilityError(
            f"{capabilities.name} lacks required capability/ies {missing}")

    degradations: list[Degradation] = []
    if request.session_id and not capabilities.session_resume:
        degradations.append(Degradation(
            "session_resume", "context rebuilt from the ledger"))
    if not capabilities.reports_usage:
        degradations.append(Degradation(
            "reports_usage", "token and cost budgets cannot be enforced"))
    elif not capabilities.reports_cost:
        degradations.append(Degradation(
            "reports_cost", "tokens are reported, cost is not: it is recorded "
            "as null and a cost budget cannot be enforced"))
    if not capabilities.cancellation:
        degradations.append(Degradation(
            "cancellation", "an in-flight attempt runs to its deadline"))
    return degradations


def truncate(text: str, limit: int) -> tuple[str, bool]:
    """Cap output, and say that it was capped.

    Silent truncation is how a diagnosis goes missing: the message a reader
    needed was in the part that got cut, and nothing said so.
    """
    if limit <= 0 or len(text) <= limit:
        return text, False
    marker = f"\n... [truncated at {limit} characters] ...\n"
    return text[:limit] + marker, True


__all__ = [
    "RETRYABLE_REASONS",
    "CapabilityError", "Degradation", "Executor", "ExecutorCapabilities",
    "ExecutorError", "InvocationRequest", "InvocationResult", "TerminalReason",
    "Usage", "negotiate", "truncate",
]
