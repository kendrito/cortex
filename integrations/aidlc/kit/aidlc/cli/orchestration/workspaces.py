"""Per-node git worktrees — creation, write inspection, integration, cleanup.

Each concurrently-writing node gets its own worktree branched from the run's
base commit, so two workers cannot see each other's half-finished state.

Four rules, each protecting something a user would be upset to lose:

**The user's checkout is never touched.** Every operation targets a worktree
under `aidlc/.runs/<run>/workspaces/`. Uncommitted work in the main checkout is
somebody's afternoon, and an orchestrator that stashes it "helpfully" has
destroyed it as far as they are concerned.

**Every path is resolved under an approved root before anything is removed.**
Deletion is the operation with no undo, so it refuses anything that resolves
outside the workspace root — including through a symlink.

**Failed workspaces are kept.** The workspace *is* the evidence. Cleaning up
after a failure discards the only copy of what the worker actually did.

**Conflicts stop for a human.** The orchestrator never resolves a content
conflict: an automated resolution is a silent decision about intent, and the
one time it guesses wrong is the time nobody checks.

**Git is serialized across processes (Task 115).** Every worktree shares the
repository's refs, `.git/worktrees/`, and packed refs, and two `git worktree
add` calls at once race on git's own lock files — one fails. A runner's
threads were serialized in-process; two runs in two processes were not.
Every operation here that changes the repository's shared state — create,
remove, prune, commit, integrate — holds `git_lock`: an OS advisory lock on
`<git-common-dir>/aidlc-git.lock`, the same for every worktree of one
repository, reentrant within a thread, and released by the kernel however
its holder ends.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §6

Verifies: REQ-AIDLC-015, REQ-AIDLC-031
"""

from __future__ import annotations

import contextlib
import os
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from aidlc.cli import gitutil

WORKSPACES_DIRNAME = "workspaces"
# The repository-wide git lock (Task 115): in the git common directory, so
# every checkout of one repository — the project, a run's integration
# checkout, an attempt's worktree — names the same file.
GIT_LOCK_FILENAME = "aidlc-git.lock"
# How long a git operation waits for another process's. Worktree creation
# and a cherry-pick are seconds; this bounds a stuck holder.
GIT_LOCK_SECONDS = 300.0
_HELD = threading.local()

# A node id already matches this, but the value is used in a branch name and a
# path, so it is re-checked here rather than trusted.
_SAFE_NAME = re.compile(r"^[a-z][a-z0-9-]*$")


class WorkspaceError(RuntimeError):
    """Raised when a workspace operation would be unsafe or has failed."""


@dataclass(frozen=True)
class Workspace:
    run_id: str
    node_id: str
    path: Path
    branch: str
    base_commit: str
    # Where it was created, when not under the run's `workspaces/` (a
    # `codex-headless` attempt's worktree lives outside the project,
    # ADR-007 decision 5). Removal is confined to this root.
    root: Path | None = None


@dataclass(frozen=True)
class Integration:
    """The result of applying one workspace onto the integration branch."""
    node_id: str
    applied: bool
    changed: tuple[str, ...] = ()
    conflicts: tuple[str, ...] = ()
    detail: str = ""


# Passed on every call. A worktree lives several directories below the
# project (`aidlc/.runs/<run>/workspaces/<name>/...`), which pushes deep
# source trees past Windows' 260-character MAX_PATH; without this git fails
# the checkout halfway and leaves a worktree nobody can use. Ignored elsewhere.
_GIT_CONFIG = ("core.longpaths=true",)
_GIT_TIMEOUT = 60


def _git(root: Path, *args: str, check: bool = True) -> str:
    res = gitutil.run(root, *args, timeout=_GIT_TIMEOUT, config=_GIT_CONFIG)
    if res is None:
        raise WorkspaceError(
            f"git {' '.join(args)} could not run: git is not installed or "
            f"took longer than {_GIT_TIMEOUT}s")
    returncode, stdout, stderr = res
    if check and returncode != 0:
        raise WorkspaceError(
            f"git {' '.join(args)} failed ({returncode}): "
            f"{(stderr or stdout).strip()}")
    return stdout


def git_available() -> bool:
    return shutil.which("git") is not None


def git_lock_path(repo: Path) -> Path:
    """`<git-common-dir>/aidlc-git.lock` for the repository `repo` is in."""
    common = Path(_git(repo, "rev-parse", "--git-common-dir").strip())
    if not common.is_absolute():
        common = Path(repo) / common
    return common.resolve() / GIT_LOCK_FILENAME


