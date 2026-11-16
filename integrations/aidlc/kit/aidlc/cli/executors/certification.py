"""Adapter certification — what an executor actually supports, proved.

An executor *declaring* a capability and an executor *having* one are different
claims. This runs the same conformance suite against each and records what it
observed, so routing can exclude an adapter that cannot satisfy a workflow
rather than discovering it mid-run.

Two rules:

**A declaration that fails its probe is a failure, not a downgrade.** Silently
recording "does not support structured output" for an adapter that *claims* to
would hide a broken integration behind a graceful degradation. The claim is
wrong and someone needs to know.

**Certification records the version it tested.** An adapter is a moving target;
a result with no version attached is a result nobody can reproduce or trust
next month.

Conformance levels are cumulative, so a level is a promise about everything
below it. A level that only promised its own tier would let an adapter certify
"advanced" while failing to return a result at all.

Verifies: REQ-AIDLC-012, REQ-AIDLC-020
"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal

from aidlc.cli.executors.base import (
    Executor,
    InvocationRequest,
)

Level = Literal["none", "basic", "standard", "advanced"]

# Cumulative: each level requires everything below it. A level that promised
# only its own tier would let an adapter certify "advanced" while failing to
# return a result at all.
LEVEL_REQUIREMENTS: dict[str, tuple[str, ...]] = {
    "basic": ("invokes", "returns_result", "reports_terminal_reason"),
    "standard": ("cancellation", "reports_duration"),
    "advanced": ("structured_output", "reports_usage"),
}
LEVEL_ORDER: tuple[Level, ...] = ("none", "basic", "standard", "advanced")


@dataclass(frozen=True)
class Probe:
    name: str
    passed: bool
    detail: str = ""
    declared: bool | None = None    # what the adapter claimed, when it claimed

    @property
    def contradicts_declaration(self) -> bool:
        """The adapter said yes and the probe said no.

        Distinct from simply lacking a capability: a broken claim is a defect,
        an honest absence is a documented fallback.
        """
        return self.declared is True and not self.passed


@dataclass(frozen=True)
class Certificate:
    adapter: str
    version: str
    level: Level
    probes: tuple[Probe, ...] = ()
    certified_at: str = ""
    notes: tuple[str, ...] = field(default_factory=tuple)

    @property
    def broken_claims(self) -> tuple[Probe, ...]:
        return tuple(p for p in self.probes if p.contradicts_declaration)

    @property
    def trustworthy(self) -> bool:
        """Whether the adapter's declarations can be believed.

        An adapter with a broken claim is untrustworthy even at a level it
        passes — the routing layer reads declarations, not certificates.
        """
        return not self.broken_claims

    def supports(self, capability: str) -> bool:
        for probe in self.probes:
            if probe.name == capability:
                return probe.passed
        return False

    def to_dict(self) -> dict[str, Any]:
        return {
            "adapter": self.adapter, "version": self.version,
            "level": self.level, "certified_at": self.certified_at,
            "trustworthy": self.trustworthy,
            "probes": [
                {"name": p.name, "passed": p.passed, "declared": p.declared,
                 "detail": p.detail}
                for p in self.probes
            ],
            "broken_claims": [p.name for p in self.broken_claims],
            "notes": list(self.notes),
        }

    def render(self) -> str:
        lines = [f"{self.adapter} {self.version} — level: {self.level}"]
        for probe in self.probes:
            mark = "pass" if probe.passed else "FAIL"
            claim = ""
            if probe.contradicts_declaration:
                claim = "  [DECLARED but does not work]"
            lines.append(f"  {mark}  {probe.name}{claim}")
            if probe.detail:
                lines.append(f"        {probe.detail}")
        if not self.trustworthy:
            lines.append("")
            lines.append("  This adapter's declarations cannot be believed: "
                         f"{[p.name for p in self.broken_claims]}. Routing "
                         "reads declarations, so a broken claim is a defect "
                         "rather than a documented fallback.")
        return "\n".join(lines)


def _request(*, expect_schema: str = "",
             deadline_seconds: int = 30) -> InvocationRequest:
    return InvocationRequest(
        run_id="certification", node_id="probe", attempt=1,
        agent_id="probe", instructions="Return the word ok.",
        tools=(), deadline_seconds=deadline_seconds,
        expect_schema=expect_schema)


def certify(executor: Executor, *, version: str = "unknown",
            deadline_seconds: int = 30) -> Certificate:
    """Run the conformance suite against `executor` and record what happened.

    Deliberately behavioural: it invokes rather than reading declarations,
    because reading declarations is what the routing layer already does and
    the point here is to find out whether they are true. A model-backed
    executor needs a longer `deadline_seconds` than the 30 s default.
    """
    capabilities = executor.capabilities()
    probes: list[Probe] = []
    notes: list[str] = []

    try:
        result = executor.invoke(_request(deadline_seconds=deadline_seconds))
        probes.append(Probe("invokes", True, "invocation returned"))
    except Exception as exc:  # any failure to return is a failure to invoke
        probes.append(Probe("invokes", False, f"raised {type(exc).__name__}: {exc}"))
        return Certificate(capabilities.name, version, "none", tuple(probes),
                           datetime.now(UTC).isoformat(timespec="seconds"),
                           ("the executor raised rather than returning a "
                            "result; provider failures must be values",))

    probes.append(Probe(
        "returns_result", result is not None,
        "an InvocationResult, not an exception"))
    probes.append(Probe(
        "reports_terminal_reason", bool(result.reason),
        f"reason={result.reason!r}"))
    probes.append(Probe(
        "reports_duration", result.usage.duration_seconds >= 0,
        f"{result.usage.duration_seconds:.3f}s"))

    # Declared-versus-observed. A claim that fails is a defect, not a
    # downgrade — recording it as an absence would hide a broken integration
    # behind a graceful fallback.
    structured = executor.invoke(_request(
        expect_schema="probe-v1", deadline_seconds=deadline_seconds)) \
        if capabilities.structured_output else None
    probes.append(Probe(
        "structured_output",
        bool(structured and structured.structured is not None)
        if capabilities.structured_output else False,
        "returned a structured payload" if capabilities.structured_output
        else "not declared",
        declared=capabilities.structured_output))

    # Usage is a claim about spend, and budgets act on it. Counters must be
    # non-negative, and an executor that itself judged its usage not
    # believable (a `reports_usage` degradation, e.g. a completed model call
    # that cost nothing) has broken the claim — whatever the numbers say.
    # Cost is a separate claim (ADR-007 decision 6): checked only when
    # `reports_cost` is declared, and then it must be a number, not None.
    cost = result.usage.cost_cents
    counters: tuple[int, ...] = (result.usage.tokens_in, result.usage.tokens_out,
                                 result.usage.tool_calls)
    cost_broken = ""
    if capabilities.reports_cost:
        if cost is None:
            cost_broken = "reports_cost is declared but no cost was reported"
        else:
            counters = (*counters, cost)
    disowned = [d.fallback for d in result.degraded
                if d.capability == "reports_usage"]
    usage_ok = (capabilities.reports_usage and min(counters) >= 0
                and not disowned and not cost_broken)
    if not capabilities.reports_usage:
        usage_detail = "not declared; token and cost budgets cannot be enforced"
    elif disowned:
        usage_detail = f"declared, but the executor disowned it: {disowned[0]}"
    elif cost_broken:
        usage_detail = f"declared, but {cost_broken}"
    elif min(counters) < 0:
        usage_detail = f"declared, but a counter is negative: {counters}"
    elif not capabilities.reports_cost:
        usage_detail = "token counters present; cost not reported (not claimed)"
    else:
        usage_detail = "usage counters present"
    probes.append(Probe("reports_usage", usage_ok, usage_detail,
                        declared=capabilities.reports_usage))

    # Cancelling a node that is *not running* legitimately returns False, so
    # the probe checks that `cancel` is callable and well-behaved rather than
    # that it returns True. Actually cancelling a live invocation needs a
    # long-running process; that is covered by the executor contract tests
    # (`test_a_timeout_kills_the_process_and_is_reported`), and certifying it
    # here would mean every certification run took a minute.
    cancel_ok = True
    cancel_detail = ("cancel() is callable and returns a bool"
                     if capabilities.cancellation
                     else "not declared; an in-flight attempt runs to its "
                          "deadline")
    if capabilities.cancellation:
        try:
            cancel_ok = isinstance(executor.cancel("certification", "probe"),
                                   bool)
            if not cancel_ok:
                cancel_detail = "cancel() did not return a bool"
        except Exception as exc:  # any raise from cancel() is a broken claim
            cancel_ok = False
            cancel_detail = f"cancel() raised {type(exc).__name__}: {exc}"
    else:
        cancel_ok = False
    probes.append(Probe("cancellation", cancel_ok, cancel_detail,
                        declared=capabilities.cancellation))

    # Resume is proved by resuming: the first result's session is handed
    # back, and the executor must continue it — not quietly start afresh
    # (which it would report as a `session_resume` degradation).
    if capabilities.session_resume:
        resume_ok, resume_detail = _probe_resume(executor, result,
                                                 deadline_seconds)
    else:
        resume_ok = False
        resume_detail = "not declared; context is rebuilt from the ledger"
    probes.append(Probe("session_resume", resume_ok, resume_detail,
                        declared=capabilities.session_resume or None))

    if not capabilities.reports_usage:
        notes.append("Token and cost budgets cannot be enforced against this "
                     "adapter; those metrics will report unavailable, not zero.")
    if not capabilities.cancellation:
        notes.append("Cancellation is best-effort: an in-flight attempt runs "
                     "to its deadline.")

    return Certificate(capabilities.name, version, _level(probes),
                       tuple(probes),
                       datetime.now(UTC).isoformat(timespec="seconds"),
                       tuple(notes))


def _probe_resume(executor: Executor, first,
                  deadline_seconds: int) -> tuple[bool, str]:
    if not first.session_id:
        return False, ("declared, but the first invocation returned no "
                       "session id to resume")
    try:
        resumed = executor.invoke(dataclasses.replace(
            _request(deadline_seconds=deadline_seconds),
            session_id=first.session_id))
    except Exception as exc:  # any raise is a broken claim
        return False, f"resuming raised {type(exc).__name__}: {exc}"
    fell_back = [d.fallback for d in resumed.degraded
                 if d.capability == "session_resume"]
    if fell_back:
        return False, f"declared, but the resume fell back: {fell_back[0]}"
    if resumed.reason != "completed":
        return False, (f"declared, but the resumed invocation ended "
                       f"{resumed.reason!r}: {resumed.detail[:200]}")
    return True, f"resumed session {first.session_id}"


def _level(probes: list[Probe]) -> Level:
    """The highest level whose requirements — and every lower level's — hold."""
    passed = {p.name for p in probes if p.passed}
    level: Level = "none"
    for candidate in ("basic", "standard", "advanced"):
        if set(LEVEL_REQUIREMENTS[candidate]) <= passed:
            level = candidate
        else:
            break
    return level


def meets(certificate: Certificate, required: tuple[str, ...]) -> list[str]:
    """Capabilities `required` that this adapter does not actually have.

    What routing consults to exclude an adapter *before* a run rather than
    during one.
    """
    return sorted(c for c in required if not certificate.supports(c))


def at_least(certificate: Certificate, level: Level) -> bool:
    return LEVEL_ORDER.index(certificate.level) >= LEVEL_ORDER.index(level)


__all__ = [
    "LEVEL_ORDER", "LEVEL_REQUIREMENTS",
    "Certificate", "Level", "Probe",
    "at_least", "certify", "meets",
]
