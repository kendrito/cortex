"""The run's record, and the claims written to it.

Every state change is an event appended to the run's ledger and folded into
the run's status in one step (`_record`, `_apply`). A node an attempt has
taken is a `node.claimed` event, kept fresh by `node.heartbeat` events from
a timer thread, and a resumed run tells the four states of a claim apart
from that record alone: completed, active, expired, uncertain.

`_RunRecord` is the base every `Runner` mixin builds on: the state they all
share and the primitives that write the record. `Runner` itself (the
package's `__init__`) sets the state.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3-§4

Verifies: REQ-AIDLC-013
"""

from __future__ import annotations

import os
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from aidlc.cli.executors.base import Executor
from aidlc.cli.orchestration import artifacts as art
from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import ledger as led
from aidlc.cli.orchestration import mailbox as mb
from aidlc.cli.orchestration import notify
from aidlc.cli.orchestration import ownership as own
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.schema import Workflow

if TYPE_CHECKING:
    from aidlc.cli.orchestration.runner import RunOutcome

# How long a claim stays valid without a heartbeat. Beyond this the owning
# process is presumed dead — long enough that a slow node is not evicted,
# short enough that a crash does not stall a run for an hour.
CLAIM_TTL_SECONDS = 300

# Beats per TTL. Five means a claim survives four missed beats before it
# can expire — a slow ledger write is not a dead worker.
HEARTBEATS_PER_TTL = 5

ClaimState = Literal["completed", "active", "expired", "uncertain"]


@dataclass(frozen=True)
class Claim:
    """A node an attempt has taken responsibility for."""
    node_id: str
    attempt: int
    pid: int
    heartbeat_at: str
    state: ClaimState = "active"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class _Heartbeat:
    """Refresh one claim from a timer thread until stopped.

    The thread opens its own ledger connection — a connection is not shared
    across threads — and a failed beat is swallowed: a missed heartbeat makes
    the claim uncertain and then expired, which recovery handles; crashing
    the attempt over it would lose work that is going fine.
    """

    def __init__(self, path: Path, run_id: str, node_id: str, attempt: int,
                 interval: float) -> None:
        self._path = path
        self._run_id = run_id
        self._node_id = node_id
        self._attempt = attempt
        self._interval = interval
        self._stop = threading.Event()
        self._thread = threading.Thread(
            target=self._loop, name=f"aidlc-heartbeat-{node_id}", daemon=True)

    def start(self) -> _Heartbeat:
        self._thread.start()
        return self

    def stop(self) -> None:
        """Stop, and wait out a beat in progress: none may land after."""
        self._stop.set()
        self._thread.join()

    def _loop(self) -> None:
        ledger: led.Ledger | None = None
        try:
            while not self._stop.wait(self._interval):
                if ledger is None:
                    ledger = led.Ledger(self._path, create=False)
                ledger.append(
                    self._run_id, "node.heartbeat",
                    {"node": self._node_id, "attempt": self._attempt,
                     "pid": os.getpid(), "heartbeat_at": _now()},
                    node_id=self._node_id, attempt=self._attempt)
        except Exception:
            return                  # see the class docstring
        finally:
            if ledger is not None:
                ledger.close()


class _RunRecord:
    """The state every part of a `Runner` shares, and the record it writes.

    The attributes are set by `Runner.__init__`; each mixin declares the
    further state only it uses.
    """

    root: Path
    workflow: Workflow
    executor: Executor
    run_id: str
    clock: Callable[[], float]
    limits: dict[str, int]
    usage: bud.Usage
    run_root: Path
    store: art.ArtifactStore
    task: Path | None
    _ledger: led.Ledger
    _mailbox: mb.Mailbox
    _local: threading.local
    _state_lock: threading.Lock

    @property
    def ledger(self) -> led.Ledger:
        """This thread's ledger connection: a worker's own, else the run's."""
        return getattr(self._local, "ledger", None) or self._ledger

    @property
    def mailbox(self) -> mb.Mailbox:
        return getattr(self._local, "mailbox", None) or self._mailbox

    @contextmanager
    def _worker_connection(self) -> Iterator[None]:
        """Give a worker thread its own ledger connection for one attempt.

        SQLite connections are not shared across threads. Opened and closed
        on the worker's own thread, so the connection never crosses one.
        """
        if getattr(self._local, "ledger", None) is not None:
            yield
            return
        ledger = led.Ledger(self._ledger.path, create=False)
        self._local.ledger = ledger
        self._local.mailbox = mb.Mailbox(ledger, self.run_id, self.workflow)
        try:
            yield
        finally:
            self._local.ledger = None
            self._local.mailbox = None
            ledger.close()

    # -- state -------------------------------------------------------------

    def status(self) -> st.RunStatus:
        """Fold the log. The log is the authority, always."""
        events = [e.to_dict() for e in self.ledger.events(self.run_id)]
        return st.fold(st.start_run(self.workflow, self.run_id), events)

    def _record(self, event_type: str, payload: dict | None = None, **kw):
        event = self.ledger.append(self.run_id, event_type, payload or {}, **kw)
        # The operator is told when the run waits or ends (Task 113.4);
        # a failure is recorded and changes nothing.
        if event_type in notify.EVENTS:
            notify.send(self.root, self.ledger, self.run_id, event_type, payload or {})
        return event

    def _apply(self, event_type: str, payload: dict, status: st.RunStatus,
               **kw) -> st.RunStatus:
        """Record an event and fold it. Never one without the other.

        Recording and folding as one step is what keeps the in-memory state
        and the log from disagreeing — the divergence would only surface on
        the next restart, long after the cause.
        """
        try:
            event = self._record(event_type, payload, **kw)
        except led.LedgerError:
            # An idempotency key already recorded: the effect happened on a
            # previous attempt. Fold the existing history rather than
            # applying it twice.
            return self.status()
        return st.apply_event(status, event.to_dict())

    def _note(self, outcome: RunOutcome, degradation: str) -> None:
        with self._state_lock:
            outcome.degradations.append(degradation)

    def _deny(self, node_id: str, attempt: int, operation: str,
              resource: str, rule: str, reason: str) -> None:
        """A refusal is evidence the boundary worked. It is recorded."""
        self._record("policy.denied",
                     {"node": node_id, "operation": operation,
                      "resource": resource, "rule": rule, "reason": reason},
                     node_id=node_id, attempt=attempt)


