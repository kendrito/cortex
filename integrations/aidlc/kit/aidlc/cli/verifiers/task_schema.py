"""Task-file schema verifier (gate: planning / G-PLN).

Walks aidlc/tasks/ and aidlc/tasks/done/ and checks each task file against
the mandatory shape for its declared scope — templates/task-trivial.md for
Trivial, templates/task.md otherwise (see aidlc/standards.md §3.2 for the
authoritative section lists).

Checks:
  1. Filename matches `task-NN-<slug>.md`.
  2. Task IDs are unique across active + done.
  3. The mandatory headings for the declared Scope Classification are
     present (nine for Trivial, where a valid Design Waiver may stand in
     for Design References; all seventeen otherwise, or when the scope is
     missing or unknown), and every mandatory heading present appears in
     the documented order.
  4. `## Status:` line matches the allowed enum.
  5. Enum sections (Type / Priority / Complexity / Scope Classification) hold
     a value from their allowed set.
  6. Acceptance Criteria contains at least one checkbox.
  7. Requirements section has at least one REQ-ID match (per the configured
     regex) OR a valid Requirements Waiver block.
  8. Design References has at least one path-like reference OR a valid
     Design Waiver block.
  9. Testing section has at least one verification command (a fenced code
     block) OR a valid Test Waiver block.
  10. Waiver blocks (when present) include Reason, Approver, Date, Sunset.
  11. Tasks under done/ that aren't `abandoned (...)` must have all
      acceptance-criteria checkboxes ticked.
  12. An active Trivial task declares at most one path under Files to
      Modify and none under Files to Create (TSK-3.7, Task 119). Tasks in
      done/ are grandfathered, as for the Bug Fix rule; G-AUD judges what a
      completed Trivial task's commits actually changed.
  13. A task that is `in_progress`, `review`, or `complete` fails when a
      `Task NN` named under its `## Dependencies` is not `complete`, or has
      no task file (TSK-3.8, REQ-AIDLC-043). Other tokens there — REQ-IDs,
      design references — are ignored.

The placeholder REQ ID `REQ-001` (and similar template fillers) is treated
as a valid match for the configured regex — that's by design; it lets a
freshly-copied template pass schema while still enforcing structure.
Verifying that REQ-IDs actually resolve is the intake gate's job.
"""

from __future__ import annotations

import re
from collections import defaultdict
from pathlib import Path

from aidlc.cli.verifiers._taskwalk import (  # re-exported: one parser (Task 108)
    extract_sections,
    first_nonblank,
    strip_html_comments,
)
from aidlc.cli.verifiers._taskwalk import (
    task_status_from_text as task_status_from_text,  # explicit re-export
)
from aidlc.cli.verifiers.common import Finding

# ---------------------------------------------------------------------------
# Schema constants (kept in lockstep with standards.md and templates/task.md)
# ---------------------------------------------------------------------------

# Required headings, in order. The verifier checks both presence and order.
REQUIRED_HEADINGS: list[str] = [
    "## Type",
    "## Status:",
    "## User Story",
    "## Priority:",
    "## Complexity:",
    "## Phase:",
    "## Scope Classification",
    "## Requirements",
    "## Design References",
    "## Current State",
    "## Implementation Plan",
    "## Files to Create",
    "## Files to Modify",
    "## Dependencies",
    "## Testing",
    "## Risks",
    "## Acceptance Criteria",
]

# The Trivial set (standards §3.2, TSK-3.7): what makes a one-file change
# traceable and verifiable. A valid `## Design Waiver:` may stand in for
# `## Design References`. Same relative order as REQUIRED_HEADINGS.
TRIVIAL_HEADINGS: list[str] = [
    "## Type",
    "## Status:",
    "## Scope Classification",
    "## Requirements",
    "## Design References",
    "## Implementation Plan",
    "## Files to Modify",
    "## Testing",
    "## Acceptance Criteria",
]


