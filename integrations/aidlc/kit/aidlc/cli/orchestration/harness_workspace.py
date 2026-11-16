"""Harness worktrees on the claude-code engine — prepare, integrate, clean up.

Claude Code creates each Workflow agent's worktree
(`.claude/worktrees/<workflow_run>-<n>`, branched from the main checkout's
HEAD; `workflow.worktree_*` in the harness profile). The AIDLC policy hook
makes it the run's workspace (ADR-006, Harness LLD §2.9.8):

- **at arm** (`prepare`) it checks the agent's `cwd` is a clean harness
  worktree of this project and resets it to the run's integration tip, so a
  writer starts from its predecessors' work and a reader examines it;
- **at close** (`integrate`, `reader_changes`) it checks what the attempt
  changed and cherry-picks a writer's change onto the integration branch —
  the same `workspaces` operations the runner uses (Runtime LLD §6);
- **after a clean close** (`restore`) it resets the worktree to the commit
  the harness created it from, so the harness — which removes a worktree
  left unchanged (`workflow.worktree_unchanged_removed`) — removes it
  itself, after `SubagentStop`. The hook never deletes a worktree the
  harness owns. A failed attempt's worktree is not restored, so the
  harness keeps it (`worktree_changed_kept`): it is the evidence;
- **at settlement** (`release`) it removes the integration checkout of a
  run that succeeded, keeping its branch.

The hook is the policy boundary, so every operation that changes a
repository is guarded: the path must resolve inside
`<project>/.claude/worktrees/`, be a linked worktree of this project, and
match the harness's naming; a reset needs a clean worktree; integration and
the tip read at arm hold the run's integration lock (an OS lock, released
by the kernel however its holder ends) and, inside it, the repository's git
lock (`workspaces.git_lock`, Task 115), which every other process's
worktree operation on the same repository also holds — two runs, or a run
and a hook, never race on git's own lock files; and nothing an agent could plant
runs with the policy hook's authority. Git runs commands from hook files
and from configuration (fsmonitor, filter and merge drivers, diff
textconv, ...). So every git call here runs with `core.hooksPath` pointed
at an empty directory and `core.fsmonitor=false` (`no_git_hooks`, which
refuses a git too old to honour that override), and every arm and close
first checks that the command-executing configuration git would see is
exactly what it was at `run start` (`exec_config`, `assert_config`) —
configuration the operator set before the run, such as Git LFS's filters,
is trusted; a key that appeared or changed since is refused, failing
closed.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.9.8;
docs/architecture/ADR-006-claude-code-integration.md

Verifies: REQ-AIDLC-015, REQ-AIDLC-016, REQ-AIDLC-022, REQ-AIDLC-023, REQ-AIDLC-031
"""

from __future__ import annotations

import contextlib
import os
import re
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from aidlc.cli import gitutil
from aidlc.cli.orchestration import workspaces as ws

WORKTREES_REL = (".claude", "worktrees")
# `<workflow_run>-<n>`: a harness run id (`wf_` + lower-case hex and dashes,
# e.g. wf_5a2c7e5b-386) and the agent's 1-based order in that run.
NAME_RE = re.compile(r"^wf_[0-9a-f][0-9a-f-]*-[0-9]+$")
INTEGRATION = "integration"
LOCK_FILENAME = "integration.lock"
NO_HOOKS_DIRNAME = "no-git-hooks"
LOCK_SECONDS = 120.0

# What `run.requested` carries when a run integrates through the hook; a
# run started before Task 93 has no such key and is never prepared.
ISOLATION = "harness-worktree"

# Configuration keys whose value git may run as a command (case-insensitive;
# subsection names are free-form). Checked against the snapshot taken at
# `run start`. `core.hooksPath` and `core.fsmonitor` are overridden for the
# hook's own calls as well.
EXEC_CONFIG_RE = re.compile(
    r"^(core\.(fsmonitor|hookspath|sshcommand|gitproxy|askpass|editor|pager)"
    r"|sequence\.editor|diff\.external|diff\..+\.(textconv|command)"
    r"|filter\..+\.(clean|smudge|process)|merge\..+\.driver"
    r"|gpg\.program|gpg\..+\.program|credential\.helper"
    r"|credential\..+\.helper|uploadpack\.packobjectshook"
    r"|protocol\..+\.allow|remote\..+\.(uploadpack|receivepack|vcs)"
    # Where more configuration comes from: a new include, or per-worktree
    # configuration, is a change even before it names a command.
    r"|include\.path|includeif\..+\.path|extensions\.worktreeconfig)$",
    re.IGNORECASE)