@contextlib.contextmanager
def git_lock(repo: Path, *, seconds: float | None = None) -> Iterator[None]:
    """Hold the repository's git lock, across processes and threads.

    An OS advisory lock on byte 0 of `git_lock_path(repo)` (created, never
    deleted; `artifacts.os_lock`): a holder that dies releases it with its
    process, so it is never stale and never broken by a waiter. Reentrant
    within a thread — a nested acquisition by the holder is free — and
    exclusive between threads, which each hold their own descriptor. Waits
    at most `seconds` (default `GIT_LOCK_SECONDS`), then raises
    `WorkspaceError`.
    """
    from aidlc.cli.orchestration import artifacts as art

    lock = git_lock_path(repo)
    key = os.path.normcase(str(lock))
    held: dict[str, int] = getattr(_HELD, "depth", None) or {}
    _HELD.depth = held
    if held.get(key):
        held[key] += 1
        try:
            yield
        finally:
            held[key] -= 1
        return
    stack = contextlib.ExitStack()
    try:
        stack.enter_context(art.os_lock(
            lock, seconds=GIT_LOCK_SECONDS if seconds is None else seconds))
    except art.ArtifactError as exc:
        raise WorkspaceError(f"the repository's git lock is unavailable: "
                             f"{exc}") from None
    with stack:
        held[key] = 1
        try:
            yield
        finally:
            held[key] = 0


def workspaces_root(run_root: Path) -> Path:
    return run_root / WORKSPACES_DIRNAME


def _assert_inside(root: Path, candidate: Path) -> Path:
    """Resolve `candidate` and refuse anything outside `root`.

    Deletion has no undo, so this is checked on the *resolved* path — a
    symlink pointing out of the workspace would otherwise make `rmtree` a
    remote deletion primitive.
    """
    try:
        resolved = candidate.resolve()
        base = root.resolve()
    except OSError as exc:  # pragma: no cover - platform dependent
        raise WorkspaceError(f"cannot resolve {candidate}: {exc}") from exc
    try:
        resolved.relative_to(base)
    except ValueError:
        raise WorkspaceError(
            f"{candidate} resolves to {resolved}, outside the approved root "
            f"{base}. Refusing — this is the check that stops a symlink from "
            "turning cleanup into arbitrary deletion."
        ) from None
    return resolved


# ---------------------------------------------------------------------------
# Lifecycle
# ---------------------------------------------------------------------------


def base_commit(repo: Path) -> str:
    return _git(repo, "rev-parse", "HEAD").strip()


def create(repo: Path, run_root: Path, run_id: str, node_id: str, *,
           base: str | None = None, name: str | None = None,
           root: Path | None = None) -> Workspace:
    """Create a worktree for `node_id`, branched from `base` (default HEAD).

    `name` (default: the node id) names the directory and branch. The runner
    passes one per attempt, because a failed attempt's workspace is kept as
    evidence and the retry must not collide with it.

    `root` (default: the run's `workspaces/`) is the directory it is created
    in. The caller owns that directory and its permissions; an executor
    that confines a worker to its worktree supplies one outside the project
    (ADR-007 decision 5).
    """
    if not git_available():
        raise WorkspaceError("git is not available; worktrees require it")
    name = name or node_id
    for value in (node_id, name):
        if not _SAFE_NAME.match(value):
            raise WorkspaceError(
                f"{value!r} is not safe for a branch or path name")

    external = root is not None
    root = Path(root) if root is not None else workspaces_root(run_root)
    root.mkdir(parents=True, exist_ok=True)
    path = _assert_inside(root, root / name)
    if path.exists():
        raise WorkspaceError(
            f"workspace {name!r} already exists at {path}. A previous "
            "attempt's workspace is evidence — inspect or remove it "
            "deliberately.")

    branch = f"aidlc/run/{run_id}/{name}"
    with git_lock(repo):
        commit = base or base_commit(repo)
        _git(repo, "worktree", "add", "-b", branch, str(path), commit)
    return Workspace(run_id=run_id, node_id=node_id, path=path,
                     branch=branch, base_commit=commit,
                     root=root if external else None)


def head(workspace: Workspace) -> str:
    """The commit a workspace is currently at."""
    return _git(workspace.path, "rev-parse", "HEAD").strip()


def repository_root(path: Path) -> Path | None:
    """The top of the git work tree containing `path`, or None.

    None when git is missing, `path` is not in a work tree, or the repository
    has no commit yet — the three cases in which a worktree cannot be made.
    """
    if not git_available():
        return None
    try:
        top = _git(path, "rev-parse", "--show-toplevel").strip()
        _git(path, "rev-parse", "--verify", "HEAD")
    except (WorkspaceError, OSError, subprocess.SubprocessError):
        return None
    return Path(top) if top else None


