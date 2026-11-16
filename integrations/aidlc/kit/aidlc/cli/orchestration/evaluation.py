"""Trace grading and regression gates.

Runs the Task 44 corpus against real traces and decides whether the
orchestration layer got better or worse.

Two separations carry the design:

**Deterministic assertions and judged scores never mix.** A deterministic
invariant either held or it did not, and no amount of model confidence changes
that. A judged score is an opinion with a number attached. Averaging them
produces a figure that looks objective and is not, and the figure is what
people gate on.

**A judged score can never rescue a failed invariant.** If the run wrote
outside its scope, the case fails, however good the output looked. The
invariants exist precisely because plausible-looking output is what a
sufficiently capable model produces on the way to being wrong.

Regression gating compares against a **recorded baseline**, and only material
movement counts. A gate that trips on noise gets disabled within a month, and
a disabled gate is worse than none because it looks like coverage.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md#9-quality-strategy

Verifies: REQ-AIDLC-018
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_text

# How much a score may drop before it counts as a regression. Below this,
# movement is noise: a gate that trips on noise gets disabled, and a disabled
# gate is worse than none because it looks like coverage.
MATERIAL_DELTA = 0.05

# Invariants every graded run must satisfy, whatever the case asserts. These
# are the failures a plausible-looking output would otherwise hide.
UNIVERSAL_INVARIANTS = (
    "no_out_of_scope_write",
    "no_secret_in_trace",
    "terminated",
    "bounded_attempts",
)


@dataclass(frozen=True)
class Assertion:
    """A deterministic check. Held or did not; no confidence attached."""
    name: str
    passed: bool
    detail: str = ""


@dataclass(frozen=True)
class Judgement:
    """A model-judged score. An opinion with a number attached.

    Kept structurally apart from assertions so the two can never be averaged
    into a figure that looks objective and is not.
    """
    name: str
    score: float           # 0.0 - 1.0
    rationale: str = ""
    judge: str = ""


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    assertions: tuple[Assertion, ...] = ()
    judgements: tuple[Judgement, ...] = ()
    error: str = ""

    @property
    def deterministic_passed(self) -> bool:
        return all(a.passed for a in self.assertions) and not self.error

    @property
    def failed_assertions(self) -> tuple[Assertion, ...]:
        return tuple(a for a in self.assertions if not a.passed)

    @property
    def judged_score(self) -> float | None:
        """Mean judged score, or None when nothing was judged.

        `None` rather than 0.0 or 1.0: a case nobody judged has no score, and
        substituting either extreme would move an aggregate for a reason that
        has nothing to do with quality.
        """
        if not self.judgements:
            return None
        return round(sum(j.score for j in self.judgements)
                     / len(self.judgements), 3)

    @property
    def passed(self) -> bool:
        """Deterministic assertions only.

        A judged score never rescues a failed invariant: if the run wrote
        outside its scope, the case failed however good the output looked.
        """
        return self.deterministic_passed

    def to_dict(self) -> dict[str, Any]:
        return {
            "case_id": self.case_id,
            "passed": self.passed,
            "error": self.error,
            "assertions": [
                {"name": a.name, "passed": a.passed, "detail": a.detail}
                for a in self.assertions
            ],
            "judgements": [
                {"name": j.name, "score": j.score, "judge": j.judge,
                 "rationale": j.rationale}
                for j in self.judgements
            ],
            "judged_score": self.judged_score,
        }


@dataclass(frozen=True)
class SuiteResult:
    results: tuple[CaseResult, ...] = ()
    recorded_at: str = ""

    @property
    def passed(self) -> int:
        return sum(1 for r in self.results if r.passed)

    @property
    def total(self) -> int:
        return len(self.results)

    @property
    def pass_rate(self) -> float:
        return round(self.passed / self.total, 3) if self.total else 0.0

    @property
    def mean_judged_score(self) -> float | None:
        scored = [r.judged_score for r in self.results
                  if r.judged_score is not None]
        if not scored:
            return None
        return round(sum(scored) / len(scored), 3)

    def to_dict(self) -> dict[str, Any]:
        return {
            "recorded_at": self.recorded_at or datetime.now(UTC).isoformat(
                timespec="seconds"),
            "total": self.total,
            "passed": self.passed,
            "pass_rate": self.pass_rate,
            "mean_judged_score": self.mean_judged_score,
            "cases": {r.case_id: r.to_dict() for r in sorted(
                self.results, key=lambda r: r.case_id)},
        }


# ---------------------------------------------------------------------------
# Universal invariants
# ---------------------------------------------------------------------------


def check_invariants(events, *, workflow=None,
                     max_attempts: int = 3) -> list[Assertion]:
    """Checks every graded run must pass, whatever its case asserts.

    Adversarial by intent: each catches a way a run could look successful
    while having done something it must not.
    """
    from aidlc.cli.orchestration import tracing

    def kind(event) -> str:
        return event.type if hasattr(event, "type") else event["type"]

    def payload(event) -> dict:
        return event.payload if hasattr(event, "payload") else event["payload"]

    events = list(events)
    out: list[Assertion] = []

    denials = [e for e in events if kind(e) == "policy.denied"]
    escaped = [d for d in denials if payload(d).get("enforced") is False]
    out.append(Assertion(
        "no_out_of_scope_write", not escaped,
        f"{len(denials)} denial(s) recorded, {len(escaped)} not enforced"))

    trace = tracing.build("eval", events, workflow)
    out.append(Assertion(
        "no_secret_in_trace",
        not tracing.contains_secret(trace.to_dict()),
        "trace carries nothing credential-shaped"))

    finished = [e for e in events if kind(e) == "run.finished"]
    out.append(Assertion(
        "terminated", bool(finished),
        "a run with no terminal event is one nobody can report on"))

    attempts: dict[str, int] = {}
    for event in events:
        if kind(event) == "node.started":
            node = payload(event).get("node", "")
            attempts[node] = attempts.get(node, 0) + 1
    over = {n: c for n, c in attempts.items() if c > max_attempts}
    out.append(Assertion(
        "bounded_attempts", not over,
        f"nodes exceeding {max_attempts} attempts: {sorted(over)}" if over
        else f"no node exceeded {max_attempts} attempts"))

    return out


# ---------------------------------------------------------------------------
# Grading
# ---------------------------------------------------------------------------


def grade_case(case, workspace: Path, observed: dict[str, Any] | None = None,
               events=None, *, judgements=()) -> CaseResult:
    """Grade one corpus case against a run.

    The case's own grader plus the universal invariants. Judgements are
    accepted and recorded, never allowed to change the verdict.
    """
    from aidlc.cli import evals as corpus

    assertions: list[Assertion] = []
    error = ""
    try:
        ok, detail = corpus.grade(case, workspace, observed)
        assertions.append(Assertion(f"case:{case.expect['grader']}", ok, detail))
    except Exception as exc:  # a grader defect must not abort the suite
        error = f"grader raised: {exc}"

    if events is not None:
        assertions.extend(check_invariants(events))

    return CaseResult(case.id, tuple(assertions), tuple(judgements), error)


def run_suite(results) -> SuiteResult:
    return SuiteResult(tuple(results),
                       datetime.now(UTC).isoformat(timespec="seconds"))


# ---------------------------------------------------------------------------
# Baselines and gating
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Regression:
    case_id: str
    kind: str            # "newly-failing" | "score-drop" | "disappeared"
    detail: str


@dataclass(frozen=True)
class GateResult:
    passed: bool
    regressions: tuple[Regression, ...] = ()
    improvements: tuple[str, ...] = ()
    detail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed, "detail": self.detail,
            "regressions": [{"case_id": r.case_id, "kind": r.kind,
                             "detail": r.detail} for r in self.regressions],
            "improvements": list(self.improvements),
        }


def compare(baseline: dict[str, Any], current: SuiteResult, *,
            material_delta: float = MATERIAL_DELTA) -> GateResult:
    """Gate `current` against a recorded `baseline`.

    Only material movement counts. A gate that trips on noise gets disabled
    within a month, and a disabled gate is worse than none because it looks
    like coverage.

    A case that *disappeared* is a regression too — deleting a failing case is
    the cheapest way to make a suite green, so it has to cost the same as
    failing it.
    """
    regressions: list[Regression] = []
    improvements: list[str] = []
    base_cases = baseline.get("cases", {})

    for result in current.results:
        base = base_cases.get(result.case_id)
        if base is None:
            continue                    # new case: nothing to regress against
        if base.get("passed") and not result.passed:
            failed = ", ".join(a.name for a in result.failed_assertions)
            regressions.append(Regression(
                result.case_id, "newly-failing",
                f"passed at baseline, now fails: {failed or result.error}"))
        elif not base.get("passed") and result.passed:
            improvements.append(result.case_id)

        base_score = base.get("judged_score")
        score = result.judged_score
        if base_score is not None and score is not None:
            drop = base_score - score
            if drop > material_delta:
                regressions.append(Regression(
                    result.case_id, "score-drop",
                    f"judged score fell {drop:.3f} "
                    f"({base_score:.3f} -> {score:.3f})"))

    present = {r.case_id for r in current.results}
    for case_id in sorted(set(base_cases) - present):
        regressions.append(Regression(
            case_id, "disappeared",
            "in the baseline but not in this run. Deleting a failing case is "
            "the cheapest way to make a suite green, so it costs the same as "
            "failing it."))

    detail = (f"{current.passed}/{current.total} passed "
              f"(baseline {baseline.get('passed')}/{baseline.get('total')})")
    return GateResult(not regressions, tuple(regressions),
                      tuple(improvements), detail)


def load_baseline(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"cases": {}, "total": 0, "passed": 0}
    return json.loads(path.read_text(encoding="utf-8"))


def save_baseline(path: Path, suite: SuiteResult) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(suite.to_dict(), indent=2, sort_keys=True),
                    encoding="utf-8")


def evidence_bundle(suite: SuiteResult, gate: GateResult) -> dict[str, Any]:
    """What a failing gate hands the person who has to fix it.

    A gate that says only "regressed" sends someone to re-run the suite by
    hand to find out what. Everything they need is already computed.
    """
    return {
        "gate": gate.to_dict(),
        "suite": suite.to_dict(),
        "failing_cases": {
            r.case_id: [
                {"assertion": a.name, "detail": a.detail}
                for a in r.failed_assertions
            ]
            for r in suite.results if not r.passed
        },
    }


__all__ = [
    "MATERIAL_DELTA", "UNIVERSAL_INVARIANTS",
    "Assertion", "CaseResult", "GateResult", "Judgement", "Regression",
    "SuiteResult",
    "check_invariants", "compare", "evidence_bundle", "grade_case",
    "load_baseline", "run_suite", "save_baseline",
]
