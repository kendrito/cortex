"""Capability routing — choosing which specialist runs a node, and saying why.

Routing is a decision somebody will eventually disagree with, so the design
question is not "pick well" but "explain the pick". Every candidate is scored
and *every rejection carries a reason*: an unexplained routing decision is one
nobody can argue with, and the argument is how a bad rule gets found.

Three rules:

**A node with no viable candidate fails before the run starts.** Discovering
mid-run that nothing can do step four wastes steps one through three, and
leaves partial writes behind.

**Ambiguity is resolved deterministically, then reported.** Two equally good
candidates is a modelling gap in the registry — the router picks the stable
one and says the tie happened, rather than silently alternating between them
and making a routing regression unreproducible.

**A pinned agent is checked, not trusted.** A node naming an agent that lacks
the capability it needs is a stale pin, and stale pins are what a registry
refactor leaves behind.

**A node's required tools are a filter, not a preference** (Task 85). A
candidate that declares the capability but lacks a tool in the node's
`requires_tools` is rejected with the missing tools as its reason, exactly
like a write scope that does not fit. A verifier staffed by an agent that
cannot run tests burns every attempt on "no shell available" — the Task 78
live run's failure — so the router refuses it up front.

**A gate is never routed** (Task 85). `kind: gate` is a human decision; it
has no capability and no agent, and `route` leaves it out of the staffing.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §3,
docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §2

Verifies: REQ-AIDLC-010, REQ-AIDLC-012
"""

from __future__ import annotations

from dataclasses import dataclass

from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.orchestration.scheduler import scopes_overlap
from aidlc.cli.orchestration.schema import Node, Workflow


class RoutingError(ValueError):
    """Raised when a workflow cannot be staffed by the available registry."""


@dataclass(frozen=True)
class Candidate:
    agent_id: str
    score: int
    accepted: bool
    reason: str

    def __str__(self) -> str:  # pragma: no cover - display only
        mark = "chosen " if self.accepted else "rejected"
        return f"{mark} {self.agent_id} ({self.score}): {self.reason}"


@dataclass(frozen=True)
class Assignment:
    node_id: str
    agent_id: str
    candidates: tuple[Candidate, ...]
    tied_with: tuple[str, ...] = ()

    def explain(self) -> str:
        lines = [f"{self.node_id} -> {self.agent_id}"]
        for candidate in self.candidates:
            lines.append(f"    {candidate}")
        if self.tied_with:
            lines.append(
                f"    tie broken by id; equally scored: "
                f"{', '.join(self.tied_with)}")
        return "\n".join(lines)


# Why a candidate scores what it does. Higher is better; the weights are
# small integers on purpose — a scoring function nobody can hold in their
# head is a scoring function nobody will correct.
_EXACT_CAPABILITY = 10
_WRITE_SCOPE_FITS = 5
_ROLE_FITS = 3
_FEWER_EXTRA_CAPABILITIES = 1     # per capability *not* held, up to a cap
_SPECIALIZATION_CAP = 5

# Which roles are plausible for which node capability. Advisory: it breaks
# ties, it never excludes.
_ROLE_HINTS: dict[str, frozenset[str]] = {
    "planning": frozenset({"planner", "analyst"}),
    "analysis": frozenset({"analyst"}),
    "review": frozenset({"reviewer", "analyst"}),
    "testing": frozenset({"tester", "implementer"}),
    "integration": frozenset({"integrator"}),
    "orchestration": frozenset({"planner"}),
}


def _fits_scope(spec: AgentSpec, node: Node) -> bool:
    """Whether the agent may write everywhere the node needs to.

    A node with no write scope needs nothing; an agent with no write scope
    cannot serve a node that writes.
    """
    if not node.write_scope:
        return True
    if not spec.permissions.may_use("write"):
        return False
    return all(
        any(scopes_overlap([needed], [held])
            for held in spec.permissions.write_scope)
        for needed in node.write_scope
    )


def missing_tools(spec: AgentSpec, node: Node) -> list[str]:
    """The tools `node` requires that `spec` does not hold, in node order."""
    return [tool for tool in node.requires_tools
            if not spec.permissions.may_use(tool)]


def score(spec: AgentSpec, node: Node) -> tuple[int, str]:
    """Score `spec` for `node`, with the reason for the score."""
    if not spec.has_capability(node.capability):
        return 0, f"does not declare capability {node.capability!r}"

    missing = missing_tools(spec, node)
    if missing:
        return 0, f"lacks required tool(s) {missing}"

    points = _EXACT_CAPABILITY
    reasons = [f"declares {node.capability!r}"]
    if node.requires_tools:
        reasons.append(f"holds {list(node.requires_tools)}")

    if node.write_scope:
        if _fits_scope(spec, node):
            points += _WRITE_SCOPE_FITS
            reasons.append("write scope covers the node's")
        else:
            return 0, (
                f"write scope {list(spec.permissions.write_scope)} does not "
                f"cover the node's {list(node.write_scope)}")

    hinted = _ROLE_HINTS.get(node.capability)
    if hinted and spec.role in hinted:
        points += _ROLE_FITS
        reasons.append(f"role {spec.role!r} suits {node.capability!r}")

    # Prefer the specialist over the generalist. An agent declaring eight
    # capabilities is a worse fit for any one of them than an agent
    # declaring two — its context and its packs are spread thinner.
    extra = max(0, len(spec.capabilities) - 1)
    specialization = max(0, _SPECIALIZATION_CAP - extra) * _FEWER_EXTRA_CAPABILITIES
    points += specialization
    if specialization:
        reasons.append(f"specialist ({len(spec.capabilities)} capabilities)")

    return points, "; ".join(reasons)


