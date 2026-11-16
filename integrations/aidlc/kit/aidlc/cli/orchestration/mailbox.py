"""Typed, persisted, correlated messages between workers.

Every message is an event in the ledger, so a node's whole conversation is
reconstructible after a crash from the log alone. Nothing important lives only
in a process's stdout, which disappears the moment the process does.

Three rules:

**Delivery is at-least-once, consumption is idempotent.** A crash between
"delivered" and "acknowledged" replays the message. Consumers therefore key on
`message_id`, and `acknowledge` on an already-acknowledged message is a no-op
rather than an error — otherwise recovery would look like a fault.

**Recipients are authorized against the workflow graph.** A worker may message
a node it feeds or is fed by. Arbitrary cross-talk is a dependency nobody
modelled, and the graph is the model.

**Message types are closed.** An unknown type is refused rather than passed
through: a recipient that cannot interpret a message will either guess or
ignore it, and both are worse than a rejected send.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §5

Verifies: REQ-AIDLC-014
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any

from aidlc.cli.orchestration.ledger import Ledger, LedgerError

# What one worker can say to another. Closed on purpose.
MESSAGE_TYPES = frozenset({
    "handoff",       # here is my output; you are next
    "request",       # I need something from you to continue
    "response",      # answering a request
    "failure",       # what went wrong, structured for the repair loop
    "review",        # findings about someone else's work
    "notice",        # informational; no reply expected
    "cancel",        # stop what you are doing
})

# Types that must name what they are answering. A response nobody can trace
# to a request is a message with no meaning.
REQUIRES_CORRELATION = frozenset({"response"})

DELIVERY_STATES = frozenset({"pending", "delivered", "acknowledged"})

_ID_RE = re.compile(r"^[a-z][a-z0-9-]*$")


class MailboxError(ValueError):
    """Raised when a message cannot be sent or consumed safely."""


@dataclass(frozen=True)
class Message:
    id: str
    run_id: str
    sender: str
    recipient: str
    type: str
    summary: str
    seq: int = 0
    body: dict[str, Any] = field(default_factory=dict)
    artifacts: tuple[str, ...] = ()
    correlation_id: str = ""     # the exchange this belongs to
    causation_id: str = ""       # the message that directly caused this one
    sensitivity: str = "normal"
    ts: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id, "sender": self.sender, "recipient": self.recipient,
            "type": self.type, "summary": self.summary,
            "artifacts": list(self.artifacts),
            "correlation_id": self.correlation_id,
            "causation_id": self.causation_id,
            "sensitivity": self.sensitivity,
            "body": self.body, "seq": self.seq, "ts": self.ts,
        }


def message_id(run_id: str, sender: str, recipient: str, kind: str,
               summary: str, seq_hint: int) -> str:
    """Deterministic id. Same send, same id — which is what lets a replayed
    send be recognized as the same message rather than a new one."""
    raw = f"{run_id}|{sender}|{recipient}|{kind}|{summary}|{seq_hint}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


class Mailbox:
    """Ledger-backed messaging for one run."""

    def __init__(self, ledger: Ledger, run_id: str, workflow=None) -> None:
        self.ledger = ledger
        self.run_id = run_id
        self.workflow = workflow

    # -- authorization -----------------------------------------------------

    def _authorize(self, sender: str, recipient: str, kind: str) -> None:
        if not _ID_RE.match(sender) or not _ID_RE.match(recipient):
            raise MailboxError(
                f"sender {sender!r} and recipient {recipient!r} must be node ids")
        if kind not in MESSAGE_TYPES:
            raise MailboxError(
                f"unknown message type {kind!r}; known: {sorted(MESSAGE_TYPES)}. "
                "A recipient that cannot interpret a message will guess or "
                "ignore it, and both are worse than a refused send.")
        if self.workflow is None:
            return

        known = {n.id for n in self.workflow.nodes}
        # `orchestrator` is not a graph node; it is the run itself, and it may
        # address anyone.
        for who in (sender, recipient):
            if who not in known and who != "orchestrator":
                raise MailboxError(
                    f"{who!r} is not a node in workflow "
                    f"{self.workflow.id!r}")
        if "orchestrator" in (sender, recipient):
            return

        neighbours = set(self.workflow.dependencies(sender))
        neighbours |= {n.id for n in self.workflow.nodes
                       if sender in self.workflow.dependencies(n.id)}
        if recipient not in neighbours:
            raise MailboxError(
                f"{sender!r} may not message {recipient!r}: they are not "
                "adjacent in the workflow graph. Arbitrary cross-talk is a "
                "dependency nobody modelled — add the edge, or route through "
                "the orchestrator."
            )

    # -- sending -----------------------------------------------------------

    def send(self, sender: str, recipient: str, kind: str, summary: str, *,
             body: dict[str, Any] | None = None,
             artifacts: tuple[str, ...] = (),
             correlation_id: str = "", causation_id: str = "",
             sensitivity: str = "normal") -> Message:
        """Persist a message. Returns it, with the seq the ledger assigned."""
        self._authorize(sender, recipient, kind)
        if kind in REQUIRES_CORRELATION and not correlation_id:
            raise MailboxError(
                f"a {kind!r} must carry a correlation_id; a response nobody "
                "can trace to a request is a message with no meaning")

        hint = self.ledger.last_seq(self.run_id) + 1
        mid = message_id(self.run_id, sender, recipient, kind, summary, hint)
        payload = {
            "id": mid, "sender": sender, "recipient": recipient,
            "kind": kind, "summary": summary, "body": body or {},
            "artifacts": list(artifacts),
            "correlation_id": correlation_id or mid,
            "causation_id": causation_id,
            "sensitivity": sensitivity,
            "delivery": "pending",
        }
        event = self.ledger.append(
            self.run_id, "message.sent", payload, node_id=sender,
            idempotency_key=f"message:{mid}")
        return Message(
            id=mid, run_id=self.run_id, sender=sender, recipient=recipient,
            type=kind, summary=summary, seq=event.seq, body=body or {},
            artifacts=tuple(artifacts), correlation_id=correlation_id or mid,
            causation_id=causation_id, sensitivity=sensitivity, ts=event.ts)

    # -- reading -----------------------------------------------------------

    def _messages(self) -> list[Message]:
        out: list[Message] = []
        for event in self.ledger.events(self.run_id):
            if event.type != "message.sent":
                continue
            p = event.payload
            out.append(Message(
                id=p["id"], run_id=self.run_id, sender=p["sender"],
                recipient=p["recipient"], type=p["kind"],
                summary=p["summary"], seq=event.seq, body=p.get("body") or {},
                artifacts=tuple(p.get("artifacts") or []),
                correlation_id=p.get("correlation_id", ""),
                causation_id=p.get("causation_id", ""),
                sensitivity=p.get("sensitivity", "normal"), ts=event.ts))
        return out

    def _acknowledged(self) -> set[str]:
        return {
            event.payload["id"]
            for event in self.ledger.events(self.run_id)
            if event.type == "message.acknowledged"
        }

    def inbox(self, recipient: str, *,
              include_acknowledged: bool = False) -> list[Message]:
        """Messages for `recipient`, oldest first."""
        acknowledged = set() if include_acknowledged else self._acknowledged()
        return [m for m in self._messages()
                if m.recipient == recipient and m.id not in acknowledged]

    def outbox(self, sender: str) -> list[Message]:
        return [m for m in self._messages() if m.sender == sender]

    def thread(self, correlation_id: str) -> list[Message]:
        """Every message in one exchange, in order."""
        return [m for m in self._messages()
                if m.correlation_id == correlation_id]

    def conversation(self, node_id: str) -> list[Message]:
        """Everything a node said or was told.

        The reconstruction that makes a crash survivable: it comes from the
        ledger, not from a process that has since exited.
        """
        return [m for m in self._messages()
                if node_id in (m.sender, m.recipient)]

    def get(self, message_id_: str) -> Message | None:
        for message in self._messages():
            if message.id == message_id_:
                return message
        return None

    # -- acknowledgement ---------------------------------------------------

    def acknowledge(self, message_id_: str, by: str) -> bool:
        """Mark a message consumed. Idempotent.

        Returns False when it was already acknowledged. At-least-once delivery
        means a crash between delivery and acknowledgement replays the
        message; treating the second acknowledgement as an error would make
        ordinary recovery look like a fault.
        """
        message = self.get(message_id_)
        if message is None:
            raise MailboxError(
                f"no message {message_id_!r} in run {self.run_id}")
        if message.recipient != by:
            raise MailboxError(
                f"{by!r} cannot acknowledge a message addressed to "
                f"{message.recipient!r}")
        try:
            self.ledger.append(
                self.run_id, "message.acknowledged",
                {"id": message_id_, "by": by}, node_id=by,
                idempotency_key=f"ack:{message_id_}")
        except LedgerError:
            return False
        return True

    def pending_for(self, recipient: str) -> int:
        return len(self.inbox(recipient))

    # -- export ------------------------------------------------------------

    def export(self, *, include_sensitive: bool = False) -> list[dict[str, Any]]:
        """Evidence for a support bundle. Sensitive bodies are dropped."""
        out: list[dict[str, Any]] = []
        for message in self._messages():
            record = message.to_dict()
            if message.sensitivity == "sensitive" and not include_sensitive:
                record["body"] = {}
                record["summary"] = "[REDACTED]"
            out.append(record)
        return out


__all__ = [
    "DELIVERY_STATES", "MESSAGE_TYPES", "REQUIRES_CORRELATION",
    "Mailbox", "MailboxError", "Message", "message_id",
]
