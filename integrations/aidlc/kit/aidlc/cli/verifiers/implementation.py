"""Implementation verifier (gate: implementation / G-IMP).

Three checks:

1. Recent commit messages start with the configured commit prefix
   (default `Task NN:`). We look at the last N commits on HEAD (default
   20). A commit that doesn't match generates a warning, not an error
   (merges, initial commits, etc., are exempted by convention).

2. Test files added/modified in the recent commit range carry both a
   `TEST-{TYPE}-{NUMBER}` ID (matching `identifiers.test_id_format`)
   and a `Verifies: <REQ-ID>` tag. In a consumer, files under `aidlc/`
   that the project's `aidlc/core/ownership.yml` marks kit-owned (the
   kit's example tests among them) are the kit's, not the adopter's, and
   are skipped (Task 95); under the `maintainer` profile — the kit
   repository itself — they are its own tests and are checked.

3. Agent manifests under `aidlc/agent-handoffs/` (if any) parse and
   validate against the schema in `aidlc/templates/agent-manifest.yml`.
   Active when artifacts.agent_manifest is `optional` or `required`;
   skipped on minimal profile.

If git is unavailable, the first two checks are skipped and we emit an
info-level finding so the user knows. The verifier never errors on git
absence — this kit must work in environments without git installed.

Active on standard+ profiles.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from aidlc.cli import gitutil
from aidlc.cli.verifiers import agent_manifest as agent_manifest_v
from aidlc.cli.verifiers.common import Finding

_COMMIT_LOOKBACK = 20

# Subjects that legitimately belong to no single task (AIDLC standards
# §7.3, COM-7.5). `Audit:` is the phase-8 closeout commit that archives a
# wave of finished tasks at once; the rest are git's own plumbing.
_EXEMPT_SUBJECT_PREFIXES = ("Merge ", "Revert ", "Initial commit", "Audit:")


def _git_run(root: Path, *args: str) -> tuple[int, str, str] | None:
    """Run git; return (rc, stdout, stderr) or None if git unavailable."""
    return gitutil.run(root, *args, timeout=10)


def _is_git_repo(root: Path) -> bool:
    return (root / ".git").exists() and _git_run(root, "rev-parse", "HEAD") is not None


def _recent_commit_subjects(root: Path, n: int) -> list[tuple[str, str]]:
    """Return [(sha, subject), …] for the last n commits on HEAD."""
    res = _git_run(root, "log", f"-n{n}", "--pretty=format:%H%x09%s")
    if res is None or res[0] != 0:
        return []
    out: list[tuple[str, str]] = []
    for line in res[1].splitlines():
        if "\t" in line:
            sha, subj = line.split("\t", 1)
            out.append((sha, subj))
    return out


def _kit_owned(root: Path, cfg: dict):
    """A predicate: is this project path a kit-owned file the adopter did
    not write? Always False under the `maintainer` profile."""
    if cfg.get("profile") == "maintainer":
        return lambda _path: False
    from aidlc.cli.commands import upgrade

    kit_owned, project_owned = upgrade._load_ownership(root / "aidlc")

    def owned(path: Path) -> bool:
        try:
            rel = path.relative_to(root / "aidlc").as_posix()
        except ValueError:
            return False
        return (upgrade._matches(rel, kit_owned)
                and not upgrade._matches(rel, project_owned))
    return owned


def _changed_files_in_range(root: Path, n: int) -> list[Path]:
    """Files changed in the last n commits (relative to root)."""
    res = _git_run(root, "log", f"-n{n}", "--name-only", "--pretty=format:")
    if res is None or res[0] != 0:
        return []
    seen: set[str] = set()
    out: list[Path] = []
    for line in res[1].splitlines():
        line = line.strip()
        if not line or line in seen:
            continue
        seen.add(line)
        p = root / line
        if p.exists():
            out.append(p)
    return out


_TEST_DIR_PARTS = {"test", "tests", "__tests__"}
_TEST_SUFFIXES = (".test.ts", ".test.tsx", ".test.js", ".test.jsx",
                  ".spec.ts", ".spec.tsx", ".spec.js", ".spec.jsx")
_CODE_SUFFIXES = {".py", ".ts", ".tsx", ".js", ".jsx"}

# Support modules that live under a test root but hold no tests: fixtures,
# package markers, and harness setup. They carry no TEST-ID because there is
# no test in them to identify.
_TEST_SUPPORT_NAMES = {"conftest.py", "__init__.py", "setup.py",
                       "jest.config.js", "jest.setup.js", "vitest.config.ts",
                       "setuptests.ts", "setup-tests.ts", "test-utils.ts",
                       "testutils.py", "helpers.py", "fixtures.py"}


def _test_roots(root: Path | None, cfg: dict | None) -> list[Path]:
    """Absolute configured test roots, or [] when unknown."""
    if root is None or cfg is None:
        return []
    raw = (cfg.get("paths") or {}).get("tests") or []
    if isinstance(raw, str):
        raw = [raw]
    out: list[Path] = []
    for entry in raw:
        try:
            out.append((root / str(entry)).resolve())
        except OSError:
            continue
    return out


def _under_test_root(path: Path, root: Path | None, cfg: dict | None) -> bool:
    roots = _test_roots(root, cfg)
    if not roots:
        return False
    candidate = path if path.is_absolute() else (root / path)  # type: ignore[operator]
    try:
        candidate = candidate.resolve()
    except OSError:
        return False
    for r in roots:
        try:
            candidate.relative_to(r)
            return True
        except ValueError:
            continue
    return False


def _looks_like_test_file(path: Path, root: Path | None = None,
                          cfg: dict | None = None) -> bool:
    """Classify `path` as a test file.

    The `test_` *prefix* alone is not evidence: production modules named
    `test_integrity.py` (this kit ships one) would otherwise be treated as
    tests and fail the TEST-ID/Verifies checks forever. The prefix counts
    only inside a configured test root or a conventional test directory.
    Unambiguous suffixes (`_test.py`, `*.test.ts`, `*.spec.tsx`, …) are
    evidence on their own, wherever the file lives.

    Test-support modules (`conftest.py`, `__init__.py`, jest/vitest setup)
    are excluded everywhere: they sit under the test roots but contain
    fixtures rather than tests, so there is no TEST-ID for them to carry.
    """
    name = path.name.lower()
    suffix = path.suffix.lower()

    if name in _TEST_SUPPORT_NAMES:
        return False

    if name.endswith("_test.py") or name.endswith(_TEST_SUFFIXES):
        return True

    in_test_dir = any(part.lower() in _TEST_DIR_PARTS for part in path.parts)
    in_test_root = _under_test_root(path, root, cfg)

    if not (in_test_dir or in_test_root):
        return False
    if name.startswith("test_"):
        return True
    return suffix in _CODE_SUFFIXES


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []

    # Manifest validation runs regardless of git availability.
    findings.extend(agent_manifest_v.verify(root, cfg))

    if not _is_git_repo(root):
        findings.append(Finding(
            level="info",
            gate="implementation",
            message="not a git repo (or git unavailable) — git-driven "
                    "implementation checks skipped",
        ))
        return findings

    # Commit prefix check. Severity is profile-aware:
    #   minimal           -> warning (commit prefix is guidance)
    #   standard / full   -> error   (commit prefix is part of traceability)
    commit_prefix = cfg["identifiers"].get("commit_prefix", r"Task \d+:")
    prefix_re = re.compile(commit_prefix)
    profile = cfg.get("profile", "minimal")
    prefix_severity: Literal["warning", "error"] = (
        "warning" if profile == "minimal" else "error"
    )
    commits = _recent_commit_subjects(root, _COMMIT_LOOKBACK)
    bad_subjects: list[tuple[str, str]] = []
    for sha, subj in commits:
        if subj.startswith(_EXEMPT_SUBJECT_PREFIXES):
            continue
        if not prefix_re.match(subj):
            bad_subjects.append((sha[:7], subj))

    for sha, subj in bad_subjects:
        findings.append(Finding(
            level=prefix_severity,
            gate="implementation",
            message=f"commit {sha}: subject does not match prefix {commit_prefix!r}: {subj!r}",
        ))

    # Test tag check on recently-changed test files
    test_id_re = re.compile(cfg["identifiers"]["test_id_format"])
    verifies_re = re.compile(rf"Verifies:\s*{cfg['identifiers']['req_id_format']}")
    kit_owned = _kit_owned(root, cfg)
    skipped: list[str] = []
    for f in _changed_files_in_range(root, _COMMIT_LOOKBACK):
        if not _looks_like_test_file(f, root, cfg):
            continue
        if kit_owned(f):
            skipped.append(str(f.relative_to(root)).replace("\\", "/"))
            continue
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        rel = str(f.relative_to(root)).replace("\\", "/")
        if not test_id_re.search(text):
            findings.append(Finding(
                level="error",
                gate="implementation",
                message=f"recently-changed test missing TEST-ID matching {test_id_re.pattern!r}",
                location=rel,
            ))
        if not verifies_re.search(text):
            findings.append(Finding(
                level="error",
                gate="implementation",
                message="recently-changed test missing 'Verifies: <REQ-ID>' tag",
                location=rel,
            ))
    if skipped:
        # Visible, not silent: the exemption comes from the project's own
        # ownership manifest (Task 95).
        findings.append(Finding(
            level="info",
            gate="implementation",
            message=f"{len(skipped)} kit-owned test file(s) under aidlc/ skipped "
                    "by the test-tag check (aidlc/core/ownership.yml)",
            location=skipped[0],
        ))

    return findings
