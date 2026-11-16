"""Workflow definitions — parsing, validation, and normalization.

A WorkflowDefinition is a dependency graph of nodes, each naming a capability
rather than a specific agent, so routing stays a run-time decision.

**Edges are derived from `inputs`, never declared separately.** One
representation cannot disagree with itself; two can. A node is ready when every
artifact it consumes exists, and that is the only readiness rule.

Everything here fails closed. A cycle, an input nothing produces, a duplicate
node id, or a writing node with no scope is a validation error rather than a
run that hangs at "in progress" forever with no explanation.

**A node says what it needs, not only what it is** (Task 85). `capability`
names the kind of work; the optional `requires_tools` names the tools of the
closed AgentSpec vocabulary the work cannot be done without, so routing can
refuse an agent that declares the capability but could never finish the job
— a verifier that cannot run tests.

**A human decision is a node of its own kind** (Task 85). `kind: gate` (the
default is `task`) runs no agent: it has no capability, agent, tools,
budgets, or write scope, requires `approval: human`, and produces exactly
one artifact, its approval. Only an approval completes it.

**A node can ask** (Task 113, ADR-008 decision 6). `kind: pause` runs no
agent either: it reads `{question, options[]}` from its one input, the
run pauses until a human answers with `aidlc run answer`, and its one
output is the choice (`gates.answer_value`). Like a gate it declares no
capability, agent, tools, budgets, write scope, or approval.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §2

Verifies: REQ-AIDLC-012
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

SCHEMA_VERSION = 1
WORKFLOWS_DIRNAME = "workflows"
DEFAULTS_DIRNAME = "defaults"

# Approval kinds a node may require before it is admitted.
APPROVALS = frozenset({"human"})

# Node kinds (Task 85). A `task` is staffed by an agent; a `gate` is a human
# decision that no agent runs.
TASK = "task"
GATE = "gate"
PAUSE = "pause"     # a question put to a human (Task 113)
NODE_KINDS = (TASK, GATE, PAUSE)

# The tools a node may require: the closed AgentSpec vocabulary
# (`aidlc/cli/agents/validation.py` KNOWN_TOOLS), repeated here so the
# schema does not depend on the registry's validator. A test pins the two
# together.
TOOLS = frozenset({
    "read", "write", "run-tests", "run-build", "run-shell", "network",
    "search", "review", "approve",
})

_ID_RE = re.compile(r"^[a-z][a-z0-9-]*$")
_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")

# Budgets, their defaults, and why each exists.
_BUDGET_DEFAULTS: dict[str, int] = {
    # A repair loop that never gives up is the most common way an agent run
    # burns a budget with nothing to show.
    "max_attempts_per_node": 3,
    # ADR-002's default. More concurrency multiplies scope conflicts faster
    # than it multiplies throughput.
    "max_concurrent_nodes": 3,
    # A wall clock is the only bound that still applies when a worker is
    # stuck rather than failing.
    "max_wall_clock_seconds": 3600,
}

_NODE_KEYS = frozenset({
    "id", "capability", "inputs", "outputs", "write_scope", "approval",
    "agent", "budgets", "summary", "kind", "requires_tools",
})

# Keys that would make a gate run, staff, or budget something. A gate is a
# human decision: a node declaring any of these should have been a task.
_GATE_FORBIDDEN = ("capability", "agent", "requires_tools", "budgets")


class WorkflowError(ValueError):
    """Raised when a workflow cannot be trusted to run."""


@dataclass(frozen=True)
class Node:
    id: str
    capability: str
    inputs: tuple[str, ...] = ()
    outputs: tuple[str, ...] = ()
    write_scope: tuple[str, ...] = ()
    approval: str = ""
    agent: str = ""            # pin a specific spec; default is capability routing
    budgets: dict[str, int] = field(default_factory=dict)
    summary: str = ""
    kind: str = TASK           # "task" (staffed by an agent) or "gate"
    requires_tools: tuple[str, ...] = ()   # tools the staffing agent must hold

    @property
    def writes(self) -> bool:
        return bool(self.write_scope)

    @property
    def is_gate(self) -> bool:
        return self.kind == GATE

    @property
    def is_pause(self) -> bool:
        return self.kind == PAUSE

    @property
    def runs_no_agent(self) -> bool:
        """A gate or a pause: a human completes it, never an agent."""
        return self.kind in (GATE, PAUSE)


@dataclass(frozen=True)
class Workflow:
    id: str
    version: str
    summary: str
    nodes: tuple[Node, ...]
    budgets: dict[str, int] = field(default_factory=dict)
    schema_version: int = SCHEMA_VERSION
    source: str = ""

    def node(self, node_id: str) -> Node:
        for node in self.nodes:
            if node.id == node_id:
                return node
        raise KeyError(node_id)

    @property
    def producers(self) -> dict[str, str]:
        """artifact name -> the node that produces it."""
        return {out: node.id for node in self.nodes for out in node.outputs}

    def dependencies(self, node_id: str) -> tuple[str, ...]:
        """Node ids `node_id` waits on, derived from its inputs."""
        producers = self.producers
        node = self.node(node_id)
        return tuple(dict.fromkeys(
            producers[name] for name in node.inputs if name in producers))

    def roots(self) -> tuple[str, ...]:
        return tuple(n.id for n in self.nodes if not n.inputs)

    def budget(self, name: str, node_id: str | None = None) -> int:
        """A node's budget, falling back to the workflow's, then the default."""
        if node_id is not None:
            node_budgets = self.node(node_id).budgets
            if name in node_budgets:
                return int(node_budgets[name])
        if name in self.budgets:
            return int(self.budgets[name])
        return _BUDGET_DEFAULTS[name]


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


def normalize(data: dict[str, Any], *, source: str = "<workflow>") -> Workflow:
    """Validate and normalize a parsed workflow. Raises on any problem."""
    raw_version = data.get("schema_version")
    if raw_version is None:
        raise WorkflowError(f"{source}: no schema_version")
    if not isinstance(raw_version, int):
        raise WorkflowError(f"{source}: schema_version must be an integer")
    if raw_version > SCHEMA_VERSION:
        raise WorkflowError(
            f"{source}: unsupported schema_version {raw_version}; this kit "
            f"implements {SCHEMA_VERSION}")

    workflow_id = str(data.get("id") or "")
    if not _ID_RE.match(workflow_id):
        raise WorkflowError(
            f"{source}: id {workflow_id!r} must match [a-z][a-z0-9-]*")

    version = str(data.get("version") or "")
    if not _SEMVER_RE.match(version):
        raise WorkflowError(f"{source}: version {version!r} is not semver")

    raw_nodes = data.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise WorkflowError(f"{source}: at least one node is required")

    nodes: list[Node] = []
    seen: set[str] = set()
    for i, raw in enumerate(raw_nodes):
        node = _normalize_node(raw, source, i)
        if node.id in seen:
            raise WorkflowError(
                f"{source}: duplicate node id {node.id!r} — every reference to "
                "it would be ambiguous")
        seen.add(node.id)
        nodes.append(node)

    workflow = Workflow(
        id=workflow_id,
        version=version,
        summary=str(data.get("summary") or ""),
        nodes=tuple(nodes),
        budgets=_normalize_budgets(data.get("budgets"), source),
        schema_version=raw_version,
        source=source,
    )
    _validate_graph(workflow, source)
    return workflow


def _normalize_node(raw: Any, source: str, index: int) -> Node:
    where = f"{source}: nodes[{index}]"
    if not isinstance(raw, dict):
        raise WorkflowError(f"{where} must be a mapping")

    node_id = str(raw.get("id") or "")
    if not _ID_RE.match(node_id):
        raise WorkflowError(f"{where}: id {node_id!r} must match [a-z][a-z0-9-]*")

    kind = str(raw.get("kind") or TASK)
    if kind not in NODE_KINDS:
        raise WorkflowError(
            f"{where} ({node_id}): kind {kind!r} not in {sorted(NODE_KINDS)}")

    approval = str(raw.get("approval") or "")
    if approval and approval not in APPROVALS:
        raise WorkflowError(
            f"{where} ({node_id}): approval {approval!r} not in {sorted(APPROVALS)}")

    if kind == GATE:
        return _normalize_gate(raw, where, node_id, approval)
    if kind == PAUSE:
        return _normalize_pause(raw, where, node_id, approval)

    capability = str(raw.get("capability") or "")
    if not capability:
        raise WorkflowError(
            f"{where} ({node_id}): capability is required — a node with none "
            "can never be routed to a worker")

    outputs = _required_outputs(raw, where, node_id)

    write_scope = _as_tuple(raw.get("write_scope"), where, "write_scope")
    if "write_scope" not in raw:
        raise WorkflowError(
            f"{where} ({node_id}): write_scope is required. Write `[]` for a "
            "read-only node — an absent scope must never mean unbounded "
            "writes, which is the isolation the scheduler depends on.")

    return Node(
        id=node_id,
        capability=capability,
        inputs=_as_tuple(raw.get("inputs"), where, "inputs"),
        outputs=outputs,
        write_scope=write_scope,
        approval=approval,
        agent=str(raw.get("agent") or ""),
        budgets=_normalize_budgets(raw.get("budgets"), where, partial=True),
        summary=str(raw.get("summary") or ""),
        kind=TASK,
        requires_tools=_requires_tools(raw, where, node_id, write_scope),
    )


def _required_outputs(raw: dict[str, Any], where: str,
                      node_id: str) -> tuple[str, ...]:
    outputs = _as_tuple(raw.get("outputs"), where, "outputs")
    if not outputs:
        raise WorkflowError(
            f"{where} ({node_id}): at least one output is required. A node "
            "nothing can wait on cannot be sequenced, and its completion is "
            "unobservable.")
    return outputs


def _requires_tools(raw: dict[str, Any], where: str, node_id: str,
                    write_scope: tuple[str, ...]) -> tuple[str, ...]:
    """`requires_tools`, checked against the closed tool vocabulary.

    A misspelt tool is refused rather than ignored: a requirement nobody can
    hold makes the node unstaffable, and one silently dropped lets the
    router pick the agent that cannot do the job — the defect this field
    exists to prevent.
    """
    value = raw.get("requires_tools")
    if value is not None and not isinstance(value, list):
        raise WorkflowError(
            f"{where} ({node_id}): requires_tools must be a list of tools")
    tools = _as_tuple(value, where, "requires_tools")
    unknown = [tool for tool in tools if tool not in TOOLS]
    if unknown:
        raise WorkflowError(
            f"{where} ({node_id}): requires_tools names unknown tool "
            f"{unknown[0]!r}; known: {sorted(TOOLS)}")
    if "write" in tools and not write_scope:
        raise WorkflowError(
            f"{where} ({node_id}): requires_tools names 'write' but the node "
            "declares no write_scope; a read-only node is never granted "
            "`write`, so no agent could serve it")
    return tools


def _normalize_gate(raw: dict[str, Any], where: str, node_id: str,
                    approval: str) -> Node:
    """A gate: a human decision, recorded as one approval artifact."""
    if approval != "human":
        raise WorkflowError(
            f'{where} ({node_id}): a gate must declare approval: "human" — '
            "a gate nobody has to approve is a node that never completes")
    present = [key for key in _GATE_FORBIDDEN if raw.get(key)]
    if present:
        raise WorkflowError(
            f"{where} ({node_id}): a gate runs no agent, so it may not "
            f"declare {', '.join(present)}; make it a `task` if an agent "
            "should do work after the approval")
    if _as_tuple(raw.get("write_scope"), where, "write_scope"):
        raise WorkflowError(
            f"{where} ({node_id}): a gate writes nothing; its write_scope "
            "must be absent or []")
    outputs = _required_outputs(raw, where, node_id)
    if len(outputs) != 1:
        raise WorkflowError(
            f"{where} ({node_id}): a gate produces exactly one output, its "
            f"approval artifact; got {list(outputs)}")
    return Node(
        id=node_id,
        capability="",
        inputs=_as_tuple(raw.get("inputs"), where, "inputs"),
        outputs=outputs,
        write_scope=(),
        approval=approval,
        summary=str(raw.get("summary") or ""),
        kind=GATE,
    )


def _normalize_pause(raw: dict[str, Any], where: str, node_id: str,
                     approval: str) -> Node:
    """A pause: one question in, one human answer out (Task 113)."""
    present = [key for key in _GATE_FORBIDDEN if raw.get(key)]
    if approval:
        present.append("approval")
    if present:
        raise WorkflowError(
            f"{where} ({node_id}): a pause runs no agent and is answered, not "
            f"approved, so it may not declare {', '.join(present)}")
    if _as_tuple(raw.get("write_scope"), where, "write_scope"):
        raise WorkflowError(
            f"{where} ({node_id}): a pause writes nothing; its write_scope "
            "must be absent or []")
    inputs = _as_tuple(raw.get("inputs"), where, "inputs")
    if len(inputs) != 1:
        raise WorkflowError(
            f"{where} ({node_id}): a pause reads exactly one input, the "
            f"artifact holding its question and options; got {list(inputs)}")
    outputs = _required_outputs(raw, where, node_id)
    if len(outputs) != 1:
        raise WorkflowError(
            f"{where} ({node_id}): a pause produces exactly one output, the "
            f"answer; got {list(outputs)}")
    return Node(
        id=node_id,
        capability="",
        inputs=inputs,
        outputs=outputs,
        write_scope=(),
        summary=str(raw.get("summary") or ""),
        kind=PAUSE,
    )


def _normalize_budgets(raw: Any, source: str, *,
                       partial: bool = False) -> dict[str, int]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise WorkflowError(f"{source}: budgets must be a mapping")
    out: dict[str, int] = {}
    for key, value in raw.items():
        if key not in _BUDGET_DEFAULTS:
            raise WorkflowError(
                f"{source}: unknown budget {key!r}; known: "
                f"{sorted(_BUDGET_DEFAULTS)}")
        if not isinstance(value, int) or value <= 0:
            raise WorkflowError(
                f"{source}: budgets.{key} must be a positive integer, got "
                f"{value!r}. Zero or negative would make the run terminate "
                "before it started, which is a confusing way to say 'off'.")
        out[key] = value
    if partial:
        out.pop("max_concurrent_nodes", None)  # run-level only
    return out


def _as_tuple(raw: Any, source: str, key: str) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list):
        raise WorkflowError(f"{source}: {key} must be a list")
    return tuple(dict.fromkeys(str(item) for item in raw))


# ---------------------------------------------------------------------------
# Graph validation
# ---------------------------------------------------------------------------


def _validate_graph(workflow: Workflow, source: str) -> None:
    producers = workflow.producers

    # Every artifact produced exactly once. Two producers make "the" artifact
    # ambiguous, and consumers would race.
    counts: dict[str, list[str]] = {}
    for node in workflow.nodes:
        for name in node.outputs:
            counts.setdefault(name, []).append(node.id)
    for name, nodes in counts.items():
        if len(nodes) > 1:
            raise WorkflowError(
                f"{source}: artifact {name!r} is produced by {nodes}; a "
                "consumer could not tell which one it waited for")

    for node in workflow.nodes:
        for name in node.inputs:
            if name not in producers:
                raise WorkflowError(
                    f"{source}: node {node.id!r} consumes unknown artifact "
                    f"{name!r}, which nothing produces. The run would sit at "
                    "'in progress' forever rather than failing.")
            if producers[name] == node.id:
                raise WorkflowError(
                    f"{source}: node {node.id!r} consumes its own output "
                    f"{name!r}")

    _reject_cycles(workflow, source)


def _reject_cycles(workflow: Workflow, source: str) -> None:
    """Kahn's algorithm: a graph with a cycle never fully drains."""
    remaining = {node.id: set(workflow.dependencies(node.id))
                 for node in workflow.nodes}
    while True:
        ready = sorted(n for n, deps in remaining.items() if not deps)
        if not ready:
            break
        for node_id in ready:
            del remaining[node_id]
        for deps in remaining.values():
            deps.difference_update(ready)
    if remaining:
        raise WorkflowError(
            f"{source}: cycle detected among {sorted(remaining)} — these nodes "
            "each wait on another's output, so none is ever ready")


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def workflows_dir(root: Path) -> Path:
    return root / "aidlc" / WORKFLOWS_DIRNAME


