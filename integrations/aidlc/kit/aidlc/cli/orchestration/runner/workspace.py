"""Where each attempt runs — scope locks, worktrees, snapshots, integration.

**Writers are isolated; readers see what the run integrated.** A node with a
write scope gets its own worktree and a scope lock. A read-only node runs in
place until the run has an integration checkout; from then on it gets a
checkout of the integration tip (`mode: snapshot`, Task 91). The snapshot is
the reader's own, and anything it writes fails the node and stays in the
snapshot as evidence — never on the integration branch. An unchanged
snapshot is removed.

Git plumbing is serialized behind the runner's git lock: every worktree
shares the repository's refs and object database.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §6

Verifies: REQ-AIDLC-015, REQ-AIDLC-016
"""

from __future__ import annotations

import os
import secrets
import threading
import time
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from aidlc.cli.orchestration import ownership as own
from aidlc.cli.orchestration import workspaces as ws
from aidlc.cli.orchestration.runner.claims import _RunRecord
from aidlc.cli.orchestration.schema import Node

if TYPE_CHECKING:
    from aidlc.cli.orchestration.runner import RunOutcome

# `auto` isolates writers in worktrees when the project root is the top of a
# git work tree with a commit, and otherwise runs them in place *and records
# that it did*. `worktree` refuses to run a writer without isolation.
Isolation = Literal["auto", "worktree", "in-place"]

INTEGRATION_WORKSPACE = "integration"


class _Refusal(Exception):
    """An attempt that cannot proceed. Becomes `node.failed`, never a crash."""

    def __init__(self, reason: str, failure_class: str = "permanent") -> None:
        super().__init__(reason)
        self.reason = reason
        self.failure_class = failure_class


