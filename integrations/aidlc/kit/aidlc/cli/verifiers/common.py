"""Shared types and helpers for verifiers.

A verifier is a function:

    (root: Path, cfg: dict) -> list[Finding]

It walks the repo and emits Findings. The check runner aggregates them
across all enabled gates and decides pass/fail based on each gate's
configured strictness.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from aidlc.cli import gitutil

Level = Literal["error", "warning", "info"]


@dataclass(frozen=True)
class Finding:
    level: Level
    gate: str
    message: str
    location: str | None = None  # "<path>" or "<path>:<line>"

    def format(self) -> str:
        loc = f"  [{self.location}]" if self.location else ""
        return f"  {self.level.upper():7s} {self.message}{loc}"


# ---------------------------------------------------------------------------
# Git helpers (shared by audit, integration, and test-integrity verifiers)
#
# Every helper degrades gracefully: `git_run` returns None when git is not
# installed, so callers can distinguish "git said no" from "no git" and
# emit info-level findings instead of errors. This kit must work in
# environments without git.
# ---------------------------------------------------------------------------


# Run git in `root`; return (rc, stdout, stderr) or None if git is
# unavailable / timed out (10 s). The one git call lives in
# `aidlc.cli.gitutil` (Task 121); this name stays for its importers.
git_run = gitutil.run


def is_git_repo(root: Path) -> bool:
    return (root / ".git").exists() and git_run(root, "rev-parse", "HEAD") is not None


def is_shallow(root: Path) -> bool:
    """True when the repo is a shallow clone (reachability checks are then
    unreliable — CI often shallow-clones)."""
    res = git_run(root, "rev-parse", "--is-shallow-repository")
    return bool(res and res[0] == 0 and res[1].strip() == "true")


def sha_reachable_from_head(root: Path, sha: str) -> bool | None:
    """True if `sha` is an ancestor of (or equal to) HEAD, False if not,
    None if git is unavailable / the SHA is unknown / the repo is shallow.

    Reachability from HEAD is deliberately used instead of from the default
    branch: it is pre-merge-safe (a task committed on a feature branch is
    reachable from that branch's HEAD, but not yet from `main`), while
    still being strictly stronger than mere object existence — it rejects
    fabricated or dangling SHAs that a plain `cat-file -e` would accept.
    On a merged branch HEAD descends from the default branch anyway.
    """
    if is_shallow(root):
        return None
    # Confirm the object exists at all first; --is-ancestor errors if not.
    exists = git_run(root, "cat-file", "-e", sha)
    if exists is None:
        return None
    if exists[0] != 0:
        return False
    res = git_run(root, "merge-base", "--is-ancestor", sha, "HEAD")
    if res is None:
        return None
    # rc 0 => ancestor; rc 1 => not an ancestor; other => treat as unknown.
    if res[0] == 0:
        return True
    if res[0] == 1:
        return False
    return None
