"""What the hook records after a call, and how an attempt is closed.

PostToolUse records `file.written` and `message.sent`, and from the main
session's own `Agent` result either a background launch (`agent.launched`)
or a terminal result that closes the node. SubagentStop closes the agent's
attempt from its final message; Stop records a checkpoint and fails each
launched agent that ended unobserved. Closing a compiled-workflow attempt
checks its receipt and, on harness worktrees, integrates a writer's change
or checks a reader's checkout — under the write-scope rules the runner
applies — before the outcome is recorded.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.8, §2.9

Verifies: REQ-AIDLC-014, REQ-AIDLC-015, REQ-AIDLC-031
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from aidlc.cli.commands.hook.correlate import Binding, CorrelateMixin
from aidlc.cli.commands.hook.payload import (
    AGENT_LAUNCHED,
    AGENT_TERMINAL,
    HOOK_ACTOR,
    UNOBSERVED_END,
    _int,
    _json_object,
)
from aidlc.cli.commands.hook.transcript import (
    _digest,
    _file_digest,
    _locate_transcript,
    _transcript_path,
    _transcript_tail,
)

_SUCCESS = frozenset({"succeeded", "success", "completed", "complete", "ok",
                      "passed", "pass"})
_FAILURE = frozenset({"failed", "failure", "error", "blocked"})
NO_RESULT = "schema: no NODE_RESULT in the agent's final output"


def node_outcome(text: str, status: Any, structured: Any) -> tuple[str, str]:
    """("succeeded" | "failed", reason) from an agent's NODE_RESULT.

    The result is read from the schema-bound structured output when the
    transcript has one, else from the final message. No readable result is
    a failure with reason `schema` (Harness LLD §4) — a node whose result
    nobody can read did not demonstrably succeed.
    """
    if status not in (None, "completed"):
        return "failed", f"agent ended with status {status!r}"
    result = structured if isinstance(structured, dict) else _json_object(text)
    if not isinstance(result, dict):
        return "failed", NO_RESULT
    value = str(result.get("status", "")).strip().lower()
    if value in _SUCCESS:
        return "succeeded", ""
    if value in _FAILURE:
        detail = result.get("failure") or result.get("reason") \
            or result.get("summary") or "the node reported failure"
        return "failed", str(detail)[:500]
    return "failed", f"schema: NODE_RESULT status {value!r} is not recognized"


class RespondMixin(CorrelateMixin):
    """Record what agents did, and close their attempts."""

    # -- PostToolUse --------------------------------------------------------

    def post_tool_use(self) -> int:
        from aidlc.cli.orchestration import harness_policy as hp

        tool = self.payload.get("tool_name")
        tool_input = self.payload.get("tool_input") or {}
        agent_id = self.payload.get("agent_id")
        if agent_id is None:
            if tool in hp.SPAWN_TOOLS:
                self._close_from_agent_result()
            return 0
        binding = self.binding_for(str(agent_id))
        if binding is None or not isinstance(tool_input, dict):
            return 0
        if tool in hp.WRITE_TOOLS:
            self._record_write(str(agent_id), binding, tool, tool_input)
        elif tool == "SendMessage":
            self._record_message(str(agent_id), binding, tool_input)
        return 0

    def _record_write(self, agent_id: str, binding: Binding, tool: str,
                      tool_input: dict) -> None:
        from aidlc.cli.orchestration import harness_policy as hp

        target = tool_input.get(hp.WRITE_TOOLS[tool])
        workspace = hp.workspace_for(self.project, self.payload.get("cwd"))
        try:
            forms = hp.relative_forms(target, workspace,
                                      self.payload.get("cwd"), for_write=True)
        except hp.PathRefused:
            return
        written = Path(str(target))
        if not written.is_absolute() and self.payload.get("cwd"):
            written = Path(str(self.payload["cwd"])) / written
        self.append("file.written",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "agent": agent_id, "tool": tool, "path": forms[-1],
                     "digest": _file_digest(written)},
                    node_id=binding.node_id, attempt=binding.attempt)

    def _record_message(self, agent_id: str, binding: Binding,
                        tool_input: dict) -> None:
        from aidlc.cli.orchestration import harness_policy as hp
        from aidlc.cli.orchestration import mailbox as mb

        recipient = hp.message_recipient(tool_input) or ""
        body = json.dumps(tool_input, sort_keys=True, default=str)
        summary = str(tool_input.get("summary") or "")[:200]
        tool_use = str(self.payload.get("tool_use_id") or "")
        mid = mb.message_id(self.run_id, binding.node_id, recipient,
                            "notice", tool_use or summary, 0)
        # Mailbox-shaped, so `Mailbox` reads it like any other message. The
        # body is a digest: the content went to the recipient, not the log.
        self.append("message.sent",
                    {"id": mid, "sender": binding.node_id,
                     "recipient": recipient, "kind": "notice",
                     "summary": summary, "artifacts": [],
                     "body": {"digest": _digest(body.encode("utf-8")),
                              "bytes": len(body), "harness_agent": agent_id,
                              "tool_use_id": tool_use},
                     "correlation_id": mid, "causation_id": "",
                     "sensitivity": "normal", "delivery": "pending"},
                    node_id=binding.node_id, attempt=binding.attempt,
                    key=f"message:{mid}")

    def _close_from_agent_result(self) -> None:
        """The main session's own Agent/Task spawn (Harness LLD §2.8.8).

        A background launch (2.1.286) binds and starts the attempt and
        records `agent.launched`, but never closes it: the agent is still
        running. Only a terminal (`completed`) foreground result closes it,
        as on 2.1.92. Any other status is no completion signal at all.
        """
        from aidlc.cli.orchestration import harness_policy as hp

        response = self.payload.get("tool_response")
        tool_input = self.payload.get("tool_input") or {}
        if not isinstance(response, dict) or not isinstance(tool_input, dict):
            return
        agent_id = response.get("agentId")
        if not isinstance(agent_id, str) or not hp.AGENT_ID_RE.match(agent_id):
            return
        status = response.get("status")
        launched = response.get("isAsync") is True or status == AGENT_LAUNCHED
        if not launched and status != AGENT_TERMINAL:
            return              # neither a launch nor a result: nothing to do
        agent_type = response.get("agentType") or tool_input.get("subagent_type")
        header = hp.parse_header(tool_input.get("prompt"))
        binding = self.binding_for(agent_id)
        if binding is None:
            # An agent that made no tool call was never bound; the parent's
            # prompt carries the same header its transcript would have.
            if header is None or header.run_id != self.run_id:
                return
            binding, why = self.bind(
                agent_id, agent_type, header.node_id, header.attempt,
                "agent-launch" if launched else "agent-result")
            if binding is None:
                from aidlc.cli.orchestration import harness_run as hr

                if why.startswith(hr.INPUTS_NOT_READY):
                    # Task 135: refused like a tool call of that attempt,
                    # and on the record the same way; nothing is closed.
                    verdict = self._unready_verdict(
                        self.payload.get("tool_name"), tool_input, why)
                    self.append("policy.denied",
                                {"agent": agent_id, "agent_type": agent_type,
                                 "node": header.node_id,
                                 "attempt": header.attempt,
                                 "source": "claude-code-hook",
                                 **verdict.to_payload()},
                                node_id=header.node_id, attempt=header.attempt)
                return
        elif launched and (header is None or (
                header.run_id, header.node_id, header.attempt)
                != (self.run_id, binding.node_id, binding.attempt)):
            return              # a launch naming another attempt: ignored
        if self.ensure_started(binding, agent_id, agent_type):
            return
        if launched:
            self._record_launch(agent_id, agent_type, binding, header)
            return
        text = "\n".join(
            str(block.get("text", "")) for block in response.get("content") or []
            if isinstance(block, dict) and block.get("type") == "text")
        raw_usage = response.get("usage")
        usage: dict = raw_usage if isinstance(raw_usage, dict) else {}
        self._close(agent_id, binding, text=text,
                    status=response.get("status"), structured=None,
                    source="agent-result")
        self._usage(agent_id, binding, {
            "tokens": _int(response.get("totalTokens")),
            "tool_calls": _int(response.get("totalToolUseCount")),
            "duration_ms": _int(response.get("totalDurationMs")),
            "input_tokens": _int(usage.get("input_tokens")),
            "output_tokens": _int(usage.get("output_tokens")),
        }, "agent-result")

    def _record_launch(self, agent_id: str, agent_type: Any,
                       binding: Binding, header) -> None:
        """Record that the main session launched this bound agent in the
        background (`agent.launched`), which makes it — and only it —
        eligible for the Stop sweep (`_close_unobserved_ends`).

        Recorded only when the launch names exactly the attempt the agent
        is bound to (the parent's prompt header), the node's routed agent
        type, and the session that launched it: a launch event for another
        agent, node, run, or type records nothing.
        """
        from aidlc.cli.orchestration import harness_policy as hp

        session = self.payload.get("session_id")
        if header is None or (header.run_id, header.node_id, header.attempt) \
                != (self.run_id, binding.node_id, binding.attempt):
            return              # re-checked here: this method is the gate
        if not isinstance(session, str) or not session:
            return
        try:
            expected = hp.AGENT_TYPE_PREFIX + self.routed_spec_id(binding.node_id)
        except Exception:
            return
        if agent_type != expected:
            return
        self.append("agent.launched",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "agent": agent_id, "agent_type": agent_type,
                     "session_id": session, "background": True,
                     "tool_use_id": str(self.payload.get("tool_use_id") or ""),
                     "actor": HOOK_ACTOR},
                    node_id=binding.node_id, attempt=binding.attempt,
                    key=f"hook:launched:{agent_id}")

    # -- SubagentStart / SubagentStop / Stop --------------------------------

    def subagent_start(self) -> int:
        agent_id = self.payload.get("agent_id")
        if not isinstance(agent_id, str):
            return 0
        self.append("agent.pending",
                    {"agent": agent_id,
                     "agent_type": self.payload.get("agent_type"),
                     "cwd": self.payload.get("cwd")},
                    key=f"hook:pending:{agent_id}")
        return 0

    def subagent_stop(self) -> int:
        agent_id = self.payload.get("agent_id")
        if not isinstance(agent_id, str):
            return 0
        binding = self.binding_for(agent_id)
        if binding is None:
            return 0
        path = _transcript_path(self.payload.get("agent_transcript_path")) \
            or _locate_transcript(self.payload, agent_id)[0]
        structured, usage = _transcript_tail(path) if path else (None, {})
        self._close(agent_id, binding,
                    text=str(self.payload.get("last_assistant_message") or ""),
                    status="completed", structured=structured,
                    source="subagent-stop")
        if usage:
            self._usage(agent_id, binding, usage, "subagent-transcript")
        return 0

    def stop(self) -> int:
        self._close_unobserved_ends()
        result = _json_object(str(self.payload.get("last_assistant_message") or ""))
        if (isinstance(result, dict)
                and result.get("state") in ("awaiting_approval", "awaiting_answer")
                and isinstance(result.get("node"), str)
                and result["node"] in self.status().nodes):
            payload = {"node": result["node"], "state": result["state"]}
            payload.update(self._harness_run(result))
            self.append("run.checkpointed", payload,
                        node_id=result["node"],
                        key=f"hook:checkpoint:{result['node']}:"
                            f"{self.status().seq}")
        elif isinstance(result, dict) and result.get("state") == "stopped" \
                and self._harness_run(result):
            # Task 76: a compiled run that stopped still needs its harness
            # run id to be resumed from the harness's cache.
            self.append("run.checkpointed",
                        {"state": "stopped", **self._harness_run(result)},
                        key=f"hook:checkpoint:stopped:{self.status().seq}")
        return 0

    def _close_unobserved_ends(self) -> None:
        """Fail each launched agent that ended without a SubagentStop
        (Task 89, Harness LLD §2.8.8).

        2.1.286 fires no SubagentStop for a background agent cut off by
        `maxTurns`, and its launch-time PostToolUse carries no result. The
        main session's Stop lists its live background tasks
        (`background_tasks`; recorded by probe_background_end: listed while
        running, gone once it ended). An attempt the hook launched from this
        session (`agent.launched`), still running, whose agent that list no
        longer names, ended unobserved: it is closed as **failed**
        (`unobserved_end`), never as succeeded — its result was never seen.

        Nothing is done without positive evidence: a Stop from a subagent,
        a payload without a well-formed `background_tasks` list or a
        `session_id`, or a run that is already over.
        """
        if self.payload.get("agent_id") is not None:
            return
        tasks = self.payload.get("background_tasks")
        session = self.payload.get("session_id")
        if not isinstance(tasks, list) or not isinstance(session, str) \
                or not session:
            return
        live: set[str] = set()
        for task in tasks:
            if not isinstance(task, dict) or not isinstance(task.get("id"), str):
                return          # a list we cannot read proves nothing
            live.add(task["id"])
        if self.status().terminal:
            return
        for event in self.ledger.events_of_type(self.run_id,
                                                ("agent.launched",)):
            launch = event.payload
            agent = launch.get("agent")
            if launch.get("session_id") != session or not isinstance(agent, str) \
                    or agent in live:
                continue
            binding = self.binding_for(agent)
            if binding is None or (binding.node_id, binding.attempt) != \
                    (launch.get("node"), launch.get("attempt")):
                continue
            path = _locate_transcript(self.payload, agent)[0]
            usage = _transcript_tail(path)[1] if path else {}
            closed = self._close(
                agent, binding, text="", status=None, structured=None,
                source="unobserved-end",
                failure=(f"{UNOBSERVED_END}: the agent left the session's "
                         "background tasks without a SubagentStop (a maxTurns "
                         "cut-off on Claude Code 2.1.286); its result was "
                         "never observed"))
            if closed and usage:
                self._usage(agent, binding, usage, "subagent-transcript")

    def _harness_run(self, result: dict) -> dict:
        """{"harness_run": id} when the run skill's closing JSON names this
        run and a well-formed Workflow run id (Task 76), else {}."""
        from aidlc.cli.orchestration import harness_run as hr

        value = result.get("harness_run")
        if result.get("aidlc_run") == self.run_id and isinstance(value, str) \
                and hr.HARNESS_RUN_RE.match(value):
            return {"harness_run": value}
        return {}

    def _denials_note(self, binding: Binding) -> str:
        """"; before it returned, the policy denied this attempt's ..." for
        its `policy.denied` events on the ledger, or "" when it has none."""
        seen = [f"{e.payload.get('operation', '?')} ({e.payload.get('rule', '?')})"
                for e in self.events()
                if e.type == "policy.denied"
                and e.payload.get("node") == binding.node_id
                and e.payload.get("attempt") == binding.attempt]
        if not seen:
            return ""
        return ("; before it returned, the policy denied this attempt's "
                + ", ".join(dict.fromkeys(seen)))

    def _close(self, agent_id: str, binding: Binding, *, text: str,
               status: Any, structured: Any, source: str,
               failure: str | None = None) -> bool:
        """Close the bound attempt if it is still running; True when this
        call recorded the close. `failure` closes it as failed with that
        reason whatever the result says (the unobserved-end sweep)."""
        node = self.status().nodes.get(binding.node_id)
        last = node.attempts[-1] if node and node.attempts else None
        if last is None or last.number != binding.attempt \
                or last.state != "running":
            return False    # already closed, or never started
        if failure is not None:
            outcome, reason = "failed", failure
        else:
            outcome, reason = node_outcome(text, status, structured)
        compiled = self.workflow_run()
        result = structured if isinstance(structured, dict) else _json_object(text)
        no_receipt = failure is None and reason == NO_RESULT
        if compiled and outcome == "succeeded":
            # Task 76: no success counts unless this attempt was armed and
            # the result carries its receipt (Harness LLD §2.9.3).
            from aidlc.cli.orchestration import harness_run as hr

            refused = hr.unarmed_reason(
                self.ledger, self.run_id, self.project, binding.node_id,
                binding.attempt, self.routed_spec_id(binding.node_id), result)
            if refused:
                outcome, reason = "failed", refused
                no_receipt = True
        # Task 137: a result with no receipt after the policy denied one of
        # the attempt's calls names that denial, its likelier cause. The
        # schedule is decided on the reason without the note, whose words
        # ("policy") would otherwise turn a retryable failure into a final one.
        scheduled = reason
        if compiled and no_receipt:
            reason += self._denials_note(binding)
        if compiled and source != "workspace":
            # Task 93: a writer's change reaches the integration branch
            # before its success is recorded; a reader that changed its
            # checkout fails as a policy violation.
            before = reason
            outcome, reason = self._settle_workspace(agent_id, binding,
                                                     outcome, reason)
            if reason != before:
                scheduled = reason      # the workspace's own reason, no note
        payload = {"node": binding.node_id, "attempt": binding.attempt,
                   "harness_agent": agent_id, "source": source,
                   "result_digest": _digest(text.encode("utf-8"))}
        if outcome == "failed":
            payload["reason"] = reason
        recorded = self.append("node.succeeded" if outcome == "succeeded"
                               else "node.failed", payload,
                               node_id=binding.node_id, attempt=binding.attempt,
                               key=f"hook:close:{binding.node_id}:"
                                   f"{binding.attempt}")
        if compiled and recorded:
            from aidlc.cli.orchestration import harness_run as hr

            hr.settle(self.ledger, self.run_id, self.workflow, self.project,
                      binding.node_id, binding.attempt, outcome, reason,
                      result, classify_as=scheduled)
            self._invalidate()
        return recorded

    def _usage(self, agent_id: str, binding: Binding, usage: dict,
               source: str) -> None:
        self.append("usage.reported",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "agent": agent_id, "source": source, **usage},
                    node_id=binding.node_id, attempt=binding.attempt,
                    key=f"hook:usage:{agent_id}")

    # -- harness worktrees at close (Task 93, Harness LLD §2.9.8) ------------

    def _settle_workspace(self, agent_id: str, binding: Binding,
                          outcome: str, reason: str) -> tuple[str, str]:
        """At close, before the outcome is recorded: integrate a successful
        writer's change, or check a reader changed nothing. Returns the
        outcome and reason to record — a failure when the scope was broken,
        the change conflicts, or the worktree is no longer trustworthy."""
        from aidlc.cli.orchestration import harness_run as hr
        from aidlc.cli.orchestration import harness_workspace as hw
        from aidlc.cli.orchestration import ownership as own
        from aidlc.cli.orchestration import runner as rn
        from aidlc.cli.orchestration import workspaces as ws

        prepared = self.prepared_for(binding)
        if prepared is None:
            return outcome, reason
        node = self.workflow.node(binding.node_id)
        if node.write_scope and outcome != "succeeded":
            return outcome, reason      # nothing to integrate; kept as evidence
        kept = f"workspace kept at {prepared.path}"
        try:
            trusted = self.trusted_config()
            hw.recheck(self.project, prepared, trusted)
            if not node.write_scope:
                changed = hw.reader_changes(self.project, self.run_id,
                                            prepared, node.id, trusted)
                if changed:
                    for path in changed:
                        self._deny_path(agent_id, binding, path, "node-read-only",
                                        f"node {node.id!r} declares no write scope")
                    return "failed", (f"policy: read-only node {node.id!r} "
                                      f"changed {', '.join(changed)}; {kept}")
                self.append("workspace.checked",
                            {"node": node.id, "attempt": binding.attempt,
                             "path": str(prepared.path), "changed": [],
                             "restored": hw.restore(self.project, self.run_id,
                                                    prepared, trusted)},
                            node_id=node.id, attempt=binding.attempt,
                            key=f"hook:checked:{node.id}:{binding.attempt}")
                return outcome, reason
            changed = hw.changed(self.project, self.run_id, prepared,
                                 node.id, trusted)
            locked, test_paths = self._test_lock(node.id)
            if locked:
                tests = [p for p in changed if own.covers(test_paths, p)]
                for path in tests:
                    self._deny_path(agent_id, binding, path, "repair-test-path",
                                    "a repair attempt may not modify tests "
                                    "unless the task carries a "
                                    f"`{rn.TEST_MODIFICATION_HEADING}` block")
                if tests:
                    return "failed", (f"policy: a repair attempt modified tests "
                                      f"({', '.join(tests)}) without a "
                                      f"`{rn.TEST_MODIFICATION_HEADING}` block; "
                                      f"{kept}")
            spec = self.registry.get(self.routed_spec_id(node.id))
            violations = own.verify_writes(
                node.write_scope, changed,
                deny=spec.permissions.deny if spec else ())
            if violations:
                for v in violations:
                    self._deny_path(agent_id, binding, v.path,
                                    v.rule or v.reason, v.reason)
                return "failed", (f"policy: wrote outside its scope "
                                  f"({', '.join(v.path for v in violations)}); "
                                  f"{kept}")
            # Task 131: a run with a task commits under it.
            subject = hr.integration_subject(
                self.project, self.events(), run_id=self.run_id,
                workflow_id=self.workflow.id, node_id=node.id,
                attempt=binding.attempt)
            applied = hw.integrate(
                self.project, self.run_id, prepared, node.id, binding.attempt,
                trusted=trusted,
                trusted_integration=self.trusted_config("integration_git_config"),
                subject=subject)
            if not applied.ok:
                return "failed", (f"integration conflict in "
                                  f"{', '.join(applied.conflicts) or '?'}; "
                                  f"{kept}. {applied.detail}")
            self.append("workspace.integrated",
                        {"node": node.id, "attempt": binding.attempt,
                         "changed": list(applied.changed),
                         "commit": applied.commit,
                         "branch": hw.integration_branch(self.run_id),
                         "path": str(prepared.path),
                         "restored": hw.restore(self.project, self.run_id,
                                                prepared, trusted),
                         "actor": HOOK_ACTOR},
                        node_id=node.id, attempt=binding.attempt,
                        key=f"hook:integrated:{node.id}:{binding.attempt}")
        except (hw.HarnessWorkspaceError, ws.WorkspaceError, OSError) as exc:
            return "failed", f"policy: workspace: {exc}; {kept}"
        return outcome, reason

    def _unready_verdict(self, tool: Any, tool_input: Any, why: str):
        """The denial of an attempt whose inputs the ledger does not show
        ready (Task 135, Harness LLD §2.9.3): rule `inputs-not-ready`, the
        reason `harness_run.inputs_not_ready` gave."""
        from aidlc.cli.orchestration import harness_policy as hp
        from aidlc.cli.orchestration import harness_run as hr

        name = str(tool)
        found = tool_input if isinstance(tool_input, dict) else {}
        return hp.Verdict(False, name, hp._operation(name),
                          hp._resource(name, found), hr.INPUTS_NOT_READY, why)

    def _deny_path(self, agent_id: str, binding: Binding, path: str,
                   rule: str, reason: str) -> None:
        from aidlc.cli.orchestration import harness_policy as hp

        verdict = hp.Verdict(False, "Write", "write-file", path, rule, reason)
        self.append("policy.denied",
                    {"agent": agent_id, "agent_type": self.payload.get("agent_type"),
                     "node": binding.node_id, "attempt": binding.attempt,
                     "source": "claude-code-hook", "phase": "integration",
                     **verdict.to_payload()},
                    node_id=binding.node_id, attempt=binding.attempt)

    def _test_lock(self, node_id: str) -> tuple[bool, tuple[str, ...]]:
        """A repair attempt may not write tests without the task's
        `## Test Modification:` block (Runtime LLD §8)."""
        if not self.status().nodes[node_id].repairs:
            return False, ()
        from aidlc.cli.orchestration import runner as rn

        task = None
        for event in self.events():
            if event.type == "run.requested" and event.payload.get("task"):
                task = Path(str(event.payload["task"]))
                if not task.is_absolute():
                    task = self.project / task
                break
        return (not rn.allows_test_modification(task)), rn.TEST_PATHS