class WorkspaceMixin(_RunRecord):
    """Scope locks, attempt worktrees and snapshots, the integration checkout."""

    isolation: Isolation
    _mode: str | None
    _mode_reason: str
    _integration: ws.Workspace | None
    _degradation_noted: bool
    _git_lock: threading.RLock
    _scope_lock: threading.Lock

    def _lock(self, node: Node, attempt: int) -> None:
        """Take the scope lock, clearing only this node's own dead lock.

        A lock left by this node's previous attempt, whose process is gone,
        cannot be anyone else's work in flight — this runner is the one
        re-admitting the node. Any other holder is reported, never cleared.
        """
        with self._scope_lock:
            for stale in own.stale_locks(self.run_root):
                if stale.node_id == node.id:
                    own.break_lock(
                        self.run_root, node.id,
                        reason=f"attempt {stale.attempt}'s process "
                               f"{stale.pid} is gone; attempt {attempt} is "
                               "re-admitting the node")
            try:
                own.acquire(self.run_root, self.run_id, node.id,
                            node.write_scope, attempt=attempt)
            except own.OwnershipError as exc:
                raise _Refusal(str(exc), "transient") from exc

    def _isolation_mode(self) -> str:
        if self._mode is None:
            if self.isolation == "in-place":
                self._mode = "in-place"
                self._mode_reason = "isolation disabled by the caller"
            else:
                top = ws.repository_root(self.root)
                if top is not None and _same_directory(top, self.root):
                    self._mode = "worktree"
                elif self.isolation == "worktree":
                    raise ws.WorkspaceError(
                        f"{self.root} is not the top of a git work tree with "
                        "a commit, and this run requires worktree isolation")
                else:
                    self._mode = "in-place"
                    self._mode_reason = (
                        f"{self.root} is not the top of a git work tree with "
                        "a commit; writers run in place and their write set "
                        "cannot be verified")
        return self._mode

    def _prepare_workspace(self, node: Node, attempt: int,
                           outcome: RunOutcome) -> ws.Workspace | None:
        # Serialized: every worktree shares the repository's refs, and two
        # concurrent `git worktree add` calls race on its lock files.
        with self._git_lock:
            started = time.perf_counter()
            mode = self._isolation_mode()
            if mode == "in-place":
                if not self._degradation_noted:
                    self._degradation_noted = True
                    self._note(outcome, "workspace isolation unavailable; "
                                        f"{self._mode_reason}")
                self._record("workspace.prepared",
                             {"node": node.id, "mode": "in-place",
                              "path": str(self.root),
                              "reason": self._mode_reason},
                             node_id=node.id, attempt=attempt)
                return None

            integration = self._integration_workspace()
            base = ws.head(integration)
            external = self._external_root()
            workspace = ws.create(self.root, self.run_root, self.run_id,
                                  node.id, base=base,
                                  name=_attempt_name(node.id, attempt, external),
                                  root=external)
            self._record("workspace.prepared",
                         {"node": node.id, "mode": "worktree",
                          "path": str(workspace.path),
                          "branch": workspace.branch, "base": base,
                          "seconds": round(time.perf_counter() - started, 3)},
                         node_id=node.id, attempt=attempt)
            return workspace

    def _prepare_snapshot(self, node: Node,
                          attempt: int) -> ws.Workspace | None:
        """A read-only node's own checkout of the integration tip, or None.

        None — the node runs in place, as it always did — while the run has
        no integration checkout: isolation is off, the root is not a git
        work tree, or no writer has run yet, so the project root *is* the
        state the run has produced. The checkout may predate this runner: a
        resumed run's integrated work is on disk, not in memory.
        """
        if self.isolation == "in-place":
            return None
        with self._git_lock:
            external = self._external_root()
            started = time.perf_counter()
            if self._integration is None and not (
                    self._integration_path() / ".git").exists():
                if external is None or self._isolation_mode() != "worktree":
                    return None
                # An executor that never runs a node in the project (Codex,
                # ADR-007 decision 5) reads the committed base instead.
                base = ws.base_commit(self.root)
            else:
                base = ws.head(self._integration_workspace())
            snapshot = ws.create(self.root, self.run_root, self.run_id,
                                 node.id, base=base,
                                 name=_attempt_name(node.id, attempt, external),
                                 root=external)
            self._record("workspace.prepared",
                         {"node": node.id, "mode": "snapshot",
                          "path": str(snapshot.path),
                          "branch": snapshot.branch, "base": base,
                          "seconds": round(time.perf_counter() - started, 3)},
                         node_id=node.id, attempt=attempt)
            return snapshot

    def _check_snapshot(self, node: Node, attempt: int,
                        snapshot: ws.Workspace) -> None:
        """Refuse a read-only node that changed its checkout; else remove it.

        Against a write scope of nothing: every tracked path modified,
        deleted, or staged, and every new untracked path not ignored, is a
        write — except untracked tool caches (`ws.reader_changes`), which a
        test run leaves in a checkout that is never integrated. A writer's
        check is unchanged and exempts nothing. A change fails the node as
        a policy failure and keeps the checkout: it is the only copy of what
        the node did, and it never reaches the integration branch.
        """
        with self._git_lock:
            changed = ws.reader_changes(snapshot)
            if changed:
                for path in changed:
                    self._deny(node.id, attempt, "write-file", path,
                               "node-read-only",
                               f"node {node.id!r} declares no write scope")
                raise _Refusal(
                    f"policy: read-only node {node.id!r} changed "
                    f"{', '.join(changed)}; workspace kept at "
                    f"{snapshot.path}", "policy")
        # Shown to hold nothing but caches: removed even though git would
        # call the checkout dirty.
        self._discard_snapshot(snapshot, force=True)

    def _discard_snapshot(self, snapshot: ws.Workspace, *,
                          force: bool = False) -> None:
        """Remove a snapshot. Unforced, a dirty one is refused by
        `ws.remove` and kept; a checkout Windows will not release yet is
        clutter, not loss — its base commit holds everything in it."""
        with self._git_lock, suppress(ws.WorkspaceError):
            ws.remove(self.root, self.run_root, snapshot, force=force)

    def _external_root(self) -> Path | None:
        """Where this run's attempt worktrees go when the executor keeps
        them outside the project (`workspace_root(run_id)`), else None."""
        provide = getattr(self.executor, "workspace_root", None)
        if not callable(provide):
            return None
        root = provide(self.run_id)
        return Path(root) if root is not None else None

    def _integration_path(self) -> Path:
        return ws.workspaces_root(self.run_root) / INTEGRATION_WORKSPACE

    def _integration_workspace(self) -> ws.Workspace:
        """The run's integration checkout, created on first use.

        Writers branch from its tip and are applied back onto it, so a
        serialized writer starts from its predecessor's result and the
        user's checkout is never the target of a cherry-pick. Callers hold
        the git lock.
        """
        if self._integration is not None:
            return self._integration
        path = self._integration_path()
        branch = f"aidlc/run/{self.run_id}/{INTEGRATION_WORKSPACE}"
        if (path / ".git").exists():
            # A resumed run: its predecessor's integrated work is here.
            existing = ws.Workspace(self.run_id, INTEGRATION_WORKSPACE, path,
                                    branch, "")
            self._integration = ws.Workspace(
                self.run_id, INTEGRATION_WORKSPACE, path, branch,
                ws.head(existing))
        else:
            self._integration = ws.create(
                self.root, self.run_root, self.run_id, INTEGRATION_WORKSPACE)
        return self._integration

    def _close_integration(self, outcome: RunOutcome, *,
                           succeeded: bool) -> None:
        """Remove the integration checkout after success; keep its branch.

        The branch is the run's result, for a human to review and merge. On
        any other ending the checkout stays too — it is the evidence.
        """
        if self._integration is None:
            return
        outcome.integration_branch = self._integration.branch
        if succeeded:
            try:
                ws.remove(self.root, self.run_root, self._integration,
                          keep_branch=True)
                ws.prune(self.root)
            except ws.WorkspaceError as exc:
                # The branch holds the result either way; a checkout left on
                # disk is clutter, not loss, and must not fail a finished run.
                outcome.degradations.append(
                    f"integration checkout kept: {exc}")


def _attempt_name(node_id: str, attempt: int, external: Path | None) -> str:
    """An attempt's worktree name: `<node>-<attempt>`, plus a random suffix
    outside the project, where the name is part of what keeps the
    worktree from other sandboxed sessions (ADR-007 decision 5)."""
    if external is None:
        return f"{node_id}-{attempt}"
    return f"{node_id}-{attempt}-{secrets.token_hex(8)}"


def _same_directory(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False