def defaults_dir(root: Path) -> Path:
    return workflows_dir(root) / DEFAULTS_DIRNAME


def load_workflow(path: Path) -> Workflow:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise WorkflowError(f"{path.name}: not parseable: {exc}") from exc
    else:
        try:
            data = yaml_loads(text)
        except YamlLiteError as exc:
            raise WorkflowError(f"{path.name}: not parseable: {exc}") from exc
    return normalize(data, source=path.name)


def load_workflows(root: Path) -> dict[str, Workflow]:
    """Shipped presets first, then the project's own.

    A project workflow with the same id replaces a preset outright — whole
    record, same rule as the agent registry. Merging two graphs field by field
    would produce a third graph nobody wrote.
    """
    out: dict[str, Workflow] = {}
    for directory in (defaults_dir(root), workflows_dir(root)):
        if not directory.is_dir():
            continue
        seen: dict[str, str] = {}
        for path in sorted(directory.iterdir()):
            if path.is_dir() or path.suffix.lower() not in (".yml", ".yaml", ".json"):
                continue
            workflow = load_workflow(path)
            if workflow.id in seen:
                raise WorkflowError(
                    f"duplicate workflow id {workflow.id!r} in "
                    f"{directory.name}: {seen[workflow.id]} and "
                    f"{workflow.source}")
            seen[workflow.id] = workflow.source
            out[workflow.id] = workflow
    return dict(sorted(out.items()))


