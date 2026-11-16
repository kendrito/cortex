"""The read guard: every project deny rule refused at the OS (Task 103).

ADR-007 decision 5. The Codex sandbox confines writes and the network, not
reads. So while a Codex run is active, the sandbox accounts' group is
denied reads of every path in the project, and in each attempt's worktree,
that matches the hook's effective read-deny set. A deny rule then holds for
a read command and for project code a test runs alike.

**The whole project, and the set in each worktree.** While a run holds
the guard, the project root itself carries an inheritable read deny for the
sandbox group, so every file in the project is refused, a file created
mid-run included (Codex nodes never need the project: they work in
worktrees outside it; the maintainer's choice, 2026-10-06). Every path
matching the read-deny set, in the project and in each attempt's worktree,
is denied on its own as well, so a file whose ACL blocks inheritance is
still covered. A matching path that is a symlink or junction is refused:
its target is not what the entry would protect.

**Only what it added.** A read deny that was already there is recorded as
present and never removed. Each install records the exact change it made
to the path's entries (`codex_os.deny_read`), and removal reverses exactly
that change (`codex_os.undo_deny`): an entry anyone added later, a read
deny for the same account included, is written back unchanged. Each path
is recorded before its entry is applied, so a failure part-way leaves
nothing the registry does not know about.

**The same set as the hook.** `deny_patterns` builds it with
`harness_policy.AgentContext.read_deny()`, the function the hook judges
reads with: `ALWAYS_DENY`, `EXTRA_READ_DENY`, every registry spec's `deny`,
and the policy file's `deny`. The group is shared by every sandboxed
session, so the guard is the union over the project's specs. A path one
agent's hook would allow but another's denies is refused to both at the
OS: that fails closed.

**Owned by a registry, not by a run.** The entries are on the project's
files and bind every sandboxed session there, the operator's own Codex
included, so they exist only while a Codex run is active. One JSON file per
project, operator-private, outside the project
(`%LOCALAPPDATA%\\aidlc\\read-guards\\<project-id>.json`), changed only
under its lock file:

- **First and last.** The first run to register installs the entries; the
  last to leave removes them.
- **Liveness.** An entry names its runner process and every Codex process
  the run started, each by pid and creation time.
- **Crash recovery.** Every registration reaps an entry only when its run
  is over (ended in the ledger, or its runner gone) *and* none of its Codex
  processes exists. An entry with any live process is never reaped.
- **Fail closed.** An install or a verification that fails raises
  `GuardError`; the executor refuses the attempt (`codex-read-guard`).

Design: docs/architecture/ADR-007-codex-executor-enforcement.md (decision
5), docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-019, REQ-AIDLC-023
"""

from __future__ import annotations

import json
import os
import sys
import time
import uuid
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from aidlc.cli.executors import codex_os as co

REGISTRY_VERSION = 1
LOCK_TIMEOUT = 30.0


class GuardError(RuntimeError):
    """The read guard could not be installed, verified, or removed."""


class Mechanism(Protocol):
    """How deny entries are applied. `codex_os` on Windows; a test fake."""

    def deny_read(self, path: Path, sid: str) -> dict[str, list[str]]: ...
    def undo_deny(self, path: Path, change: dict[str, list[str]]) -> bool: ...
    def has_read_deny(self, path: Path, sid: str) -> bool: ...


def default_base(env: dict[str, str] | None = None) -> Path:
    environ = os.environ if env is None else env
    if sys.platform == "win32":
        base = environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "aidlc" / "read-guards"
    state = environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(state) / "aidlc" / "read-guards"


# ---------------------------------------------------------------------------
# What is denied
# ---------------------------------------------------------------------------


