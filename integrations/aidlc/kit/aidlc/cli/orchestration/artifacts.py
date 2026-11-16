"""Immutable, content-addressed artifacts.

A node's output is stored by the hash of its bytes and referenced by a logical
name. Two consequences follow, and both matter more than the storage detail:

**Overwriting a name creates a new version rather than replacing bytes.** A
failed retry cannot destroy the input a sibling node is halfway through
reading. Content addressing makes that free — the old bytes are still at the
old digest.

**A consumer verifies before it uses.** `read()` re-hashes what it loaded and
refuses a mismatch. Silent corruption in a run's own storage is rare; acting
on corrupted input is not recoverable.

**The index has one writer at a time, across processes** (Task 85).
`index.json` is read-modify-written, and the writers of one run's store live
in different processes — runner worker threads, `aidlc run approve`, and
the claude-code hook's settlement. Every write holds an OS advisory lock on
byte 0 of a persistent `.index.lock` (`fcntl.flock` on POSIX,
`msvcrt.locking` on Windows), so no writer can lose another's entry. The
kernel releases the lock when its holder exits or is killed, so there is no
staleness to judge and nothing to break: a crashed holder frees the store
at once, and no waiter can take the lock out from under a live one. The
lock is reentrant within a thread, waits are bounded with a clear error,
and a store whose lock file cannot be opened for writing is a clear error,
never a wait.

**Readers take no lock.** Every index write is a complete new file renamed
over the old one (an atomic replace), so a reader sees one whole version or
the next, never a mix — and reading an archived, read-only run needs no
write access. On Windows, where a rename and an open can collide for a
moment, both sides retry briefly.

Sensitivity is a first-class field. An artifact marked sensitive is excluded
from exports by default, because "export the run for support" should not be
the way a credential leaves the building.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §5

Verifies: REQ-AIDLC-014
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import sys
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_bytes

ARTIFACTS_DIRNAME = "artifacts"

# Declared shapes. Closed, because a consumer must be able to decide whether
# it understands an input before it reads it.
ARTIFACT_TYPES = frozenset({
    "text",       # prose: a summary, a plan, a review
    "json",       # structured data with a schema the consumer knows
    "diff",       # a patch
    "report",     # test or check output
    "reference",  # a pointer to something outside the run
})

SENSITIVITY = frozenset({"normal", "sensitive"})

INDEX_LOCK_FILENAME = ".index.lock"
# How long a writer waits for another's index lock. An index update takes
# milliseconds; a holder that dies releases the lock with its process.
INDEX_LOCK_SECONDS = 30.0
# How long an index read or rename retries a sharing violation (Windows: a
# reader holds the file the instant a writer renames over it).
INDEX_RETRY_SECONDS = 5.0
_RETRY_SLEEP = 0.005

_NAME_RE = re.compile(r"^[a-z][a-z0-9-]*$")

_SECRET_RES = (
    re.compile(r"sk-[a-zA-Z0-9]{40,}"),
    re.compile(r"sk-ant-[a-zA-Z0-9-]{40,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[a-zA-Z0-9]{36}"),
    re.compile(r"glpat-[a-zA-Z0-9_-]{20}"),
)


class ArtifactError(ValueError):
    """Raised when an artifact cannot be trusted."""


@dataclass(frozen=True)
class ArtifactRef:
    """What a consumer receives. Enough to verify before reading."""
    name: str
    digest: str
    type: str
    size: int
    producer: str                 # node id
    version: int = 1
    sensitivity: str = "normal"
    schema: str = ""              # for `json`: which schema the payload follows

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name, "digest": self.digest, "type": self.type,
            "size": self.size, "producer": self.producer,
            "version": self.version, "sensitivity": self.sensitivity,
            "schema": self.schema,
        }


def digest_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def redact(text: str) -> str:
    for pattern in _SECRET_RES:
        text = pattern.sub("[REDACTED]", text)
    return text


class ArtifactStore:
    """Content-addressed storage under one run's directory."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.blobs = root / "blobs"
        self.index_path = root / "index.json"

    # -- writing -----------------------------------------------------------

    def write(self, name: str, content: str | bytes, *, type: str,
              producer: str, sensitivity: str = "normal",
              schema: str = "") -> ArtifactRef:
        """Store `content` under the logical `name`. Never overwrites bytes."""
        if not _NAME_RE.match(name):
            raise ArtifactError(
                f"artifact name {name!r} must match [a-z][a-z0-9-]* — names "
                "are referenced by workflow definitions, so they are API")
        if type not in ARTIFACT_TYPES:
            raise ArtifactError(
                f"unknown artifact type {type!r}; known: {sorted(ARTIFACT_TYPES)}")
        if sensitivity not in SENSITIVITY:
            raise ArtifactError(
                f"unknown sensitivity {sensitivity!r}; known: {sorted(SENSITIVITY)}")

        if isinstance(content, str):
            content = redact(content).encode("utf-8")
        digest = digest_of(content)

        self.blobs.mkdir(parents=True, exist_ok=True)
        with index_lock(self.root):
            blob = self.blobs / digest
            if not blob.exists():
                atomic_write_bytes(blob, content)
            index = self._read_index()
            history = index.setdefault(name, [])
            ref = ArtifactRef(
                name=name, digest=digest, type=type, size=len(content),
                producer=producer, version=len(history) + 1,
                sensitivity=sensitivity, schema=schema,
            )
            history.append(ref.to_dict())
            self._write_index(index)
        return ref

    # -- reading -----------------------------------------------------------

    def latest(self, name: str) -> ArtifactRef | None:
        history = self._read_index().get(name) or []
        return _ref(history[-1]) if history else None

    def versions(self, name: str) -> list[ArtifactRef]:
        return [_ref(r) for r in self._read_index().get(name) or []]

    def read(self, ref: ArtifactRef) -> bytes:
        """Load and verify. A digest mismatch is refused, never returned.

        Acting on corrupted input is not recoverable; refusing to is.
        """
        blob = self.blobs / ref.digest
        if not blob.exists():
            raise ArtifactError(
                f"artifact {ref.name}@{ref.digest[:12]} is missing from "
                f"{self.blobs}")
        data = blob.read_bytes()
        actual = digest_of(data)
        if actual != ref.digest:
            raise ArtifactError(
                f"artifact {ref.name}: content hash {actual[:12]} does not "
                f"match the recorded {ref.digest[:12]}. Refusing to return it."
            )
        return data

    def read_text(self, ref: ArtifactRef) -> str:
        return self.read(ref).decode("utf-8", errors="replace")

    def read_json(self, ref: ArtifactRef) -> Any:
        if ref.type != "json":
            raise ArtifactError(
                f"artifact {ref.name} is {ref.type!r}, not 'json'. A consumer "
                "must know an artifact's shape before it parses it.")
        return json.loads(self.read_text(ref))

    # -- authorization -----------------------------------------------------

    def readable_by(self, ref: ArtifactRef, consumer_inputs) -> bool:
        """Whether a node declaring `consumer_inputs` may read `ref`.

        Access follows the graph. A node reads what it declared it consumes;
        anything else it would only know about by guessing, and a worker
        reading an artifact it never declared is a dependency nobody modelled.
        """
        return ref.name in set(consumer_inputs)

    # -- export ------------------------------------------------------------

    def manifest(self, *, include_sensitive: bool = False) -> dict[str, Any]:
        """Evidence, not content: names, digests, types, producers.

        Sensitive artifacts are omitted unless explicitly asked for. "Export
        the run for support" must not be how a credential leaves the building.
        """
        index = self._read_index()
        out: dict[str, Any] = {"artifacts": {}, "omitted": []}
        for name, history in sorted(index.items()):
            refs = [_ref(r) for r in history]
            if refs[-1].sensitivity == "sensitive" and not include_sensitive:
                out["omitted"].append(name)
                continue
            out["artifacts"][name] = [r.to_dict() for r in refs]
        return out

    # -- index -------------------------------------------------------------

    def _read_index(self) -> dict[str, list[dict[str, Any]]]:
        """The index as last replaced. Lock-free: writes are atomic renames.

        A `PermissionError` is retried briefly — on Windows it is a writer's
        rename colliding with this open — and then reported. Anything else
        unreadable is reported at once.
        """
        deadline = time.monotonic() + INDEX_RETRY_SECONDS
        while True:
            if not self.index_path.exists():
                return {}
            try:
                return json.loads(self.index_path.read_text(encoding="utf-8"))
            except PermissionError as exc:
                if time.monotonic() > deadline:
                    raise ArtifactError(
                        f"artifact index at {self.index_path} is unreadable: "
                        f"{exc}") from exc
                time.sleep(_RETRY_SLEEP)
            except (OSError, json.JSONDecodeError) as exc:
                raise ArtifactError(
                    f"artifact index at {self.index_path} is unreadable: {exc}"
                ) from exc

    def _write_index(self, index: dict[str, Any]) -> None:
        """Write a whole new index and rename it over the old one. Callers
        hold the index lock."""
        self.index_path.parent.mkdir(parents=True, exist_ok=True)
        # Write-then-rename: a crash mid-write leaves the old index, not half
        # of a new one, and a lock-free reader never sees a partial file.
        temporary = self.index_path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(index, indent=2, sort_keys=True), encoding="utf-8")
        deadline = time.monotonic() + INDEX_RETRY_SECONDS
        while True:
            try:
                temporary.replace(self.index_path)
                return
            except PermissionError as exc:
                # Windows: a reader has the index open this instant.
                if time.monotonic() > deadline:
                    raise ArtifactError(
                        f"cannot replace the artifact index at "
                        f"{self.index_path}: {exc}") from exc
                time.sleep(_RETRY_SLEEP)