def required_headings(scope: str) -> list[str]:
    """The mandatory headings for a declared Scope Classification.

    Only an explicit `Trivial` earns the short set; Standard, Architectural,
    a missing scope, and an unknown one all need every section.
    """
    return TRIVIAL_HEADINGS if scope == "Trivial" else REQUIRED_HEADINGS


ALLOWED_TYPES = {
    "Feature", "Bug Fix", "Infrastructure", "Refactor", "Hotfix", "Documentation",
}
ALLOWED_PRIORITIES = {"P0 Critical", "High", "Medium", "Low"}
ALLOWED_COMPLEXITY = {"Low", "Medium", "High"}
ALLOWED_SCOPE = {"Trivial", "Standard", "Architectural"}

WAIVER_FIELDS = ("Reason", "Approver", "Date", "Sunset")
TEST_MOD_FIELDS = ("Reason", "Approver", "Date")

_TASK_FILE_RE = re.compile(r"^task-(\d+)-[a-z0-9-]+\.md$")
_STATUS_RE = re.compile(
    r"^(pending"
    r"|in_progress(?:\s*\(\d{4}-\d{2}-\d{2}\))?"
    r"|review"
    r"|complete\s*\(commit\s+[0-9a-f]{7,40},\s*\d{4}-\d{2}-\d{2}\)"
    r"|abandoned\s*\(\d{4}-\d{2}-\d{2}.*\))\s*$"
)
_REF_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_/])"
    r"(docs/[A-Za-z0-9_./-]+\.md|aidlc/[A-Za-z0-9_./-]+\.md)"
)
_FENCE_RE = re.compile(r"```", re.MULTILINE)
_DEPENDENCY_RE = re.compile(r"\bTask[ \t]+(\d+)\b")
_JUDGED_STATES = ("in_progress", "review", "complete")
TRIVIAL_RULE = "TSK-3.7"
DEPENDENCY_RULE = "TSK-3.8"
_CHECKBOX_RE = re.compile(r"^\s*-\s*\[[ x]\]", re.MULTILINE | re.IGNORECASE)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def has_block_fields(body: str, fields: tuple[str, ...]) -> bool:
    """True if `body` populates every named field (`Field:` or `**Field:**`)
    with a non-placeholder value.

    HTML comments are removed first: the template's format comment names
    every field with a placeholder, and a block filled in below it counts.
    """
    text = strip_html_comments(body).strip()
    if not text:
        return False
    for field in fields:
        m = re.search(rf"(?im)^\s*\**{field}\**\s*:\s*(.+?)\s*$", text)
        if not m:
            return False
        val = m.group(1).strip()
        if not val or val.startswith("<") or val == "TBD":
            return False
    return True


def missing_block_fields(body: str, fields: tuple[str, ...]) -> list[str]:
    """The named fields `body` leaves out or leaves as a placeholder."""
    text = strip_html_comments(body)
    out = []
    for field in fields:
        m = re.search(rf"(?im)^\s*\**{field}\**\s*:\s*(.+?)\s*$", text)
        val = m.group(1).strip() if m else ""
        if not val or val.startswith("<") or val == "TBD":
            out.append(field)
    return out


def waiver_problem(body: str | None, heading: str) -> str:
    """Why a waiver block does not count: absent, or which fields it lacks."""
    if body is None or not strip_html_comments(body).strip():
        return f"no {heading} block"
    return (f"{heading} lacks "
            + " / ".join(missing_block_fields(body, WAIVER_FIELDS)))


def has_valid_waiver(body: str) -> bool:
    """Return True if a waiver body has all four required fields populated.

    A waiver block is considered "present" when its heading exists. It's
    "valid" when each of Reason/Approver/Date/Sunset has a non-placeholder
    value somewhere after its label (case-insensitive).
    """
    return has_block_fields(body, WAIVER_FIELDS)


def section_is_empty(body: str) -> bool:
    """True when a section body has no content other than HTML comments."""
    stripped = re.sub(r"<!--.*?-->", "", body, flags=re.DOTALL).strip()
    return not stripped


