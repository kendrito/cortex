"""Bounded re-review — the previous record, the delta since it (ADR-005).

A second review of a (task, gate) with a sealed record inlines only the
task's commits since that record's sealed head, and the reviewer resolves
each previous finding by number. The previous record must verify (its body
against its seal, and its HMAC when a key is set) and its head must be
consistent with the commits it lists, or the review is a full one. A
verdict must follow the blocking policy (`policy_problem`, ADR-005 §3).

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2,
docs/architecture/ADR-005-review-convergence.md

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import hmac
import math
import os
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from aidlc.cli.commands.review.seal import (
    TEXT_LIMITS,
    _record_path,
    _sha256,
    neutralize,
    record_text,
)
from aidlc.cli.review_scope import ReviewScope, commits_diff, commits_since
from aidlc.cli.verifiers.review import (
    _body_before_seal,
    _reviewer_field,
    _seal_fields,
    seal_hmac,
)
from aidlc.cli.verifiers.task_schema import extract_sections, first_nonblank

_FINDING_LINE = re.compile(r"^\[(high|medium|low)\](\s+\[security\])?(\s|$)")
CARRIED_MARK = " (unresolved from an earlier review)"
_COMMIT_LINE = re.compile(r"^\s+-\s+([0-9a-f]{12})\s")


@dataclass(frozen=True)
class PriorFinding:
    """One finding of the previous record, as that record's body states it."""

    text: str        # the bullet without "- ", e.g. "[high] a.py:3 message"
    severity: str    # high | medium | low | "" when the line names none
    security: bool

    @property
    def blocking(self) -> bool:
        """A finding that, unresolved, requires REQUEST_CHANGES (ADR-005 §3).

        A line with no severity (a free-form human finding) counts as
        blocking: the re-review must say whether it was resolved.
        """
        return self.severity in ("high", "") or self.security


@dataclass(frozen=True)
class PriorReview:
    """The sealed record a new review of the same (task, gate) replaces."""

    head_sha: str
    verdict: str
    findings: tuple[PriorFinding, ...]
    commits: frozenset[str]      # 12-char shas its Scope Reviewed lists
    cost_total: float | None
    problem: str = ""            # why it cannot bound a re-review


@dataclass(frozen=True)
class ReReview:
    """A bounded re-review: the previous record and the delta since it."""

    prior: PriorReview
    since: str
    delta_commits: tuple[tuple[str, str], ...]
    delta_diff: str


def _parse_prior_findings(section: str) -> tuple[PriorFinding, ...]:
    out: list[PriorFinding] = []
    for line in section.splitlines():
        if not line.startswith("- "):
            continue
        text = " ".join(line[2:].split())
        if not text or text.rstrip(".").lower() == "none":
            continue
        # Carried into the new body: defuse what a record written before the
        # text checks could hold (Task 94 review).
        text = "".join(ch for ch in text if unicodedata.category(ch) not in ("Cc", "Cf"))
        # Bound: an escaped message + file at their limits (each `<`/`>` -> 4).
        text = neutralize(text)[:4 * (TEXT_LIMITS["message"] + TEXT_LIMITS["file"]) + 64]
        m = _FINDING_LINE.match(text)
        out.append(PriorFinding(text, m.group(1) if m else "",
                                bool(m and m.group(2))))
    return tuple(out)


def _listed_commits(scope_section: str) -> frozenset[str]:
    """The commits a record's Scope Reviewed lists under `- Commits:`."""
    out: set[str] = set()
    listing = False
    for line in scope_section.splitlines():
        if line.strip() == "- Commits:":
            listing = True
            continue
        m = _COMMIT_LINE.match(line) if listing else None
        if m:
            out.add(m.group(1))
        else:
            listing = False
    return frozenset(out)


def _cost_field(sections: dict[str, str], name: str) -> float | None:
    raw = _reviewer_field(sections, name)
    try:
        value = float(raw) if raw is not None else None
    except ValueError:
        return None
    if value is None or value < 0 or not math.isfinite(value):
        return None
    return value


def record_cost(sections: dict[str, str]) -> float | None:
    """A record's cost for its gate, all rounds (Task 94); None if unknown."""
    total = _cost_field(sections, "cost_usd_total")
    return total if total is not None else _cost_field(sections, "cost_usd")


def load_prior(root: Path, cfg: dict, task_id: int, gate: str) -> PriorReview | None:
    """The sealed record for (task, gate), or None when there is none.

    A record whose body does not match its seal (or, with AIDLC_REVIEW_KEY
    set, whose HMAC does not verify) is returned with a `problem`: its
    findings and head cannot be trusted to bound what the reviewer sees.
    """
    rec = _record_path(root, cfg, task_id, gate)
    try:
        text = rec.read_text(encoding="utf-8")
    except OSError:
        return None
    seal = _seal_fields(text)
    if seal is None:
        return None
    body = _body_before_seal(text)
    sections = extract_sections(body)
    problem = ""
    key = os.environ.get("AIDLC_REVIEW_KEY")
    if seal.get("body_sha256") != _sha256(body):
        problem = "its body does not match its seal"
    elif key and not hmac.compare_digest(
            str(seal.get("hmac") or "").encode("utf-8"),
            seal_hmac(key, seal.get("body_sha256", ""),
                      seal.get("diff_sha256", "")).encode("utf-8")):
        problem = "its seal is not attested (HMAC missing or invalid)"
    head = seal.get("head_sha", "").strip()
    if not head and not problem:
        problem = "its seal names no head commit"
    return PriorReview(
        head_sha=head,
        verdict=first_nonblank(sections.get("## Verdict:", "")).upper(),
        findings=_parse_prior_findings(sections.get("## Findings", "")),
        commits=_listed_commits(sections.get("## Scope Reviewed", "")),
        cost_total=record_cost(sections),
        problem=problem)