_HELD = threading.local()


def _try_lock(fd: int) -> bool:
    """Take the OS lock on byte 0 of `fd` without waiting; False if held."""
    if sys.platform == "win32":
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError:
            return False
        return True
    import fcntl

    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def _unlock(fd: int) -> None:
    if sys.platform == "win32":
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        return
    import fcntl

    fcntl.flock(fd, fcntl.LOCK_UN)


@contextlib.contextmanager
def index_lock(store_root: Path) -> Iterator[None]:
    """Hold the store's index lock, across processes and threads.

    An OS advisory lock on byte 0 of a lock file that is never deleted:
    `fcntl.flock` (per open file description, so two threads with their own
    descriptors exclude each other too) or `msvcrt.locking` (per handle).
    The kernel drops it when the holder's process ends, however it ends, so
    no lock is ever stale and none is ever broken by a waiter. Reentrant
    within a thread: a nested acquisition by the holding thread is a no-op.
    """
    key = str(Path(store_root).resolve())
    held: dict[str, int] = getattr(_HELD, "depth", None) or {}
    _HELD.depth = held
    if held.get(key):
        held[key] += 1
        try:
            yield
        finally:
            held[key] -= 1
        return
    lock = Path(store_root) / INDEX_LOCK_FILENAME
    try:
        Path(store_root).mkdir(parents=True, exist_ok=True)
        fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError as exc:
        raise ArtifactError(
            f"artifact store {store_root} is not writable: cannot open its "
            f"index lock {lock} ({exc}). An archived or read-only run can be "
            "read, not written.") from None
    try:
        deadline = time.monotonic() + INDEX_LOCK_SECONDS
        while not _try_lock(fd):
            if time.monotonic() > deadline:
                raise ArtifactError(
                    f"artifact index lock {lock} held for more than "
                    f"{INDEX_LOCK_SECONDS:.0f}s")
            time.sleep(_RETRY_SLEEP)
        held[key] = 1
        try:
            yield
        finally:
            held[key] = 0
            _unlock(fd)
    finally:
        os.close(fd)