# The environment variables carrying command-line configuration (what
# `no_git_hooks` adds); every other GIT_CONFIG_* variable (GLOBAL, SYSTEM,
# NOSYSTEM) selects files the hook's git calls read, so a check keeps it.
_COMMAND_LINE_CONFIG_RE = re.compile(
    r"^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$")
# GIT_CONFIG_COUNT/KEY/VALUE (the override `no_git_hooks` relies on).
MIN_GIT = (2, 31)


class HarnessWorkspaceError(RuntimeError):
    """A harness worktree may not be used, or an operation on it failed."""


@dataclass(frozen=True)
class Prepared:
    """A harness worktree the hook made an attempt's workspace."""
    path: Path
    base: str               # the integration tip it was reset to
    harness_branch: str     # the branch the harness created for it
    mode: str               # "write" or "snapshot"
    created: str = ""       # the commit the harness created it at

    def workspace(self, run_id: str, node_id: str) -> ws.Workspace:
        return ws.Workspace(run_id=run_id, node_id=node_id, path=self.path,
                            branch=self.harness_branch, base_commit=self.base)


# ---------------------------------------------------------------------------
# Paths, git, lock
# ---------------------------------------------------------------------------


def run_root(root: Path, run_id: str) -> Path:
    from aidlc.cli.orchestration import ledger as led

    return led.runs_dir(root) / run_id


def integration_path(root: Path, run_id: str) -> Path:
    return ws.workspaces_root(run_root(root, run_id)) / INTEGRATION


def integration_branch(run_id: str) -> str:
    return f"aidlc/run/{run_id}/{INTEGRATION}"


def integration_workspace(root: Path, run_id: str) -> ws.Workspace:
    """The run's integration checkout, which `run start` created."""
    path = integration_path(root, run_id)
    if not (path / ".git").exists():
        raise HarnessWorkspaceError(
            f"run {run_id} has no integration checkout at {path}")
    existing = ws.Workspace(run_id, INTEGRATION, path,
                            integration_branch(run_id), "")
    return ws.Workspace(run_id, INTEGRATION, path, integration_branch(run_id),
                        ws.head(existing))


def create_integration(root: Path, run_id: str) -> ws.Workspace:
    """Create the run's integration checkout from HEAD (`run start`)."""
    top = ws.repository_root(root)
    if top is None or not _same(top, root):
        raise HarnessWorkspaceError(
            f"{root} is not the top of a git work tree with a commit; the "
            "claude-code engine integrates writers' work through git "
            "worktrees (ADR-006)")
    with no_git_hooks(root, run_id):
        return ws.create(root, run_root(root, run_id), run_id, INTEGRATION)


def git_version() -> tuple[int, ...]:
    out = subprocess.run(["git", "--version"], capture_output=True, text=True,
                         check=False).stdout
    match = re.search(r"(\d+)\.(\d+)", out)
    return tuple(int(x) for x in match.groups()) if match else ()


@contextlib.contextmanager
def no_git_hooks(root: Path, run_id: str) -> Iterator[None]:
    """Run every git child process with `core.hooksPath` pointing at an
    empty directory the kit owns, `core.fsmonitor` off, and commit signing
    off (GIT_CONFIG_COUNT/KEY/VALUE). Refuses a git older than 2.31, which
    would silently ignore the override. Restores the environment
    afterwards."""
    version = git_version()
    if version < MIN_GIT:
        raise HarnessWorkspaceError(
            f"git {'.'.join(map(str, version)) or '(unknown)'} is older than "
            f"{'.'.join(map(str, MIN_GIT))}, which cannot keep git hooks and "
            "fsmonitor out of the policy hook's own git calls")
    empty = run_root(root, run_id) / NO_HOOKS_DIRNAME
    empty.mkdir(parents=True, exist_ok=True)
    extra = {"core.hooksPath": str(empty), "core.fsmonitor": "false",
             "commit.gpgsign": "false"}
    saved = {k: os.environ.get(k) for k in ("GIT_CONFIG_COUNT",
                                            *(f"GIT_CONFIG_KEY_{i}" for i in range(3)),
                                            *(f"GIT_CONFIG_VALUE_{i}" for i in range(3)))}
    os.environ["GIT_CONFIG_COUNT"] = str(len(extra))
    for i, (key, value) in enumerate(extra.items()):
        os.environ[f"GIT_CONFIG_KEY_{i}"] = key
        os.environ[f"GIT_CONFIG_VALUE_{i}"] = value
    try:
        yield
    finally:
        for name, previous in saved.items():
            if previous is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = previous


