"""Policy validation for the agent registry.

`registry.py` answers "is this a well-formed spec?". This module answers the
harder question: "is this registry *safe to execute*?"

Every rule here fails closed, and every finding names the file and the key.
A registry error that does not say which file is a registry error nobody can
act on.

The rules fall into three groups:

**Permission sanity.** A tool that does not exist, a write scope that escapes
the repository, a deny rule that contradicts nothing.

**Separation of duties.** A reviewer that can write is a reviewer that can fix
what it was meant to report. A spec cannot both implement and approve.

**Exclusive ownership.** Two specs claiming the same write scope means the
scheduler must serialize them forever, which is usually a modelling mistake
rather than an intent — so it is surfaced, at a severity that depends on
whether the overlap is total or partial.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §3, §7

Verifies: REQ-AIDLC-010, REQ-AIDLC-015
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Literal

from aidlc.cli.agents.registry import WRITING_ROLES, AgentSpec

Severity = Literal["error", "warning"]

# The provider-neutral tool vocabulary. An unknown tool is an error rather
# than a pass-through: a typo in an allowlist would otherwise silently grant
# nothing, and the worker would fail far from the cause.
KNOWN_TOOLS = frozenset({
    "read",        # read files inside the context budget
    "write",       # modify files inside write_scope
    "run-tests",   # execute the project's test command
    "run-build",   # execute the project's build command
    "run-shell",   # arbitrary commands — deliberately separate from the above
    "network",     # outbound requests
    "search",      # repository search
    "review",      # produce a review record
    "approve",     # grant an approval
})

# Tools that let a worker reach outside the repository or escalate. Granting
# these is legitimate but should never be accidental.
SENSITIVE_TOOLS = frozenset({"run-shell", "network", "approve"})

# Paths a worker must never be able to write, whatever its scope says: these
# govern the gates themselves, and a worker that can edit them can edit the
# rules it is judged by.
PROTECTED_WRITE_PATHS = (
    "aidlc/aidlc.config.toml",
    "aidlc/core/gates.yml",
    "aidlc/core/ownership.yml",
)

_SECRETISH = re.compile(r"(?i)(\.env|secrets?/|credential|\.pem$|\.key$)")


@dataclass(frozen=True)
class Finding:
    level: Severity
    spec_id: str
    message: str
    location: str = ""

    def __str__(self) -> str:  # pragma: no cover - display only
        where = f" [{self.location}]" if self.location else ""
        return f"{self.level.upper()} {self.spec_id}: {self.message}{where}"


# ---------------------------------------------------------------------------
# Single spec
# ---------------------------------------------------------------------------


def validate_spec(spec: AgentSpec) -> list[Finding]:
    """Policy findings for one spec, most severe first."""
    findings: list[Finding] = []

    def bad(message: str, level: Severity = "error") -> None:
        findings.append(Finding(level, spec.id, message, spec.source))

    for tool in spec.permissions.tools:
        if tool not in KNOWN_TOOLS:
            bad(f"unknown tool {tool!r}; known tools are {sorted(KNOWN_TOOLS)}. "
                "A typo here grants nothing and fails far from the cause.")

    findings += _validate_write_scope(spec)
    findings += _validate_separation_of_duties(spec)
    findings += _validate_budgets(spec)

    for tool in sorted(set(spec.permissions.tools) & SENSITIVE_TOOLS):
        bad(f"grants the sensitive tool {tool!r} — legitimate, but confirm it "
            "is intended", level="warning")

    return findings


def _validate_write_scope(spec: AgentSpec) -> list[Finding]:
    findings: list[Finding] = []
    can_write = spec.permissions.may_use("write")
    scope = spec.permissions.write_scope

    if can_write and not scope:
        findings.append(Finding(
            "error", spec.id,
            "grants the 'write' tool with no write_scope. An unbounded writer "
            "defeats the isolation the scheduler depends on — declare the "
            "paths it may modify.",
            spec.source))
    if scope and not can_write:
        findings.append(Finding(
            "warning", spec.id,
            "declares a write_scope but not the 'write' tool; the scope has no "
            "effect. Remove one or add the other.",
            spec.source))

    for pattern in scope:
        if pattern.startswith("/") or pattern.startswith("~"):
            findings.append(Finding(
                "error", spec.id,
                f"write_scope {pattern!r} is absolute; scopes are repo-relative",
                spec.source))
            continue
        if ".." in PurePosixPath(pattern.replace("\\", "/")).parts:
            findings.append(Finding(
                "error", spec.id,
                f"write_scope {pattern!r} escapes the repository via '..'",
                spec.source))
            continue
        if pattern in ("**", "**/*", "*"):
            findings.append(Finding(
                "error", spec.id,
                f"write_scope {pattern!r} matches the whole repository, which "
                "is indistinguishable from having no scope at all",
                spec.source))
        for protected in PROTECTED_WRITE_PATHS:
            if _scope_covers(pattern, protected):
                findings.append(Finding(
                    "error", spec.id,
                    f"write_scope {pattern!r} covers {protected}, which governs "
                    "the gates themselves. A worker that can edit it can edit "
                    "the rules it is judged by.",
                    spec.source))

    for pattern in scope:
        if _SECRETISH.search(pattern) and not _denied(spec, pattern):
            findings.append(Finding(
                "warning", spec.id,
                f"write_scope {pattern!r} looks credential-adjacent and is not "
                "covered by a deny rule",
                spec.source))

    return findings


def _validate_separation_of_duties(spec: AgentSpec) -> list[Finding]:
    findings: list[Finding] = []
    tools = set(spec.permissions.tools)

    if spec.role not in WRITING_ROLES and "write" in tools:
        findings.append(Finding(
            "error", spec.id,
            f"role {spec.role!r} grants 'write'. A {spec.role} that can write "
            "is a {spec.role} that can fix what it was meant to report.".format(
                spec=spec),
            spec.source))

    if "approve" in tools and "write" in tools:
        findings.append(Finding(
            "error", spec.id,
            "grants both 'write' and 'approve' — an implementer cannot approve "
            "its own implementation (ADR-002)",
            spec.source))

    if spec.role == "reviewer" and "approve" not in tools and "review" not in tools:
        findings.append(Finding(
            "warning", spec.id,
            "is a reviewer with neither 'review' nor 'approve'; it cannot "
            "record a verdict",
            spec.source))

    return findings


def _validate_budgets(spec: AgentSpec) -> list[Finding]:
    findings: list[Finding] = []
    for key in ("max_attempts", "max_context_bytes"):
        if key not in spec.budgets:
            continue
        value = spec.budgets[key]
        if not isinstance(value, int) or value <= 0:
            findings.append(Finding(
                "error", spec.id,
                f"budgets.{key} must be a positive integer, got {value!r}",
                spec.source))
    attempts = spec.budgets.get("max_attempts")
    if isinstance(attempts, int) and attempts > 10:
        findings.append(Finding(
            "warning", spec.id,
            f"budgets.max_attempts is {attempts}; a repair loop this long is "
            "usually a signal that the failure is not repairable",
            spec.source))
    return findings


# ---------------------------------------------------------------------------
# Whole registry
# ---------------------------------------------------------------------------


def validate_registry(registry: dict[str, AgentSpec]) -> list[Finding]:
    """Per-spec findings plus the cross-spec ones a single spec cannot see."""
    findings: list[Finding] = []
    for spec in registry.values():
        findings += validate_spec(spec)

    findings += _validate_ownership(registry)
    findings += _validate_capability_coverage(registry)

    return sorted(findings, key=lambda f: (f.level != "error", f.spec_id, f.message))


def _validate_ownership(registry: dict[str, AgentSpec]) -> list[Finding]:
    """Two writers claiming the same paths must be serialized forever.

    Identical scopes are almost always a modelling mistake — two specs that
    are really one. Partial overlap is often legitimate (a broad integrator
    and a narrow implementer) but costs concurrency, so it is a warning
    unless both sides declare `shares_scope_with`.
    """
    findings: list[Finding] = []
    writers = [s for s in registry.values()
               if s.permissions.may_use("write") and s.permissions.write_scope]

    for i, a in enumerate(writers):
        for b in writers[i + 1:]:
            shared = sorted(set(a.permissions.write_scope)
                            & set(b.permissions.write_scope))
            if not shared:
                continue
            # An acknowledged overlap is intent. It must be mutual: a
            # one-sided declaration means one author knew and the other
            # did not, which is exactly the situation worth reporting.
            acknowledged = (b.id in a.permissions.shares_scope_with
                            and a.id in b.permissions.shares_scope_with)
            if acknowledged:
                continue
            half = (b.id in a.permissions.shares_scope_with
                    or a.id in b.permissions.shares_scope_with)
            if half:
                findings.append(Finding(
                    "warning", a.id,
                    f"shares write_scope {shared} with {b.id!r}, but only one "
                    "side declares shares_scope_with. Declare it on both, or "
                    "on neither — a one-sided acknowledgement means one author "
                    "knew and the other did not.",
                    a.source))
                continue

            identical = (set(a.permissions.write_scope)
                         == set(b.permissions.write_scope))
            if identical:
                findings.append(Finding(
                    "error", a.id,
                    f"has exactly the same write_scope as {b.id!r}. Two specs "
                    "that own the same paths can never run concurrently; this "
                    "is one specialist described twice.",
                    a.source))
            else:
                findings.append(Finding(
                    "warning", a.id,
                    f"shares write_scope {shared} with {b.id!r}; the scheduler "
                    "must serialize them",
                    a.source))
    return findings


def _validate_capability_coverage(registry: dict[str, AgentSpec]) -> list[Finding]:
    """A registry with no reviewer cannot satisfy the review loop."""
    findings: list[Finding] = []
    if not registry:
        return findings

    roles = {s.role for s in registry.values()}
    if "implementer" in roles and "reviewer" not in roles:
        findings.append(Finding(
            "warning", "<registry>",
            "declares implementers but no reviewer; independent review "
            "(REQ-AIDLC-017) has nobody to route to",
            "aidlc/agents/"))
    if "implementer" in roles and "tester" not in roles:
        findings.append(Finding(
            "warning", "<registry>",
            "declares implementers but no tester; the bounded repair loop has "
            "no failure signal to work from",
            "aidlc/agents/"))
    return findings


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _scope_covers(pattern: str, path: str) -> bool:
    """Whether a glob-ish write scope would admit `path`.

    Deliberately conservative: when the answer is unclear, say yes. A false
    positive costs an author one explicit deny rule; a false negative means a
    protected file was writable and nobody noticed.
    """
    pattern = pattern.replace("\\", "/")
    path = path.replace("\\", "/")
    if pattern == path:
        return True
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-3].rstrip("/") + "/")
    if pattern.endswith("/*"):
        prefix = pattern[:-2].rstrip("/") + "/"
        return path.startswith(prefix) and "/" not in path[len(prefix):]
    if pattern in ("**", "**/*", "*"):
        return True
    if pattern.endswith("/"):
        return path.startswith(pattern)
    return False


def _denied(spec: AgentSpec, pattern: str) -> bool:
    return any(d in pattern or pattern in d for d in spec.permissions.deny)
