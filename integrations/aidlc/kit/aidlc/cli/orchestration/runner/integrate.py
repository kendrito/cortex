"""After an attempt — verify and apply its writes, publish, settle, repair.

A writer's change is checked against its declared scope before it is
applied to the integration checkout: a write outside it fails the node and
keeps the workspace as evidence. A succeeded node's outputs are stored by
content and handed to their consumers through the ledger; a failed one is
retried, or its failure goes back to the node that can fix it.

**A failure goes back to the node that can fix it** (Runtime LLD §8). A
failed verifier routes its failure to the producer of what it checked, with
the failure attached; the verifier waits for the repaired output. A repair
attempt may not write test paths unless the task carries a
`## Test Modification:` block — a loop that can edit its own oracle
terminates for the wrong reason.

**An integrated change is committed under the run's task** (Task 134). One
rule, `integration_subject`, names every integration commit on both
engines — this runner's and the claude-code engine's policy hook
(`harness_run.integration_subject` calls it): a run with a task commits
`Task NN: <workflow> <node> attempt <n> (run <run>)`, the prefix built
from `[identifiers].commit_prefix`; a run without one, or started
`--allow-ungated`, keeps `aidlc: <run> <node> attempt <n>`, which no gate
exempts.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §5, §6, §8

Verifies: REQ-AIDLC-015, REQ-AIDLC-017
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.executors.base import InvocationResult
from aidlc.cli.orchestration import ownership as own
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration import workspaces as ws
from aidlc.cli.orchestration.runner.budget import BudgetMixin
from aidlc.cli.orchestration.runner.workspace import WorkspaceMixin, _Refusal
from aidlc.cli.orchestration.schema import Node

# Paths a repair attempt may not write (Runtime LLD §8) unless the task
# carries a `## Test Modification:` block. Broad on purpose: a test the
# repair loop can reach is an oracle it can edit.
TEST_PATHS: tuple[str, ...] = (
    "tests/**", "test/**", "**/tests/**", "**/test/**",
    "test_*.py", "**/test_*.py", "*_test.py", "**/*_test.py",
    "*.test.*", "**/*.test.*", "*.spec.*", "**/*.spec.*",
)
TEST_MODIFICATION_HEADING = "## Test Modification:"


def allows_test_modification(task: Path | None) -> bool:
    """Whether `task` carries a `## Test Modification:` block.

    The block is the recorded, reviewable decision that a test itself was
    wrong; without it a repair attempt may not touch tests.
    """
    if task is None:
        return False
    try:
        text = Path(task).read_text(encoding="utf-8")
    except OSError:
        return False
    return any(line.strip().startswith(TEST_MODIFICATION_HEADING)
               for line in text.splitlines())


# ---------------------------------------------------------------------------
# The integration commit's subject — both engines (Tasks 131, 134;
# Runtime LLD §6, Harness LLD §2.9.8)
# ---------------------------------------------------------------------------

_TASK_FILE_RE = re.compile(r"^task-(\d+)-")
_ESCAPED_RE = re.compile(r"\\([^0-9A-Za-z])")


def _requested(events: Iterable[Any]) -> dict[str, Any]:
    """The run's `run.requested` payload ({} when it has none). An event
    is a ledger `Event` or its dict form."""
    for event in events:
        kind = event.type if hasattr(event, "type") else event.get("type")
        if kind == "run.requested":
            payload = event.payload if hasattr(event, "payload") \
                else event.get("payload")
            return dict(payload or {})
    return {}


def run_task(events: Iterable[Any]) -> int | None:
    """The task a run integrates under, from its `run.requested`.

    `run start --task` records the task file it resolved (`task-NN-*.md`),
    or the value as given when no design precondition resolved it, so a
    bare number counts too. None for a run without a task, and for an
    ungated run (ADR-008 decision 5): started without an approved task, its
    work is a human's to commit. Both engines record the same request.
    """
    req = _requested(events)
    if req.get("ungated"):
        return None
    value = str(req.get("task") or "").strip()
    if value.isdigit():
        return int(value)
    found = _TASK_FILE_RE.match(re.split(r"[\\/]", value)[-1])
    return int(found.group(1)) if found else None


def task_prefix(cfg: dict, task_id: int) -> str:
    """`[identifiers].commit_prefix` as the text a commit of `task_id`
    starts with.

    Read as `review_scope.subject_pattern` reads it: the first `\\d+` is the
    task number. The prefix is a regular expression, so a leading `^` is
    dropped and an escaped character (`\\[`) stands for itself. A prefix
    with no `\\d+`, one whose text that pattern does not match (an
    alternation, a class), or one that is no pattern at all falls back to
    the default `Task NN:`. Never raises: the hook builds it at close.
    """
    from aidlc.cli.review_scope import subject_pattern

    ids = cfg.get("identifiers")
    prefix = str((ids if isinstance(ids, dict) else {}).get("commit_prefix") or "")
    if r"\d+" in prefix:
        text = prefix.replace(r"\d+", str(task_id), 1).removeprefix("^")
        text = _ESCAPED_RE.sub(r"\1", text)
        try:
            if subject_pattern(cfg, task_id).match(text):
                return text
        except re.error:
            pass              # not a pattern: the default, as below
    return f"Task {task_id}:"


def integration_subject(root: Path, events: Iterable[Any], *, run_id: str,
                        workflow_id: str, node_id: str, attempt: int) -> str:
    """The subject of the commit that integrates a writer's attempt, on
    either engine.

    A run with a task commits under it, so its integration branch merges
    under the commit convention with every attempt kept:
    `Task NN: <workflow> <node> attempt <n> (run <run>)`. A run without
    one keeps `aidlc: <run> <node> attempt <n>`; `aidlc:` is exempt
    nowhere, so a project merging it squashes or recommits it (maintainer
    decision, Task 131, for both engines). `events` are the run's, or at
    least its `run.requested`.
    """
    task_id = run_task(events)
    if task_id is None:
        return f"aidlc: {run_id} {node_id} attempt {attempt}"
    from aidlc.cli import config as cfg_mod

    try:
        cfg = cfg_mod.resolved(root)
    except (cfg_mod.ConfigError, OSError):
        cfg = {}          # the default prefix, as subject_pattern's
    return (f"{task_prefix(cfg, task_id).rstrip()} {workflow_id} {node_id} "
            f"attempt {attempt} (run {run_id})")


class IntegrateMixin(WorkspaceMixin, BudgetMixin):
    """Verify and integrate writes, publish outputs, settle or repair."""

    _store_lock: threading.RLock
    _repair_lock: threading.Lock

    def _integrate(self, node: Node, spec: AgentSpec, attempt: int,
                   workspace: ws.Workspace, *, repair: bool = False) -> None:
        """Verify what the worker changed, then apply it. Or refuse.

        A write outside the declared scope fails the node and keeps the
        workspace: the workspace is the evidence, and integrating a change
        nobody authorized is the outcome the scope existed to prevent. On a
        repair attempt, test paths are outside it too unless the task says
        otherwise (Runtime LLD §8).
        """
        with self._git_lock:
            started = time.perf_counter()
            changed = ws.changed_paths(workspace)

            if repair and not allows_test_modification(self.task):
                tests = [path for path in changed
                         if own.covers(TEST_PATHS, path)]
                for path in tests:
                    self._deny(node.id, attempt, "write-file", path,
                               "repair-test-path",
                               "a repair attempt may not modify tests "
                               "unless the task carries a "
                               f"`{TEST_MODIFICATION_HEADING}` block")
                if tests:
                    raise _Refusal(
                        f"policy: a repair attempt modified tests "
                        f"({', '.join(tests)}) without a "
                        f"`{TEST_MODIFICATION_HEADING}` block; workspace "
                        f"kept at {workspace.path}", "policy")

            violations = own.verify_writes(node.write_scope, changed,
                                           deny=spec.permissions.deny)
            if violations:
                for violation in violations:
                    self._deny(node.id, attempt, "write-file", violation.path,
                               violation.rule or violation.reason,
                               violation.reason)
                paths = ", ".join(v.path for v in violations)
                raise _Refusal(
                    f"policy: wrote outside its scope ({paths}); workspace "
                    f"kept at {workspace.path}", "policy")

            # Task 134: a run with a task commits under it — the attempt's
            # workspace commit and its integration commit alike.
            subject = integration_subject(
                self.root,
                self.ledger.events_of_type(self.run_id, ("run.requested",)),
                run_id=self.run_id, workflow_id=self.workflow.id,
                node_id=node.id, attempt=attempt)
            integration = self._integration_workspace()
            applied = ws.integrate(integration.path, workspace,
                                   integration_branch=integration.branch,
                                   subject=subject)
            if not applied.applied:
                raise _Refusal(
                    f"integration conflict in {', '.join(applied.conflicts)}; "
                    f"workspace kept at {workspace.path}. {applied.detail}",
                    "permanent")
            commit = ws.commit_all(integration, subject)
            # The work is integrated from here on. A checkout Windows will
            # not let go of yet must not fail the node — a retry would apply
            # the same change twice — so a failed removal is recorded.
            kept = ""
            try:
                ws.remove(self.root, self.run_root, workspace)
            except ws.WorkspaceError as exc:
                kept = str(exc)
            self._record("workspace.integrated",
                         {"node": node.id, "changed": list(applied.changed),
                          "commit": commit, "branch": integration.branch,
                          "kept": kept,
                          "seconds": round(time.perf_counter() - started, 3)},
                         node_id=node.id, attempt=attempt)

    # -- settling ----------------------------------------------------------

    def _settle(self, node, admission: sch.Admission,
                result: InvocationResult, status: st.RunStatus,
                spent: dict[str, int | None]) -> st.RunStatus:
        node_id = node.id

        if result.ok:
            refs: dict[str, str] = {}
            for name in node.outputs:
                status, digest = self._publish(node_id, name, result, status)
                refs[name] = digest
            self._hand_off(node, refs)
            for message in self.mailbox.inbox(node_id):
                self.mailbox.acknowledge(message.id, node_id)
            payload: dict[str, Any] = {"node": node_id, "usage": spent}
            if result.session_id:
                payload["session_id"] = result.session_id
            return self._apply("node.succeeded", payload, status,
                               node_id=node_id, attempt=admission.attempt)

        reason = result.detail or result.reason
        return self._fail(node, admission, status, reason,
                          explicit="transient" if result.retryable else None,
                          usage=spent)

    def _publish(self, node_id: str, name: str, result: InvocationResult,
                 status: st.RunStatus) -> tuple[st.RunStatus, str]:
        """Store one output by content and record it exactly once.

        The key names the output, not the bytes: two nodes producing the
        same bytes are two artifacts, and a resumed run that already
        recorded this one must not store a second version of it. A repaired
        output is a new version, so the repair round is part of its key.
        """
        key = f"artifact:{self.run_id}:{node_id}:{name}"
        repairs = status.nodes[node_id].repairs
        if repairs:
            key += f":repair-{repairs}"
        if self.ledger.has_key(self.run_id, key):
            return self.status(), status.artifacts.get(name, "")

        content, kind = _output_for(name, result)
        with self._store_lock:
            ref = self.store.write(name, content, type=kind, producer=node_id)
        blob = (self.store.blobs / ref.digest)
        status = self._apply(
            "artifact.written",
            {"node": node_id, "name": name, "digest": ref.digest,
             "path": _relative(blob, self.root), "type": ref.type,
             "size": ref.size, "version": ref.version},
            status, node_id=node_id, idempotency_key=key)
        return status, ref.digest

    def _hand_off(self, node: Node, digests: dict[str, str]) -> None:
        """Tell each consumer its input exists — through the ledger.

        A sink node's result goes to the orchestrator: it is the run's
        output, and a result nobody was told about is one nobody reads.
        """
        if not node.outputs:
            return
        consumers = [n.id for n in self.workflow.nodes
                     if set(node.outputs) & set(n.inputs)]
        for recipient in consumers or ["orchestrator"]:
            wanted = (tuple(o for o in node.outputs
                            if o in self.workflow.node(recipient).inputs)
                      if recipient != "orchestrator" else node.outputs)
            self.mailbox.send(
                node.id, recipient, "handoff",
                f"{node.id} produced {', '.join(wanted)}",
                artifacts=wanted,
                body={"digests": {n: digests.get(n, "") for n in wanted}})

    def _fail(self, node, admission: sch.Admission, status: st.RunStatus,
              reason: str, *, explicit=None,
              usage: dict[str, int | None] | None = None) -> st.RunStatus:
        node_id = node.id
        payload: dict[str, Any] = {"node": node_id, "reason": reason}
        if usage:
            payload["usage"] = usage
        status = self._apply("node.failed", payload, status,
                             node_id=node_id, attempt=admission.attempt)

        failure_class = sch.classify(reason, explicit=explicit)
        producer = sch.repair_target(self.workflow, node_id)
        if producer and failure_class in sch.REPAIRABLE:
            return self._route_repair(node_id, producer, admission, status,
                                      reason, failure_class)

        decision = sch.should_retry(self.workflow, status, node_id, reason,
                                    explicit=explicit)
        if decision.retry:
            self._backoff(node_id, decision.delay_seconds)
            return self._apply(
                "node.retrying",
                {"node": node_id, "reason": decision.reason,
                 "delay_seconds": decision.delay_seconds},
                status, node_id=node_id)

        attempts_ran_out = (decision.failure_class in sch.RETRYABLE
                            and status.nodes[node_id].attempt_count
                            >= self.workflow.budget("max_attempts_per_node",
                                                    node_id))
        return self._exhaust(node_id, status, decision.reason, reason,
                             attempts_ran_out=attempts_ran_out)

    def _route_repair(self, verifier: str, producer: str,
                      admission: sch.Admission, status: st.RunStatus,
                      reason: str, failure_class: str) -> st.RunStatus:
        """Send a verifier's failure to the producer of what it verified.

        Serialized, and decided on a fresh fold: two verifiers of one
        producer may fail at once, and only one of them may reopen it. The
        other simply waits for the repaired output like the first.
        """
        with self._repair_lock:
            fresh = self.status()
            decision = sch.should_repair(self.workflow, fresh, verifier,
                                         producer)
            if not decision.retry:
                return self._exhaust(verifier, status, decision.reason,
                                     reason, attempts_ran_out=True)
            if fresh.nodes[producer].state == "succeeded":
                failure = {"node": verifier, "attempt": admission.attempt,
                           "reason": reason, "failure_class": failure_class}
                status = self._apply(
                    "node.repair_requested",
                    {"node": producer, "verifier": verifier,
                     "failure": failure, "reason": decision.reason},
                    status, node_id=producer)
            return self._apply(
                "node.retrying",
                {"node": verifier,
                 "reason": f"waiting for {producer} to repair: "
                           f"{decision.reason}",
                 "delay_seconds": 0},
                status, node_id=verifier)

    def _exhaust(self, node_id: str, status: st.RunStatus, why: str,
                 last_failure: str, *, attempts_ran_out: bool) -> st.RunStatus:
        """End a node with its last failure attached (Runtime LLD §8)."""
        status = self._apply(
            "node.budget_exhausted",
            {"node": node_id,
             "reason": f"{why}; last failure: {last_failure}"
                       if last_failure else why,
             "last_failure": last_failure},
            status, node_id=node_id)
        if attempts_ran_out:
            self._record("budget.exhausted",
                         {"scope": "node", "node": node_id,
                          "budget": "max_attempts_per_node",
                          "observed": status.nodes[node_id].attempt_count,
                          "ceiling": self.workflow.budget(
                              "max_attempts_per_node", node_id),
                          "reason": why, "last_failure": last_failure},
                         node_id=node_id)
        return status


def _output_for(name: str, result: InvocationResult) -> tuple[str, str]:
    """The bytes to store for output `name`, and their artifact type.

    A structured result keyed by output name gives each output its own
    value; otherwise every output of the node is the node's result.
    """
    if result.structured is not None:
        value = (result.structured[name]
                 if isinstance(result.structured, dict)
                 and name in result.structured
                 else result.structured)
        return json.dumps(value, indent=2, sort_keys=True), "json"
    return result.output, "text"


def _relative(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.as_posix()