@contextlib.contextmanager
def os_lock(lock_file: Path, *, seconds: float) -> Iterator[None]:
    """Hold an OS advisory lock on byte 0 of `lock_file` (created, never
    deleted) for the duration — the same primitive as `index_lock`, for
    other run-scoped critical sections (Task 93: the integration lock). Not
    reentrant; waits at most `seconds`."""
    try:
        lock_file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(lock_file, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError as exc:
        raise ArtifactError(f"cannot open lock {lock_file}: {exc}") from None
    try:
        deadline = time.monotonic() + seconds
        while not _try_lock(fd):
            if time.monotonic() > deadline:
                raise ArtifactError(
                    f"lock {lock_file} held for more than {seconds:.0f}s")
            time.sleep(_RETRY_SLEEP)
        try:
            yield
        finally:
            _unlock(fd)
    finally:
        os.close(fd)


def _ref(raw: dict[str, Any]) -> ArtifactRef:
    return ArtifactRef(
        name=raw["name"], digest=raw["digest"], type=raw["type"],
        size=int(raw["size"]), producer=raw["producer"],
        version=int(raw.get("version", 1)),
        sensitivity=raw.get("sensitivity", "normal"),
        schema=raw.get("schema", ""),
    )


def store_for(root: Path, run_id: str) -> ArtifactStore:
    from aidlc.cli.orchestration.ledger import runs_dir

    return ArtifactStore(runs_dir(root) / run_id / ARTIFACTS_DIRNAME)


__all__ = [
    "ARTIFACT_TYPES",
    "INDEX_LOCK_FILENAME",
    "SENSITIVITY",
    "ArtifactError",
    "ArtifactRef",
    "ArtifactStore",
    "digest_of",
    "index_lock",
    "os_lock",
    "redact",
    "store_for",
]
