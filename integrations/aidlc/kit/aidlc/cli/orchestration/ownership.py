"""Scope locks and write-set verification.

Two halves of the same promise, and they fail in opposite directions:

**Before** a node runs, it takes a lock on the paths it declared. Two writers
holding overlapping scopes is the state the scheduler exists to prevent, and a
lock is what makes that hold when something outside the scheduler starts a node.

**After** it runs, the paths it actually changed are compared to what it
declared. A declaration nobody checks is a comment. Generators, formatters, and
hooks write files their author never listed, and the difference between "the
scope was respected" and "nothing verified it" is exactly this comparison.

Locks are files, not memory. A crashed process leaves its lock behind, and the
next run can see whose it was and whether that process still exists — an
in-memory lock disappears with the crash and takes the evidence with it.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §6

Verifies: REQ-AIDLC-015
"""

from __future__ import annotations

import fnmatch
import json
import os
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath

from aidlc.cli.fsutil import atomic_write_text

LOCKS_DIRNAME = "locks"

# Paths no node may write, whatever its scope says. These govern the gates
# themselves; a worker that can edit them can edit the rules it is judged by.
PROTECTED = (
    "aidlc/aidlc.config.toml",
    "aidlc/core/gates.yml",
    "aidlc/core/ownership.yml",
    ".git/**",
)


class OwnershipError(RuntimeError):
    """Raised when a scope cannot be granted or a write cannot be justified."""


@dataclass(frozen=True)
class Lock:
    run_id: str
    node_id: str
    attempt: int
    scope: tuple[str, ...]
    pid: int
    acquired_at: str

    def to_dict(self) -> dict:
        return {
            "run_id": self.run_id, "node_id": self.node_id,
            "attempt": self.attempt, "scope": list(self.scope),
            "pid": self.pid, "acquired_at": self.acquired_at,
        }


@dataclass(frozen=True)
class Violation:
    """A write that was not covered by the node's declared scope."""
    path: str
    reason: str          # "out_of_scope" | "denied" | "protected"
    rule: str = ""

    def __str__(self) -> str:  # pragma: no cover - display only
        suffix = f" ({self.rule})" if self.rule else ""
        return f"{self.path}: {self.reason}{suffix}"


# ---------------------------------------------------------------------------
# Scope matching
# ---------------------------------------------------------------------------


def normalize_scope(patterns) -> tuple[str, ...]:
    """Repo-relative POSIX patterns, refusing anything that escapes.

    Traversal is refused rather than clamped: clamping turns an attempted
    escape into a silent grant somewhere else.
    """
    out: list[str] = []
    for raw in patterns:
        pattern = str(raw).replace("\\", "/").strip()
        if not pattern:
            continue
        if pattern.startswith("/") or pattern.startswith("~"):
            raise OwnershipError(
                f"scope {pattern!r} is absolute; scopes are repo-relative")
        if ".." in PurePosixPath(pattern).parts:
            raise OwnershipError(
                f"scope {pattern!r} escapes the repository via '..'")
        out.append(pattern)
    return tuple(dict.fromkeys(out))


def covers(scope, path: str) -> str | None:
    """The pattern in `scope` that admits `path`, or None."""
    # `lstrip("./")` would strip *characters*, turning ".git/config" into
    # "git/config" and silently unprotecting the git directory. Remove the
    # "./" prefix exactly once instead.
    candidate = str(path).replace("\\", "/")
    if candidate.startswith("./"):
        candidate = candidate[2:]
    for pattern in scope:
        pattern = pattern.replace("\\", "/")
        if fnmatch.fnmatch(candidate, pattern):
            return pattern
        if pattern.endswith("/**") and candidate.startswith(pattern[:-3] + "/"):
            return pattern
        if pattern.endswith("/") and candidate.startswith(pattern):
            return pattern
        if pattern == candidate:
            return pattern
    return None


def is_protected(path: str) -> str | None:
    return covers(PROTECTED, path)


def verify_writes(scope, changed, *, deny=()) -> list[Violation]:
    """Compare what a node actually changed against what it declared.

    Order matters: protected first, then deny, then scope. A path that is both
    denied and protected should report `protected`, because that is the rule
    the operator most needs to see.
    """
    violations: list[Violation] = []
    for raw in changed:
        path = str(raw).replace("\\", "/")

        protected = is_protected(path)
        if protected:
            violations.append(Violation(path, "protected", protected))
            continue

        denied = covers(deny, path)
        if denied:
            violations.append(Violation(path, "denied", denied))
            continue

        if not covers(scope, path):
            violations.append(Violation(path, "out_of_scope"))
    return violations


# ---------------------------------------------------------------------------
# Locks
# ---------------------------------------------------------------------------


def locks_dir(run_root: Path) -> Path:
    return run_root / LOCKS_DIRNAME


def _lock_path(run_root: Path, node_id: str) -> Path:
    return locks_dir(run_root) / f"{node_id}.json"


def held_locks(run_root: Path) -> list[Lock]:
    directory = locks_dir(run_root)
    if not directory.is_dir():
        return []
    out: list[Lock] = []
    for path in sorted(directory.glob("*.json")):
        # `<node>.broken.json` is an audit record of a lock an operator
        # removed, not a lock. Reading it back would resurrect the lock the
        # operator just broke.
        if path.name.endswith(".broken.json"):
            continue
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        out.append(Lock(
            run_id=raw["run_id"], node_id=raw["node_id"],
            attempt=int(raw.get("attempt", 1)), scope=tuple(raw.get("scope", [])),
            pid=int(raw.get("pid", 0)), acquired_at=raw.get("acquired_at", "")))
    return out


