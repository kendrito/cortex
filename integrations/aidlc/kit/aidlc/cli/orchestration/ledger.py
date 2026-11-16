"""The append-only event ledger — SQLite, standard library only.

The log is the authority; snapshots are derived acceleration data. That
inversion is what makes a run resumable: after a crash you do not ask "what
state was I in?", you ask "what happened?", and fold it.

Four decisions carry the durability guarantee:

**`seq` is an integer, not a timestamp.** Two events in the same millisecond
are ordinary, and a clock that steps backwards is not extraordinary either.
`ts` is for humans and metrics; ordering never depends on it.

**Append and state update share one transaction.** A crash between them is the
precise gap that makes a resumed run repeat a side effect, so there is no
window where one landed and the other did not.

**Idempotency keys are unique per run.** An external effect that has already
been recorded cannot be recorded twice, which is what makes replaying the log
safe rather than merely possible.

**Migration copies before it writes.** A migration interrupted halfway leaves
the original intact, because the original was never the thing being modified.

**Payloads are redacted on append (Task 75).** A secret that reaches the
ledger is already leaked — the ledger is a file, and files get copied — so
`append` runs the tracing module's redaction before the row is written, and
the event it returns carries the redacted payload. Export redacts again as a
second net. Hook payloads (Bash commands, denied paths) are exactly where a
credential turns up by accident.

**One active marker per run (Task 115).** `aidlc/.runs/<run>/active` says
that run steers the Claude Code hook; a project may hold several. The
single `aidlc/.runs/active` of Tasks 75-114 is migrated on first use. Every
non-terminal run's union write scope is on record (`run.requested`), so
`run start` and `run resume` can refuse a run that would write where an
active one writes (`overlapping_runs`). That check and the record that
makes the run one every later check sees are a single step under the
project's admission lock (`admission_lock`), so two commands launched
together cannot both pass it.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §4, §6

Verifies: REQ-AIDLC-013, REQ-AIDLC-014, REQ-AIDLC-031
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.orchestration.tracing import redact

LEDGER_SCHEMA_VERSION = 1
RUNS_DIRNAME = ".runs"
LEDGER_FILENAME = "ledger.db"

# How long an append waits for another connection's write lock. Appends are
# one small row each, so a real wait is milliseconds; this bounds a stuck one.
BUSY_TIMEOUT_SECONDS = 30.0

# The harness-native engine's "a run is active here" marker (Task 75):
# `aidlc/.runs/<run>/active` holds that run's id (Task 115; until then one
# `aidlc/.runs/active` for the whole project). The *presence* of any marker
# is what the Claude Code hook reads as "inside a run" — a present but
# unreadable marker is still inside a run, and the hook fails closed on it.
# Written by the `claude-code` engine's `run start` and `run resume` (Task
# 76); removed when the run ends or is cancelled.
ACTIVE_FILENAME = "active"
RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

# The run-admission lock (Task 115): `aidlc/.runs/.admission.lock`, an OS
# advisory lock (`artifacts.os_lock`) held while `run start` or `run resume`
# decides whether its run may be active and records the answer. Not a valid
# run id (one starts with a letter or digit), so no run's directory is it.
ADMISSION_LOCK_FILENAME = ".admission.lock"
# How long an admission waits for another's. Admitting is a ledger read per
# non-terminal run and a few appends; this bounds a stuck holder.
ADMISSION_LOCK_SECONDS = 60.0
_ADMITTING = threading.local()

# The write scope a run whose scope cannot be known is taken to have: it
# overlaps every other (`scheduler.scopes_overlap` reads a leading wildcard
# as "could be anywhere"). When in doubt, serialize.
UNKNOWN_SCOPE: tuple[str, ...] = ("**",)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    run_id           TEXT PRIMARY KEY,
    workflow_id      TEXT NOT NULL,
    workflow_version TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    state            TEXT NOT NULL
);

-- Append-only. Nothing updates or deletes a row here; that is the whole
-- point of the table.
CREATE TABLE IF NOT EXISTS events (
    seq             INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          TEXT NOT NULL,
    node_id         TEXT,
    attempt         INTEGER,
    ts              TEXT NOT NULL,
    type            TEXT NOT NULL,
    schema_version  INTEGER NOT NULL,
    payload         TEXT NOT NULL,
    idempotency_key TEXT,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
);

CREATE INDEX IF NOT EXISTS events_by_run ON events(run_id, seq);

-- Partial unique index: an effect already recorded cannot be recorded twice.
CREATE UNIQUE INDEX IF NOT EXISTS events_idem
    ON events(run_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- Derived. Safe to delete; rebuilt by folding the log.
CREATE TABLE IF NOT EXISTS snapshots (
    run_id  TEXT NOT NULL,
    seq     INTEGER NOT NULL,
    state   TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
);
"""