def to_dict(workflow: Workflow) -> dict[str, Any]:
    """Normalized serialization. Round-trips through `normalize`."""
    return {
        "schema_version": workflow.schema_version,
        "id": workflow.id,
        "version": workflow.version,
        "summary": workflow.summary,
        "budgets": dict(workflow.budgets),
        "nodes": [
            {
                "id": n.id,
                **({"kind": n.kind} if n.runs_no_agent else {}),
                **({"capability": n.capability} if n.capability else {}),
                "inputs": list(n.inputs),
                "outputs": list(n.outputs),
                "write_scope": list(n.write_scope),
                **({"requires_tools": list(n.requires_tools)}
                   if n.requires_tools else {}),
                **({"approval": n.approval} if n.approval else {}),
                **({"agent": n.agent} if n.agent else {}),
                **({"budgets": dict(n.budgets)} if n.budgets else {}),
                **({"summary": n.summary} if n.summary else {}),
            }
            for n in workflow.nodes
        ],
    }


def unknown_node_keys(raw: dict[str, Any]) -> list[str]:
    """Node keys this schema does not model. Preserved and ignored."""
    return sorted(set(raw) - _NODE_KEYS)


__all__ = [
    "APPROVALS", "GATE", "NODE_KINDS", "PAUSE", "SCHEMA_VERSION", "TASK", "TOOLS",
    "Node", "Workflow", "WorkflowError",
    "load_workflow", "load_workflows", "normalize", "to_dict",
    "unknown_node_keys", "workflows_dir",
]