def changed_paths(workspace: Workspace) -> tuple[str, ...]:
    """Every path the workspace changed relative to its base commit.

    Includes untracked files. A generator that writes an unlisted file is
    exactly the case scope verification exists to catch, and it would be
    invisible to a tracked-only diff.
    """
    tracked = _git(workspace.path, "diff", "--name-only",
                   workspace.base_commit).splitlines()
    staged = _git(workspace.path, "diff", "--name-only", "--cached").splitlines()
    untracked = _git(workspace.path, "ls-files", "--others",
                     "--exclude-standard").splitlines()
    return tuple(sorted({p.strip() for p in (*tracked, *staged, *untracked)
                         if p.strip()}))


# What a test or lint run leaves in a checkout it only reads. A read-only
# node's snapshot is never integrated, so these, *untracked*, are not writes
# it is refused for (Runtime LLD §6). Fixed, not configurable: the list is
# the one place a reader's write is excused, and every entry is a cache its
# tool rebuilds. `*.pyd` is not here — it is a compiled extension module,
# not bytecode.
TOOL_CACHE_DIRS: tuple[str, ...] = (
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    "node_modules/.cache",
)
TOOL_CACHE_SUFFIXES: tuple[str, ...] = (".pyc", ".pyo")


def is_tool_cache(path: str) -> bool:
    """Whether `path` (POSIX, workspace-relative) lies in a tool cache."""
    parts = str(path).replace("\\", "/").split("/")
    if parts[-1].endswith(TOOL_CACHE_SUFFIXES):
        return True
    for entry in TOOL_CACHE_DIRS:
        need = entry.split("/")
        for i in range(len(parts) - len(need)):
            if parts[i:i + len(need)] == need:
                return True
    return False


def reader_changes(workspace: Workspace) -> tuple[str, ...]:
    """What a read-only node changed in its checkout.

    Every tracked path it modified, deleted, or staged, and every new
    untracked path that is not ignored — except tool caches
    (`is_tool_cache`), which are exempt only while untracked: rewriting a
    committed `.pyc` is still a change to a tracked file.
    """
    tracked = _git(workspace.path, "diff", "--name-only",
                   workspace.base_commit).splitlines()
    staged = _git(workspace.path, "diff", "--name-only", "--cached",
                  workspace.base_commit).splitlines()
    untracked = [p for p in _git(workspace.path, "ls-files", "--others",
                                 "--exclude-standard").splitlines()
                 if not is_tool_cache(p.strip())]
    return tuple(sorted({p.strip() for p in (*tracked, *staged, *untracked)
                         if p.strip()}))


def commit_all(workspace: Workspace, message: str) -> str:
    """Stage and commit everything in the workspace. Returns the SHA."""
    with git_lock(workspace.path):
        _git(workspace.path, "add", "-A")
        status = _git(workspace.path, "status", "--porcelain").strip()
        if not status:
            return ""
        _git(workspace.path, "-c", "commit.gpgsign=false", "commit", "-m",
             message)
        return _git(workspace.path, "rev-parse", "HEAD").strip()


def integrate(repo: Path, workspace: Workspace, *,
              integration_branch: str, subject: str = "") -> Integration:
    """Apply one workspace's changes onto the integration branch.

    A conflict **stops**. The orchestrator does not resolve content conflicts:
    an automated resolution is a silent decision about intent, and the one
    time it guesses wrong is the time nobody checks.

    The workspace's own commit is made under `subject`, the run's
    integration subject (`runner.integrate.integration_subject`, Task 134),
    so a kept workspace's branch follows the commit convention too; without
    one it is `aidlc: <node>`.
    """
    changed = changed_paths(workspace)
    if not changed:
        return Integration(workspace.node_id, applied=True,
                           detail="nothing to apply")
    with git_lock(repo):
        return _apply(repo, workspace, changed,
                      integration_branch=integration_branch, subject=subject)