def deny_patterns(root: Path, registry: dict | None = None,
                  policy_file: Any = None) -> tuple[str, ...]:
    """The hook's effective read-deny set, as a union over the project's
    specs (the same `AgentContext.read_deny()` the hook judges reads by)."""
    from aidlc.cli.orchestration import harness_policy as hp
    from aidlc.cli.orchestration import policy as pol

    if registry is None:
        from aidlc.cli.agents import registry as reg
        registry = reg.load_registry(root)
    if policy_file is None:
        policy_file = pol.load_project_policy(root)
    workspace = hp.Workspace(Path(root))
    contexts = [hp.AgentContext(agent_id="guard", workspace=workspace, cwd=None,
                                policy_file=policy_file)]
    contexts += [hp.AgentContext(agent_id=str(spec.id), workspace=workspace, cwd=None,
                                 policy_file=policy_file, spec=spec)
                 for spec in registry.values()]
    out: dict[str, None] = {}
    for ctx in contexts:
        for pattern in ctx.read_deny():
            out.setdefault(str(pattern), None)
    return tuple(out)


def _is_link(path: Path) -> bool:
    try:
        if path.is_symlink():
            return True
        isjunction = getattr(os.path, "isjunction", None)
        return bool(isjunction and isjunction(path))
    except OSError:
        return True


def deny_targets(base: Path, patterns: Iterable[str]) -> list[Path]:
    """Every path under `base` that a deny pattern covers: a matching
    directory as a whole (not descended into), and each matching file.
    Links are not followed. A link that a deny pattern covers raises
    GuardError: an entry on the link would not protect what it points to."""
    from aidlc.cli.orchestration import harness_policy as hp

    patterns = tuple(patterns)
    base = Path(base)
    found: list[Path] = []
    if not base.is_dir():
        return found
    for dirpath, dirnames, filenames in os.walk(base, topdown=True, followlinks=False):
        here = Path(dirpath)
        keep: list[str] = []
        for name in sorted(dirnames):
            path = here / name
            rel = path.relative_to(base).as_posix()
            if _is_link(path):
                if hp.deny_match(rel, patterns):
                    raise GuardError(f"{path} matches a deny rule and is a link; "
                                     "the guard cannot protect what it points to")
                continue
            if hp.deny_match(rel, patterns):
                found.append(path)
            else:
                keep.append(name)
        dirnames[:] = keep
        for name in sorted(filenames):
            path = here / name
            rel = path.relative_to(base).as_posix()
            if _is_link(path):
                if hp.deny_match(rel, patterns):
                    raise GuardError(f"{path} matches a deny rule and is a link; "
                                     "the guard cannot protect what it points to")
                continue
            if hp.deny_match(rel, patterns):
                found.append(path)
    return found


# ---------------------------------------------------------------------------
# The registry
# ---------------------------------------------------------------------------