def route_node(node: Node, registry: dict[str, AgentSpec]) -> Assignment:
    """Choose an agent for one node, recording every candidate."""
    if node.is_pause:
        raise RoutingError(
            f"node {node.id!r} is a pause: no agent runs it; it completes "
            "only through `aidlc run answer`")
    if node.is_gate:
        raise RoutingError(
            f"node {node.id!r} is a gate: no agent runs it; it completes "
            f"only through `aidlc run approve` ({node.approval} approval)")
    if node.agent:
        return _route_pinned(node, registry)

    candidates: list[Candidate] = []
    for agent_id, spec in sorted(registry.items()):
        points, reason = score(spec, node)
        candidates.append(Candidate(agent_id, points, accepted=False,
                                    reason=reason))

    viable = [c for c in candidates if c.score > 0]
    if not viable:
        rejections = "; ".join(f"{c.agent_id}: {c.reason}" for c in candidates)
        needs = f"capability {node.capability!r}"
        if node.requires_tools:
            needs += f" and tools {list(node.requires_tools)}"
        raise RoutingError(
            f"node {node.id!r} needs {needs} and no agent can serve it. "
            f"Discovering this mid-run would waste every step before it. "
            f"Candidates: {rejections or '(registry is empty)'}"
        )

    best = max(c.score for c in viable)
    tied = sorted(c.agent_id for c in viable if c.score == best)
    chosen = tied[0]   # deterministic: same registry, same choice, always

    final = tuple(
        Candidate(c.agent_id, c.score, accepted=c.agent_id == chosen,
                  reason=c.reason)
        for c in candidates
    )
    return Assignment(node.id, chosen, final,
                      tied_with=tuple(t for t in tied if t != chosen))


def _route_pinned(node: Node, registry: dict[str, AgentSpec]) -> Assignment:
    """Honour `node.agent`, but verify it — stale pins survive refactors."""
    spec = registry.get(node.agent)
    if spec is None:
        raise RoutingError(
            f"node {node.id!r} pins agent {node.agent!r}, which is not in the "
            f"registry. Known: {', '.join(sorted(registry)) or '(none)'}")
    points, reason = score(spec, node)
    if points == 0:
        raise RoutingError(
            f"node {node.id!r} pins agent {node.agent!r}, but it {reason}. A "
            "pin is checked, not trusted — this is what a registry refactor "
            "leaves behind.")
    return Assignment(
        node.id, node.agent,
        (Candidate(node.agent, points, accepted=True,
                   reason=f"pinned by the workflow; {reason}"),))


def route(workflow: Workflow,
          registry: dict[str, AgentSpec]) -> dict[str, Assignment]:
    """Staff every node, or fail naming all the nodes that cannot be staffed.

    Reports *every* unstaffable node rather than the first: fixing them one
    error at a time is how a five-minute registry edit becomes five. Gates
    are not staffed and are absent from the result.
    """
    assignments: dict[str, Assignment] = {}
    problems: list[str] = []
    for node in workflow.nodes:
        if node.runs_no_agent:
            continue
        try:
            assignments[node.id] = route_node(node, registry)
        except RoutingError as exc:
            problems.append(str(exc))
    if problems:
        raise RoutingError("\n".join(problems))
    return assignments


def explain(workflow: Workflow, registry: dict[str, AgentSpec]) -> str:
    """A human-readable account of how each node was staffed, or why not."""
    lines: list[str] = []
    for node in workflow.nodes:
        if node.is_pause:
            lines.append(f"{node.id} -> PAUSE (asks a human; no agent runs it, "
                         "`aidlc run answer` completes it)")
            lines.append("")
            continue
        if node.is_gate:
            lines.append(f"{node.id} -> GATE ({node.approval} approval; no "
                         "agent runs it, `aidlc run approve` completes it)")
            lines.append("")
            continue
        try:
            text = route_node(node, registry).explain()
        except RoutingError as exc:
            text = f"{node.id} -> UNSTAFFED\n    {exc}"
        if node.requires_tools:
            head, _, rest = text.partition("\n")
            text = (f"{head}\n    requires tools: "
                    f"{', '.join(node.requires_tools)}"
                    + (f"\n{rest}" if rest else ""))
        lines.append(text)
        lines.append("")
    return "\n".join(lines).rstrip()


def validate(workflow: Workflow, registry: dict[str, AgentSpec]) -> list[str]:
    """Problems that would stop this workflow running against this registry."""
    try:
        route(workflow, registry)
    except RoutingError as exc:
        return str(exc).splitlines()
    return []


__all__ = [
    "Assignment", "Candidate", "RoutingError",
    "explain", "missing_tools", "route", "route_node", "score", "validate",
]
