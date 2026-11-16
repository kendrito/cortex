"""Compile workflows into Claude Code saved Workflow scripts (Task 76).

    aidlc workflows render --target claude-code [--apply|--check|--takeover]

turns every WorkflowDefinition into `.claude/workflows/aidlc-<id>.js` and
renders the run skill `.claude/skills/aidlc-run/SKILL.md`, so `/aidlc-run
<workflow>` fans the project's specialists out in Claude Code, repairs,
stops for approvals, and resumes — under the AIDLC hooks.

These rules shape it, each enforced here:

**Every agent runs in its own harness worktree** (Task 93, ADR-006). Each
`agent()` call passes `isolation: 'worktree'`, readers too; the policy hook
resets the worktree to the run's integration tip when it arms the attempt
and integrates a writer's change when it closes it (`harness_workspace`),
so a node downstream of a writer sees its work. That rests on the
`workflow.worktree_*` harness facts: while any of them is not verified as
required (`integration_problems`), every workflow is refused
(`UnsafeWorkflow`) — `render` skips it with the reason, and `run
start|resume` refuse it.

**The graph is decided here, once.** Routing (`routing.route`), the
write-scope overlap rule and its overlapping pairs (`scheduler`), repair
targets (`scheduler.repair_target`), budgets, and the failure-classification table
(`scheduler.CLASSIFY_MARKERS`) are computed in Python and emitted as data.
The script's own code only walks that table the way `scheduler.plan` does;
it never re-derives a rule, so the two engines cannot drift apart by
reimplementation.

**The harness profile bounds the `agent()` call.** Every option the script
passes must be listed in `[workflow] agent_options`; anything else is a
compile error. `effort` is never passed (the rendered subagent file carries
it). `model` is passed only when the profile does not verify that an
`agentType` call runs the agent file's model
(`workflow.agent_type_model_precedence`, Task 90): on "agent_file" the
rendered file carries the tier; on "session_default" or "unverified" each
call names its node's tier model explicitly, so a node never silently runs
the session's model.

**A gate is a checkpoint, never an agent** (Task 85). A `kind: gate` node
is emitted with `kind: "gate"` and no agent; the script stops with
`awaiting_approval` at an unapproved one and passes an approved one (from
`args.approved`) with no `agent()` call, publishing the same approval
artifact as the runner (`gates.approval_value`). A `kind: pause` node
(Task 113) stops the script with `awaiting_answer` until `args.answers`
names its choice, then publishes `gates.answer_value`.

**Deterministic LF bytes.** No timestamps, no randomness, no `Date`: the
runtime forbids them (they would break resume) and `--check` must be able to
fail a build on drift. Output is LF on every OS — the Workflow approval
layer refused a CRLF script in the interactive probe (profile:
`workflow.crlf_scripts_refused`).

**A relaunch skips what the ledger finished** (Task 129). Claude Code keeps
a Workflow run's journal in the session that launched it, so a run resumed
from another session is relaunched without it: `ledger_seed` hands the
script, in `args`, every node the ledger shows succeeded with the outputs
the ledger recorded (`completed`), and every other node's attempt count,
settled state, and the failure it must address (`attempted`). The script
starts from that state and never dispatches a completed node.

**Only our files.** Among `aidlc-` names under `.claude/workflows/` and the
`aidlc-run` skill, a file carrying this compiler's managed header is
regenerated or (when its workflow is gone) removed; a header-less or
hand-edited one is a conflict unless `--takeover`, which backs it up first.
The header is not Task 74's `AIDLC-MANAGED:native`, so neither renderer
touches the other's files.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.4, §2.9, §3.1-§3.3

Verifies: REQ-AIDLC-022, REQ-AIDLC-012, REQ-AIDLC-016, REQ-AIDLC-017
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli import harness_profile as hp
from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.orchestration import budgets as bud
from aidlc.cli.orchestration import harness_run as hr
from aidlc.cli.orchestration import routing
from aidlc.cli.orchestration import scheduler as sch
from aidlc.cli.orchestration import schema as sc
from aidlc.cli.orchestration import state as st
from aidlc.cli.orchestration.schema import Workflow

# Bumped whenever the emitted script's behaviour changes, so a run started
# against an older script cannot be resumed against a newer one. 2: gates
# (Task 85) are passed from `args.approved` without an `agent()` call. 3:
# pauses (Task 113) stop with `awaiting_answer` and pass from `args.answers`.
# 4: a relaunch without the Workflow journal skips the ledger's succeeded
# nodes (`args.completed`) and continues the rest (`args.attempted`, Task 129).
COMPILER_VERSION = "4"
PREFIX = "aidlc-"
WORKFLOWS_DIR = ".claude/workflows"
SKILL_REL = ".claude/skills/aidlc-run/SKILL.md"
TEMPLATES = Path("aidlc") / "adapters" / "claude-code" / "templates"
SCRIPT_TEMPLATE = TEMPLATES / "workflow.js.tmpl"
SKILL_TEMPLATE = TEMPLATES / "aidlc-run.SKILL.md"

# The options every compiled `agent()` call may pass; `isolation` only for
# writers. Checked against the harness profile.
EMITTED_OPTIONS = ("agentType", "schema", "label", "phase", "isolation")
# The profile fact that decides whether `model` is emitted too (Task 90).
MODEL_PRECEDENCE = "workflow.agent_type_model_precedence"
# Tokens a compiled script must never contain (runtime-forbidden or a sign
# the script reached for the host).
FORBIDDEN_TOKENS = ("Date.now", "Math.random", "new Date", "require(",
                    "process.", "import(")

_SCRIPT_HEADER_RE = re.compile(
    r"^// AIDLC-MANAGED:workflow id=(\S+) checksum=([0-9a-f]{16})\n",
    re.MULTILINE)
_SKILL_HEADER_RE = re.compile(
    r"^<!-- AIDLC-MANAGED:run-skill checksum=([0-9a-f]{16}) -->\n",
    re.MULTILINE)


class CompileError(ValueError):
    """A workflow cannot be compiled for Claude Code."""


class UnsafeWorkflow(CompileError):
    """The harness facts integration rests on are not verified (Task 93)."""

    def __init__(self, workflow_id: str, problems: list[str]) -> None:
        super().__init__(refusal(workflow_id, problems))
        self.workflow_id = workflow_id
        self.problems = problems


# ---------------------------------------------------------------------------
# Writer chains (Task 92) and the facts integration rests on (Task 93)
# ---------------------------------------------------------------------------
#
# Task 92 refused every workflow in which a node depends on a writer,
# because nothing on this engine integrated a writer's worktree. Task 93
# integrates it through the policy hook (ADR-006), so writer chains run;
# `writer_chain` remains as a description of the graph. What is refused
# now is a harness profile that does not verify the worktree behaviour the
# hook relies on (`integration_problems`).

# fact -> the value integration requires (Harness LLD §2.9.8).
INTEGRATION_FACTS: dict[str, Any] = {
    "workflow.worktree_path": ".claude/worktrees/<workflow_run>-<n>",
    "workflow.worktree_live_at_subagent_start": True,
    "workflow.worktree_live_at_subagent_stop": True,
    "workflow.worktree_commits_changes": False,
    "workflow.worktree_reset_tolerated": True,
}


@dataclass(frozen=True)
class WriterChain:
    """The dependency path from a writer to a node that depends on it."""
    writer: str
    node: str
    path: tuple[str, ...]           # writer, ..., node

    @property
    def edge(self) -> str:
        return " -> ".join(self.path)


def writer_chain(workflow: Workflow) -> WriterChain | None:
    """The first node reachable from a writer, or None when the workflow is
    claude-code-safe.

    A writer is a node with a non-empty write scope; edges are the
    dependencies derived from inputs and outputs. Gates do not break
    reachability. Deterministic: writers in declaration order, breadth
    first, successors in declaration order; the chain prefers a node that
    is not a gate (what an operator needs to see is the node that would run
    without the writer's work), else the first gate reached.
    """
    successors: dict[str, list[str]] = {node.id: [] for node in workflow.nodes}
    for node in workflow.nodes:
        for dep in workflow.dependencies(node.id):
            successors[dep].append(node.id)
    first_gate: WriterChain | None = None
    for writer in (n for n in workflow.nodes if n.write_scope):
        parent: dict[str, str] = {}
        queue = [writer.id]
        while queue:
            current = queue.pop(0)
            for nxt in successors[current]:
                if nxt in parent or nxt == writer.id:
                    continue
                parent[nxt] = current
                path = [nxt]
                while path[-1] != writer.id:
                    path.append(parent[path[-1]])
                chain = WriterChain(writer.id, nxt, tuple(reversed(path)))
                if not workflow.node(nxt).runs_no_agent:
                    return chain
                if first_gate is None:
                    first_gate = chain
                queue.append(nxt)
    return first_gate


def integration_problems(root: Path) -> list[str]:
    """Each harness fact integration needs that the profile does not
    verify with the required value (empty when all hold)."""
    profile = _profile(root)
    return [f"{key} is {hp.get_fact(profile, key)!r}, not {want!r}"
            for key, want in INTEGRATION_FACTS.items()
            if hp.get_fact(profile, key) != want]


def refusal(workflow_id: str, problems: list[str]) -> str:
    """What the operator is told, everywhere the engine refuses."""
    return (f"the claude-code engine cannot run workflow {workflow_id!r}: "
            "its agents' worktrees are integrated by the policy hook, which "
            "relies on harness facts this profile does not verify ("
            + "; ".join(problems) + "). Re-verify the harness "
            "(`AIDLC_LIVE_HARNESS=1 python -m pytest tests/conformance/"
            "claude_code`), or run this workflow on the aidlc engine "
            '(`[orchestration] engine = "aidlc"` with `executor = '
            '"claude-headless"` in aidlc/aidlc.config.toml).')


def ensure_safe(root: Path, workflow: Workflow) -> None:
    """Raise `UnsafeWorkflow` when integration's harness facts do not hold."""
    problems = integration_problems(root)
    if problems:
        raise UnsafeWorkflow(workflow.id, problems)


# ---------------------------------------------------------------------------
# Inputs
# ---------------------------------------------------------------------------


def script_name(workflow_id: str) -> str:
    """The saved workflow's name (what `Workflow({name})` is given)."""
    return f"{PREFIX}{workflow_id}"


def script_rel(workflow_id: str) -> str:
    return f"{WORKFLOWS_DIR}/{script_name(workflow_id)}.js"


def _template(root: Path, rel: Path) -> str:
    """The project's copy of a template when it has one, else the kit's."""
    candidate = root / rel
    if not candidate.is_file():
        candidate = Path(__file__).resolve().parents[2] / rel.relative_to("aidlc")
    try:
        return candidate.read_text(encoding="utf-8").replace("\r\n", "\n")
    except OSError as exc:
        raise CompileError(f"template {candidate}: {exc}") from exc


def _profile(root: Path) -> dict[str, Any]:
    """The (project's, else kit's) harness profile, validated."""
    path = hp.profile_path(root)
    try:
        profile = hp.load_profile(path)
    except hp.ProfileError as exc:
        raise CompileError(f"harness profile: {exc}") from exc
    problems = hp.validate_profile(profile)
    if problems:
        raise CompileError(f"harness profile {path} is invalid: {problems[0]}")
    return profile


def passes_model(root: Path) -> bool:
    """Whether each `agent()` call must name its model (Task 90).

    Only a verified "agent_file" precedence lets the rendered subagent file
    carry the tier; "session_default" would run every node on the session's
    model, and "unverified" might — both pass `model` explicitly.
    """
    return hp.get_fact(_profile(root), MODEL_PRECEDENCE) != "agent_file"


def node_models(root: Path, workflow: Workflow, agents: Mapping[str, str],
                registry: Mapping[str, AgentSpec]) -> dict[str, str]:
    """Each agent node's tier model, resolved exactly as the native renderer
    resolves the model it writes into the subagent file."""
    from aidlc.cli.agents import native_claude as nc

    cfg = nc._load_config(root)
    out: dict[str, str] = {}
    for node in workflow.nodes:
        spec_id = agents.get(node.id)
        if spec_id is None:
            continue
        spec = registry.get(spec_id)
        if spec is None:
            raise CompileError(f"{workflow.id}: node {node.id} routes to unknown "
                               f"agent {spec_id!r}")
        try:
            out[node.id] = nc.resolve_model(spec, cfg)
        except nc.RenderError as exc:
            raise CompileError(f"{workflow.id}: {exc}") from exc
    return out


def allowed_options(root: Path) -> tuple[str, ...]:
    """`[workflow] agent_options` from the (project's, else kit's) profile."""
    options = hp.get_fact(_profile(root), "workflow.agent_options")
    if not isinstance(options, list):
        raise CompileError("harness profile: workflow.agent_options is "
                           "unverified; no agent() option can be emitted")
    return tuple(str(o) for o in options)


# ---------------------------------------------------------------------------
# Compilation
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Compiled:
    workflow_id: str
    name: str                       # aidlc-<id>
    rel: str                        # .claude/workflows/aidlc-<id>.js
    content: str
    digest: str                     # binds a run to this exact graph
    agents: dict[str, str] = field(default_factory=dict)   # node -> spec id


def _js(value: Any, indent: int | None = 2) -> str:
    """A JSON literal (valid JavaScript), ASCII-only so no U+2028 surprises."""
    return json.dumps(value, indent=indent, ensure_ascii=True, sort_keys=False)


def graph_digest(workflow: Workflow, agents: Mapping[str, str],
                 models: Mapping[str, str] | None = None) -> str:
    """What a run is bound to: the compiler, the graph, and its staffing —
    including each node's model when the script names it (Task 90)."""
    bound: dict[str, Any] = {
        "compiler": COMPILER_VERSION,
        "workflow": sc.to_dict(workflow),
        "agents": dict(sorted(agents.items())),
    }
    if models:
        bound["models"] = dict(sorted(models.items()))
    return hashlib.sha256(hr.canonical(bound).encode("utf-8")).hexdigest()


def lock_id(left: str, right: str) -> str:
    """The id of the lock one overlapping pair shares. Node ids are
    `[a-z][a-z0-9-]*`, so `|` cannot occur inside one."""
    return f"{left}|{right}"


def tables(workflow: Workflow, agents: Mapping[str, str],
           models: Mapping[str, str] | None = None) -> dict[str, Any]:
    """The data the script walks: nodes, locks, budgets, digest.

    One lock per overlapping pair of writers (`scheduler.overlap_edges`),
    listed in canonical order; each node names the locks of its own edges
    in that same order, which is the order the script takes them in.
    """
    edges = sch.overlap_edges(workflow)
    lock_ids = [lock_id(left, right) for left, right in edges]
    locks_of: dict[str, list[str]] = {node.id: [] for node in workflow.nodes}
    for ident, (left, right) in zip(lock_ids, edges, strict=True):
        locks_of[left].append(ident)
        locks_of[right].append(ident)
    limits = bud.normalize({
        "max_attempts_per_node": workflow.budget("max_attempts_per_node"),
        "max_concurrent_nodes": workflow.budget("max_concurrent_nodes"),
        "max_wall_clock_seconds": workflow.budget("max_wall_clock_seconds"),
    })
    nodes: list[dict[str, Any]] = []
    for node in workflow.nodes:
        row: dict[str, Any] = {
            "id": node.id,
            "kind": node.kind,
            "agent": agents.get(node.id),      # None for a gate
            "summary": node.summary or f"Complete node {node.id}.",
            "inputs": list(node.inputs),
            "outputs": list(node.outputs),
            "writes": bool(node.write_scope),
            "write_scope": list(node.write_scope),
            "approval": node.approval,
            "max_attempts": workflow.budget("max_attempts_per_node", node.id),
            "repair_of": sch.repair_target(workflow, node.id),
            "locks": locks_of[node.id],
            "conflicts": [other.id for other in workflow.nodes
                          if other.id != node.id
                          and sch.scopes_overlap(node.write_scope,
                                                 other.write_scope)],
        }
        if models and node.id in models:
            row["model"] = models[node.id]     # passed to agent() (Task 90)
        nodes.append(row)
    max_attempts = max((workflow.budget("max_attempts_per_node", n.id)
                        for n in workflow.nodes), default=1)
    return {
        "id": workflow.id,
        "version": workflow.version,
        "digest": graph_digest(workflow, agents, models),
        "max_concurrent_nodes": limits["max_concurrent_nodes"],
        "max_attempts_per_node": limits["max_attempts_per_node"],
        # A last-resort stop for a defect in the loop, like the runner's
        # max_ticks: every real limit is a budget.
        "max_ticks": 4 * len(nodes) * max(max_attempts, 1) + 8,
        "locks": [{"id": ident, "nodes": [left, right]}
                  for ident, (left, right) in zip(lock_ids, edges, strict=True)],
        "nodes": nodes,
    }


def _classify_table() -> dict[str, Any]:
    return {
        "markers": [[cls, list(markers)] for cls, markers in sch.CLASSIFY_MARKERS],
        "retryable": sorted(sch.RETRYABLE),
        "repairable": sorted(sch.REPAIRABLE),
    }


def _meta(workflow: Workflow) -> dict[str, Any]:
    summary = (workflow.summary or workflow.id).strip().rstrip(".")
    return {
        "name": script_name(workflow.id),
        "description": f"AIDLC {workflow.id} {workflow.version}: {summary}.",
        "whenToUse": (f"Only through /aidlc-run {workflow.id}: it needs the "
                      "args `aidlc run start --engine claude-code` prints."),
        "phases": [{"title": node.id, "detail": node.summary or node.id}
                   for node in workflow.nodes],
    }


def _checksum(kind_id: str, rest: str) -> str:
    return hashlib.sha256(f"{kind_id}\n{rest}".encode()).hexdigest()[:16]


def compile_workflow(root: Path, workflow: Workflow, *,
                     registry: Mapping[str, AgentSpec] | None = None,
                     options: tuple[str, ...] | None = None,
                     template: str | None = None,
                     pass_model: bool | None = None) -> Compiled:
    """One saved Workflow script. Writes nothing. `pass_model` defaults to
    what the harness profile requires (`passes_model`). Every workflow is
    refused while integration's harness facts are unverified
    (`UnsafeWorkflow`, Task 93)."""
    from aidlc.cli.agents import registry as reg

    ensure_safe(root, workflow)
    if registry is None:
        try:
            registry = reg.load_registry(root)
        except reg.RegistryError as exc:
            raise CompileError(f"registry: {exc}") from exc
    try:
        assignments = routing.route(workflow, dict(registry))
    except routing.RoutingError as exc:
        raise CompileError(f"{workflow.id}: {exc}") from exc
    agents = {node_id: a.agent_id for node_id, a in assignments.items()}

    allowed = allowed_options(root) if options is None else options
    missing = [o for o in EMITTED_OPTIONS if o not in allowed]
    if missing:
        raise CompileError(
            f"{workflow.id}: agent() option(s) {missing} are not in the "
            "harness profile's workflow.agent_options; the compiler emits "
            "only verified options")

    if pass_model is None:
        pass_model = passes_model(root)
    models: dict[str, str] | None = None
    if pass_model:
        if "model" not in allowed:
            raise CompileError(
                f"{workflow.id}: the harness profile does not verify that an "
                f"agentType call runs the agent file's model ({MODEL_PRECEDENCE}), "
                "so each call must name its model, but `model` is not in "
                "workflow.agent_options")
        models = node_models(root, workflow, agents, registry)

    data = tables(workflow, agents, models)
    template = _template(root, SCRIPT_TEMPLATE) if template is None else template
    values = {
        "META": _js(_meta(workflow)),
        "SOURCE": f"{workflow.id} {workflow.version} ({workflow.source or 'unknown source'})",
        "WORKFLOW": _js(data),
        "NODE_RESULT": _js(hr.NODE_RESULT_SCHEMA),
        "CLASSIFY": _js(_classify_table()),
        "SEED_STATES": _js(list(SEED_STATES), None),
    }
    body = template
    for name, value in values.items():
        body = body.replace(f"@@{name}@@", value)
    leftover = re.findall(r"@@([A-Z_]+)@@", body.replace("@@HEADER@@", ""))
    if leftover:
        raise CompileError(f"workflow template names unknown placeholder(s) "
                           f"{sorted(set(leftover))}")
    if "@@HEADER@@" not in body:
        raise CompileError("workflow template has no @@HEADER@@ line")
    body = body.replace("\r\n", "\n")
    rest = body.replace("@@HEADER@@\n", "", 1)
    checksum = _checksum(f"workflow={workflow.id}", rest)
    content = body.replace(
        "@@HEADER@@", f"// AIDLC-MANAGED:workflow id={workflow.id} "
                      f"checksum={checksum}", 1)
    for token in FORBIDDEN_TOKENS:
        if token in content:
            raise CompileError(f"{workflow.id}: compiled script contains "
                               f"{token!r}, which a Workflow script may not use")
    if not content.startswith("export const meta = {"):
        raise CompileError("workflow template must begin with "
                           "`export const meta = {`")
    return Compiled(workflow.id, script_name(workflow.id),
                    script_rel(workflow.id), content, data["digest"], agents)


def render_skill(root: Path, workflows: Mapping[str, Workflow],
                 template: str | None = None) -> str:
    """The `aidlc-run` skill, listing every compiled workflow."""
    template = _template(root, SKILL_TEMPLATE) if template is None else template
    listing = "\n".join(
        f"- `{wf_id}` — {(wf.summary or wf_id).strip()}"
        for wf_id, wf in sorted(workflows.items())) or "- (none declared)"
    body = template.replace("@@WORKFLOWS@@", listing).replace("\r\n", "\n")
    if "@@HEADER@@" not in body:
        raise CompileError("run skill template has no @@HEADER@@ line")
    rest = body.replace("@@HEADER@@\n", "", 1)
    checksum = _checksum("run-skill", rest)
    return body.replace("@@HEADER@@",
                        f"<!-- AIDLC-MANAGED:run-skill checksum={checksum} -->", 1)


# ---------------------------------------------------------------------------
# A relaunch without the Workflow journal (Task 129)
# ---------------------------------------------------------------------------

# The state `args.attempted` gives a node the ledger has not succeeded:
# "open" (the script plans it as usual) or a terminal state the ledger
# settled. The template's SEED_STATES is the same list.
SEED_STATES = ("open", "budget_exhausted", "skipped")
_FAILURE_CHARS = 500        # the script's own cut of a failure reason


def _failures(events: Iterable[Any]) -> dict[str, dict[str, Any] | None]:
    """The failure each node's next attempt must address, as the script
    holds it: a node's own failure (a retry), or the verifier's that sent
    it back (a repair), which the verifier itself no longer carries; a
    success clears it."""
    held: dict[str, dict[str, Any] | None] = {}
    for event in events:
        payload = event.payload
        node = str(payload.get("node") or event.node_id or "")
        if event.type == "node.failed":
            held[node] = {"node": node,
                          "attempt": int(event.attempt or payload.get("attempt") or 0),
                          "reason": str(payload.get("reason") or "")[:_FAILURE_CHARS],
                          "repair": False}
        elif event.type == "node.repair_requested":
            failure = payload.get("failure") or {}
            verifier = str(failure.get("node") or payload.get("verifier") or "")
            held[node] = {"node": verifier,
                          "attempt": int(failure.get("attempt") or 0),
                          "reason": str(failure.get("reason") or "")[:_FAILURE_CHARS],
                          "repair": True}
            held[verifier] = None
        elif event.type == "node.succeeded":
            held[node] = None
    return held


def ledger_seed(root: Path, run_id: str, workflow: Workflow,
                status: st.RunStatus, events: Iterable[Any]) -> dict[str, Any]:
    """`args.completed` and `args.attempted` for a relaunch without the
    Workflow journal (Harness LLD §2.9.2).

    `completed`: every node the ledger shows succeeded — an agent's, a
    passed gate, an answered pause — with its attempt count and each output
    as the ledger recorded it, read from the run's artifact store by the
    digest the fold holds now: an output a repair withdrew or a later
    attempt replaced is never handed on. `attempted`: every other node with
    a record — its attempt count, so its next attempt is the one the hook
    binds; its state when the ledger settled it; and the failure that
    attempt must address. Raises `CompileError` when a succeeded node's
    output is not on the record.
    """
    from aidlc.cli.orchestration import artifacts as art

    store = art.store_for(root, run_id)
    failures = _failures(events)
    completed: dict[str, Any] = {}
    attempted: dict[str, Any] = {}
    for node in workflow.nodes:
        current = status.nodes[node.id]
        if current.state == "succeeded":
            outputs: dict[str, Any] = {}
            for name in node.outputs:
                digest = status.artifacts.get(name)
                if not digest:
                    raise CompileError(f"cannot relaunch {run_id} from the ledger: "
                                       f"{node.id} succeeded, but its output "
                                       f"{name!r} is not on the record")
                ref = art.ArtifactRef(name=name, digest=digest, type="json",
                                      size=0, producer=node.id)
                try:
                    outputs[name] = json.loads(store.read_text(ref))
                except (art.ArtifactError, ValueError) as exc:
                    raise CompileError(f"cannot relaunch {run_id} from the ledger: "
                                       f"output {name!r} of {node.id}: {exc}") from exc
            completed[node.id] = {"attempts": current.attempt_count,
                                  "outputs": outputs}
        elif current.attempts or current.state in SEED_STATES:
            failure = failures.get(node.id)
            attempted[node.id] = {
                "attempts": current.attempt_count,
                "state": current.state if current.state in SEED_STATES else "open",
                "failure": failure if failure and failure["attempt"] > 0
                and failure["node"] in status.nodes else None}
    return {"completed": completed, "attempted": attempted}


def _compile_safe(root: Path, registry: Mapping[str, AgentSpec] | None
                  ) -> tuple[list[Compiled], str, dict[str, UnsafeWorkflow]]:
    """Every safe workflow's script, the run skill listing only those, and
    each refused workflow's refusal (Task 93: all of them, while the
    harness facts integration rests on are unverified)."""
    try:
        workflows = sc.load_workflows(root)
    except sc.WorkflowError as exc:
        raise CompileError(f"workflows: {exc}") from exc
    problems = integration_problems(root)
    refused: dict[str, UnsafeWorkflow] = {
        wf.id: UnsafeWorkflow(wf.id, problems)
        for wf in workflows.values() if problems}
    safe = {wf_id: wf for wf_id, wf in workflows.items() if wf_id not in refused}
    options = allowed_options(root)
    pass_model = passes_model(root)
    compiled = [compile_workflow(root, wf, registry=registry, options=options,
                                 pass_model=pass_model)
                for wf in safe.values()]
    return (sorted(compiled, key=lambda c: c.rel), render_skill(root, safe),
            refused)


def compile_all(root: Path, *,
                registry: Mapping[str, AgentSpec] | None = None
                ) -> tuple[list[Compiled], str]:
    """Every workflow's script, plus the run skill — leaving out each
    workflow this engine refuses (`integration_problems`, Task 93)."""
    compiled, skill, _ = _compile_safe(root, registry)
    return compiled, skill


# ---------------------------------------------------------------------------
# Ownership and planning
# ---------------------------------------------------------------------------


def ownership(rel: str, text: str) -> str:
    """"managed" | "edited" | "foreign" for an existing script or skill."""
    text = text.replace("\r\n", "\n")
    if rel == SKILL_REL:
        match = _SKILL_HEADER_RE.search(text)
        if match is None:
            return "foreign"
        rest = text[:match.start()] + text[match.end():]
        return "managed" if _checksum("run-skill", rest) == match.group(1) \
            else "edited"
    match = _SCRIPT_HEADER_RE.search(text)
    if match is None:
        return "foreign"
    rest = text[:match.start()] + text[match.end():]
    return "managed" if _checksum(f"workflow={match.group(1)}", rest) == \
        match.group(2) else "edited"


@dataclass(frozen=True)
class Step:
    path: str
    # created | updated | unchanged | removed | conflict | skipped (a
    # workflow this engine refuses, Tasks 92/93: reported, never drift)
    action: str
    detail: str = ""
    write: str | None = None
    remove: bool = False
    backup: str | None = None

    @property
    def changed(self) -> bool:
        return self.action in ("created", "updated", "removed", "conflict")


def _existing(root: Path) -> list[str]:
    directory = root / WORKFLOWS_DIR
    found: list[str] = []
    if directory.is_dir():
        found.extend(f"{WORKFLOWS_DIR}/{p.name}" for p in directory.iterdir()
                     if p.name.startswith(PREFIX) and p.suffix == ".js"
                     and (p.is_file() or p.is_symlink()))
    if (root / SKILL_REL).exists():
        found.append(SKILL_REL)
    return sorted(found)


def _escapes(root: Path, rel: str) -> bool:
    path = root / rel
    for parent in [path, *path.relative_to(root).parents]:
        candidate = root / parent
        if candidate != root and candidate.is_symlink():
            return True
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return True
    return False


def _plan_file(root: Path, rel: str, content: str | None,
               takeover: bool, refused: str = "") -> Step | None:
    """`refused`: why this engine refuses the workflow (Task 92); its
    script is then never written, and a managed one on disk is removed."""
    if _escapes(root, rel):
        return Step(rel, "conflict", "is (or sits under) a symlink, or resolves "
                                     "outside the project; refusing to follow it")
    path = root / rel
    if content is None and refused and not path.exists():   # refused, absent
        return Step(rel, "skipped", refused)
    if content is None:                                     # stale candidate
        before = path.read_text(encoding="utf-8")
        state = ownership(rel, before)
        if state == "foreign":
            return Step(rel, "skipped", refused) if refused else None
        if state == "edited" and not takeover:
            return Step(rel, "conflict", "stale but edited by hand; re-run with "
                                         "--takeover to back it up and remove it")
        return Step(rel, "removed", refused or "its workflow is no longer declared",
                    remove=True, backup=before if state == "edited" else None)
    if not path.exists():
        return Step(rel, "created", "", write=content)
    raw = path.read_bytes()
    if raw == content.encode("utf-8"):
        return Step(rel, "unchanged", "already current")
    before = raw.decode("utf-8", errors="replace")
    state = ownership(rel, before)
    if state == "managed":
        why = ("CRLF line endings (the Workflow runtime refuses them)"
               if b"\r" in raw and before.replace("\r\n", "\n") == content
               else "regenerated")
        return Step(rel, "updated", why, write=content)
    if not takeover:
        why = ("edited by hand" if state == "edited"
               else "not generated by aidlc (no managed header)")
        return Step(rel, "conflict",
                    f"{why}; regenerating would discard it. Re-run with "
                    "--takeover (the current content is backed up to "
                    "aidlc/.render-backup/ first), or change the workflow.")
    return Step(rel, "updated", "took over; previous content backed up",
                write=content, backup=before)


def plan_render(root: Path, *, takeover: bool = False,
                registry: Mapping[str, AgentSpec] | None = None) -> list[Step]:
    """What `workflows render --target claude-code` would do. A workflow
    this engine refuses is a `skipped` step with the refusal (Task 93), or
    the removal of the managed script an earlier render left."""
    compiled, skill, refused = _compile_safe(root, registry)
    expected: dict[str, str] = {c.rel: c.content for c in compiled}
    expected[SKILL_REL] = skill
    reasons = {script_rel(wf_id): str(exc) for wf_id, exc in refused.items()}
    steps: list[Step] = []
    for rel in sorted(set(expected) | set(_existing(root)) | set(reasons)):
        step = _plan_file(root, rel, expected.get(rel), takeover,
                          reasons.get(rel, ""))
        if step is not None:
            steps.append(step)
    return steps


def apply_render(root: Path, steps: list[Step]) -> None:
    """Perform a plan with no conflicts. All or nothing is the caller's."""
    from aidlc.cli.agents import rendering

    if any(s.action == "conflict" for s in steps):
        raise CompileError("refusing to write: the plan has conflicts")
    for step in steps:
        path = root / step.path
        if step.backup is not None:
            rendering._backup(root, step.path, step.backup)
        if step.write is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            atomic_write_text(path, step.write, newline="\n")
        elif step.remove:
            path.unlink()


__all__ = [
    "COMPILER_VERSION",
    "EMITTED_OPTIONS",
    "FORBIDDEN_TOKENS",
    "MODEL_PRECEDENCE",
    "SEED_STATES",
    "SKILL_REL",
    "WORKFLOWS_DIR",
    "CompileError",
    "Compiled",
    "Step",
    "UnsafeWorkflow",
    "WriterChain",
    "allowed_options",
    "apply_render",
    "compile_all",
    "compile_workflow",
    "ensure_safe",
    "graph_digest",
    "ledger_seed",
    "lock_id",
    "node_models",
    "ownership",
    "passes_model",
    "plan_render",
    "refusal",
    "render_skill",
    "script_name",
    "script_rel",
    "tables",
    "writer_chain",
]