@contextmanager
def _file_lock(path: Path, timeout: float = LOCK_TIMEOUT) -> Iterator[None]:
    """An exclusive lock the OS releases when the holder dies."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = open(path, "a+b")  # noqa: SIM115 - held across the yield
    try:
        deadline = time.monotonic() + timeout
        if sys.platform == "win32":
            import msvcrt
            while True:
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() > deadline:
                        raise GuardError(f"the read-guard lock {path} is held") from None
                    time.sleep(0.05)
            try:
                yield
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            while True:
                try:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except OSError:
                    if time.monotonic() > deadline:
                        raise GuardError(f"the read-guard lock {path} is held") from None
                    time.sleep(0.05)
            try:
                yield
            finally:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()


class Registry:
    """One project's read guard: which runs hold it and what it denies.

    `run_over(run_id)` says whether a run has ended in its ledger; any
    error there counts as "not over" (an entry is kept rather than reaped).
    """

    def __init__(self, project: Path, project_id: str, *, base: Path | None = None,
                 group_sid: str | None = None, mechanism: Mechanism | None = None,
                 run_over: Callable[[str], bool] | None = None,
                 alive: Callable[[co.ProcessId], bool] = co.alive) -> None:
        self.project = Path(project)
        self.base = Path(base) if base else default_base()
        self.path = self.base / f"{project_id}.json"
        self.lock = self.base / f"{project_id}.lock"
        self._group = group_sid
        self._mechanism = mechanism or co
        self._run_over = run_over or (lambda _run: False)
        self._alive = alive

    # -- storage -----------------------------------------------------------

    def group(self) -> str:
        if self._group is None:
            self._group = co.sandbox_group_sid()
        if not self._group:
            raise GuardError(f"there is no {co.SANDBOX_GROUP} group on this "
                             "machine; set up Codex's sandbox once")
        return self._group

    def _prepare_base(self) -> None:
        if self._mechanism is co:
            co.private_dir(self.base)
        else:
            self.base.mkdir(parents=True, exist_ok=True)

    def _load(self) -> dict[str, Any]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = {}
        except (OSError, ValueError) as exc:
            raise GuardError(f"the read-guard registry {self.path} is unreadable: "
                             f"{exc}") from exc
        if not isinstance(data, dict):
            raise GuardError(f"the read-guard registry {self.path} is not an object")
        data.setdefault("version", REGISTRY_VERSION)
        data.setdefault("project", str(self.project))
        data.setdefault("installed", [])
        data.setdefault("present", [])
        data.setdefault("runs", {})
        return data

    def _save(self, data: dict[str, Any]) -> None:
        if not data["runs"] and not data["installed"] and not data["present"]:
            with suppress(FileNotFoundError):
                self.path.unlink()
            return
        temp = self.path.with_name(f".{self.path.name}.{uuid.uuid4().hex}.tmp")
        temp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(temp, self.path)

    @contextmanager
    def _locked(self) -> Iterator[dict[str, Any]]:
        """The registry under its lock. Saved however the block ends: a
        failure part-way must not lose what was already applied."""
        self._prepare_base()
        with _file_lock(self.lock):
            data = self._load()
            try:
                yield data
            finally:
                self._save(data)

    # -- liveness ------------------------------------------------------------

    def _processes(self, entry: dict[str, Any]) -> list[co.ProcessId]:
        values = [entry.get("runner"), *(entry.get("codex") or [])]
        return [p for p in (co.ProcessId.from_value(v) for v in values) if p]

    def _reapable(self, run_id: str, entry: dict[str, Any]) -> bool:
        runner = co.ProcessId.from_value(entry.get("runner"))
        try:
            over = bool(self._run_over(run_id))
        except Exception:
            over = False
        runner_gone = runner is None or not self._alive(runner)
        if not (over or runner_gone):
            return False
        codex = [p for p in (co.ProcessId.from_value(v) for v in entry.get("codex") or [])
                 if p]
        return not any(self._alive(p) for p in codex)

    def _reap(self, data: dict[str, Any]) -> list[str]:
        reaped = [run for run, entry in list(data["runs"].items())
                  if self._reapable(run, entry)]
        for run in reaped:
            del data["runs"][run]
        return reaped

    # -- the guard -------------------------------------------------------------

    def register(self, run_id: str, runner: co.ProcessId) -> list[str]:
        """Hold the guard for `run_id` (reaping dead entries first). Returns
        the runs reaped. Install happens through `protect`."""
        with self._locked() as data:
            reaped = self._reap(data)
            if not data["runs"] and data["installed"]:
                # A crashed holder's entries, nobody left to own them.
                self._remove_all(data)
            entry = data["runs"].setdefault(run_id, {"codex": []})
            entry["runner"] = runner.to_list()
            entry.setdefault("since", datetime.now(UTC).isoformat())
            return reaped

    def add_process(self, run_id: str, process: co.ProcessId) -> None:
        with self._locked() as data:
            entry = data["runs"].get(run_id)
            if entry is None:
                raise GuardError(f"run {run_id} does not hold the read guard")
            codex = [p for p in entry.get("codex") or []
                     if (q := co.ProcessId.from_value(p)) and self._alive(q)]
            codex.append(process.to_list())
            entry["codex"] = codex

    def protect(self, run_id: str, paths: Iterable[Path]) -> None:
        """Deny reads of `paths`, recording each, then verify every one.
        Raises GuardError when any is missing afterwards."""
        group = self.group()
        paths = [Path(p) for p in paths]
        with self._locked() as data:
            if run_id not in data["runs"]:
                raise GuardError(f"run {run_id} does not hold the read guard")
            installed = {_entry_path(e) for e in data["installed"]}
            present = {str(p) for p in data["present"]}
            for path in paths:
                key = str(path)
                try:
                    if self._mechanism.has_read_deny(path, group):
                        if key not in installed and key not in present:
                            # Someone else's entry: kept, never removed.
                            data["present"].append(key)
                            present.add(key)
                        continue
                    if key in present:
                        data["present"].remove(key)
                        present.discard(key)
                    # Recorded before it is applied (saved even if the next
                    # step raises), so nothing applied is untracked; the
                    # change itself is filled in once it is known.
                    entry: dict[str, Any] = {"path": key, "change": None}
                    data["installed"].append(entry)
                    installed.add(key)
                    entry["change"] = self._mechanism.deny_read(path, group)
                except Exception as exc:
                    raise GuardError(f"cannot deny reads of {path}: {exc}") from exc
        problems = self.verify(paths)
        if problems:
            raise GuardError("; ".join(problems[:5]))

    def verify(self, paths: Iterable[Path]) -> list[str]:
        group = self.group()
        problems: list[str] = []
        for path in paths:
            try:
                if not Path(path).exists():
                    continue
                if not self._mechanism.has_read_deny(Path(path), group):
                    problems.append(f"{path} is not denied to {co.SANDBOX_GROUP}")
            except Exception as exc:
                problems.append(f"{path} cannot be checked: {exc}")
        return problems

    def leave(self, run_id: str) -> None:
        """Release `run_id`'s hold; the last holder removes the entries.
        Refused (GuardError, the hold kept) while any Codex process the run
        recorded is still alive: it could read what the guard protects."""
        with self._locked() as data:
            entry = data["runs"].get(run_id)
            if entry is not None:
                living = [p for p in (co.ProcessId.from_value(v)
                                      for v in entry.get("codex") or []) if p
                          and self._alive(p)]
                if living:
                    raise GuardError(f"run {run_id} still has Codex processes "
                                     f"{[p.pid for p in living]}; the guard stays")
            data["runs"].pop(run_id, None)
            self._reap(data)
            if not data["runs"]:
                self._remove_all(data)

    def _remove_all(self, data: dict[str, Any]) -> None:
        group = self.group()
        failed: list[str] = []
        errors: list[str] = []
        for entry in data["installed"]:
            path = Path(_entry_path(entry))
            recorded = entry.get("change") if isinstance(entry, dict) else None
            change: dict[str, list[str]] = recorded if isinstance(recorded, dict) else {}
            known = bool(change)
            if not known:
                # Applied, or perhaps applied, before its change was known:
                # the entry `deny_read` writes, in its standard form.
                flags = "OICI" if path.is_dir() else ""
                change = {"added": [f"(D;{flags};FR;;;{group})"], "removed": []}
            try:
                if path.exists():
                    removed = self._mechanism.undo_deny(path, change)
                    if not removed and self._mechanism.has_read_deny(path, group):
                        # The guard's own entry is not there as recorded (it
                        # was never identified, or another writer changed
                        # it), and a read deny remains: kept on the record
                        # and reported, never guessed at.
                        raise GuardError("a read deny remains that the guard "
                                         "cannot identify as its own")
            except Exception as exc:
                failed.append(entry)
                errors.append(f"{path}: {exc}")
        data["installed"] = failed
        data["present"] = []
        if errors:
            raise GuardError("could not remove the read guard from "
                             + "; ".join(errors[:5]))

    # -- reporting -------------------------------------------------------------

    def snapshot(self) -> dict[str, Any]:
        """The registry as stored, without taking the lock (doctor)."""
        try:
            return self._load()
        except GuardError:
            return {}

    def leftovers(self) -> list[str]:
        """Runs holding the guard whose runner and Codex processes are all
        gone (a guard nobody will release until the next registration), and
        `(no run)` when entries remain installed with no run holding them
        (a removal that failed, kept on the record)."""
        data = self.snapshot()
        stale = [run for run, entry in (data.get("runs") or {}).items()
                 if not any(self._alive(p) for p in self._processes(entry))]
        if not data.get("runs") and data.get("installed"):
            stale.append("(no run)")
        return stale


def _entry_path(entry: Any) -> str:
    """An installed entry's path (older registries stored bare paths)."""
    return str(entry.get("path")) if isinstance(entry, dict) else str(entry)


__all__ = [
    "LOCK_TIMEOUT",
    "REGISTRY_VERSION",
    "GuardError",
    "Mechanism",
    "Registry",
    "default_base",
    "deny_patterns",
    "deny_targets",
]
