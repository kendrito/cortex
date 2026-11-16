"""Intake verifier (gate: intake / G-REQ).

Every active task file SHALL cite at least one REQ-ID, OR carry a
`## Requirements Waiver:` block. Each cited REQ-ID SHALL be defined in a
file under `paths.requirements`.

Active on standard+ profiles.

Detection rules:
  - We treat anything matching the configured `req_id_format` regex as a
    REQ reference, regardless of section.
  - A task with at least one match passes the "cites a REQ" check.
  - A task with no matches must carry a `## Requirements Waiver:` block whose
    Reason / Approver / Date / Sunset are filled in (Task 108: the template
    ships the heading with only a comment under it, so the heading alone
    proves nothing).

REQ-existence check:
  - We pre-build a set of all REQ-IDs defined under paths.requirements
    by scanning every .md file for the regex.
  - Any cited ID not in that set is an unresolved reference (error).
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli.verifiers._taskwalk import extract_sections, iter_task_files
from aidlc.cli.verifiers.common import Finding
from aidlc.cli.verifiers.task_schema import has_valid_waiver, waiver_problem


def _build_req_index(root: Path, cfg: dict) -> set[str]:
    """Return the set of REQ-IDs defined anywhere under paths.requirements."""
    req_dir = Path(cfg["paths"]["requirements"])
    if not req_dir.is_absolute():
        req_dir = root / req_dir
    if not req_dir.exists():
        return set()

    req_re = re.compile(cfg["identifiers"]["req_id_format"])
    found: set[str] = set()
    for f in req_dir.rglob("*.md"):
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in req_re.finditer(text):
            found.add(m.group(0))
    return found


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []

    req_index = _build_req_index(root, cfg)
    if not req_index:
        findings.append(Finding(
            level="info",
            gate="intake",
            message=f"no REQ-IDs found under {cfg['paths']['requirements']} — "
                    "intake check has nothing to verify against",
        ))

    req_re = re.compile(cfg["identifiers"]["req_id_format"])
    tasks = iter_task_files(root, cfg, include_done=False)
    if not tasks:
        findings.append(Finding(
            level="info",
            gate="intake",
            message="no active task files",
        ))
        return findings

    for t in tasks:
        cited = set(req_re.findall(t.text))
        if not cited:
            waiver = extract_sections(t.text).get("## Requirements Waiver:")
            if not has_valid_waiver(waiver or ""):
                findings.append(Finding(
                    level="error",
                    gate="intake",
                    message="no REQ-ID cited, and "
                            + waiver_problem(waiver, "Requirements Waiver"),
                    location=t.rel,
                ))
            continue

        # Check each cited REQ resolves
        if req_index:
            missing = sorted(cited - req_index)
            if missing:
                findings.append(Finding(
                    level="error",
                    gate="intake",
                    message=f"references undefined REQ-ID(s): {', '.join(missing)}",
                    location=t.rel,
                ))

    return findings
