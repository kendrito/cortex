"""Traces, redaction, and export.

A trace answers "why did this run take that long, and what caused what?" from
the ledger alone. Everything it needs is already recorded; this module shapes
it into spans and a critical path.

Three rules:

**Redaction happens on the way in, not on the way out.** A secret that reaches
the ledger is already leaked — the ledger is a file, and files get copied. So
redaction is applied when an event is written, and applied *again* on export as
a second net, because one net is a single point of failure for the worst
outcome here.

**Export cannot fail the run.** Telemetry is diagnostics. A run that succeeded
must not be reported as failed because a trace file could not be written, and a
run that failed must not be masked by an exporter error.

**Causality comes from recorded edges, not inference.** A span's parent is the
node whose artifact it consumed, which the workflow already states. Inferring
parentage from timestamps produces a plausible tree that is sometimes wrong,
and "sometimes wrong" is worse than absent for a debugging aid.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §4

Verifies: REQ-AIDLC-018, REQ-AIDLC-019
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from aidlc.cli.fsutil import atomic_write_text

# Credential shapes redacted wherever they appear. The same list the prompt
# log and context assembler use — one definition, three enforcement points.
SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"sk-[a-zA-Z0-9]{40,}"),
    re.compile(r"sk-ant-[a-zA-Z0-9-]{40,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[a-zA-Z0-9]{36}"),
    re.compile(r"gho_[a-zA-Z0-9]{36}"),
    re.compile(r"glpat-[a-zA-Z0-9_-]{20}"),
    re.compile(r"xox[baprs]-[a-zA-Z0-9-]{10,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
)

# Keys whose *value* is redacted whatever it looks like. A password of
# "hunter2" matches no pattern, and is still a password.
SENSITIVE_KEYS = frozenset({
    "password", "passwd", "secret", "token", "api_key", "apikey",
    "access_key", "private_key", "credential", "credentials", "authorization",
    "auth", "session_token", "refresh_token", "client_secret",
})

REDACTED = "[REDACTED]"


@dataclass(frozen=True)
class Span:
    """One unit of work in a trace."""
    span_id: str
    name: str
    kind: str                    # "run" | "node" | "attempt"
    start_seq: int
    end_seq: int
    parent_id: str = ""
    status: str = "unset"        # "ok" | "error" | "unset"
    attributes: dict[str, Any] = field(default_factory=dict)
    started_at: str = ""
    ended_at: str = ""

    @property
    def duration_seconds(self) -> float | None:
        """Wall-clock duration, or None when it cannot be computed.

        `None` rather than 0.0: a span with no recorded end has an *unknown*
        duration, and reporting zero would quietly understate every aggregate
        that includes it.
        """
        if not self.started_at or not self.ended_at:
            return None
        try:
            start = datetime.fromisoformat(self.started_at)
            end = datetime.fromisoformat(self.ended_at)
        except ValueError:
            return None
        return (end - start).total_seconds()

    def to_dict(self) -> dict[str, Any]:
        return {
            "span_id": self.span_id, "parent_id": self.parent_id,
            "name": self.name, "kind": self.kind, "status": self.status,
            "start_seq": self.start_seq, "end_seq": self.end_seq,
            "started_at": self.started_at, "ended_at": self.ended_at,
            "duration_seconds": self.duration_seconds,
            "attributes": self.attributes,
        }


@dataclass(frozen=True)
class Trace:
    run_id: str
    spans: tuple[Span, ...]

    def span(self, span_id: str) -> Span | None:
        for span in self.spans:
            if span.span_id == span_id:
                return span
        return None

    def children(self, span_id: str) -> tuple[Span, ...]:
        return tuple(s for s in self.spans if s.parent_id == span_id)

    def to_dict(self) -> dict[str, Any]:
        return {"run_id": self.run_id,
                "spans": [s.to_dict() for s in self.spans]}


# ---------------------------------------------------------------------------
# Redaction
# ---------------------------------------------------------------------------


def redact_text(text: str) -> str:
    for pattern in SECRET_PATTERNS:
        text = pattern.sub(REDACTED, text)
    return text


def redact(value: Any) -> Any:
    """Recursively redact a structure.

    Two mechanisms, because each catches what the other misses: pattern
    matching finds a key-shaped string anywhere, and key matching finds a
    value that is secret without looking like one.
    """
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for key, item in value.items():
            if str(key).lower() in SENSITIVE_KEYS:
                out[key] = REDACTED
            else:
                out[key] = redact(item)
        return out
    if isinstance(value, (list, tuple)):
        return [redact(item) for item in value]
    return value


def contains_secret(value: Any) -> bool:
    """Whether anything credential-shaped survives in `value`.

    Used by tests as an assertion of last resort: the point of redaction is
    that this is always False on anything written to disk.
    """
    text = json.dumps(value, default=str)
    return any(p.search(text) for p in SECRET_PATTERNS)


# ---------------------------------------------------------------------------
# Building a trace
# ---------------------------------------------------------------------------

_START_EVENTS = {"run.started": "run", "node.started": "node"}
_END_EVENTS = {
    "run.finished": "run",
    "node.succeeded": "node", "node.failed": "node",
    "node.cancelled": "node", "node.budget_exhausted": "node",
}
_OK_ENDINGS = {"run.finished", "node.succeeded"}


def build(run_id: str, events, workflow=None) -> Trace:
    """Turn a run's events into spans.

    Parentage comes from the workflow's declared edges — a node's parent is
    the run, and its causal predecessors are the nodes whose artifacts it
    consumed. Inferring parentage from timestamps would produce a plausible
    tree that is sometimes wrong, which is worse than absent.
    """
    spans: dict[str, dict[str, Any]] = {}
    order: list[str] = []

    for event in events:
        payload = redact(event.payload if hasattr(event, "payload")
                         else event.get("payload", {}))
        kind = event.type if hasattr(event, "type") else event["type"]
        seq = event.seq if hasattr(event, "seq") else event["seq"]
        ts = event.ts if hasattr(event, "ts") else event.get("ts", "")

        if kind in _START_EVENTS:
            node_id = payload.get("node")
            span_id = f"{run_id}:{node_id}" if node_id else run_id
            if span_id in spans:
                continue           # a retry reuses the span; attempts nest
            spans[span_id] = {
                "span_id": span_id,
                "name": node_id or run_id,
                "kind": _START_EVENTS[kind],
                "parent_id": run_id if node_id else "",
                "start_seq": seq, "end_seq": seq,
                "started_at": ts, "ended_at": "",
                "status": "unset",
                "attributes": {k: v for k, v in payload.items() if k != "node"},
            }
            order.append(span_id)

        elif kind in _END_EVENTS:
            node_id = payload.get("node")
            span_id = f"{run_id}:{node_id}" if node_id else run_id
            span = spans.get(span_id)
            if span is None:
                continue
            span["end_seq"] = seq
            span["ended_at"] = ts
            span["status"] = "ok" if kind in _OK_ENDINGS else "error"
            if payload.get("reason"):
                span["attributes"]["reason"] = payload["reason"]

    if workflow is not None:
        producers = workflow.producers
        for span in spans.values():
            if span["kind"] != "node":
                continue
            node_name = span["name"]
            try:
                node = workflow.node(node_name)
            except KeyError:
                continue
            causes = [producers[a] for a in node.inputs if a in producers]
            if causes:
                span["attributes"]["caused_by"] = causes

    return Trace(run_id, tuple(Span(**spans[s]) for s in order))


def critical_path(trace: Trace, workflow) -> list[str]:
    """The longest chain of node spans by duration.

    The chain that, if shortened, shortens the run. Nodes with unknown
    duration are treated as zero *for path selection only* — including them
    at an invented value would fabricate the answer, and excluding the node
    entirely would break the chain.
    """
    durations = {
        s.name: (s.duration_seconds or 0.0)
        for s in trace.spans if s.kind == "node"
    }
    best_cost: dict[str, float] = {}
    best_path: dict[str, list[str]] = {}

    for node in _topological(workflow):
        own = durations.get(node.id, 0.0)
        predecessors = workflow.dependencies(node.id)
        if not predecessors:
            best_cost[node.id] = own
            best_path[node.id] = [node.id]
            continue
        chosen = max(predecessors, key=lambda p: best_cost.get(p, 0.0))
        best_cost[node.id] = best_cost.get(chosen, 0.0) + own
        best_path[node.id] = [*best_path.get(chosen, []), node.id]

    if not best_cost:
        return []
    terminal = max(best_cost, key=lambda n: best_cost[n])
    return best_path[terminal]


def _topological(workflow):
    """Nodes in dependency order. The graph is already known acyclic."""
    remaining = {n.id: set(workflow.dependencies(n.id)) for n in workflow.nodes}
    out = []
    while remaining:
        ready = sorted(n for n, deps in remaining.items() if not deps)
        if not ready:
            break
        for node_id in ready:
            out.append(workflow.node(node_id))
            del remaining[node_id]
        for deps in remaining.values():
            deps.difference_update(ready)
    return out


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------


def to_otlp(trace: Trace) -> dict[str, Any]:
    """OTLP-shaped JSON.

    Emitted as a document rather than posted: exporting over the network from
    the gate path would make an offline run depend on a collector, and the
    kit's offline guarantee is not negotiable for a diagnostic.
    """
    return {
        "resourceSpans": [{
            "resource": {"attributes": [
                {"key": "service.name", "value": {"stringValue": "aidlc"}},
                {"key": "aidlc.run_id", "value": {"stringValue": trace.run_id}},
            ]},
            "scopeSpans": [{
                "scope": {"name": "aidlc.orchestration"},
                "spans": [
                    {
                        "traceId": trace.run_id,
                        "spanId": span.span_id,
                        "parentSpanId": span.parent_id,
                        "name": span.name,
                        "kind": span.kind,
                        "status": {"code": span.status},
                        "attributes": [
                            {"key": k, "value": {"stringValue": str(v)}}
                            for k, v in sorted(span.attributes.items())
                        ],
                    }
                    for span in trace.spans
                ],
            }],
        }],
    }


def export(trace: Trace, path: Path, *, otlp: bool = False) -> bool:
    """Write a trace. Returns whether it worked; never raises.

    Telemetry is diagnostics. A run that succeeded must not be reported as
    failed because a trace file could not be written, and a run that failed
    must not be masked by an exporter error.

    Redaction runs again here as a second net. One net is a single point of
    failure for the worst outcome this module has.
    """
    payload = to_otlp(trace) if otlp else trace.to_dict()
    payload = redact(payload)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(path, json.dumps(payload, indent=2, sort_keys=True),
                        encoding="utf-8")
    except (OSError, TypeError, ValueError):
        return False
    return True


__all__ = [
    "REDACTED", "SECRET_PATTERNS", "SENSITIVE_KEYS",
    "Span", "Trace",
    "build", "contains_secret", "critical_path", "export", "redact",
    "redact_text", "to_otlp",
]