def cited_req_ids(body: str, req_re: re.Pattern[str]) -> list[str]:
    return req_re.findall(body)


def has_design_reference(body: str) -> bool:
    return bool(_REF_PATH_RE.search(body))


def has_verification_command(body: str) -> bool:
    """A fenced code block under Testing counts as a verification command."""
    return bool(_FENCE_RE.search(body))


def declared_dependencies(body: str) -> list[int]:
    """Task ids named as `Task NN` in a `## Dependencies` body, in order.

    REQ-IDs and design references may share the section (README §3); they
    are not `Task NN` tokens and are ignored. HTML comments are removed
    first, so the template's guidance comment declares nothing.
    """
    out: list[int] = []
    for m in _DEPENDENCY_RE.finditer(strip_html_comments(body)):
        tid = int(m.group(1))
        if tid not in out:
            out.append(tid)
    return out


def trivial_declaration_problem(text: str) -> str | None:
    """Why a Trivial task declares more than one file, or None (TSK-3.7)."""
    # Imported here: audit imports this module, and owns the table parser.
    from aidlc.cli.verifiers.audit import declared_paths

    modify = declared_paths(text, "## Files to Modify")
    create = declared_paths(text, "## Files to Create")
    problems = []
    if len(modify) > 1:
        problems.append(f"{len(modify)} paths under '## Files to Modify' "
                        f"({', '.join(modify)})")
    if create:
        problems.append(f"{len(create)} under '## Files to Create' "
                        f"({', '.join(create)})")
    if not problems:
        return None
    return ("a Trivial task changes one existing file, but this one declares "
            + " and ".join(problems)
            + " — declare one file, or classify the task Standard")


def _dependency_findings(
    judged: list[tuple[int, str, str, str]], status_by_id: dict[int, str]
) -> list[Finding]:
    """TSK-3.8 over (task id, location, status, Dependencies body) tuples."""
    findings: list[Finding] = []
    for tid, location, status, body in judged:
        state = status.split("(")[0].strip()
        for dep in declared_dependencies(body):
            dep_status = status_by_id.get(dep)
            if dep_status is None:
                message = (f"{DEPENDENCY_RULE}: task {tid} depends on Task {dep}, "
                           "which has no task file")
            elif not dep_status.startswith("complete"):
                message = (f"{DEPENDENCY_RULE}: task {tid} is {state} but its "
                           f"dependency Task {dep} is {dep_status or 'without a status'}"
                           " — a dependency counts only once it is complete")
            else:
                continue
            findings.append(Finding(level="error", gate="planning",
                                    message=message, location=location))
    return findings


# ---------------------------------------------------------------------------
# Verifier entry
# ---------------------------------------------------------------------------