def _apply(repo: Path, workspace: Workspace, changed: tuple[str, ...], *,
           integration_branch: str, subject: str = "") -> Integration:
    """`integrate`'s commit and cherry-pick; the caller holds the git lock."""
    sha = commit_all(workspace, subject or f"aidlc: {workspace.node_id}")
    if not sha:
        return Integration(workspace.node_id, applied=True,
                           detail="nothing to commit")

    picked = gitutil.run(repo, "cherry-pick", "--no-commit", sha,
                         timeout=120, config=_GIT_CONFIG)
    if picked is None:
        raise WorkspaceError(
            "git cherry-pick could not run: git is not installed or took "
            "longer than 120s")
    if picked[0] != 0:
        conflicts = tuple(sorted({
            line.split()[-1]
            for line in _git(repo, "diff", "--name-only", "--diff-filter=U",
                             check=False).splitlines() if line.strip()
        }))
        _git(repo, "cherry-pick", "--abort", check=False)
        # `--no-commit` leaves no sequencer state, so `--abort` can leave
        # the conflicted index behind; the integration checkout is the
        # kit's own, and it must stay at its last good commit (Task 93).
        if _git(repo, "status", "--porcelain", check=False).strip():
            _git(repo, "reset", "-q", "--hard", "HEAD", check=False)
        return Integration(
            workspace.node_id, applied=False, changed=changed,
            conflicts=conflicts,
            detail="conflict; the orchestrator does not resolve content "
                   "conflicts — an automated resolution is a silent decision "
                   f"about intent. Integration branch: {integration_branch}")

    return Integration(workspace.node_id, applied=True, changed=changed,
                       detail=f"applied {sha[:8]}")


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


def remove(repo: Path, run_root: Path, workspace: Workspace, *,
           force: bool = False, keep_branch: bool = False) -> bool:
    """Remove a workspace. Refuses a dirty one unless forced.

    A dirty workspace holds work nothing else has a copy of. Removing it
    silently is the operation people never forgive.

    `keep_branch` removes the checkout but not the branch — for a workspace
    whose commits are the result someone still has to merge.
    """
    path = _assert_inside(workspace.root or workspaces_root(run_root),
                          workspace.path)
    if not path.exists():
        return False

    with git_lock(repo):
        if not force:
            dirty = _git(path, "status", "--porcelain", check=False).strip()
            if dirty:
                raise WorkspaceError(
                    f"workspace {workspace.node_id!r} has uncommitted changes; "
                    "refusing to remove it. Nothing else has a copy. Inspect "
                    "it, or pass force once you are sure.")

        _git(repo, "worktree", "remove", "--force", str(path), check=False)
        if path.exists():
            _rmtree_retrying(path)
        if not keep_branch:
            _git(repo, "branch", "-D", workspace.branch, check=False)
    return True


def _rmtree_retrying(path: Path, *, attempts: int = 5) -> None:
    """Remove a tree, retrying on Windows handle contention.

    Windows holds file handles briefly after a process exits, so the first
    rmtree after killing a worker fails with PermissionError roughly as often
    as it succeeds. Retrying is the difference between reliable cleanup and a
    flaky one.
    """
    last: OSError | None = None
    for attempt in range(attempts):
        try:
            _rmtree(path)
            return
        except PermissionError as exc:
            last = exc
            time.sleep(0.1 * (attempt + 1))
        except OSError as exc:
            last = exc
            break
    raise WorkspaceError(f"could not remove {path}: {last}")


def _clear_readonly(function, path, _exc) -> None:
    """Windows refuses to delete a read-only file; git marks some that way.

    Clear the bit and try once more. A second failure propagates to the retry
    loop above, which is where handle contention is dealt with.
    """
    os.chmod(path, stat.S_IWRITE)
    function(path)


def _rmtree(path: Path) -> None:
    # `onerror` is deprecated from 3.12 in favour of `onexc`; the kit still
    # supports 3.11, which only has the former.
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=_clear_readonly)
    else:  # pragma: no cover - exercised on 3.11 only
        shutil.rmtree(path, onerror=_clear_readonly)


def prune(repo: Path) -> None:
    """Drop git's records of worktrees whose directories are gone."""
    with git_lock(repo):
        _git(repo, "worktree", "prune", check=False)


def list_workspaces(run_root: Path) -> list[Path]:
    root = workspaces_root(run_root)
    if not root.is_dir():
        return []
    return sorted(p for p in root.iterdir() if p.is_dir())


__all__ = [
    "GIT_LOCK_FILENAME", "GIT_LOCK_SECONDS",
    "TOOL_CACHE_DIRS", "TOOL_CACHE_SUFFIXES", "WORKSPACES_DIRNAME",
    "Integration", "Workspace", "WorkspaceError",
    "base_commit", "changed_paths", "commit_all", "create", "git_available",
    "git_lock", "git_lock_path", "head", "integrate", "is_tool_cache",
    "list_workspaces", "prune", "reader_changes", "remove",
    "repository_root", "workspaces_root",
]
