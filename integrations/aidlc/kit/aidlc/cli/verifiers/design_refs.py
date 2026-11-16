"""Design refs verifier (gate: design / G-DES).

Every task file with non-trivial scope SHALL cite at least one design
reference (HLD / LLD / ADR), OR carry a `## Design Waiver:` block.

A design reference is a path of the form:

    docs/design/lld/DES-FOO-LLD-bar.md
    docs/design/lld/DES-FOO-LLD-bar.md#section-name
    docs/architecture/ADR-007-foo.md

The verifier resolves each cited path:
  - The .md file MUST exist.
  - If a #fragment is present, a matching `## ` heading MUST exist in
    the file (the fragment is matched against slugified headings).

References are read from the task's `## Design References` section only
(falling back to the whole file when the task has no such section), so
that deliverable paths listed under `## Files to Create` are not mistaken
for references to documents that do not exist yet.

A task with no design references AND no valid Design Waiver (Reason /
Approver / Date / Sunset filled in) fails.

Active on standard+ profiles.
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli.verifiers._taskwalk import extract_section, extract_sections, iter_task_files
from aidlc.cli.verifiers.common import Finding
from aidlc.cli.verifiers.task_schema import has_valid_waiver, waiver_problem

# Match a markdown link or bare path that points to a design doc.
# We accept any of: docs/design/..., docs/architecture/ADR-..., docs/initial/...
_REF_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_/])"
    r"(docs/(?:design|architecture|initial)/[A-Za-z0-9_./-]+\.md)"
    r"(?:#([A-Za-z0-9-]+))?"
)


def _slugify_heading(heading: str) -> set[str]:
    """Anchor spellings a heading may legitimately be linked by.

    Two forms are accepted because they both occur in the wild:

      * the GitHub form, which replaces each remaining whitespace run
        member with a hyphen — `## Compliance / risk` -> `compliance--risk`
        (the stripped `/` leaves two spaces behind, hence two hyphens);
      * the collapsed form, which folds a whitespace run to one hyphen
        (`compliance-risk`).

    Rejecting either spelling produces false "anchor not found" errors on
    headings that contain punctuation.
    """
    s = heading.strip().lower()
    s = re.sub(r"[^\w\s-]", "", s)
    github = re.sub(r"[\s_]", "-", s).strip("-")
    collapsed = re.sub(r"[\s_]+", "-", s).strip("-")
    return {github, collapsed}


def _file_anchors(path: Path) -> set[str]:
    """Return the set of slugified anchors present in a markdown file."""
    out: set[str] = set()
    try:
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            m = re.match(r"^#{1,6}\s+(.+?)\s*$", line)
            if m:
                out.update(_slugify_heading(m.group(1)))
    except OSError:
        pass
    return out


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    tasks = iter_task_files(root, cfg, include_done=False)

    if not tasks:
        findings.append(Finding(
            level="info",
            gate="design",
            message="no active task files",
        ))
        return findings

    # Cache anchor sets so we don't re-read the same design doc.
    anchor_cache: dict[Path, set[str]] = {}

    for t in tasks:
        text = t.text
        # Only the `## Design References` section carries references. Paths
        # elsewhere in a task — notably the `## Files to Create` table — name
        # deliverables the task has not written yet; treating those as
        # references would make every design task fail its own design gate.
        ref_scope = extract_section(text, "## Design References")
        if ref_scope is None:
            ref_scope = text
        refs = list(_REF_PATH_RE.finditer(ref_scope))
        # The waiver counts by its fields, not its heading: the template
        # ships the heading with only a comment under it (Task 108).
        waiver = extract_sections(text).get("## Design Waiver:")
        has_waiver = has_valid_waiver(waiver or "")

        if not refs and not has_waiver:
            findings.append(Finding(
                level="error",
                gate="design",
                message="no design reference cited, and "
                        + waiver_problem(waiver, "Design Waiver"),
                location=t.rel,
            ))
            continue

        for m in refs:
            ref_path_str = m.group(1)
            anchor = m.group(2)
            ref_path = root / ref_path_str
            if not ref_path.exists():
                findings.append(Finding(
                    level="error",
                    gate="design",
                    message=f"design ref does not resolve: {ref_path_str}",
                    location=t.rel,
                ))
                continue
            if anchor:
                if ref_path not in anchor_cache:
                    anchor_cache[ref_path] = _file_anchors(ref_path)
                if anchor.lower() not in anchor_cache[ref_path]:
                    findings.append(Finding(
                        level="error",
                        gate="design",
                        message=f"design ref anchor #{anchor} not found in {ref_path_str}",
                        location=t.rel,
                    ))

    return findings
