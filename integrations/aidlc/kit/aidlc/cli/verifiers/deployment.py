"""Deployment verifier (gate: deployment / G-DEP).

Catches missing operational artifacts that the AIDLC's deploy-readiness
gate (G-DEP) requires, scoped where possible to the *current branch's*
contributions rather than the whole repo's history.

Checks:

  1. **Migration coverage.** When new migration files appear in the
     branch's diff range, a corresponding runbook update SHOULD appear
     in the same diff. Migration paths are configurable via
     `paths.migrations` (list of glob-style directory patterns); the
     fallback heuristic looks under `backend/alembic/versions/` and
     `alembic/versions/`.

  2. **API surface coverage.** New `/api/v1/...` route registrations in
     the branch's diff that lack a corresponding update under
     `paths.api_reference` warn (or fail on `full` profile).

  3. **Feature flag registry.** When `paths.feature_flags` is configured
     and a new flag appears in the diff, the registry file should be
     updated.

Diff range:
  - When git is available, the diff runs from the merge base of the base
    branch (`--base`, else the first of `review_scope.BASE_REFS` that
    exists) and HEAD, so only this branch's own changes are
    judged. A tree-to-tree `main..HEAD` diff would show work landed on
    main after the branch point as the branch reverting it (Task 108).
  - When no base branch resolves, the verifier warns and judges nothing,
    rather than quietly comparing an arbitrary window of history.
  - When git is unavailable, the verifier falls back to whole-repo
    inspection but downgrades errors to warnings.

Config keys consumed (all optional, repo-relative):
  paths.runbooks         — directory for ops runbooks
  paths.migrations       — list of directories where migrations live
  paths.api_reference    — file or directory for API reference docs
  paths.feature_flags    — file containing the feature-flag registry
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli import gitutil, review_scope
from aidlc.cli.verifiers.common import Finding

_DEFAULT_MIGRATION_DIRS = (
    "backend/alembic/versions",
    "alembic/versions",
    "backend/migrations",
    "migrations",
)


def _git_run(root: Path, *args: str) -> str | None:
    """git's stdout, or None when git is unavailable or says no."""
    res = gitutil.run(root, *args, timeout=10)
    if res is None or res[0] != 0:
        return None
    return res[1]


# One list for every merge-base caller (review staleness and G-DEP agree on
# the branch point): origin/main, origin/master, main, master.
_BASE_CANDIDATES = review_scope.BASE_REFS


def _diff_range(root: Path, base: str | None,
                head: str | None) -> tuple[str, str, str] | None:
    """Resolve the branch's diff range from its merge base.

    Returns `(merge_base_sha, head, base_label)`; `merge_base_sha` is "" when
    no base branch resolves. None when git is unavailable.
    """
    if _git_run(root, "rev-parse", "HEAD") is None:
        return None
    h = head or "HEAD"
    candidates = (base,) if base else _BASE_CANDIDATES
    for cand in candidates:
        if _git_run(root, "rev-parse", "--verify", "-q", cand) is None:
            continue
        mb = _git_run(root, "merge-base", cand, h)
        if mb and mb.strip():
            return mb.strip(), h, cand
    return "", h, ""


def _diff_added_files(root: Path, base: str, head: str) -> list[Path]:
    """Files added or modified in `base..head` (status A or M), where
    `base` is the merge base, so the diff is the branch's own."""
    out = _git_run(root, "diff", "--name-status", f"{base}..{head}")
    if out is None:
        return []
    paths: list[Path] = []
    for line in out.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        status = parts[0]
        if status[0] in ("A", "M"):
            paths.append(root / parts[1])
    return paths


def _all_migration_files(root: Path, configured: list[str]) -> list[Path]:
    candidates = configured if configured else list(_DEFAULT_MIGRATION_DIRS)
    files: list[Path] = []
    for rel in candidates:
        d = root / rel
        if not d.exists():
            continue
        for p in d.rglob("*.py"):
            if not p.name.startswith("__"):
                files.append(p)
    return files


def _resolve_migration_paths(cfg: dict) -> list[str]:
    paths_section = cfg.get("paths") or {}
    val = paths_section.get("migrations")
    if isinstance(val, list):
        return [v for v in val if isinstance(v, str) and v]
    if isinstance(val, str) and val:
        return [val]
    return []