class ClaimsMixin(_RunRecord):
    """Reconstruct, release, and refresh claims from the record."""

    claim_ttl_seconds: float

    def claims(self, *, ttl_seconds: float | None = None) -> list[Claim]:
        """Reconstruct claims from the log, classified for recovery.

        Four states, and the distinction is the whole point of the heartbeat:

        - **completed** — the node reached a terminal state; nothing to do.
        - **active** — the claiming process is alive and recent.
        - **expired** — the heartbeat is stale; the process is presumed dead.
        - **uncertain** — the heartbeat is recent but the process is gone, or
          vice versa. Reported rather than guessed: resuming an uncertain
          claim risks duplicating work, and abandoning one risks losing it.

        Freshness is the latest `node.heartbeat` for the claimed attempt,
        not only the time of the claim. A claim already abandoned is gone.
        """
        ttl = self.claim_ttl_seconds if ttl_seconds is None else ttl_seconds
        status = self.status()
        latest: dict[str, dict] = {}
        for event in self.ledger.events(self.run_id):
            payload = event.payload
            node_id = str(payload.get("node", ""))
            if event.type == "node.claimed":
                latest[node_id] = dict(payload)
                continue
            claim = latest.get(node_id)
            if claim is None or int(payload.get("attempt", 0)) != int(
                    claim.get("attempt", 1)):
                continue
            if event.type == "node.heartbeat":
                claim["heartbeat_at"] = payload.get(
                    "heartbeat_at", claim.get("heartbeat_at", ""))
            elif event.type == "node.abandoned":
                del latest[node_id]

        from aidlc.cli.orchestration import runner as package

        # Read from the package when called: that is where a test sets it.
        within = package._within
        out: list[Claim] = []
        for node_id, payload in sorted(latest.items()):
            node_state = status.nodes[node_id].state
            if node_state in st.NODE_TERMINAL:
                state: ClaimState = "completed"
            else:
                alive = own.process_alive(int(payload.get("pid", 0)))
                fresh = within(payload.get("heartbeat_at", ""), ttl)
                if alive and fresh:
                    state = "active"
                elif not alive and not fresh:
                    state = "expired"
                else:
                    state = "uncertain"
            out.append(Claim(
                node_id=node_id, attempt=int(payload.get("attempt", 1)),
                pid=int(payload.get("pid", 0)),
                heartbeat_at=payload.get("heartbeat_at", ""), state=state))
        return out

    def recover(self, *, ttl_seconds: float | None = None) -> list[str]:
        """Release expired claims so their nodes can be re-admitted.

        Only `expired` claims are released. An `active` one belongs to a live
        process, and an `uncertain` one is reported for a human — releasing it
        could duplicate work that is still in flight, which is precisely the
        outcome idempotency keys exist to prevent and should not be invited.

        Releasing records `node.abandoned`, which the fold turns into
        `running -> ready` with the attempt kept and marked abandoned.
        """
        released: list[str] = []
        for claim in self.claims(ttl_seconds=ttl_seconds):
            if claim.state != "expired":
                continue
            self._record("node.abandoned",
                         {"node": claim.node_id, "attempt": claim.attempt,
                          "reason": f"claim expired; pid {claim.pid} is gone"},
                         node_id=claim.node_id, attempt=claim.attempt)
            released.append(claim.node_id)
        return released

    def heartbeat(self, node_id: str, attempt: int) -> None:
        """Refresh a claim by hand. The runner beats its own claims."""
        self._record("node.heartbeat",
                     {"node": node_id, "attempt": attempt,
                      "pid": os.getpid(), "heartbeat_at": _now()},
                     node_id=node_id, attempt=attempt)


def _within(timestamp: str, seconds: float) -> bool:
    if not timestamp:
        return False
    try:
        when = datetime.fromisoformat(timestamp)
    except ValueError:
        return False
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return (datetime.now(UTC) - when).total_seconds() <= seconds
