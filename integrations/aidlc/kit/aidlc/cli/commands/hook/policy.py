"""PreToolUse — judge each tool call of a bound agent, or deny it.

The hook correlates the calling agent to a node attempt, arms the attempt
on its first call (a compiled workflow's receipt; a harness worktree reset
to the integration tip), and asks `harness_policy.decide` whether the call
is within what the agent and its node may do. A refusal is recorded as
`policy.denied` and answered with exit 2. A headless node's session is
judged as its routed agent, once the ledger confirms its attempt is
running (Harness LLD §2.7.1).

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.7.1, §2.8, §2.9

Verifies: REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-030
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

from aidlc.cli.commands.hook.correlate import Binding
from aidlc.cli.commands.hook.payload import DENY_EXIT, HOOK_ACTOR, _deny
from aidlc.cli.commands.hook.respond import RespondMixin


class PolicyMixin(RespondMixin):
    """Allow or deny one tool call, arming the attempt on its first."""

    # -- PreToolUse ---------------------------------------------------------

    def pre_tool_use(self) -> int:
        from aidlc.cli.orchestration import harness_policy as hp

        agent_id = str(self.payload["agent_id"])
        agent_type = self.payload.get("agent_type")
        tool = self.payload.get("tool_name")
        tool_input = self.payload.get("tool_input")
        if not isinstance(tool, str) or not isinstance(tool_input, dict):
            return self._refuse(agent_id, None, hp.Verdict(
                False, str(tool), "unknown", "", "malformed",
                "tool_name or tool_input is missing or malformed"))
        claim = hp.parse_claim(tool_input.get("command")) \
            if tool == "Bash" else None

        binding = self.binding_for(agent_id)
        unbound_reason = ""
        status = self.status()
        if status.terminal:
            binding, unbound_reason = None, f"run {self.run_id} is {status.state}"
        elif binding is None:
            if claim is not None:
                return self._claim(agent_id, agent_type, claim)
            header, unbound_reason = self.transcript_header(agent_id)
            if header is not None and header.run_id != self.run_id:
                unbound_reason = f"its header names run {header.run_id}"
            elif header is not None:
                binding, unbound_reason = self.bind(
                    agent_id, agent_type, header.node_id, header.attempt,
                    "header")
                if binding is None and self._unready(unbound_reason):
                    return self._refuse_unready(agent_id, header.node_id,
                                                header.attempt, tool,
                                                tool_input, unbound_reason)
        if binding is not None:
            if claim is not None:
                same = (claim.run_id == self.run_id
                        and claim.node_id == binding.node_id
                        and claim.attempt == binding.attempt
                        and claim.agent in (agent_id, hp.SELF_AGENT))
                if same and claim.agent == agent_id:
                    return 0    # harmless: the CLI reports the existing holder
                return self._refuse(agent_id, binding, hp.Verdict(
                    False, tool, "claim", tool_input.get("command", ""),
                    "already-bound",
                    f"this agent is already bound to {binding.node_id} "
                    f"attempt {binding.attempt}; no claim is needed"))
            why = self.ensure_started(binding, agent_id, agent_type)
            if why and self._unready(why):
                return self._refuse_unready(agent_id, binding.node_id,
                                            binding.attempt, tool, tool_input,
                                            why)
            if why:
                binding, unbound_reason = None, why
            else:
                # Compiled-workflow runs (Task 76): the first call of a bound
                # attempt is held once to hand the agent its receipt.
                kind, text = self._arm_workflow(agent_id, binding, tool)
                if kind == "error":
                    return _deny(text)
                if kind == "notice":
                    print(text, file=sys.stderr)
                    return DENY_EXIT

        ctx = self._context(agent_id, agent_type, binding, unbound_reason)
        if binding is None:
            self.append("agent.unattributed",
                        {"agent": agent_id, "agent_type": agent_type,
                         "reason": unbound_reason},
                        key=f"hook:unattributed:{agent_id}")
        verdict = hp.decide(tool, tool_input, ctx)
        if verdict.allowed:
            return 0
        return self._refuse(agent_id, binding, verdict)

    def pre_tool_use_headless(self, subject) -> int:
        """Judge a headless node's tool call as its routed agent.

        The subject names the attempt; the ledger must confirm it — the run
        is live, the node's latest attempt is that number, still running,
        and was started for that agent. Anything else is a stale or forged
        subject, and every call is denied (reads included): a session the
        runner is no longer responsible for may not act at all.
        """
        from aidlc.cli.orchestration import harness_policy as hp

        tool = self.payload.get("tool_name")
        tool_input = self.payload.get("tool_input")
        if not isinstance(tool, str) or not isinstance(tool_input, dict):
            return self._refuse(subject.agent, None, hp.Verdict(
                False, str(tool), "unknown", "", "malformed",
                "tool_name or tool_input is missing or malformed"),
                via="headless")
        resource = hp._resource(tool, tool_input)
        binding, why = self.headless_binding(subject)
        if binding is None:
            return self._refuse(subject.agent, None, hp.Verdict(
                False, tool, hp._operation(tool), resource,
                "headless-unconfirmed",
                f"{why}; this session is not a running node attempt, so "
                "every tool call is denied"), via="headless")
        if self.payload.get("agent_id") is not None:
            # `--disallowedTools Agent` should make this unreachable; if the
            # harness ever lets a subagent start anyway it inherits nothing.
            return self._refuse(subject.agent, binding, hp.Verdict(
                False, tool, hp._operation(tool), resource,
                "headless-subagent",
                "a headless node may not run subagents; their tool calls "
                "are denied"), via="headless")
        self._arm(subject, binding, tool)
        agent_type = hp.AGENT_TYPE_PREFIX + subject.agent
        ctx = self._context(subject.agent, agent_type, binding, "")
        if not ctx.bound:
            return self._refuse(subject.agent, binding, hp.Verdict(
                False, tool, hp._operation(tool), resource,
                "headless-unconfirmed", ctx.unbound_reason), via="headless")
        verdict = hp.decide(tool, tool_input, ctx)
        if verdict.allowed:
            return 0
        return self._refuse(subject.agent, binding, verdict, via="headless")

    def headless_binding(self, subject) -> tuple[Binding | None, str]:
        """The attempt `subject` names, if the ledger says it is running
        for that agent; else (None, why)."""
        status = self.status()
        if status.terminal:
            return None, f"run {self.run_id} is {status.state}"
        node = status.nodes.get(subject.node_id)
        if node is None:
            return None, (f"workflow {self.workflow.id!r} has no node "
                          f"{subject.node_id!r}")
        last = node.attempts[-1] if node.attempts else None
        if last is None or last.number != subject.attempt \
                or last.state != "running":
            current = (f"attempt {last.number} is {last.state}" if last
                       else "it has no attempt")
            return None, (f"{subject.node_id} attempt {subject.attempt} is "
                          f"not running ({current})")
        if last.agent != subject.agent:
            return None, (f"{subject.node_id} attempt {subject.attempt} was "
                          f"started for {last.agent!r}, not {subject.agent!r}")
        return Binding(subject.node_id, subject.attempt, "headless"), ""

    def _arm(self, subject, binding: Binding, tool: str) -> None:
        """Record, once per attempt, that enforcement ran (`hook.armed`).

        The executor refuses a completed attempt without it: a hook the
        harness never ran enforced nothing, and a result produced under no
        enforcement is not integrated.
        """
        key = f"hook:armed:{binding.node_id}:{binding.attempt}"
        if self.ledger.has_key(self.run_id, key):
            return
        self.append("hook.armed",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "agent": subject.agent, "via": "headless",
                     "first_tool": tool,
                     "session_id": str(self.payload.get("session_id") or "")},
                    node_id=binding.node_id, attempt=binding.attempt, key=key)

    def _refuse(self, agent_id: str, binding: Binding | None, verdict, *,
                via: str = "") -> int:
        payload = {"agent": agent_id,
                   "agent_type": self.payload.get("agent_type"),
                   "node": binding.node_id if binding else None,
                   "attempt": binding.attempt if binding else None,
                   "source": "claude-code-hook", **verdict.to_payload()}
        if via:
            payload["via"] = via
        try:
            self.append("policy.denied", payload,
                        node_id=binding.node_id if binding else None,
                        attempt=binding.attempt if binding else None)
        except Exception as exc:
            print(f"aidlc hook: denial not recorded: {exc}", file=sys.stderr)
        return _deny(f"{verdict.reason} [rule: {verdict.rule}]")

    @staticmethod
    def _unready(why: str) -> bool:
        """Whether a binding was refused because the ledger does not show
        the node's inputs ready (Task 135)."""
        from aidlc.cli.orchestration import harness_run as hr

        return why.startswith(hr.INPUTS_NOT_READY)

    def _refuse_unready(self, agent_id: str, node_id: str, attempt: int,
                        tool: Any, tool_input: Any, why: str) -> int:
        """Deny every call of an attempt whose inputs the ledger does not
        show ready, reads included, and record it as a denial of that
        attempt (Task 135, Harness LLD §2.9.3). Nothing is bound or started
        and no receipt is issued, so the script stops as it does for an
        unarmed attempt and nothing the agent returns is ever its node's
        output."""
        return self._refuse(agent_id, Binding(node_id, attempt, "refused"),
                            self._unready_verdict(tool, tool_input, why))

    def _claim(self, agent_id: str, agent_type: Any, claim) -> int:
        from aidlc.cli.orchestration import harness_policy as hp

        command = self.payload.get("tool_input", {}).get("command", "")

        def refuse(rule: str, reason: str) -> int:
            return self._refuse(agent_id, None, hp.Verdict(
                False, "Bash", "claim", command, rule, reason))

        if claim.run_id != self.run_id:
            return refuse("claim-other-run",
                          f"the active run is {self.run_id}, not {claim.run_id}")
        if claim.agent not in (agent_id, hp.SELF_AGENT):
            return refuse("claim-for-another",
                          "an agent may claim only for itself: --agent must "
                          f"be its own id or {hp.SELF_AGENT!r}")
        why = self.bindable(claim.node_id, claim.attempt, agent_type)
        if why and self._unready(why):
            return self._refuse_unready(agent_id, claim.node_id, claim.attempt,
                                        "Bash", self.payload.get("tool_input"),
                                        why)
        if why:
            return refuse("claim-refused", why)
        if claim.agent == agent_id:
            return 0        # the CLI records it; single use is enforced there
        # `--agent self`: the agent cannot know its harness id, so the hook
        # records the claim under the id the harness attests, and stops the
        # command — it has nothing left to do.
        recorded = self.append(
            "agent.claimed",
            {"node": claim.node_id, "attempt": claim.attempt,
             "agent": agent_id, "agent_type": agent_type,
             "actor": HOOK_ACTOR, "via": "claim-self"},
            node_id=claim.node_id, attempt=claim.attempt,
            key=f"claim:{claim.node_id}:{claim.attempt}")
        holder = self.holder_of(claim.node_id, claim.attempt)
        if not recorded and holder != agent_id:
            return refuse("claim-taken",
                          f"{claim.node_id} attempt {claim.attempt} is "
                          f"already held by agent {holder}")
        binding = Binding(claim.node_id, claim.attempt, "claim-self")
        why = self.ensure_started(binding, agent_id, agent_type)
        if why and self._unready(why):
            return self._refuse_unready(agent_id, claim.node_id, claim.attempt,
                                        "Bash", self.payload.get("tool_input"),
                                        why)
        if why:
            return refuse("claim-refused", why)
        kind, text = self._arm_workflow(agent_id, binding, "Bash")
        if kind == "error":
            return _deny(text)
        print(f"AIDLC: claim recorded — this agent is bound to node "
              f"{claim.node_id} attempt {claim.attempt} of run {self.run_id}. "
              "The command itself was intercepted and does not need to run; "
              "continue with your task."
              + (f" {text}" if kind == "notice" else ""), file=sys.stderr)
        return DENY_EXIT

    # -- compiled workflows (Task 76, Harness LLD §2.9) -----------------------

    def _arm_workflow(self, agent_id: str, binding: Binding,
                      tool: Any) -> tuple[str, str]:
        """Arm a bound attempt of a compiled-workflow run, once.

        ("", "") when there is nothing to do (another kind of run, or already
        armed); ("notice", text) when it was armed just now — the text
        carries the receipt the agent must return; ("error", why) when it
        cannot be armed, which the caller turns into a denial.
        """
        from aidlc.cli.orchestration import harness_run as hr

        if not self.workflow_run():
            return "", ""
        key = f"hook:armed:{binding.node_id}:{binding.attempt}"
        if self.ledger.has_key(self.run_id, key):
            return "", ""
        try:
            secret = hr.read_key(self.project, self.run_id)
        except hr.HarnessRunError as exc:
            return "error", (f"cannot arm {binding.node_id} attempt "
                             f"{binding.attempt}: {exc} — failing closed")
        why = self._prepare(agent_id, binding)
        if why:
            return "error", (f"cannot arm {binding.node_id} attempt "
                             f"{binding.attempt}: workspace: {why} — the "
                             "attempt failed, closed")
        spec_id = self.routed_spec_id(binding.node_id)
        token = hr.receipt(secret, self.run_id, binding.node_id,
                           binding.attempt, spec_id)
        if not self.append("hook.armed",
                           {"node": binding.node_id, "attempt": binding.attempt,
                            "agent": spec_id, "harness_agent": agent_id,
                            "via": "workflow", "first_tool": str(tool)},
                           node_id=binding.node_id, attempt=binding.attempt,
                           key=key):
            return "", ""       # a parallel call of the same agent armed it
        return "notice", hr.armed_notice(self.run_id, binding.node_id,
                                         binding.attempt, token)

    # -- harness worktrees (Task 93, ADR-006, Harness LLD §2.9.8) -------------

    def _prepare(self, agent_id: str, binding: Binding) -> str:
        """Reset the agent's harness worktree to the integration tip and pin
        it for the attempt; "" when done (or not this kind of run), else why
        not — in which case the attempt is already closed as a policy
        failure, so no receipt is ever issued for it."""
        from aidlc.cli.orchestration import harness_policy as hp
        from aidlc.cli.orchestration import harness_workspace as hw
        from aidlc.cli.orchestration import workspaces as ws

        if not self.isolated() or self.prepared_for(binding) is not None:
            return ""
        node = self.workflow.node(binding.node_id)
        mode = "write" if node.write_scope else "snapshot"
        cwd = self.payload.get("cwd")
        try:
            prepared = hw.prepare(self.project, self.run_id, cwd,
                                  start_cwd=self._start_cwd(agent_id),
                                  mode=mode, trusted=self.trusted_config())
        except (hw.HarnessWorkspaceError, ws.WorkspaceError, OSError) as exc:
            why = str(exc)
            self._refuse(agent_id, binding, hp.Verdict(
                False, str(self.payload.get("tool_name")), "workspace",
                str(cwd), "workspace-unusable", why))
            self._close(agent_id, binding, text="", status=None,
                        structured=None, source="workspace",
                        failure=f"policy: workspace: {why}")
            return why
        self.append("workspace.prepared",
                    {"node": binding.node_id, "attempt": binding.attempt,
                     "mode": mode, "path": str(prepared.path),
                     "base": prepared.base,
                     "harness_branch": prepared.harness_branch,
                     "created": prepared.created,
                     "harness": True, "agent": agent_id, "actor": HOOK_ACTOR},
                    node_id=binding.node_id, attempt=binding.attempt,
                    key=f"hook:prepared:{binding.node_id}:{binding.attempt}")
        return ""

    def _context(self, agent_id: str, agent_type: Any,
                 binding: Binding | None, unbound_reason: str):
        from aidlc.cli.orchestration import harness_policy as hp

        prepared = self.prepared_for(binding) if binding is not None else None
        if prepared is not None:
            # Pinned at arm: a later `cd` in Bash moves the payload's cwd,
            # never the worktree this attempt's paths are judged against.
            workspace = hp.Workspace(Path(os.path.realpath(self.project)),
                                     prepared.path)
        else:
            workspace = hp.workspace_for(self.project, self.payload.get("cwd"))
        base = {"agent_id": agent_id, "workspace": workspace,
                "cwd": self.payload.get("cwd"),
                "policy_file": self.policy_file}
        if binding is None:
            return hp.AgentContext(**base, unbound_reason=unbound_reason)
        spec = self.registry.get(str(agent_type)[len(hp.AGENT_TYPE_PREFIX):])
        if spec is None:
            return hp.AgentContext(**base, unbound_reason=(
                f"agent type {agent_type!r} names no registry spec"))
        node = self.workflow.node(binding.node_id)
        adjacent = hp.adjacent_nodes(self.workflow, binding.node_id)
        adjacent_agents = frozenset(
            str(e.payload.get("agent"))
            for e in self.ledger.events_of_type(
                self.run_id, ("agent.bound", "agent.claimed"))
            if e.payload.get("node") in adjacent)
        locked, test_paths = self._test_lock(binding.node_id)
        return hp.AgentContext(**base, spec=spec, node=node,
                               adjacent_nodes=adjacent,
                               adjacent_agents=adjacent_agents,
                               test_paths_locked=locked,
                               test_paths=test_paths)
