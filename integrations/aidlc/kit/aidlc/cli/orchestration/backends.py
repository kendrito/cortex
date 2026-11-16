"""Runtime backends — the local reference, and the seam a remote one fits.

The local implementation is the **reference semantics**. A distributed backend
is not a second definition of correctness; it is an implementation that must
reproduce this one. Where they disagree, this one is right.

`mode: "distributed"` is refused at validation with a pointer to the five
admission criteria. An unimplemented mode that *appears* to work is worse than
one that says no: the first produces a run that silently behaves differently,
the second produces an error somebody reads.

The in-process prototype below exists to prove the seam is real — an interface
with one implementation is an interface nobody has tested. It is deliberately
not a distributed backend; it is the same semantics behind the same protocol,
which is what a conformance suite needs in order to mean anything.

Design: docs/architecture/ADR-003-distributed-runtime-boundary.md

Verifies: REQ-AIDLC-013, REQ-AIDLC-020
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Protocol, runtime_checkable

Mode = Literal["off", "local", "distributed"]

MODES: tuple[Mode, ...] = ("off", "local", "distributed")

# All five must hold. Four out of five is not four fifths of a distributed
# backend; it is a system that fails in the remaining case, remotely, where it
# is harder to see.
ADMISSION_CRITERIA: tuple[tuple[str, str], ...] = (
    ("contract_tests_unmodified",
     "The local backend's contract tests pass against it unmodified. A test "
     "that had to be changed to pass is a semantic difference nobody wrote "
     "down."),
    ("replay_identical",
     "Replay produces identical state from the same event log — the property "
     "the whole durability story rests on."),
    ("no_new_consumer_dependency",
     "It requires no new runtime dependency for consumers who do not select "
     "it. The zero-dependency promise is not partially keepable."),
    ("isolation_and_permissions_preserved",
     "Per-run isolation and permission semantics are unchanged. A remote "
     "worker with wider permissions than a local one is a different product."),
    ("degrades_to_local_and_records_it",
     "It falls back to local when the remote is unavailable, and records the "
     "switch. A silent degradation is a run reporting success at a "
     "concurrency nobody chose."),
)


class BackendError(RuntimeError):
    """Raised when a backend cannot be selected or does not conform."""


@runtime_checkable
class Backend(Protocol):
    """The seam. Every method already has a local implementation."""

    name: str

    def append_event(self, run_id: str, event_type: str,
                     payload: dict[str, Any], *,
                     idempotency_key: str | None = None) -> int:
        """Append and return the assigned sequence. Refuse a repeated key."""

    def events(self, run_id: str, *, since: int = 0) -> list[dict[str, Any]]:
        """Every event for a run in sequence order."""

    def claim(self, run_id: str, node_id: str, *, attempt: int) -> bool:
        """Take responsibility for a node. False when already claimed."""

    def release(self, run_id: str, node_id: str) -> bool:
        """Give it up."""

    def heartbeat(self, run_id: str, node_id: str) -> None:
        """Say the claim is still live."""


@dataclass(frozen=True)
class ConformanceResult:
    backend: str
    checks: tuple[tuple[str, bool, str], ...]

    @property
    def passed(self) -> bool:
        return all(ok for _, ok, _ in self.checks)

    def render(self) -> str:
        lines = [f"{self.backend}: "
                 f"{'conforms' if self.passed else 'DOES NOT CONFORM'}"]
        for name, ok, detail in self.checks:
            lines.append(f"  {'pass' if ok else 'FAIL'}  {name}  {detail}")
        return "\n".join(lines)


class LocalBackend:
    """The reference. Delegates to the SQLite ledger."""

    name = "local"

    def __init__(self, ledger) -> None:
        self._ledger = ledger

    def append_event(self, run_id: str, event_type: str,
                     payload: dict[str, Any], *,
                     idempotency_key: str | None = None) -> int:
        from aidlc.cli.orchestration.ledger import LedgerError

        try:
            return self._ledger.append(run_id, event_type, payload,
                                       idempotency_key=idempotency_key).seq
        except LedgerError as exc:
            raise BackendError(str(exc)) from exc

    def events(self, run_id: str, *, since: int = 0) -> list[dict[str, Any]]:
        return [e.to_dict() for e in self._ledger.events(run_id, since=since)]

    def claim(self, run_id: str, node_id: str, *, attempt: int) -> bool:
        try:
            self.append_event(run_id, "node.claimed",
                              {"node": node_id, "attempt": attempt},
                              idempotency_key=f"claim:{node_id}:{attempt}")
        except BackendError:
            return False
        return True

    def release(self, run_id: str, node_id: str) -> bool:
        self.append_event(run_id, "node.released", {"node": node_id})
        return True

    def heartbeat(self, run_id: str, node_id: str) -> None:
        self.append_event(run_id, "node.heartbeat", {"node": node_id})


class InProcessBackend:
    """A prototype seam — the same semantics, a different implementation.

    Not a distributed backend, and not pretending to be one. It exists so the
    conformance suite has two implementations to run against, because an
    interface with one implementation is an interface nobody has tested: every
    accidental coupling to SQLite would still be invisible.
    """

    name = "in-process"

    def __init__(self) -> None:
        self._events: dict[str, list[dict[str, Any]]] = {}
        self._keys: dict[str, set[str]] = {}
        self._claims: dict[str, dict[str, int]] = {}
        self._seq = 0

    def append_event(self, run_id: str, event_type: str,
                     payload: dict[str, Any], *,
                     idempotency_key: str | None = None) -> int:
        keys = self._keys.setdefault(run_id, set())
        if idempotency_key is not None:
            if idempotency_key in keys:
                raise BackendError(
                    f"idempotency key {idempotency_key!r} already recorded for "
                    f"run {run_id}; the effect it names has already happened")
            keys.add(idempotency_key)
        # A single counter across runs, mirroring the ledger's AUTOINCREMENT.
        # Per-run counters would look tidier and lose the property that
        # matters: a strictly increasing order nobody has to merge.
        self._seq += 1
        self._events.setdefault(run_id, []).append({
            "seq": self._seq, "type": event_type, "payload": payload,
            "node": payload.get("node"), "attempt": payload.get("attempt"),
            "ts": "",
        })
        return self._seq

    def events(self, run_id: str, *, since: int = 0) -> list[dict[str, Any]]:
        return [e for e in self._events.get(run_id, []) if e["seq"] > since]

    def claim(self, run_id: str, node_id: str, *, attempt: int) -> bool:
        claims = self._claims.setdefault(run_id, {})
        if node_id in claims:
            return False
        claims[node_id] = attempt
        self.append_event(run_id, "node.claimed",
                          {"node": node_id, "attempt": attempt})
        return True

    def release(self, run_id: str, node_id: str) -> bool:
        claims = self._claims.setdefault(run_id, {})
        if node_id not in claims:
            return False
        del claims[node_id]
        self.append_event(run_id, "node.released", {"node": node_id})
        return True

    def heartbeat(self, run_id: str, node_id: str) -> None:
        self.append_event(run_id, "node.heartbeat", {"node": node_id})


# ---------------------------------------------------------------------------
# Conformance
# ---------------------------------------------------------------------------


def conformance(backend: Backend, run_id: str = "conformance"
                ) -> ConformanceResult:
    """Run the reference semantics against any backend.

    Every check states a property the *local* implementation has. A backend
    that fails one is not offering a variant; it is offering something else.
    """
    checks: list[tuple[str, bool, str]] = []

    first = backend.append_event(run_id, "run.started", {})
    second = backend.append_event(run_id, "node.started", {"node": "a"})
    checks.append(("total_order", second > first,
                   f"seq {first} then {second}"))

    backend.append_event(run_id, "note", {}, idempotency_key="effect-1")
    try:
        backend.append_event(run_id, "note", {}, idempotency_key="effect-1")
        refused = False
    except BackendError:
        refused = True
    checks.append(("idempotency_refused", refused,
                   "a recorded key cannot be recorded twice"))

    events = backend.events(run_id)
    seqs = [e["seq"] for e in events]
    checks.append(("events_ordered", seqs == sorted(seqs),
                   f"{len(events)} event(s) in order"))
    checks.append(("events_since", len(backend.events(run_id, since=first))
                   == len(events) - 1, "since is exclusive"))

    claimed = backend.claim(run_id, "a", attempt=1)
    twice = backend.claim(run_id, "a", attempt=1)
    checks.append(("claim_exclusive", claimed and not twice,
                   "a second claim on a held node is refused"))

    released = backend.release(run_id, "a")
    reclaimed = backend.claim(run_id, "a", attempt=2)
    checks.append(("claim_released", released and reclaimed,
                   "a released node can be claimed again"))

    return ConformanceResult(backend.name, tuple(checks))


def validate_mode(mode: str) -> None:
    """Refuse a mode that is not implemented, and say why.

    The refusal is deliberate, not an oversight. An unimplemented mode that
    appears to work produces a run that silently behaves differently; this
    produces an error somebody reads.
    """
    if mode not in MODES:
        raise BackendError(f"unknown orchestration mode {mode!r}; "
                           f"known: {list(MODES)}")
    if mode == "distributed":
        criteria = "\n".join(f"  {i}. {text}"
                             for i, (_, text) in enumerate(ADMISSION_CRITERIA, 1))
        raise BackendError(
            "orchestration.mode = 'distributed' is not implemented, and is "
            "refused rather than silently treated as local. A distributed "
            "backend is admitted when all five of these hold:\n"
            f"{criteria}\n"
            "See docs/architecture/ADR-003-distributed-runtime-boundary.md.")


__all__ = [
    "ADMISSION_CRITERIA", "MODES",
    "Backend", "BackendError", "ConformanceResult", "InProcessBackend",
    "LocalBackend", "Mode", "conformance", "validate_mode",
]
