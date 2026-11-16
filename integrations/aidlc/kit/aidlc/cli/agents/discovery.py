"""Capability discovery — evidence-based, confidence-scored suggestions.

Answers "what kind of project is this?" by looking at what is on disk, and
turns that into a list of specialists a maintainer might want. It **never**
enables anything.

That restraint is the whole design. An auto-enabled specialist is a worker
with write permissions that nobody chose, in a repository nobody asked it to
touch. A wrong suggestion costs one glance; a wrong activation costs a diff.
So `discover()` returns findings, and only `aidlc agents apply` — with an
explicit flag — writes.

Every suggestion carries the evidence that produced it, because "why is this
here?" has to be answerable without re-running the scan. A recommendation with
no evidence is a guess wearing a confidence score.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §4

Verifies: REQ-AIDLC-010, REQ-AIDLC-020
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

# Directories never worth scanning: vendored code and build output describe
# somebody else's project, and a `node_modules` deep enough will suggest every
# capability that exists.
SKIP_DIRS = frozenset({
    ".git", ".venv", "venv", "node_modules", "__pycache__", "dist", "build",
    ".mypy_cache", ".pytest_cache", ".ruff_cache", "vendor", "target",
    ".tox", ".next", ".nuxt", "coverage", "htmlcov",
})

# How deep to walk. Evidence for what a project *is* sits near its root;
# going deeper mostly finds fixtures and examples.
MAX_DEPTH = 3


@dataclass(frozen=True)
class Evidence:
    """One observation supporting a capability."""
    path: str
    reason: str
    weight: float


@dataclass(frozen=True)
class Suggestion:
    """A capability the project appears to have, and why."""
    capability: str
    confidence: float          # 0.0 - 1.0
    evidence: tuple[Evidence, ...]
    agents: tuple[str, ...] = field(default_factory=tuple)

    @property
    def strength(self) -> str:
        if self.confidence >= 0.8:
            return "strong"
        if self.confidence >= 0.5:
            return "likely"
        return "weak"

    def explain(self) -> str:
        lines = [f"{self.capability} ({self.strength}, {self.confidence:.2f})"]
        for item in self.evidence:
            lines.append(f"    {item.path} — {item.reason}")
        if self.agents:
            lines.append(f"    suggests: {', '.join(self.agents)}")
        return "\n".join(lines)


# Marker files and what they imply. Weights are deliberately conservative:
# a manifest naming a framework is strong evidence, a file extension is not.
#
# (glob, capability, weight, reason)
_MARKERS: tuple[tuple[str, str, float, str], ...] = (
    # Python
    ("pyproject.toml", "python", 0.9, "Python project manifest"),
    ("setup.py", "python", 0.8, "Python project manifest"),
    ("requirements*.txt", "python", 0.7, "Python dependency list"),
    ("Pipfile", "python", 0.7, "Python dependency list"),
    ("*.py", "python", 0.3, "Python source"),

    # Frontend
    ("package.json", "frontend", 0.6, "Node package manifest"),
    ("tsconfig.json", "typescript", 0.9, "TypeScript configuration"),
    ("*.tsx", "react", 0.8, "React component in TypeScript"),
    ("*.jsx", "react", 0.7, "React component"),
    ("next.config.js", "react", 0.8, "Next.js configuration"),
    ("vite.config.ts", "frontend", 0.6, "Vite configuration"),

    # Database
    ("*.sql", "database", 0.7, "SQL source"),
    ("alembic.ini", "database", 0.9, "Alembic migration configuration"),
    ("schema.prisma", "database", 0.9, "Prisma schema"),
    ("migrations", "database", 0.6, "migrations directory"),
    ("db", "database", 0.4, "database directory"),

    # Testing
    ("pytest.ini", "testing", 0.8, "pytest configuration"),
    ("tox.ini", "testing", 0.6, "tox configuration"),
    ("jest.config.js", "testing", 0.8, "Jest configuration"),
    ("vitest.config.ts", "testing", 0.8, "Vitest configuration"),
    ("tests", "testing", 0.6, "tests directory"),
    ("test", "testing", 0.5, "test directory"),
)

# Capabilities every project has, whatever is on disk. Suggesting these from
# evidence would be theatre — the lifecycle needs them regardless.
_UNIVERSAL: tuple[tuple[str, str], ...] = (
    ("planning", "every project plans work"),
    ("review", "every project reviews changes"),
    ("integration", "every project integrates changes"),
    ("analysis", "every project triages failures"),
)


def _iter_paths(root: Path, max_depth: int = MAX_DEPTH):
    """Walk the project, skipping vendored and generated trees."""
    stack: list[tuple[Path, int]] = [(root, 0)]
    while stack:
        directory, depth = stack.pop()
        try:
            entries = sorted(directory.iterdir())
        except OSError:
            continue
        for entry in entries:
            hidden_or_vendored = (entry.name in SKIP_DIRS
                                  or entry.name.startswith("."))
            if hidden_or_vendored and entry.name != ".github":
                continue
            yield entry, depth
            if entry.is_dir() and depth < max_depth:
                stack.append((entry, depth + 1))


def collect_evidence(root: Path) -> dict[str, list[Evidence]]:
    """Evidence per capability, strongest first."""
    import fnmatch

    found: dict[str, list[Evidence]] = {}
    for entry, _depth in _iter_paths(root):
        try:
            rel = entry.relative_to(root).as_posix()
        except ValueError:  # pragma: no cover - defensive
            continue
        name = entry.name
        for pattern, capability, weight, reason in _MARKERS:
            is_dir_marker = "." not in pattern and "*" not in pattern
            if is_dir_marker:
                if not (entry.is_dir() and name == pattern):
                    continue
            elif not fnmatch.fnmatch(name, pattern):
                continue
            bucket = found.setdefault(capability, [])
            # One piece of evidence per (capability, reason): fifty .py files
            # are not fifty independent observations.
            if any(e.reason == reason for e in bucket):
                continue
            bucket.append(Evidence(rel, reason, weight))

    for evidence in found.values():
        evidence.sort(key=lambda e: (-e.weight, e.path))
    return found


def _confidence(evidence: list[Evidence]) -> float:
    """Combine evidence without letting weak signals accumulate into certainty.

    Independent weak observations should raise confidence, but ten file
    extensions must not add up to the certainty of one project manifest. Each
    subsequent piece contributes a diminishing share of the remaining gap.
    """
    confidence = 0.0
    for item in evidence:
        confidence += (1.0 - confidence) * item.weight
    return round(min(confidence, 0.99), 2)


def discover(root: Path, registry: dict | None = None,
             *, include_universal: bool = True) -> list[Suggestion]:
    """Suggest capabilities for `root`. Writes nothing, enables nothing.

    When `registry` is given, each suggestion names the specs that declare the
    capability — so a maintainer sees which specialist would be added, not just
    an abstract tag.
    """
    found = collect_evidence(root)
    suggestions: list[Suggestion] = []

    for capability, evidence in found.items():
        suggestions.append(Suggestion(
            capability=capability,
            confidence=_confidence(evidence),
            evidence=tuple(evidence),
            agents=_agents_for(capability, registry),
        ))

    if include_universal:
        for capability, reason in _UNIVERSAL:
            if capability in found:
                continue
            suggestions.append(Suggestion(
                capability=capability,
                confidence=1.0,
                evidence=(Evidence(".", reason, 1.0),),
                agents=_agents_for(capability, registry),
            ))

    suggestions.sort(key=lambda s: (-s.confidence, s.capability))
    return suggestions


def _agents_for(capability: str, registry: dict | None) -> tuple[str, ...]:
    if not registry:
        return ()
    return tuple(sorted(
        spec_id for spec_id, spec in registry.items()
        if capability in spec.capabilities
    ))


def recommended_agents(suggestions: list[Suggestion],
                       *, threshold: float = 0.5) -> list[str]:
    """Spec ids worth proposing, from suggestions above `threshold`.

    The threshold exists so a single `.py` fixture in a TypeScript repository
    does not propose a Python developer. Below it, the evidence is reported
    but nothing is proposed.
    """
    out: set[str] = set()
    for suggestion in suggestions:
        if suggestion.confidence >= threshold:
            out.update(suggestion.agents)
    return sorted(out)


__all__ = [
    "MAX_DEPTH",
    "SKIP_DIRS",
    "Evidence",
    "Suggestion",
    "collect_evidence",
    "discover",
    "recommended_agents",
]
