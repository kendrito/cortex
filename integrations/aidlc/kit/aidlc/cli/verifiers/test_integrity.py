"""Test-integrity verifier (gate: implementation / G-IMP) — Task 39.

Detects the "make the suite green by changing the tests" anti-pattern.
Compares the task branch against its merge-base with the default branch
and flags, in files under the test roots:

  - a deleted test file or deleted test function,
  - a removed or weakened assertion,
  - an added skip / xfail marker,
  - a `Verifies:` tag retargeted to a different requirement.

A flagged change is legitimate when the active task file carries a
`## Test Modification:` block that names the file (justification, author,
date) — then it is a visible warning. A task completed on the branch keeps
that justification for the files its own commits in the range changed
(Task 128): it no longer sits in `tasks/`, but the change it justified is
still in the diff until the branch merges. Unjustified, it is an error at
the implementation gate's configured hardness.

Heuristics are approximate by design: they catch the common tampering
shapes cheaply and hand the general judgment to the independent reviewer
(the G-VAL review prompt is told to adjudicate whatever this flags). If
git is unavailable or the default branch can't be resolved, the verifier
degrades to an info finding — it never errors on git absence.
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli.review_scope import subject_pattern
from aidlc.cli.verifiers._taskwalk import extract_section
from aidlc.cli.verifiers.common import Finding, git_run, is_git_repo, is_shallow
from aidlc.cli.verifiers.implementation import _looks_like_test_file

_ASSERT_RE = re.compile(r"\b(assert|self\.assert\w+|expect)\b|\bEXPECT_|\bASSERT_")
_TESTDEF_RE = re.compile(r"^\s*(def test_|async def test_|it\(|test\()")
_SKIP_RE = re.compile(
    r"@?(pytest\.mark\.)?skip\b|@unittest\.skip|pytest\.skip\(|"
    r"\.xfail\b|@?(pytest\.mark\.)?xfail\b|\bskip\s*=\s*True|\.only\(|\.skip\("
)
_VERIFIES_RE = re.compile(r"Verifies:\s*([A-Za-z0-9-]+)")
_TEST_MOD_HEADING = "## Test Modification:"
_TASK_FILE_RE = re.compile(r"task-(\d+)-")


def _default_base(root: Path) -> str | None:
    """Merge-base of HEAD with the default branch, or None if unresolved."""
    for ref in ("origin/main", "origin/master", "main", "master"):
        r = git_run(root, "rev-parse", "--verify", "-q", ref)
        if r and r[0] == 0:
            mb = git_run(root, "merge-base", ref, "HEAD")
            if mb and mb[0] == 0 and mb[1].strip():
                return mb[1].strip()
    return None


def _changed_test_files(root: Path, base: str, cfg: dict) -> list[tuple[str, str]]:
    """[(status, path)] for test files changed in base..HEAD (M or D)."""
    res = git_run(root, "diff", "--name-status", f"{base}..HEAD")
    if res is None or res[0] != 0:
        return []
    out: list[tuple[str, str]] = []
    for line in res[1].splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        status = parts[0][:1]  # M, D, A, R...
        path = parts[-1]
        if status in ("M", "D") and _looks_like_test_file(Path(path), root, cfg):
            out.append((status, path))
    return out


def _analyze_modification(root: Path, base: str, path: str) -> list[str]:
    """Return human-readable reasons a modified test file looks tampered."""
    res = git_run(root, "diff", "--unified=0", f"{base}..HEAD", "--", path)
    if res is None or res[0] != 0:
        return []
    removed_asserts = removed_defs = added_skips = 0
    verifies_removed: set[str] = set()
    verifies_added: set[str] = set()
    for line in res[1].splitlines():
        if line.startswith("---") or line.startswith("+++"):
            continue
        if line.startswith("-"):
            body = line[1:]
            if _ASSERT_RE.search(body):
                removed_asserts += 1
            if _TESTDEF_RE.search(body):
                removed_defs += 1
            mv = _VERIFIES_RE.search(body)
            if mv:
                verifies_removed.add(mv.group(1))
        elif line.startswith("+"):
            body = line[1:]
            if _SKIP_RE.search(body):
                added_skips += 1
            mv = _VERIFIES_RE.search(body)
            if mv:
                verifies_added.add(mv.group(1))
    reasons: list[str] = []
    if removed_defs:
        reasons.append(f"{removed_defs} test function(s) removed")
    if removed_asserts:
        reasons.append(f"{removed_asserts} assertion line(s) removed or changed")
    if added_skips:
        reasons.append(f"{added_skips} skip/xfail marker(s) added")
    retargeted = verifies_removed - verifies_added
    if retargeted and verifies_added:
        reasons.append(
            f"Verifies tag retargeted away from {', '.join(sorted(retargeted))}"
        )
    return reasons


def _block_files(path: Path) -> set[str]:
    """Basenames named in a task file's `## Test Modification:` block."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return set()
    # The heading line, not the first mention: a task may name the
    # block in prose before writing it (Task 108).
    body = extract_section(text, _TEST_MOD_HEADING)
    if body is None:
        return set()
    return {Path(m.group(1)).name
            for m in re.finditer(r"([A-Za-z0-9_./-]+\.(?:py|ts|tsx|js|jsx))", body)}