class LedgerError(RuntimeError):
    """Raised when a ledger cannot be trusted."""


@dataclass(frozen=True)
class Event:
    seq: int
    run_id: str
    type: str
    payload: dict[str, Any]
    ts: str
    node_id: str | None = None
    attempt: int | None = None
    schema_version: int = LEDGER_SCHEMA_VERSION
    idempotency_key: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"seq": self.seq, "type": self.type, "payload": self.payload,
                "node": self.node_id, "attempt": self.attempt, "ts": self.ts}


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def runs_dir(root: Path) -> Path:
    return root / "aidlc" / RUNS_DIRNAME


def ledger_path(root: Path, run_id: str) -> Path:
    return runs_dir(root) / run_id / LEDGER_FILENAME


class Ledger:
    """One run's durable log. Open, append, read, close.

    Usable as a context manager. Every write goes through `_tx`, so an
    exception anywhere in a write rolls the whole thing back rather than
    leaving an event without its state update.
    """

    def __init__(self, path: Path, *, create: bool = True,
                 timeout: float = BUSY_TIMEOUT_SECONDS) -> None:
        self.path = path
        if create:
            path.parent.mkdir(parents=True, exist_ok=True)
        elif not path.exists():
            raise LedgerError(f"no ledger at {path}")

        # One connection per thread (Task 71): the runner's workers each open
        # their own. SQLite serializes their writes — `seq` stays a total
        # order — and a writer waits up to `BUSY_TIMEOUT_SECONDS` for the
        # lock rather than failing the moment another thread holds it.
        self._conn = sqlite3.connect(str(path), isolation_level=None,
                                     timeout=timeout)
        self._conn.row_factory = sqlite3.Row
        # WAL survives a process kill better than the rollback journal, and
        # lets a reader inspect a run while it is still going. Not every
        # filesystem supports it (network mounts especially), so a refusal is
        # tolerated rather than fatal.
        with suppress(sqlite3.DatabaseError):
            self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(_SCHEMA)
        self._ensure_version()

    # -- lifecycle ---------------------------------------------------------

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> Ledger:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        """One atomic unit. IMMEDIATE takes the write lock up front rather
        than discovering the conflict mid-transaction."""
        self._conn.execute("BEGIN IMMEDIATE")
        try:
            yield self._conn
        except BaseException:
            self._conn.execute("ROLLBACK")
            raise
        self._conn.execute("COMMIT")

    def _ensure_version(self) -> None:
        row = self._conn.execute(
            "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        if row is None:
            # Only a new ledger writes here, and as insert-if-absent: two
            # processes creating it at once both proceed (Task 126). An
            # existing ledger is opened without a write, so a reader never
            # waits on a writer's lock.
            self._conn.execute(
                "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)",
                (str(LEDGER_SCHEMA_VERSION),))
            row = self._conn.execute(
                "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        stored = int(row["value"])
        if stored > LEDGER_SCHEMA_VERSION:
            raise LedgerError(
                f"{self.path}: ledger schema v{stored} was written by a newer "
                f"kit; this one implements v{LEDGER_SCHEMA_VERSION}. Refusing "
                "to resume — half-reading a future ledger produces a plausible "
                "wrong answer, which is worse than stopping.")

    @property
    def schema_version(self) -> int:
        row = self._conn.execute(
            "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        return int(row["value"]) if row else LEDGER_SCHEMA_VERSION

    # -- runs --------------------------------------------------------------

    def create_run(self, run_id: str, workflow_id: str,
                   workflow_version: str) -> None:
        with self._tx() as conn:
            existing = conn.execute("SELECT 1 FROM runs WHERE run_id=?",
                                    (run_id,)).fetchone()
            if existing:
                raise LedgerError(f"run {run_id} already exists in {self.path}")
            conn.execute(
                "INSERT INTO runs(run_id, workflow_id, workflow_version, "
                "created_at, state) VALUES(?,?,?,?,?)",
                (run_id, workflow_id, workflow_version, _now(), "pending"))

    def run_row(self, run_id: str) -> dict[str, Any] | None:
        row = self._conn.execute("SELECT * FROM runs WHERE run_id=?",
                                 (run_id,)).fetchone()
        return dict(row) if row else None

    def runs(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self._conn.execute(
            "SELECT * FROM runs ORDER BY created_at, run_id")]

    # -- events ------------------------------------------------------------

    def append(self, run_id: str, event_type: str,
               payload: dict[str, Any] | None = None, *,
               node_id: str | None = None, attempt: int | None = None,
               idempotency_key: str | None = None,
               run_state: str | None = None) -> Event:
        """Append one event, optionally updating the run's state atomically.

        Returns the stored event, including the `seq` the database assigned —
        the caller must never guess it.

        Raises `LedgerError` when `idempotency_key` has already been recorded
        for this run. That refusal is the point: it is what makes replaying
        an external effect safe.

        The payload is redacted before it is written (see the module
        docstring); the returned event carries what was stored.
        """
        payload = redact(payload or {})
        body = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        ts = _now()
        try:
            with self._tx() as conn:
                if conn.execute("SELECT 1 FROM runs WHERE run_id=?",
                                (run_id,)).fetchone() is None:
                    raise LedgerError(f"no run {run_id!r} in {self.path}")
                cursor = conn.execute(
                    "INSERT INTO events(run_id, node_id, attempt, ts, type, "
                    "schema_version, payload, idempotency_key) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (run_id, node_id, attempt, ts, event_type,
                     LEDGER_SCHEMA_VERSION, body, idempotency_key))
                if run_state is not None:
                    conn.execute("UPDATE runs SET state=? WHERE run_id=?",
                                 (run_state, run_id))
                seq = int(cursor.lastrowid or 0)
        except sqlite3.IntegrityError as exc:
            if idempotency_key:
                raise LedgerError(
                    f"idempotency key {idempotency_key!r} already recorded for "
                    f"run {run_id}; the effect it names has already happened"
                ) from exc
            raise LedgerError(f"append failed: {exc}") from exc

        return Event(seq=seq, run_id=run_id, type=event_type,
                     payload=payload, ts=ts, node_id=node_id,
                     attempt=attempt, idempotency_key=idempotency_key)

    def events(self, run_id: str, *, since: int = 0,
               until: int | None = None) -> list[Event]:
        """Events for a run in sequence order, exclusive of `since`."""
        sql = "SELECT * FROM events WHERE run_id=? AND seq>?"
        params: list[Any] = [run_id, since]
        if until is not None:
            sql += " AND seq<=?"
            params.append(until)
        sql += " ORDER BY seq"
        return [
            Event(seq=r["seq"], run_id=r["run_id"], type=r["type"],
                  payload=json.loads(r["payload"]), ts=r["ts"],
                  node_id=r["node_id"], attempt=r["attempt"],
                  schema_version=r["schema_version"],
                  idempotency_key=r["idempotency_key"])
            for r in self._conn.execute(sql, params)
        ]

    def events_of_type(self, run_id: str,
                       types: tuple[str, ...] | list[str]) -> list[Event]:
        """Only events of the given types, in sequence order. The hook's
        hot path reads bindings this way instead of the whole log."""
        kinds = list(types)
        if not kinds:
            return []
        marks = ",".join("?" for _ in kinds)
        sql = (f"SELECT * FROM events WHERE run_id=? AND type IN ({marks}) "
               "ORDER BY seq")
        return [
            Event(seq=r["seq"], run_id=r["run_id"], type=r["type"],
                  payload=json.loads(r["payload"]), ts=r["ts"],
                  node_id=r["node_id"], attempt=r["attempt"],
                  schema_version=r["schema_version"],
                  idempotency_key=r["idempotency_key"])
            for r in self._conn.execute(sql, [run_id, *kinds])
        ]

    def last_seq(self, run_id: str) -> int:
        row = self._conn.execute(
            "SELECT MAX(seq) AS s FROM events WHERE run_id=?",
            (run_id,)).fetchone()
        return int(row["s"] or 0)

    def has_key(self, run_id: str, idempotency_key: str) -> bool:
        return self._conn.execute(
            "SELECT 1 FROM events WHERE run_id=? AND idempotency_key=?",
            (run_id, idempotency_key)).fetchone() is not None

    # -- snapshots ---------------------------------------------------------

    def write_snapshot(self, run_id: str, seq: int,
                       state: dict[str, Any]) -> None:
        body = json.dumps(state, sort_keys=True, separators=(",", ":"))
        with self._tx() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO snapshots(run_id, seq, state) "
                "VALUES(?,?,?)", (run_id, seq, body))

    def latest_snapshot(self, run_id: str,
                        at_or_before: int | None = None
                        ) -> tuple[int, dict[str, Any]] | None:
        sql = "SELECT seq, state FROM snapshots WHERE run_id=?"
        params: list[Any] = [run_id]
        if at_or_before is not None:
            sql += " AND seq<=?"
            params.append(at_or_before)
        sql += " ORDER BY seq DESC LIMIT 1"
        row = self._conn.execute(sql, params).fetchone()
        if row is None:
            return None
        return int(row["seq"]), json.loads(row["state"])

    def drop_snapshots(self, run_id: str) -> None:
        """Snapshots are derived; discarding them costs replay time, not data."""
        with self._tx() as conn:
            conn.execute("DELETE FROM snapshots WHERE run_id=?", (run_id,))

    # -- integrity ---------------------------------------------------------

    def verify(self, run_id: str) -> list[str]:
        """Structural problems with this run's log. Empty means sound."""
        problems: list[str] = []
        rows = list(self._conn.execute(
            "SELECT seq, type, schema_version FROM events WHERE run_id=? "
            "ORDER BY seq", (run_id,)))

        previous = 0
        for row in rows:
            if row["seq"] <= previous:
                problems.append(
                    f"sequence {row['seq']} is not greater than {previous}")
            previous = int(row["seq"])
            if int(row["schema_version"]) > LEDGER_SCHEMA_VERSION:
                problems.append(
                    f"event {row['seq']} carries schema v"
                    f"{row['schema_version']}, newer than this kit's "
                    f"v{LEDGER_SCHEMA_VERSION}")

        if self.run_row(run_id) is None:
            problems.append(f"events exist for unknown run {run_id!r}")
        return problems

    def integrity_check(self) -> list[str]:
        """SQLite's own check, plus ours. Cheap, and catches real corruption."""
        problems: list[str] = []
        try:
            for row in self._conn.execute("PRAGMA integrity_check"):
                value = row[0]
                if value != "ok":
                    problems.append(f"sqlite: {value}")
        except sqlite3.DatabaseError as exc:
            problems.append(f"sqlite: {exc}")
        return problems

    # -- export ------------------------------------------------------------

    def export(self, run_id: str) -> dict[str, Any]:
        """Read-only dump: the run row, its events, and its snapshots.

        Diagnostic path for a ledger too damaged to resume — you can still
        get the history out.
        """
        return {
            "schema_version": self.schema_version,
            "run": self.run_row(run_id),
            "events": [e.to_dict() for e in self.events(run_id)],
            "snapshots": [
                {"seq": r["seq"], "state": json.loads(r["state"])}
                for r in self._conn.execute(
                    "SELECT seq, state FROM snapshots WHERE run_id=? "
                    "ORDER BY seq", (run_id,))
            ],
        }


# ---------------------------------------------------------------------------
# Opening, migrating, recovering
# ---------------------------------------------------------------------------


def open_ledger(root: Path, run_id: str, *, create: bool = True,
                timeout: float = BUSY_TIMEOUT_SECONDS) -> Ledger:
    return Ledger(ledger_path(root, run_id), create=create, timeout=timeout)


# ---------------------------------------------------------------------------
# Active-run markers (Task 75; one per run since Task 115)
# ---------------------------------------------------------------------------


def _run_id(run_id: str) -> str:
    if not isinstance(run_id, str) or not RUN_ID_RE.match(run_id):
        raise LedgerError(f"{run_id!r} is not a run id")
    return run_id


def active_marker(root: Path, run_id: str) -> Path:
    """`aidlc/.runs/<run_id>/active`: `run_id` steers the hook."""
    return runs_dir(root) / _run_id(run_id) / ACTIVE_FILENAME


def legacy_marker(root: Path) -> Path:
    """`aidlc/.runs/active`, the one marker a project had before Task 115."""
    return runs_dir(root) / ACTIVE_FILENAME


def _read_marker(marker: Path) -> str:
    """The run id a marker holds. Raises `LedgerError` when it is not a
    regular file, is unreadable, or does not hold a run id."""
    if marker.is_symlink() or not marker.is_file():
        raise LedgerError(f"{marker} is not a regular file")
    try:
        text = marker.read_text(encoding="utf-8")[:512].strip()
    except (OSError, UnicodeDecodeError) as exc:
        raise LedgerError(f"{marker} is unreadable: {exc}") from exc
    if not RUN_ID_RE.match(text):
        raise LedgerError(f"{marker} does not name a run id: {text[:40]!r}")
    return text


def any_active_run(root: Path) -> bool:
    """Whether any active-run marker exists — the legacy one included —
    without reading one. The hook's no-op test: stats only.

    An `aidlc/.runs/` that exists but cannot be listed counts as a marker:
    the hook then fails closed reading it, rather than reading "no run".
    """
    runs = runs_dir(root)
    if os.path.lexists(runs / ACTIVE_FILENAME):
        return True
    try:
        entries = list(os.scandir(runs))
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True
    return any(os.path.lexists(os.path.join(entry.path, ACTIVE_FILENAME))
               for entry in entries
               if entry.name != ACTIVE_FILENAME)


def migrate_legacy_marker(root: Path) -> str | None:
    """Move `aidlc/.runs/active` to `aidlc/.runs/<run>/active`; return the
    run it named (None: there was none). Raises `LedgerError` — and leaves
    the legacy marker where it is — when it cannot be trusted."""
    legacy = legacy_marker(root)
    if not os.path.lexists(legacy):
        return None
    run_id = _read_marker(legacy)
    target = active_marker(root, run_id)
    target.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(target, run_id + "\n", encoding="utf-8")
    with suppress(FileNotFoundError):     # a concurrent migration got there
        legacy.unlink()
    return run_id


def active_runs(root: Path) -> list[str]:
    """Every run with an active marker, sorted. Migrates the legacy marker
    first.

    Raises `LedgerError` when any marker exists but cannot be trusted — not
    a file, unreadable, not a run id, or naming a run other than its own
    directory's. The caller decides what that means; the hook denies.
    Skipping such a marker would turn a corrupted marker into "no run", the
    one reading an attacker would want.
    """
    migrate_legacy_marker(root)
    runs = runs_dir(root)
    try:
        entries = sorted(os.scandir(runs), key=lambda e: e.name)
    except (FileNotFoundError, NotADirectoryError):
        return []
    except OSError as exc:
        raise LedgerError(f"{runs} cannot be listed: {exc}") from exc
    out: list[str] = []
    for entry in entries:
        marker = Path(entry.path) / ACTIVE_FILENAME
        if not os.path.lexists(marker):
            continue
        named = _read_marker(marker)
        if named != entry.name:
            raise LedgerError(f"{marker} names run {named!r}, not "
                              f"{entry.name!r}")
        out.append(named)
    return out


def read_active_run(root: Path) -> str | None:
    """The one active run, or None when no marker exists.

    Raises `LedgerError` when a marker cannot be trusted (`active_runs`) or
    when more than one run is active: a caller that needs one run cannot
    pick among several.
    """
    runs = active_runs(root)
    if len(runs) > 1:
        raise LedgerError(f"{len(runs)} runs are active ({', '.join(runs)}); "
                          "name one")
    return runs[0] if runs else None


def is_active_run(root: Path, run_id: str) -> bool:
    """Whether `run_id` holds an active marker (the legacy one included)."""
    return run_id in active_runs(root)


def write_active_run(root: Path, run_id: str) -> Path:
    """Mark `run_id` as a run the harness hooks enforce."""
    migrate_legacy_marker(root)
    marker = active_marker(root, run_id)
    marker.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(marker, run_id + "\n", encoding="utf-8")
    return marker


def clear_active_run(root: Path, run_id: str) -> bool:
    """Remove `run_id`'s marker — and the legacy marker, when it names that
    run. Returns whether one existed."""
    removed = False
    legacy = legacy_marker(root)
    with suppress(LedgerError):
        if os.path.lexists(legacy) and _read_marker(legacy) == run_id:
            with suppress(FileNotFoundError):
                legacy.unlink()
                removed = True
    try:
        active_marker(root, run_id).unlink()
    except FileNotFoundError:
        return removed
    return True


# ---------------------------------------------------------------------------
# What each run writes (Task 115): no two active runs write the same paths
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class RunScope:
    """A non-terminal run and the union write scope it was started with."""
    run_id: str
    state: str
    write_scope: tuple[str, ...]
    # "recorded" (on `run.requested`), "workflow" (a run recorded before
    # Task 115: its workflow's scope today), or why the scope is unknown.
    source: str = "recorded"
    dry_run: bool = False


def workflow_scope(workflow: Any) -> list[str]:
    """A workflow's union write scope: every glob any node may write."""
    return sorted({glob for node in workflow.nodes
                   for glob in node.write_scope})


def _scope_of(root: Path, ledger: Ledger, run_id: str, row: dict[str, Any],
              workflows: dict[str, Any] | None) -> RunScope:
    requested = ledger.events_of_type(run_id, ("run.requested",))
    payload = requested[0].payload if requested else {}
    dry_run = payload.get("executor") == "fake"
    recorded = payload.get("write_scope")
    if isinstance(recorded, list) and all(isinstance(g, str) for g in recorded):
        return RunScope(run_id, row["state"], tuple(recorded), "recorded",
                        dry_run)
    if workflows is None:
        from aidlc.cli.orchestration import schema as sc

        try:
            workflows = sc.load_workflows(root)
        except sc.WorkflowError:
            workflows = {}
    workflow = workflows.get(row["workflow_id"])
    if workflow is None:
        return RunScope(run_id, row["state"], UNKNOWN_SCOPE,
                        f"workflow {row['workflow_id']!r} is no longer "
                        "declared", dry_run)
    return RunScope(run_id, row["state"], tuple(workflow_scope(workflow)),
                    "workflow", dry_run)


def run_scope(root: Path, run_id: str, *, workflow: Any = None) -> RunScope:
    """One run's state and union write scope. `workflow`, when the caller
    holds the run's workflow, stands in for loading it from disk if the
    run recorded no scope of its own."""
    from aidlc.cli.orchestration import state as st

    with open_ledger(root, run_id, create=False) as ledger:
        row = ledger.run_row(run_id)
        if row is None:
            raise LedgerError(f"no run {run_id!r}")
        known = {workflow.id: workflow} \
            if workflow is not None and workflow.id == row["workflow_id"] \
            else None
        scope = _scope_of(root, ledger, run_id, row, known)
    if row["state"] in st.RUN_TERMINAL:
        return RunScope(run_id, row["state"], (), scope.source, scope.dry_run)
    return scope


def nonterminal_runs(root: Path, *, exclude: str = "") -> list[RunScope]:
    """Every run in this project that has not ended, with its write scope.

    A ledger that cannot be read is reported with `UNKNOWN_SCOPE` — it may
    hold a live run, and refusing to look is not the same as knowing.
    """
    from aidlc.cli.orchestration import state as st

    directory = runs_dir(root)
    if not directory.is_dir():
        return []
    workflows: dict[str, Any] | None = None
    out: list[RunScope] = []
    for run_dir in sorted(directory.iterdir()):
        path = run_dir / LEDGER_FILENAME
        if run_dir.name == exclude or not path.is_file():
            continue
        try:
            with Ledger(path, create=False) as ledger:
                for row in ledger.runs():
                    if row["run_id"] == exclude \
                            or row["state"] in st.RUN_TERMINAL:
                        continue
                    if workflows is None:
                        from aidlc.cli.orchestration import schema as sc

                        try:
                            workflows = sc.load_workflows(root)
                        except sc.WorkflowError:
                            workflows = {}
                    out.append(_scope_of(root, ledger, row["run_id"], row,
                                         workflows))
        except (LedgerError, sqlite3.DatabaseError) as exc:
            out.append(RunScope(run_dir.name, "unreadable", UNKNOWN_SCOPE,
                                f"its ledger cannot be read: {exc}"))
    return out


def overlapping_runs(root: Path, scope: Any, *,
                     exclude: str = "") -> list[RunScope]:
    """The non-terminal runs (other than `exclude`) whose write scope
    overlaps `scope` (`scheduler.scopes_overlap`). A dry run writes
    nothing, so it overlaps nothing."""
    if not scope:
        return []
    from aidlc.cli.orchestration import scheduler as sch

    return [run for run in nonterminal_runs(root, exclude=exclude)
            if not run.dry_run and sch.scopes_overlap(scope, run.write_scope)]


def admission_lock_path(root: Path) -> Path:
    """`aidlc/.runs/.admission.lock`: one per project."""
    return runs_dir(root) / ADMISSION_LOCK_FILENAME


@contextmanager
def admission_lock(root: Path, *, seconds: float | None = None) -> Iterator[None]:
    """Hold the project's run-admission lock, across processes and threads.

    `run start` holds it from the overlap check that decides (`start_refusal`)
    to the `run.requested` that makes the new run one every later check
    sees; `run resume` from `resume_refusal` to the record that makes the
    run active again (its resume note, `run.resumed`, its marker). Both
    engines. Without it two commands launched together could both pass
    the check before either recorded anything. It is released before any
    node runs, so admitted runs still proceed in parallel.

    An OS advisory lock on byte 0 of `admission_lock_path(root)` (created,
    never deleted; `artifacts.os_lock`): a holder that dies releases it with
    its process. Reentrant within a thread. Waits at most `seconds` (default
    `ADMISSION_LOCK_SECONDS`), then raises `LedgerError`.
    """
    from aidlc.cli.orchestration import artifacts as art

    lock = admission_lock_path(root)
    key = os.path.normcase(os.path.abspath(lock))
    held: dict[str, int] = getattr(_ADMITTING, "depth", None) or {}
    _ADMITTING.depth = held
    if held.get(key):
        held[key] += 1
        try:
            yield
        finally:
            held[key] -= 1
        return
    wait = ADMISSION_LOCK_SECONDS if seconds is None else seconds
    stack = ExitStack()
    try:
        stack.enter_context(art.os_lock(lock, seconds=wait))
    except art.ArtifactError as exc:
        raise LedgerError(
            f"cannot admit a run: the project's run-admission lock is "
            f"unavailable ({exc}). Another `aidlc run start` or `aidlc run "
            f"resume` holds it while it decides whether its run may be "
            f"active; try again once that command has finished.") from None
    with stack:
        held[key] = 1
        try:
            yield
        finally:
            held[key] = 0


def start_refusal(root: Path, workflow: Any, *, exclude: str = "") -> str:
    """Why `workflow` may not start now ("" when it may): its union write
    scope overlaps a non-terminal run's (other than `exclude`). The answer
    decides only under `admission_lock`, held until the run is recorded."""
    scope = workflow_scope(workflow)
    return overlap_refusal(scope, overlapping_runs(root, scope, exclude=exclude),
                           subject=f"workflow {workflow.id!r}")


def overlap_refusal(scope: Any, conflicts: list[RunScope], *,
                    subject: str) -> str:
    """Why `subject` may not run beside `conflicts` ("" when it may)."""
    if not conflicts:
        return ""
    named = "; ".join(
        f"run {c.run_id} ({c.state}) writes {', '.join(c.write_scope)}"
        + (f" — {c.source}" if c.source not in ("recorded", "workflow")
           else "")
        for c in conflicts)
    first = conflicts[0].run_id
    return (f"{subject} writes {', '.join(scope)}, which overlaps another "
            f"active run: {named}. Two runs may not write the same paths. "
            f"Finish or cancel it first: `python aidlc/cli run cancel {first}`")


def resume_refusal(root: Path, run_id: str, *, workflow: Any = None) -> str:
    """Why `run_id` may not resume now ("" when it may): another
    non-terminal run writes where it writes. The answer decides only under
    `admission_lock`, held until the run is recorded active again."""
    own = run_scope(root, run_id, workflow=workflow)
    if own.dry_run:
        return ""
    return overlap_refusal(
        own.write_scope,
        overlapping_runs(root, own.write_scope, exclude=run_id),
        subject=f"run {run_id}")


def migrate(path: Path, *, target: int = LEDGER_SCHEMA_VERSION) -> Path:
    """Migrate a ledger, leaving the original recoverable.

    The original is copied to `<name>.v<version>.bak` *before* anything is
    written, so an interruption at any point leaves a file that still opens.
    Migrating in place and hoping is how a crash costs a run's history.
    """
    if not path.exists():
        raise LedgerError(f"no ledger at {path}")

    with sqlite3.connect(str(path)) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        current = int(row["value"]) if row else 0

    if current > target:
        raise LedgerError(
            f"{path}: ledger is v{current}; this kit implements v{target}. "
            "Downgrading is not supported — export the run instead.")
    if current == target:
        return path

    backup = path.with_suffix(f".v{current}.bak")
    shutil.copy2(path, backup)

    try:
        with sqlite3.connect(str(path)) as conn:
            conn.executescript(_SCHEMA)
            conn.execute(
                "INSERT OR REPLACE INTO meta(key, value) "
                "VALUES('schema_version', ?)", (str(target),))
    except sqlite3.DatabaseError as exc:
        raise LedgerError(
            f"{path}: migration failed ({exc}). The pre-migration copy is at "
            f"{backup}."
        ) from exc
    return backup


def diagnose(path: Path) -> dict[str, Any]:
    """Inspect a ledger without opening it for writes.

    Deliberately tolerant: this is the path you reach for when the normal one
    has already failed, so it reports what it found rather than raising.
    """
    report: dict[str, Any] = {"path": str(path), "exists": path.exists()}
    if not path.exists():
        return report
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
    except sqlite3.DatabaseError as exc:
        report["error"] = f"cannot open: {exc}"
        return report

    try:
        report["integrity"] = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        row = conn.execute(
            "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        report["schema_version"] = int(row["value"]) if row else None
        report["runs"] = [dict(r) for r in conn.execute("SELECT * FROM runs")]
        report["event_count"] = int(conn.execute(
            "SELECT COUNT(*) AS c FROM events").fetchone()["c"])
    except sqlite3.DatabaseError as exc:
        report["error"] = str(exc)
    finally:
        conn.close()
    return report


__all__ = [
    "ACTIVE_FILENAME", "ADMISSION_LOCK_FILENAME", "ADMISSION_LOCK_SECONDS",
    "LEDGER_SCHEMA_VERSION", "RUNS_DIRNAME", "RUN_ID_RE", "UNKNOWN_SCOPE",
    "Event", "Ledger", "LedgerError", "RunScope",
    "active_marker", "active_runs", "admission_lock", "admission_lock_path",
    "any_active_run", "clear_active_run",
    "diagnose", "is_active_run", "ledger_path", "legacy_marker", "migrate",
    "migrate_legacy_marker", "nonterminal_runs", "open_ledger",
    "overlap_refusal", "overlapping_runs", "read_active_run",
    "resume_refusal", "run_scope", "runs_dir", "start_refusal",
    "workflow_scope", "write_active_run",
]