def plan_rereview(root: Path, cfg: dict, scope: ReviewScope,
                  prior: PriorReview | None) -> tuple[ReReview | None, str]:
    """(bounded re-review, "") or (None, why the review is a full one).

    The delta is the task's commits after the previous record's sealed head.
    `head_sha` sits outside the sealed body, so it is cross-checked against
    the commit list the body does cover: every task commit before that head
    must be one the previous record lists, or the review is a full one.
    """
    if prior is None:
        return None, ""
    head12 = prior.head_sha[:12] or "?"
    if prior.problem:
        return None, (f"the previous record (head {head12}) cannot bound a "
                      f"re-review: {prior.problem}")
    if not scope.commits:
        return None, (f"the task has no commits of its own on this branch, so "
                      f"no delta since {head12} can be isolated")
    delta = commits_since(root, scope, prior.head_sha)
    if delta is None:
        return None, (f"the previous record's head {head12} is not an ancestor "
                      "of HEAD (history rewritten)")
    newer = {sha for sha, _subject in delta}
    unlisted = [sha for sha, _subject in scope.commits
                if sha not in newer and sha[:12] not in prior.commits]
    if unlisted:
        return None, (f"commit {unlisted[0][:12]} predates the previous record's "
                      f"head {head12} but is not among the commits it reviewed")
    diff = commits_diff(root, cfg, delta) if delta else ""
    if diff is None:
        return None, f"git could not produce the delta since {head12}"
    return ReReview(prior, prior.head_sha, tuple(delta), diff), ""


def _valid_resolutions(raw: object, n: int) -> tuple[dict[int, tuple[bool, str]],
                                                      str | None]:
    """{index: (resolved, note)} covering 1..n exactly once, or a problem."""
    if not isinstance(raw, list):
        return {}, f"`prior` is a {type(raw).__name__}, not a list"
    out: dict[int, tuple[bool, str]] = {}
    for j, r in enumerate(raw, 1):
        if not isinstance(r, dict):
            return {}, f"`prior` #{j} is a {type(r).__name__}, not a mapping"
        idx = r.get("index")
        if isinstance(idx, bool) or not isinstance(idx, int) or not 1 <= idx <= n:
            return {}, f"`prior` #{j} has index {idx!r}, not a number from 1 to {n}"
        if idx in out:
            return {}, f"`prior` resolves finding #{idx} twice"
        resolved = r.get("resolved")
        if not isinstance(resolved, bool):
            return {}, f"`prior` #{j} has resolved {resolved!r}, not true or false"
        note, problem = record_text(r.get("note"), f"`prior` #{j} note",
                                    TEXT_LIMITS["note"])
        if problem:
            return {}, problem
        out[idx] = (resolved, note)
    missing = [i for i in range(1, n + 1) if i not in out]
    if missing:
        return {}, ("`prior` does not resolve previous finding(s) "
                    + ", ".join(f"#{i}" for i in missing))
    return out, None


def policy_problem(verdict: str, findings: list[dict],
                   prior: tuple[PriorFinding, ...] = (),
                   resolutions: dict[int, tuple[bool, str]] | None = None) -> str | None:
    """Why a verdict contradicts its own findings under ADR-005 §3, or None.

    REQUEST_CHANGES needs a high finding, a security-relevant finding, or an
    unresolved previous blocking finding; APPROVE may carry none of those.
    BLOCK is unchanged.
    """
    resolutions = resolutions or {}
    blocking = [f for f in findings if f["severity"] == "high" or f.get("security")]
    unresolved = [i for i, pf in enumerate(prior, 1)
                  if pf.blocking and not resolutions.get(i, (False, ""))[0]]
    if verdict == "REQUEST_CHANGES" and not blocking and not unresolved:
        return ("verdict REQUEST_CHANGES carries no high or security finding and "
                "no unresolved previous blocking finding (ADR-005 §3: medium "
                "findings alone are an APPROVE that lists them)")
    if verdict == "APPROVE" and (blocking or unresolved):
        what = []
        if blocking:
            what.append(f"{len(blocking)} high or security finding(s)")
        if unresolved:
            what.append("unresolved previous blocking finding(s) "
                        + ", ".join(f"#{i}" for i in unresolved))
        return (f"verdict APPROVE carries {' and '.join(what)} (ADR-005 §3: "
                "that is a REQUEST_CHANGES)")
    return None


def _resolution_lines(rereview: ReReview,
                      resolutions: dict[int, tuple[bool, str]]) -> list[str]:
    prior = rereview.prior
    if not prior.findings:
        return [f"- previous findings ({prior.verdict or 'record'}): none"]
    lines = [f"- previous findings ({prior.verdict or 'record'}), as resolved "
             "by this review:"]
    for i, pf in enumerate(prior.findings, 1):
        resolved, note = resolutions.get(i, (False, ""))
        state = "resolved" if resolved else "NOT resolved"
        lines.append(f"  - #{i} {pf.text} — {state}" + (f": {note}" if note else ""))
    return lines