def _heading_offset(text: str, heading: str) -> int:
    """Offset of `heading` where it starts a line, or -1 if it never does.

    `str.find` would also match the heading quoted inside a table cell or a
    sentence, which silently corrupts the ordering check.
    """
    idx = 0
    while True:
        idx = text.find(heading, idx)
        if idx == -1:
            return -1
        if idx == 0 or text[idx - 1] == "\n":
            return idx
        idx += len(heading)


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    aidlc_root = Path(cfg["paths"]["aidlc_root"])
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root

    tasks_dir = aidlc_root / "tasks"
    if not tasks_dir.exists():
        findings.append(Finding(
            level="info",
            gate="planning",
            message="no aidlc/tasks/ directory yet — nothing to check",
        ))
        return findings

    candidates = list(tasks_dir.glob("task-*.md"))
    done_dir = tasks_dir / "done"
    if done_dir.exists():
        candidates.extend(done_dir.glob("task-*.md"))

    if not candidates:
        findings.append(Finding(
            level="info",
            gate="planning",
            message="no task files found",
        ))
        return findings

    req_re = re.compile(cfg["identifiers"].get("req_id_format", r"REQ-\d{3}"))
    seen_ids: dict[int, list[str]] = defaultdict(list)
    status_by_id: dict[int, str] = {}
    dependants: list[tuple[int, str, str, str]] = []

    for task_file in sorted(candidates):
        rel = task_file.relative_to(root)
        location = str(rel).replace("\\", "/")
        in_done = task_file.parent.name == "done"

        # 1. Filename shape
        m = _TASK_FILE_RE.match(task_file.name)
        if not m:
            findings.append(Finding(
                level="error",
                gate="planning",
                message="task filename does not match task-NN-<slug>.md",
                location=location,
            ))
            continue
        task_id = int(m.group(1))
        seen_ids[task_id].append(location)

        try:
            text = task_file.read_text(encoding="utf-8")
        except OSError as exc:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"could not read task file: {exc}",
                location=location,
            ))
            continue

        sections = extract_sections(text)
        scope = first_nonblank(sections.get("## Scope Classification", ""))

        # 3. Required headings for the declared scope + order
        required = required_headings(scope)
        missing = [h for h in required if h not in sections]
        if (scope == "Trivial" and "## Design References" in missing
                and has_valid_waiver(sections.get("## Design Waiver:", ""))):
            missing.remove("## Design References")
        if missing:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"missing required section(s): {', '.join(missing)}",
                location=location,
            ))
        # Order check: every present required section must appear in the same
        # relative order as in REQUIRED_HEADINGS. We enforce this by checking
        # that the offsets of present headings are monotonically increasing.
        # Offsets are line-anchored: a task that *mentions* `## Files to
        # Create` inside prose or a table would otherwise report its own
        # sections as mis-ordered.
        present_order = [h for h in REQUIRED_HEADINGS if h in sections]
        offsets = [_heading_offset(text, h) for h in present_order]
        if offsets != sorted(offsets):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="required sections are present but in wrong order",
                location=location,
            ))

        # 4. Status line
        status_body = sections.get("## Status:", "")
        status_value = first_nonblank(status_body)
        status_by_id.setdefault(task_id, status_value)
        if status_value.startswith(_JUDGED_STATES) and "## Dependencies" in sections:
            dependants.append((task_id, location, status_value,
                               sections["## Dependencies"]))
        if not status_value:
            if "## Status:" in sections:
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message="Status section is empty",
                    location=location,
                ))
        elif not _STATUS_RE.match(status_value):
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"malformed Status value {status_value!r}; "
                        "expected pending | in_progress (YYYY-MM-DD) | review | "
                        "complete (commit <sha>, YYYY-MM-DD) | "
                        "abandoned (YYYY-MM-DD, reason)",
                location=location,
            ))

        # 5. Enum sections
        for heading, allowed, label in (
            ("## Type", ALLOWED_TYPES, "Type"),
            ("## Priority:", ALLOWED_PRIORITIES, "Priority"),
            ("## Complexity:", ALLOWED_COMPLEXITY, "Complexity"),
            ("## Scope Classification", ALLOWED_SCOPE, "Scope Classification"),
        ):
            body = sections.get(heading)
            if body is None:
                continue
            value = first_nonblank(body)
            if not value:
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message=f"{label} section is empty",
                    location=location,
                ))
                continue
            if value not in allowed:
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message=f"{label} value {value!r} not in "
                            f"{{{', '.join(sorted(allowed))}}}",
                    location=location,
                ))

        # 6. Acceptance Criteria checkboxes
        ac_body = sections.get("## Acceptance Criteria")
        if ac_body is not None and not _CHECKBOX_RE.search(ac_body):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="Acceptance Criteria section has no checkboxes",
                location=location,
            ))

        # 7. Requirements
        req_body = sections.get("## Requirements")
        waiver_body = sections.get("## Requirements Waiver:", "")
        if req_body is not None:
            ids = cited_req_ids(req_body, req_re)
            if not ids and not has_valid_waiver(waiver_body):
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message="Requirements section has no REQ-ID matching "
                            f"{req_re.pattern!r} and no valid "
                            "Requirements Waiver",
                    location=location,
                ))
        if waiver_body and not section_is_empty(waiver_body) and not has_valid_waiver(waiver_body):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="Requirements Waiver block is present but missing "
                        "Reason / Approver / Date / Sunset",
                location=location,
            ))

        # 8. Design References
        design_body = sections.get("## Design References")
        design_waiver = sections.get("## Design Waiver:", "")
        if (design_body is not None and not has_design_reference(design_body)
                and not has_valid_waiver(design_waiver)):
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message="Design References has no docs/* or aidlc/* "
                            "path and no valid Design Waiver",
                    location=location,
                ))
        if (design_waiver and not section_is_empty(design_waiver)
                and not has_valid_waiver(design_waiver)):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="Design Waiver block is present but missing "
                        "Reason / Approver / Date / Sunset",
                location=location,
            ))

        # 9. Testing
        testing_body = sections.get("## Testing")
        test_waiver = sections.get("## Test Waiver:", "")
        if (testing_body is not None
                and not has_verification_command(testing_body)
                and not has_valid_waiver(test_waiver)):
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message="Testing section has no fenced verification "
                            "command and no valid Test Waiver",
                    location=location,
                ))
        if test_waiver and not section_is_empty(test_waiver) and not has_valid_waiver(test_waiver):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="Test Waiver block is present but missing "
                        "Reason / Approver / Date / Sunset",
                location=location,
            ))

        # 9b. Test Modification block shape (Task 39). When present, it must
        # carry Reason / Approver / Date — malformed justifications fail
        # like malformed waivers do.
        test_mod = sections.get("## Test Modification:", "")
        if test_mod and not section_is_empty(test_mod) \
                and not has_block_fields(test_mod, TEST_MOD_FIELDS):
            findings.append(Finding(
                level="error",
                gate="planning",
                message="Test Modification block is present but missing "
                        "Reason / Approver / Date",
                location=location,
            ))

        # 10. Bug Fix tasks record the pre-fix failing test (Task 39).
        # Enforced on ACTIVE tasks only; done/ tasks predating this rule are
        # grandfathered.
        type_value = first_nonblank(sections.get("## Type", ""))
        if not in_done and type_value == "Bug Fix":
            fd = sections.get("## Failure Details")
            if fd is None or section_is_empty(fd):
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message="Bug Fix task must include a non-empty "
                            "'## Failure Details' section (failing TEST-ID + "
                            "assertion) recording the pre-fix failing test",
                    location=location,
                ))

        # 11. Done tasks must have all checkboxes ticked unless abandoned
        if in_done and ac_body is not None:
            unchecked = re.findall(r"^\s*-\s*\[ \]", ac_body, re.MULTILINE)
            if unchecked and status_value and not status_value.startswith("abandoned"):
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message=f"task in done/ has {len(unchecked)} unchecked "
                            "acceptance-criteria checkbox(es); either tick "
                            "them or set Status to abandoned (...)",
                    location=location,
                ))

        # 12. A Trivial task declares one file (TSK-3.7). Enforced on ACTIVE
        # tasks only; done/ tasks predating the rule are grandfathered.
        if not in_done and scope == "Trivial":
            problem = trivial_declaration_problem(text)
            if problem:
                findings.append(Finding(
                    level="error",
                    gate="planning",
                    message=f"{TRIVIAL_RULE}: {problem}",
                    location=location,
                ))

    # 13. Declared dependencies are complete (TSK-3.8)
    findings.extend(_dependency_findings(dependants, status_by_id))

    # 2. Unique task IDs across active + done
    for tid, locs in seen_ids.items():
        if len(locs) > 1:
            findings.append(Finding(
                level="error",
                gate="planning",
                message=f"task ID {tid} is duplicated across {len(locs)} "
                        f"files: {', '.join(locs)}",
            ))

    return findings