def exec_config(cwd: Path) -> tuple[str, ...]:
    """Every command-executing configuration entry git sees from `cwd`
    (all scopes, includes resolved as git resolves them from that
    checkout, except command-line overrides such as the ones this module
    adds), as sorted `key=value` strings. Configuration can differ between
    checkouts (`includeIf`, per-worktree config), so each checkout the hook
    runs git in is checked from itself."""
    proc = subprocess.run(
        ["git", "-C", str(cwd), "config", "--list", "--null", "--show-scope"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=60, check=False,
        env={k: v for k, v in os.environ.items()
             if not _COMMAND_LINE_CONFIG_RE.match(k)})
    if proc.returncode != 0:
        raise HarnessWorkspaceError(
            f"cannot read git configuration in {cwd}: {proc.stderr.strip()}")
    fields = proc.stdout.split("\0")
    out: set[str] = set()
    for scope, entry in zip(fields[0::2], fields[1::2], strict=False):
        key, _, value = entry.partition("\n")
        if scope != "command" and EXEC_CONFIG_RE.match(key):
            out.add(f"{key.lower()}={value}")
    return tuple(sorted(out))


def assert_config(cwd: Path, trusted: tuple[str, ...] | list[str] | None) -> None:
    """Refuse when the command-executing configuration differs from the
    snapshot `run start` took (None: there is no snapshot — refuse)."""
    if trusted is None:
        raise HarnessWorkspaceError(
            "the run has no git configuration snapshot to check against")
    now = set(exec_config(cwd))
    added = sorted(now - set(trusted))
    removed = sorted(set(trusted) - now)
    if added or removed:
        detail = "; ".join([*(f"added {e.split('=')[0]}" for e in added),
                            *(f"changed or removed {e.split('=')[0]}"
                              for e in removed)])
        raise HarnessWorkspaceError(
            f"git configuration that runs commands changed since the run "
            f"started ({detail}); the policy hook will not run git under it")


@contextlib.contextmanager
def integration_lock(root: Path, run_id: str) -> Iterator[None]:
    """The run's integration lock: an arm reads the tip, a close applies a
    change — never at the same time, across hook processes."""
    from aidlc.cli.orchestration import artifacts as art

    try:
        with art.os_lock(run_root(root, run_id) / LOCK_FILENAME,
                         seconds=LOCK_SECONDS):
            yield
    except art.ArtifactError as exc:
        raise HarnessWorkspaceError(str(exc)) from None


def _git(cwd: Path, *args: str) -> str:
    res = gitutil.run(cwd, *args, timeout=60, config=("core.longpaths=true",))
    if res is None:
        raise HarnessWorkspaceError(
            f"git {' '.join(args)} could not run in {cwd}: git is not "
            "installed or took longer than 60s")
    returncode, stdout, stderr = res
    if returncode != 0:
        raise HarnessWorkspaceError(
            f"git {' '.join(args)} failed in {cwd}: "
            f"{(stderr or stdout).strip()}")
    return stdout.strip()


def _same(a: Path, b: Path) -> bool:
    return os.path.normcase(os.path.realpath(a)) == \
        os.path.normcase(os.path.realpath(b))


# ---------------------------------------------------------------------------
# Which directory is a harness worktree of this project
# ---------------------------------------------------------------------------


def harness_worktree(root: Path, cwd: object) -> Path:
    """The resolved harness worktree `cwd` names, or raise saying why not.

    All of: an absolute path; resolving (symlinks followed) to a direct
    child of `<project>/.claude/worktrees`, which itself resolves inside
    the project; named `<workflow_run>-<n>`; not the main checkout; and a
    linked worktree whose `.git` file points into this project's
    `.git/worktrees/`.
    """
    from aidlc.cli.orchestration import harness_policy as hpol

    if not isinstance(cwd, str) or not cwd or not os.path.isabs(cwd):
        raise HarnessWorkspaceError(f"cwd {cwd!r} is not an absolute path")
    project = Path(os.path.realpath(root))
    base = Path(os.path.realpath(project.joinpath(*WORKTREES_REL)))
    try:
        base.relative_to(project)
    except ValueError:
        raise HarnessWorkspaceError(
            f"{'/'.join(WORKTREES_REL)} resolves to {base}, outside the "
            "project") from None
    path = Path(os.path.realpath(cwd))
    if _same(path, project):
        raise HarnessWorkspaceError(
            "the agent runs in the main checkout, not in a harness worktree "
            "(the compiled script isolates every agent)")
    if not _same(path.parent, base):
        raise HarnessWorkspaceError(
            f"{cwd} is not a harness worktree under "
            f"{'/'.join(WORKTREES_REL)}/")
    if not NAME_RE.match(path.name):
        raise HarnessWorkspaceError(
            f"{path.name!r} is not a harness worktree name "
            "(<workflow_run>-<n>)")
    if not (path / ".git").is_file() or \
            not _same(hpol.main_worktree(path), project):
        raise HarnessWorkspaceError(
            f"{path} is not a linked git worktree of this project")
    return path


# ---------------------------------------------------------------------------
# Arm, close, settle
# ---------------------------------------------------------------------------


def prepare(root: Path, run_id: str, cwd: object, *, start_cwd: object = None,
            mode: str, trusted: tuple[str, ...] | list[str] | None) -> Prepared:
    """Make the agent's harness worktree its workspace: verify it, then
    reset it to the integration tip under the lock."""
    path = harness_worktree(root, cwd)
    if start_cwd is not None and (not isinstance(start_cwd, str)
                                  or not _same(Path(start_cwd), path)):
        raise HarnessWorkspaceError(
            f"the agent's cwd moved since SubagentStart ({start_cwd} -> {cwd})")
    with no_git_hooks(root, run_id), integration_lock(root, run_id), \
            ws.git_lock(root):
        # Checked under the lock, immediately before the git calls it
        # guards (Task 93 gate review).
        assert_config(path, trusted)
        if _git(path, "status", "--porcelain"):
            raise HarnessWorkspaceError(
                f"{path} has changes before the attempt was armed")
        branch = _git(path, "rev-parse", "--abbrev-ref", "HEAD")
        created = _git(path, "rev-parse", "HEAD")
        tip = ws.head(integration_workspace(root, run_id))
        _git(path, "reset", "-q", "--hard", tip)
        if _git(path, "rev-parse", "HEAD") != tip:
            raise HarnessWorkspaceError(f"{path} did not reset to {tip}")
    return Prepared(path, tip, branch, mode, created)


def restore(root: Path, run_id: str, prepared: Prepared,
            trusted: tuple[str, ...] | list[str] | None) -> bool:
    """After a clean close (work integrated, or a reader that changed
    nothing): put the worktree back at the commit the harness created it
    from, so the harness sees it unchanged and removes it. False when there
    is nothing to restore to or it did not take; the worktree then stays,
    which is clutter, never loss."""
    if not prepared.created:
        return False
    try:
        with no_git_hooks(root, run_id), ws.git_lock(root):
            harness_worktree(root, str(prepared.path))
            assert_config(prepared.path, trusted)
            _git(prepared.path, "reset", "-q", "--hard", prepared.created)
            _git(prepared.path, "clean", "-q", "-fd")
            return _git(prepared.path, "rev-parse", "HEAD") == prepared.created \
                and not _git(prepared.path, "status", "--porcelain")
    except (HarnessWorkspaceError, ws.WorkspaceError, OSError):
        return False


def recheck(root: Path, prepared: Prepared,
            trusted: tuple[str, ...] | list[str] | None) -> None:
    """At close, before any other git call: still the same linked worktree
    of this project, under the configuration the run started with, and its
    history still grows from the base it was armed with."""
    harness_worktree(root, str(prepared.path))
    assert_config(prepared.path, trusted)
    try:
        _git(prepared.path, "merge-base", "--is-ancestor", prepared.base, "HEAD")
    except HarnessWorkspaceError:
        raise HarnessWorkspaceError(
            f"{prepared.path} no longer descends from its base "
            f"{prepared.base[:12]}") from None


def changed(root: Path, run_id: str, prepared: Prepared, node_id: str,
            trusted: tuple[str, ...] | list[str] | None) -> tuple[str, ...]:
    """What a writer changed since its base, under the guards."""
    with no_git_hooks(root, run_id):
        assert_config(prepared.path, trusted)
        return ws.changed_paths(prepared.workspace(run_id, node_id))


def reader_changes(root: Path, run_id: str, prepared: Prepared, node_id: str,
                   trusted: tuple[str, ...] | list[str] | None) -> tuple[str, ...]:
    """What a reader changed (tool caches aside), under the guards."""
    with no_git_hooks(root, run_id):
        assert_config(prepared.path, trusted)
        return ws.reader_changes(prepared.workspace(run_id, node_id))


@dataclass(frozen=True)
class Applied:
    changed: tuple[str, ...]
    commit: str
    conflicts: tuple[str, ...] = ()
    detail: str = ""

    @property
    def ok(self) -> bool:
        return not self.conflicts and not self.detail.startswith("conflict")


def integrate(root: Path, run_id: str, prepared: Prepared, node_id: str,
              attempt: int, *, trusted: tuple[str, ...] | list[str] | None,
              trusted_integration: tuple[str, ...] | list[str] | None,
              subject: str = "") -> Applied:
    """Commit the writer's change and cherry-pick it onto the integration
    checkout, under the lock. A conflict is aborted and reported, never
    resolved. The configuration of both checkouts git runs in is checked
    under the lock, immediately before. The commit's `subject` is the
    hook's (`harness_run.integration_subject`, Task 131); without one it is
    the untasked `aidlc: <run> <node> attempt <n>`."""
    workspace = prepared.workspace(run_id, node_id)
    with no_git_hooks(root, run_id), integration_lock(root, run_id), \
            ws.git_lock(root):
        integration = integration_workspace(root, run_id)
        assert_config(prepared.path, trusted)
        assert_config(integration.path, trusted_integration)
        result = ws.integrate(integration.path, workspace,
                              integration_branch=integration.branch)
        if not result.applied:
            return Applied(result.changed, "", result.conflicts,
                           "conflict: " + result.detail)
        commit = ws.commit_all(
            integration,
            subject or f"aidlc: {run_id} {node_id} attempt {attempt}")
    return Applied(result.changed, commit, (), result.detail)


def release(root: Path, run_id: str, *, succeeded: bool,
            trusted_integration: tuple[str, ...] | list[str] | None) -> list[str]:
    """After a success, remove the integration checkout and keep its branch
    — the run's result, for a human to merge. On any other ending the
    checkout stays as evidence. Harness worktrees are never removed here
    (`restore` hands the clean ones back to the harness). The removal runs
    `git status` in the integration checkout, so its configuration is
    checked first; on a refusal the checkout is kept. Returns what could
    not be removed; a leftover checkout is clutter, never loss."""
    kept: list[str] = []
    with no_git_hooks(root, run_id):
        if succeeded:
            path = integration_path(root, run_id)
            if (path / ".git").exists():
                try:
                    with ws.git_lock(Path(root)):
                        assert_config(path, trusted_integration)
                        ws.remove(Path(root), run_root(root, run_id),
                                  ws.Workspace(run_id, INTEGRATION, path,
                                               integration_branch(run_id), ""),
                                  keep_branch=True)
                        ws.prune(Path(root))
                except (ws.WorkspaceError, HarnessWorkspaceError) as exc:
                    kept.append(f"{path}: {exc}")
    return kept


__all__ = [
    "EXEC_CONFIG_RE", "ISOLATION", "MIN_GIT", "NAME_RE", "Applied",
    "HarnessWorkspaceError", "Prepared", "assert_config", "changed",
    "create_integration", "exec_config", "git_version", "harness_worktree",
    "integrate",
    "integration_branch", "integration_lock", "integration_path",
    "integration_workspace", "no_git_hooks", "prepare", "reader_changes",
    "recheck", "release", "restore",
]