def _branch_commits(root: Path, base: str) -> list[tuple[str, set[str]]]:
    """(subject, basenames changed) for each non-merge commit in base..HEAD."""
    res = git_run(root, "log", "--no-merges", "--format=%x1e%s", "--name-only",
                  f"{base}..HEAD")
    if res is None or res[0] != 0:
        return []
    out: list[tuple[str, set[str]]] = []
    for chunk in res[1].split("\x1e")[1:]:
        subject, _sep, names = chunk.partition("\n")
        out.append((subject, {Path(n).name for n in names.splitlines() if n.strip()}))
    return out


def _justified_files(root: Path, cfg: dict, base: str) -> set[str]:
    """Basenames a `## Test Modification:` block justifies: any active task's
    block, and the block of a task in `done/` for the files its own commits
    in `base..HEAD` changed. A task completed before the branch has no
    commits in the range, so its old block excuses nothing new (Task 128)."""
    aidlc_root = Path(cfg["paths"]["aidlc_root"])
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    tasks_dir = aidlc_root / "tasks"
    referenced: set[str] = set()
    if not tasks_dir.exists():
        return referenced
    for f in tasks_dir.glob("task-*.md"):
        referenced |= _block_files(f)
    commits: list[tuple[str, set[str]]] | None = None
    for f in sorted((tasks_dir / "done").glob("task-*.md")):
        m = _TASK_FILE_RE.match(f.name)
        if m is None:
            continue
        names = _block_files(f)
        if not names:
            continue
        if commits is None:
            commits = _branch_commits(root, base)
        own = subject_pattern(cfg, int(m.group(1)))
        touched: set[str] = set()
        for subject, changed in commits:
            if own.match(subject):
                touched |= changed
        referenced |= names & touched
    return referenced


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    if not is_git_repo(root):
        findings.append(Finding(
            level="info", gate="implementation",
            message="not a git repo (or git unavailable) — test-integrity check skipped",
        ))
        return findings
    if is_shallow(root):
        findings.append(Finding(
            level="info", gate="implementation",
            message="shallow clone — test-integrity check skipped",
        ))
        return findings
    base = _default_base(root)
    if base is None:
        findings.append(Finding(
            level="info", gate="implementation",
            message="could not resolve a default-branch base — test-integrity check skipped",
        ))
        return findings

    justified_files = _justified_files(root, cfg, base)

    for status, path in _changed_test_files(root, base, cfg):
        name = Path(path).name
        if status == "D":
            reasons = ["test file deleted"]
        else:
            reasons = _analyze_modification(root, base, path)
        if not reasons:
            continue
        detail = "; ".join(reasons)
        if name in justified_files:
            findings.append(Finding(
                level="warning", gate="implementation",
                message=f"test modification ({detail}) — justified by a "
                        "## Test Modification: block",
                location=path,
            ))
        else:
            findings.append(Finding(
                level="error", gate="implementation",
                message=f"test appears weakened ({detail}) with no "
                        "## Test Modification: justification in an active task, "
                        "or in a task completed on this branch whose own commits "
                        "changed the file — do not change tests to pass; "
                        "justify or revert",
                location=path,
            ))
    return findings
