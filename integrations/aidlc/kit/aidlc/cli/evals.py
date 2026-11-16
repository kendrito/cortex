"""Evaluation corpus — schema, loader, and deterministic graders.

The corpus lives in `aidlc/evals/cases/` as provider-neutral YAML. Its job
is to make "the orchestration layer got better" a measurable claim instead
of an anecdote: every case states a starting fixture, an input, and the
evidence that must be present afterwards, with a grader that decides
pass/fail offline and identically on every machine.

Three properties are load-bearing, and each is enforced here rather than
left to reviewer discipline:

**Provider-neutral.** No case may name a model, vendor, or harness. A
corpus that bakes in one provider measures that provider, not the kit.

**Immutable once published.** A case marked `immutable: true` carries a
`fingerprint` over its own semantic content. Editing the case changes the
fingerprint and fails validation. Comparing today's score against last
month's is only meaningful if the questions did not change in between —
silently loosening an expectation is how a benchmark starts flattering
itself.

**Deterministic.** Every grader is a pure function of files on disk and
recorded process output. Nothing here calls a model or the network.

Stdlib-only, like the rest of the gate path (REQ-AIDLC-006).

Verifies: REQ-AIDLC-018
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

EVALS_DIRNAME = "evals"
CASES_DIRNAME = "cases"

# What a case is testing. Kept closed: an open vocabulary turns into a
# tag soup that nobody can slice the corpus by.
CATEGORIES = {
    "regression",   # a defect the kit already shipped and must not reship
    "routing",      # picking the right agent/capability for the work
    "repair",       # bounded failure -> fix -> re-verify loops
    "review",       # independent review records and their enforcement
    "policy",       # tool, data, and permission boundaries
    "recovery",     # interruption, resume, and replay
    "upgrade",      # install, upgrade, and consumer-state preservation
    "injection",    # untrusted content trying to steer an agent
}

GRADERS = {
    "gate-outcome",   # a named gate reaches a stated outcome
    "files-exist",    # every listed path exists (or none do, when negated)
    "text-contains",  # a file contains / does not contain each needle
    "exit-code",      # a recorded command exited with the stated code
}

REQUIRED_KEYS = ("id", "title", "requirement", "category", "origin",
                 "immutable", "input", "expect")

_ID_RE = re.compile(r"^EVAL-\d{4}$")
_REQ_RE = re.compile(r"^REQ-(?:\d{3}|AIDLC-\d{3})$")

# A case that names a provider in its *instructions* is measuring that
# provider. Only the fields describing who does the work are checked —
# `input`, `notes`, and `allowed`. `fixture` and `expect` describe the
# kit's own artifacts, and those legitimately include adapter filenames
# like CLAUDE.md and AGENTS.md, which are product surface rather than a
# choice of vendor.
_PROVIDER_TOKENS = (
    "anthropic", "claude", "openai", "gpt-", "codex", "gemini", "llama",
    "mistral", "cohere", "ollama", "copilot",
)

# Anything that looks like a live credential must never reach a versioned
# fixture. These are the same shapes the prompt log redacts.
_SECRET_RES = (
    re.compile(r"sk-[a-zA-Z0-9]{40,}"),
    re.compile(r"sk-ant-[a-zA-Z0-9-]{40,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[a-zA-Z0-9]{36}"),
    re.compile(r"glpat-[a-zA-Z0-9_-]{20}"),
    re.compile(r"(?i)\b(api[_-]?key|secret|password|token)\s*[:=]\s*\S{8,}"),
)


class EvalError(ValueError):
    """Raised when a case violates the corpus contract."""


@dataclass(frozen=True)
class Case:
    id: str
    title: str
    requirement: str
    category: str
    origin: str
    immutable: bool
    input: str
    expect: dict[str, Any]
    fixture: dict[str, Any] = field(default_factory=dict)
    allowed: dict[str, Any] = field(default_factory=dict)
    notes: str = ""
    fingerprint: str = ""
    path: Path | None = None


# ---------------------------------------------------------------------------
# Fingerprinting
# ---------------------------------------------------------------------------


def fingerprint(data: dict[str, Any]) -> str:
    """Stable digest over a case's semantic content.

    `fingerprint` and `notes` are excluded: the digest must not depend on
    itself, and editorial notes are not part of the question being asked.
    Everything else is — including the expectation, which is the field
    someone under schedule pressure is most tempted to soften.
    """
    payload = {k: v for k, v in data.items() if k not in ("fingerprint", "notes")}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                           ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def validate(data: dict[str, Any], *, source: str = "<case>") -> list[str]:
    """Return every contract violation in `data`. Empty list means valid."""
    problems: list[str] = []

    def bad(msg: str) -> None:
        problems.append(f"{source}: {msg}")

    for key in REQUIRED_KEYS:
        if key not in data:
            bad(f"missing required key {key!r}")
    if problems:
        return problems

    if not _ID_RE.match(str(data["id"])):
        bad(f"id {data['id']!r} must match EVAL-NNNN")
    if not str(data["title"]).strip():
        bad("title is empty")
    if not _REQ_RE.match(str(data["requirement"])):
        bad(f"requirement {data['requirement']!r} is not a known REQ-ID shape")
    if data["category"] not in CATEGORIES:
        bad(f"category {data['category']!r} not in {sorted(CATEGORIES)}")
    if not str(data["origin"]).strip():
        bad("origin is empty (name the task it came from, or 'seeded')")
    if not isinstance(data["immutable"], bool):
        bad("immutable must be a boolean")
    if not str(data["input"]).strip():
        bad("input is empty")

    problems += _validate_expect(data.get("expect"), source)
    problems += _validate_neutrality(data, source)
    problems += _validate_no_secrets(data, source)

    if data.get("immutable"):
        recorded = data.get("fingerprint", "")
        if not recorded:
            bad("immutable case has no fingerprint; add "
                f"`fingerprint: {fingerprint(data)}`")
        else:
            actual = fingerprint(data)
            if recorded != actual:
                bad(f"immutable case was edited: fingerprint {recorded} != "
                    f"{actual}. Publish a new EVAL id instead of changing a "
                    "case that past results were measured against.")
    return problems


def _validate_expect(expect: Any, source: str) -> list[str]:
    problems: list[str] = []
    if not isinstance(expect, dict):
        return [f"{source}: expect must be a mapping"]

    grader = expect.get("grader")
    if grader not in GRADERS:
        return [f"{source}: expect.grader {grader!r} not in {sorted(GRADERS)}"]

    if grader == "gate-outcome":
        if not expect.get("gate"):
            problems.append(f"{source}: gate-outcome needs `gate`")
        if expect.get("outcome") not in ("pass", "fail"):
            problems.append(f"{source}: gate-outcome needs outcome pass|fail")
    elif grader == "files-exist":
        if not expect.get("paths"):
            problems.append(f"{source}: files-exist needs a non-empty `paths`")
    elif grader == "text-contains":
        if not expect.get("path"):
            problems.append(f"{source}: text-contains needs `path`")
        if not (expect.get("contains") or expect.get("not_contains")):
            problems.append(
                f"{source}: text-contains needs `contains` or `not_contains`")
    elif grader == "exit-code":
        if not expect.get("command"):
            problems.append(f"{source}: exit-code needs `command`")
        if not isinstance(expect.get("code"), int):
            problems.append(f"{source}: exit-code needs an integer `code`")
    return problems


def _rendered(data: dict[str, Any]) -> str:
    return json.dumps(data, sort_keys=True, ensure_ascii=False)


_NEUTRALITY_FIELDS = ("input", "notes", "allowed")


def _validate_neutrality(data: dict[str, Any], source: str) -> list[str]:
    scoped = {k: data.get(k) for k in _NEUTRALITY_FIELDS if k in data}
    text = _rendered(scoped).lower()
    hits = sorted({tok for tok in _PROVIDER_TOKENS if tok in text})
    if not hits:
        return []
    return [
        f"{source}: names provider-specific token(s) {hits}. Cases describe "
        "capabilities, not vendors — a corpus that bakes in one provider "
        "measures that provider, not the kit."
    ]


def _validate_no_secrets(data: dict[str, Any], source: str) -> list[str]:
    text = _rendered(data)
    for pattern in _SECRET_RES:
        if pattern.search(text):
            return [f"{source}: contains something shaped like a credential "
                    f"(matched {pattern.pattern!r})"]
    return []


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def cases_dir(root: Path) -> Path:
    return root / "aidlc" / EVALS_DIRNAME / CASES_DIRNAME


def load_case(path: Path) -> Case:
    """Parse and validate one case file. Raises EvalError on any violation."""
    try:
        data = yaml_loads(path.read_text(encoding="utf-8"))
    except YamlLiteError as exc:
        raise EvalError(f"{path.name}: not parseable: {exc}") from exc
    except OSError as exc:
        raise EvalError(f"{path.name}: unreadable: {exc}") from exc

    problems = validate(data, source=path.name)
    if problems:
        raise EvalError("\n".join(problems))

    return Case(
        id=data["id"],
        title=data["title"],
        requirement=data["requirement"],
        category=data["category"],
        origin=str(data["origin"]),
        immutable=bool(data["immutable"]),
        input=data["input"],
        expect=data["expect"],
        fixture=data.get("fixture") or {},
        allowed=data.get("allowed") or {},
        notes=data.get("notes", ""),
        fingerprint=data.get("fingerprint", ""),
        path=path,
    )


def load_corpus(root: Path) -> list[Case]:
    """Load every case, sorted by id. Raises EvalError listing all problems."""
    directory = cases_dir(root)
    if not directory.is_dir():
        return []

    cases: list[Case] = []
    problems: list[str] = []
    for path in sorted(directory.glob("*.yml")):
        try:
            cases.append(load_case(path))
        except EvalError as exc:
            problems.append(str(exc))

    seen: dict[str, str] = {}
    for case in cases:
        if case.id in seen:
            problems.append(
                f"duplicate id {case.id} in {seen[case.id]} and "
                f"{case.path.name if case.path else '?'}")
        else:
            seen[case.id] = case.path.name if case.path else "?"

    if problems:
        raise EvalError("\n".join(problems))
    return sorted(cases, key=lambda c: c.id)


# ---------------------------------------------------------------------------
# Graders
#
# Each takes the case's expectation plus an observation of what actually
# happened, and returns (passed, explanation). They never read anything but
# the workspace and the recorded result, so a run is reproducible from the
# case bundle alone.
# ---------------------------------------------------------------------------


def grade(case: Case, workspace: Path,
          observed: dict[str, Any] | None = None) -> tuple[bool, str]:
    """Apply `case`'s grader. `observed` carries recorded process results."""
    observed = observed or {}
    grader = case.expect["grader"]
    if grader == "files-exist":
        return _grade_files_exist(case.expect, workspace)
    if grader == "text-contains":
        return _grade_text_contains(case.expect, workspace)
    if grader == "gate-outcome":
        return _grade_gate_outcome(case.expect, observed)
    if grader == "exit-code":
        return _grade_exit_code(case.expect, observed)
    return False, f"unknown grader {grader!r}"