def verify(root: Path, cfg: dict, *, base: str | None = None,
           head: str | None = None) -> list[Finding]:
    findings: list[Finding] = []

    paths = cfg.get("paths") or {}
    runbook_dir = Path(paths.get("runbooks", "docs/operations/"))
    if not runbook_dir.is_absolute():
        runbook_dir = root / runbook_dir

    migration_dirs = _resolve_migration_paths(cfg)

    # Diff-scoped checks
    diff = _diff_range(root, base, head)
    if diff is None:
        # No git available — degrade to broad checks at warning level only.
        all_migrations = _all_migration_files(root, migration_dirs)
        if all_migrations and not runbook_dir.exists():
            findings.append(Finding(
                level="warning",
                gate="deployment",
                message=f"{len(all_migrations)} migration(s) present but "
                        f"runbook directory does not exist (git unavailable; "
                        "cannot scope to branch)",
            ))
        if not all_migrations:
            findings.append(Finding(
                level="info",
                gate="deployment",
                message="git unavailable and no migrations detected — deployment "
                        "check is a no-op",
            ))
        return findings

    base_ref, head_ref, base_label = diff
    if not base_ref:
        tried = base or ", ".join(_BASE_CANDIDATES)
        findings.append(Finding(
            level="warning",
            gate="deployment",
            message=f"no base branch resolved (tried {tried}) — the "
                    "deployment check judged nothing; fetch the main "
                    "branch or pass --base",
        ))
        return findings
    added = _diff_added_files(root, base_ref, head_ref)

    # Migrations added in branch
    new_migration_paths = []
    if migration_dirs:
        for p in added:
            try:
                rel = p.relative_to(root).as_posix()
            except ValueError:
                continue
            in_migration_dir = any(rel.startswith(d.rstrip("/") + "/")
                                   for d in migration_dirs)
            if in_migration_dir and rel.endswith(".py"):
                new_migration_paths.append(p)
    else:
        for p in added:
            try:
                rel = p.relative_to(root).as_posix()
            except ValueError:
                continue
            in_default_dir = any(rel.startswith(d + "/")
                                 for d in _DEFAULT_MIGRATION_DIRS)
            if in_default_dir and rel.endswith(".py"):
                new_migration_paths.append(p)

    if new_migration_paths:
        # Did any runbook file change in the same diff?
        runbook_changed = any(
            (root / p.relative_to(root)).is_relative_to(runbook_dir)
            for p in added
            if (root / p.relative_to(root)).exists()
        )
        # is_relative_to is 3.9+, but our floor is 3.11 so this is safe.
        if not runbook_changed:
            findings.append(Finding(
                level="error",
                gate="deployment",
                message=f"{len(new_migration_paths)} new migration(s) in this "
                        f"branch but no runbook changes under "
                        f"{runbook_dir.relative_to(root).as_posix()}/ "
                        "(see standards.md §7.1, BE-7.9)",
            ))

    # API surface check (warning level)
    api_reference = paths.get("api_reference")
    api_route_re = re.compile(r"['\"]/api/v\d+/[A-Za-z0-9_/-]+['\"]")
    new_route_files: list[Path] = []
    for p in added:
        if not p.exists() or p.suffix.lower() != ".py":
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if api_route_re.search(text):
            new_route_files.append(p)
    if new_route_files:
        if api_reference:
            api_ref_path = Path(api_reference)
            if not api_ref_path.is_absolute():
                api_ref_path = root / api_ref_path
            api_doc_changed = any(
                (root / p.relative_to(root)) == api_ref_path or
                ((api_ref_path.is_dir() and api_ref_path.exists())
                 and (root / p.relative_to(root)).is_relative_to(api_ref_path))
                for p in added
                if (root / p.relative_to(root)).exists()
            )
            if not api_doc_changed:
                findings.append(Finding(
                    level="warning",
                    gate="deployment",
                    message=f"new /api/v* route(s) in {len(new_route_files)} "
                            "file(s) but no update to "
                            f"{api_ref_path.relative_to(root).as_posix()}",
                ))
        else:
            findings.append(Finding(
                level="info",
                gate="deployment",
                message=f"new /api/v* route(s) in {len(new_route_files)} file(s); "
                        "configure paths.api_reference to enforce documentation",
            ))

    # Feature flag check
    flags_path_str = paths.get("feature_flags")
    if flags_path_str:
        flags_path = Path(flags_path_str)
        if not flags_path.is_absolute():
            flags_path = root / flags_path
        flag_decl_re = re.compile(r"\b(feature_flag|FeatureFlag|FLAG_)\w+\b")
        new_flag_files: list[Path] = []
        for p in added:
            if not p.exists() or p.suffix.lower() != ".py":
                continue
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if flag_decl_re.search(text):
                new_flag_files.append(p)
        if new_flag_files and not any(
            (root / p.relative_to(root)) == flags_path for p in added
        ):
            findings.append(Finding(
                level="warning",
                gate="deployment",
                message=f"new feature-flag identifier(s) in {len(new_flag_files)} "
                        f"file(s) but {flags_path.relative_to(root).as_posix()} "
                        "was not updated",
            ))

    if not new_migration_paths and not new_route_files:
        findings.append(Finding(
            level="info",
            gate="deployment",
            message=f"diff range merge-base({base_label})={base_ref[:12]}..{head_ref}: "
                    "no migrations or API routes added — deployment check passes",
        ))

    return findings
