"""Approval gates — completing a `kind: gate` node from the record (Task 85).

A gate is a human decision in the graph. No agent runs it, so nothing
"executes" it: once a human has approved it (`approval.granted`) and its
inputs exist, it is completed here, by whichever process notices first —
`aidlc run approve` itself, the AIDLC runner planning its next tick, or the
claude-code engine's settlement and resume. Every path calls the same
function, so the record is the same whoever wrote it:

    artifact.written   the approval artifact (`approval_value`), once
    gate.passed        the gate -> succeeded, with the approver; no attempt

Both events carry idempotency keys, so two processes noticing the same gate
record it once. The approval artifact is a pure function of the gate — never
of who approved it or when — because the compiled Workflow script publishes
the same value from its own state and the two engines must agree on it. Who
approved, and why, is on `approval.granted` and `gate.passed`.

A pause (Task 113) completes the same way once a human answered it
(`question.answered`): its one artifact is the answer with the question
it answers (`answer_value`), and the event is `pause.passed`.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §3, §2.4,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.9.7

Verifies: REQ-AIDLC-012, REQ-AIDLC-017, REQ-AIDLC-022
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from aidlc.cli.orchestration import artifacts as art
from aidlc.cli.orchestration import ledger as led
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.schema import Node, Workflow


def approval_value(node: Node) -> dict[str, Any]:
    """The artifact a passed gate publishes. Identical in both engines."""
    return {"approval": node.approval, "approved": True, "gate": node.id}


def answer_value(node: Node, question: Any, choice: str) -> dict[str, Any]:
    """The artifact an answered pause publishes. Identical in both engines:
    the compiled script builds it from the same question artifact."""
    asked = question if isinstance(question, dict) else {}
    options = asked.get("options")
    text = asked.get("question")
    return {"choice": choice, "node": node.id,
            "options": list(options) if isinstance(options, list) else [],
            "question": text if isinstance(text, str) else ""}


def question_problem(value: Any) -> str | None:
    """Why a pause's input cannot be put to a human, or None."""
    if not isinstance(value, dict):
        return "its input is not a JSON object with `question` and `options`"
    text, options = value.get("question"), value.get("options")
    if not isinstance(text, str) or not text.strip():
        return "its input has no `question` text"
    if not isinstance(options, list) or not options or not all(
            isinstance(o, str) and o.strip() for o in options):
        return "its input's `options` is not a non-empty list of strings"
    if len(set(options)) != len(options):
        return "its input's `options` repeat"
    return None


def read_question(root: Path, run_id: str, node: Node, *,
                  store: art.ArtifactStore | None = None) -> Any:
    """The parsed value of a pause's input artifact, or None."""
    store = store or art.store_for(root, run_id)
    ref = store.latest(node.inputs[0]) if node.inputs else None
    if ref is None:
        return None
    try:
        return json.loads(store.read_text(ref))
    except (art.ArtifactError, ValueError):
        return None


def _canonical(value: Any) -> str:
    # harness_run.canonical, without importing it (it imports this module).
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False)


def passable(workflow: Workflow, status: st.RunStatus) -> list[str]:
    """Approved gates whose inputs exist and which have not passed, in
    declaration order."""
    if status.terminal:
        return []
    out: list[str] = []
    for node in workflow.nodes:
        current = status.nodes[node.id]
        if (node.runs_no_agent and current.approved and not current.terminal
                and all(name in status.artifacts for name in node.inputs)):
            out.append(node.id)
    return out


def _grant(ledger: led.Ledger, run_id: str, node_id: str,
           kind: str = "approval.granted") -> dict[str, Any]:
    for event in ledger.events_of_type(run_id, (kind,)):
        if event.payload.get("node") == node_id:
            return dict(event.payload)
    return {}


def pass_ready_gates(ledger: led.Ledger, root: Path, run_id: str,
                     workflow: Workflow, *, actor: str,
                     store: art.ArtifactStore | None = None) -> list[str]:
    """Pass every approved gate whose inputs exist; return their ids.

    Repeats until nothing changes, so a gate whose input is another gate's
    approval passes in the same call. The store locks its own index across
    processes, so this may run beside runner threads and hook processes.
    """
    store = store or art.store_for(root, run_id)
    passed: list[str] = []
    while True:
        status = st.fold(st.start_run(workflow, run_id),
                         [e.to_dict() for e in ledger.events(run_id)])
        ready = [n for n in passable(workflow, status) if n not in passed]
        if not ready:
            return passed
        for node_id in ready:
            _pass(ledger, root, run_id, workflow.node(node_id), store, actor)
            passed.append(node_id)


def _pass(ledger: led.Ledger, root: Path, run_id: str, node: Node,
          store: art.ArtifactStore, actor: str) -> None:
    answer = _grant(ledger, run_id, node.id, "question.answered") \
        if node.is_pause else {}
    value = (answer_value(node, read_question(root, run_id, node, store=store),
                          str(answer.get("choice") or ""))
             if node.is_pause else approval_value(node))
    for name in node.outputs:
        key = f"artifact:{run_id}:{node.id}:{name}"
        if ledger.has_key(run_id, key):
            continue
        ref = store.write(name, _canonical(value), type="json", producer=node.id)
        blob = store.blobs / ref.digest
        try:
            path = blob.relative_to(root).as_posix()
        except ValueError:
            path = blob.as_posix()
        _append(ledger, run_id, "artifact.written",
                {"node": node.id, "name": name, "digest": ref.digest,
                 "path": path, "type": ref.type, "size": ref.size,
                 "version": ref.version, "actor": actor}, node.id, key)
    if node.is_pause:
        _append(ledger, run_id, "pause.passed",
                {"node": node.id, "choice": str(answer.get("choice") or ""),
                 "answerer": str(answer.get("actor") or ""), "actor": actor},
                node.id, f"pause:passed:{node.id}")
        return
    grant = _grant(ledger, run_id, node.id)
    _append(ledger, run_id, "gate.passed",
            {"node": node.id, "approval": node.approval,
             "approver": str(grant.get("approver") or ""),
             "reason": str(grant.get("reason") or ""), "actor": actor},
            node.id, f"gate:passed:{node.id}")


def _append(ledger: led.Ledger, run_id: str, event_type: str,
            payload: dict[str, Any], node_id: str, key: str) -> None:
    try:
        ledger.append(run_id, event_type, payload, node_id=node_id,
                      idempotency_key=key)
    except led.LedgerError:
        if not ledger.has_key(run_id, key):
            raise


__all__ = ["answer_value", "approval_value", "pass_ready_gates", "passable",
           "question_problem", "read_question"]