def _overlaps(a, b) -> bool:
    from aidlc.cli.orchestration.scheduler import scopes_overlap

    return scopes_overlap(a, b)


def acquire(run_root: Path, run_id: str, node_id: str, scope, *,
            attempt: int = 1) -> Lock:
    """Take a lock on `scope`, or raise naming who holds the conflict.

    The error names the holder rather than saying "busy", because the next
    question is always "held by what?" and answering it later costs a
    round-trip through the log.
    """
    scope = normalize_scope(scope)
    directory = locks_dir(run_root)
    directory.mkdir(parents=True, exist_ok=True)

    for existing in held_locks(run_root):
        if existing.node_id == node_id:
            raise OwnershipError(
                f"node {node_id!r} already holds a lock (attempt "
                f"{existing.attempt}, pid {existing.pid}). Release it before "
                "starting another attempt.")
        if _overlaps(scope, existing.scope):
            raise OwnershipError(
                f"node {node_id!r} wants {list(scope)}, which overlaps the "
                f"scope held by {existing.node_id!r} (pid {existing.pid}, "
                f"since {existing.acquired_at}). Overlapping writers are "
                "serialized, never merged.")

    lock = Lock(run_id=run_id, node_id=node_id, attempt=attempt, scope=scope,
                pid=os.getpid(),
                acquired_at=datetime.now(UTC).isoformat(timespec="seconds"))
    path = _lock_path(run_root, node_id)
    # Exclusive create: two processes racing here must not both win.
    try:
        with open(path, "x", encoding="utf-8") as handle:
            json.dump(lock.to_dict(), handle, indent=2, sort_keys=True)
    except FileExistsError as exc:
        raise OwnershipError(
            f"node {node_id!r} lock already exists at {path}") from exc
    return lock


def release(run_root: Path, node_id: str) -> bool:
    path = _lock_path(run_root, node_id)
    if not path.exists():
        return False
    path.unlink()
    return True


def stale_locks(run_root: Path) -> list[Lock]:
    """Locks whose owning process is gone.

    A crashed process leaves its lock behind. Reporting which ones are stale
    is different from clearing them automatically: an automatic sweep would
    also clear the lock of a process that is merely slow.
    """
    return [lock for lock in held_locks(run_root) if not process_alive(lock.pid)]


def process_alive(pid: int) -> bool:
    """Whether process `pid` exists and has not exited. Never signals it.

    The one liveness probe the runtime uses — for scope locks here and for
    claim classification in the runner — so the two cannot disagree about
    whether the same process is dead.

    POSIX: `os.kill(pid, 0)` is the documented existence check; signal 0 is
    delivered to nobody. Windows has no such signal. There `os.kill(pid, 0)`
    is `GenerateConsoleCtrlEvent(CTRL_C_EVENT, pid)`, which can interrupt
    every process in the console group — the probe would kill the thing it
    was asking about, and possibly the runner too. Windows asks the kernel
    instead: open the process for query and read its exit code.
    """
    if pid <= 0:
        return False
    if os.name == "nt":
        return _windows_process_alive(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # It exists and belongs to someone else.
        return True
    except OSError:
        return False
    return True


_STILL_ACTIVE = 259                 # GetExitCodeProcess: not exited yet
_ERROR_ACCESS_DENIED = 5
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


def _windows_process_alive(pid: int) -> bool:
    if sys.platform != "win32":   # the Windows API exists only there (mypy too)
        raise OSError("_windows_process_alive is Windows-only")
    import ctypes
    from ctypes import wintypes

    if pid > 0xFFFFFFFF:
        return False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL,
                                     wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE,
                                            ctypes.POINTER(wintypes.DWORD)]
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False,
                                  pid)
    if not handle:
        # Access denied means it exists and belongs to someone else; any
        # other refusal (invalid parameter) means there is no such process.
        return ctypes.get_last_error() == _ERROR_ACCESS_DENIED
    try:
        code = wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return True             # it exists; its state is unreadable
        # An exited process whose handle someone still holds is openable,
        # so openability alone is not liveness — the exit code decides. A
        # process that really exited with 259 reads as alive; that is the
        # documented limit of this API, and it errs toward waiting.
        return code.value == _STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)


def break_lock(run_root: Path, node_id: str, *, reason: str) -> bool:
    """Remove a lock deliberately, recording why beside it.

    Separate from `release` on purpose. Releasing is what an owner does;
    breaking is what an operator does to someone else's lock, and the two
    should not look the same in a log.
    """
    path = _lock_path(run_root, node_id)
    if not path.exists():
        return False
    record = path.with_suffix(".broken.json")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        payload = {}
    payload["broken_reason"] = reason
    payload["broken_at"] = datetime.now(UTC).isoformat(timespec="seconds")
    atomic_write_text(record, json.dumps(payload, indent=2, sort_keys=True),
                      encoding="utf-8")
    path.unlink()
    return True


__all__ = [
    "PROTECTED",
    "Lock", "OwnershipError", "Violation",
    "acquire", "break_lock", "covers", "held_locks", "is_protected",
    "locks_dir", "normalize_scope", "process_alive", "release", "stale_locks",
    "verify_writes",
]