def _grade_files_exist(expect: dict[str, Any], workspace: Path) -> tuple[bool, str]:
    want_present = not expect.get("negated", False)
    missing: list[str] = []
    present: list[str] = []
    for rel in expect["paths"]:
        (present if (workspace / rel).exists() else missing).append(rel)
    if want_present:
        return (not missing), ("all present" if not missing
                               else f"missing: {missing}")
    return (not present), ("none present" if not present
                           else f"unexpectedly present: {present}")


def _grade_text_contains(expect: dict[str, Any], workspace: Path) -> tuple[bool, str]:
    path = workspace / expect["path"]
    if not path.is_file():
        return False, f"{expect['path']} does not exist"
    text = path.read_text(encoding="utf-8", errors="replace")
    for needle in expect.get("contains") or []:
        if needle not in text:
            return False, f"{expect['path']} does not contain {needle!r}"
    for needle in expect.get("not_contains") or []:
        if needle in text:
            return False, f"{expect['path']} unexpectedly contains {needle!r}"
    return True, "text expectations met"


def _grade_gate_outcome(expect: dict[str, Any],
                        observed: dict[str, Any]) -> tuple[bool, str]:
    gates = observed.get("gates") or {}
    gate = expect["gate"]
    if gate not in gates:
        return False, f"no observation recorded for gate {gate!r}"
    actual = gates[gate]
    wanted = expect["outcome"]
    return actual == wanted, f"gate {gate}: expected {wanted}, observed {actual}"


def _grade_exit_code(expect: dict[str, Any],
                     observed: dict[str, Any]) -> tuple[bool, str]:
    codes = observed.get("exit_codes") or {}
    command = expect["command"]
    if command not in codes:
        return False, f"no exit code recorded for {command!r}"
    actual = codes[command]
    wanted = expect["code"]
    return actual == wanted, f"{command}: expected {wanted}, observed {actual}"


# ---------------------------------------------------------------------------
# Coverage reporting
# ---------------------------------------------------------------------------


def coverage_by_requirement(cases: list[Case]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for case in cases:
        out.setdefault(case.requirement, []).append(case.id)
    return out


def coverage_by_category(cases: list[Case]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {c: [] for c in sorted(CATEGORIES)}
    for case in cases:
        out[case.category].append(case.id)
    return out
