"""Authorized, bounded context assembly.

Turns "what should this worker know?" into a record you can audit. The
question that has to be answerable after the fact is *"why did the agent not
know X?"* — and it has to be answerable from an artifact, not by re-running
with more logging.

The pipeline is ordered, and the order is the point:

    collect -> authorize -> budget -> digest

**Authorize before budget.** If budgeting ran first, a denied file could
consume the budget that a permitted one needed, and the exclusion reason
recorded would be "budget" rather than "denied" — a materially different
diagnosis.

**Deny wins, always.** Evaluated after every allow rule. A selector that
would have included a denied path is recorded as `denied`, never silently
skipped: silence means the author believes they included something they did
not.

**Content is not persisted by default.** The manifest records path, size, and
a content digest. That is enough to prove which bytes influenced an attempt
and to detect staleness, without copying the repository — including its
secrets — into a run artifact.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §5

Verifies: REQ-AIDLC-011, REQ-AIDLC-015, REQ-AIDLC-019
"""

from __future__ import annotations

import fnmatch
import hashlib
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from aidlc.cli.agents.packs import Pack
from aidlc.cli.agents.registry import LEGACY_CONTEXT_BYTES, AgentSpec

# Absent a spec budget and a declared tier, this is what a worker gets. Large
# enough for a real task, small enough that "everything" is never the answer.
# A spec that declares `model_tier` gets that tier's default instead
# (`AgentSpec.context_budget_bytes`, Task 73).
DEFAULT_BUDGET_BYTES = LEGACY_CONTEXT_BYTES

# Always denied, whatever a selector says. These are the shapes that carry
# credentials; the list mirrors the prompt log's redaction patterns.
ALWAYS_DENY = (
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/id_rsa*",
    "**/secrets/**",
    "**/.aws/**",
    "**/.ssh/**",
    "**/.git/**",
    # Run state: ledgers, artifact blobs, other nodes' worktrees. A worker
    # reads a predecessor's output through the artifact store, which verifies
    # it, never by globbing into another run's directory.
    "aidlc/.runs/**",
)

_SECRET_CONTENT = (
    re.compile(r"sk-[a-zA-Z0-9]{40,}"),
    re.compile(r"sk-ant-[a-zA-Z0-9-]{40,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[a-zA-Z0-9]{36}"),
    re.compile(r"glpat-[a-zA-Z0-9_-]{20}"),
)

Reason = str  # "included" | "denied" | "budget" | "duplicate" | "unreadable"


class ContextError(ValueError):
    """Raised when assembly cannot proceed safely."""


@dataclass(frozen=True)
class Entry:
    """One candidate for the bundle, included or not, and why."""
    path: str            # repo-relative, forward slashes
    origin: str          # "pack" | "task" | "design" | "selector" | "artifact"
    reason: Reason
    size: int = 0
    digest: str = ""
    detail: str = ""


@dataclass(frozen=True)
class Bundle:
    """An assembled context bundle and its provenance manifest."""
    agent_id: str
    entries: tuple[Entry, ...]
    budget_bytes: int
    used_bytes: int
    content: str = ""            # only populated when explicitly requested
    packs: tuple[str, ...] = field(default_factory=tuple)

    @property
    def included(self) -> tuple[Entry, ...]:
        return tuple(e for e in self.entries if e.reason == "included")

    @property
    def excluded(self) -> tuple[Entry, ...]:
        return tuple(e for e in self.entries if e.reason != "included")

    @property
    def digest(self) -> str:
        """Digest over the manifest, not the content.

        Two assemblies match when they included the same bytes from the same
        paths in the same order. That is what makes "the context changed
        between planning and execution" detectable.
        """
        h = hashlib.sha256()
        for entry in self.included:
            h.update(entry.path.encode("utf-8"))
            h.update(b"\0")
            h.update(entry.digest.encode("utf-8"))
            h.update(b"\0")
        return h.hexdigest()[:16]

    def manifest(self) -> dict:
        """Provenance, safe to persist: paths and digests, never content."""
        return {
            "agent": self.agent_id,
            "digest": self.digest,
            "packs": list(self.packs),
            "budget_bytes": self.budget_bytes,
            "used_bytes": self.used_bytes,
            "included": [
                {"path": e.path, "origin": e.origin, "size": e.size,
                 "digest": e.digest}
                for e in self.included
            ],
            "excluded": [
                {"path": e.path, "origin": e.origin, "reason": e.reason,
                 "detail": e.detail}
                for e in self.excluded
            ],
        }


# ---------------------------------------------------------------------------
# Path handling
# ---------------------------------------------------------------------------


def normalize(root: Path, candidate: Path | str) -> str:
    """Repo-relative POSIX path, or raise if it escapes the repository.

    Traversal is refused rather than clamped. Clamping turns an attempted
    escape into a silent read of some other file, which is a worse outcome
    than a loud failure. A selector given as a string may use a backslash
    as a separator on any platform, so the same configuration resolves the same
    way on Windows and POSIX (Task 96).
    """
    path = Path(candidate.replace("\\", "/") if isinstance(candidate, str)
                else candidate)
    absolute = path if path.is_absolute() else (root / path)
    try:
        resolved = absolute.resolve()
        base = root.resolve()
    except OSError as exc:  # pragma: no cover - platform dependent
        raise ContextError(f"cannot resolve {candidate}: {exc}") from exc

    try:
        relative = resolved.relative_to(base)
    except ValueError:
        raise ContextError(
            f"{candidate} resolves outside the repository ({resolved})"
        ) from None
    return relative.as_posix()


def _matches_any(path: str, patterns) -> str | None:
    """The first pattern matching `path`, or None."""
    for pattern in patterns:
        pattern = pattern.replace("\\", "/")
        if fnmatch.fnmatch(path, pattern):
            return pattern
        # fnmatch's `*` crosses `/`, but `**/x` still needs the bare-name case.
        if pattern.startswith("**/") and fnmatch.fnmatch(path, pattern[3:]):
            return pattern
        if pattern.endswith("/**") and path.startswith(pattern[:-3] + "/"):
            return pattern
    return None


def is_denied(spec: AgentSpec, path: str) -> str | None:
    """The deny rule excluding `path`, or None. Deny is evaluated last."""
    return _matches_any(path, (*ALWAYS_DENY, *spec.permissions.deny))


def redact(text: str) -> str:
    """Replace credential-shaped content before it can enter a bundle."""
    for pattern in _SECRET_CONTENT:
        text = pattern.sub("[REDACTED]", text)
    return text


# ---------------------------------------------------------------------------
# Assembly
# ---------------------------------------------------------------------------


def assemble(root: Path, spec: AgentSpec, *,
             packs: tuple[Pack, ...] = (),
             selectors: tuple[str, ...] = (),
             extra_paths: tuple[tuple[str, str], ...] = (),
             artifacts: tuple[tuple[str, str], ...] = (),
             budget_bytes: int | None = None,
             with_content: bool = False) -> Bundle:
    """Build a bundle for `spec`.

    `extra_paths` carries (origin, path) pairs the caller already knows about
    — the task file, its design references.

    `artifacts` carries (label, text) pairs for predecessor outputs the caller
    has already loaded *and verified* from the artifact store. They are not
    repository paths — a writer's worktree does not contain the run's
    artifacts — so they are budgeted and digested like packs, after the packs
    and before any file.

    `with_content` is opt-in. The default returns provenance only, because a
    bundle that carries the repository's bytes is a run artifact that carries
    the repository's secrets.
    """
    # `or` would swallow an explicit 0, which must be rejected rather than
    # silently replaced by the default.
    budget = spec.context_budget_bytes if budget_bytes is None else int(budget_bytes)
    if budget <= 0:
        raise ContextError(f"{spec.id}: context budget must be positive")

    candidates: list[tuple[str, str]] = []  # (origin, repo-relative path)
    for origin, raw in extra_paths:
        candidates.append((origin, normalize(root, raw)))
    for pattern in selectors:
        for match in _expand(root, pattern):
            candidates.append(("selector", match))

    entries: list[Entry] = []
    seen: set[str] = set()
    used = 0
    chunks: list[str] = []

    # Pack content first: it is the instruction material the worker is meant
    # to read, and truncating it in favour of source files inverts the point.
    for pack in packs:
        body = redact(pack.content)
        size = len(body.encode("utf-8"))
        label = f"pack:{pack.id}@{pack.version}"
        if used + size > budget:
            entries.append(Entry(label, "pack", "budget", size, "",
                                 f"would exceed the {budget}-byte budget"))
            continue
        used += size
        entries.append(Entry(label, "pack", "included", size,
                             _digest(body)))
        if with_content:
            chunks.append(body)

    # Declared inputs next: a worker handed the contract it must implement
    # but not the contract's bytes has been handed a name.
    for label, text in artifacts:
        body = redact(text)
        size = len(body.encode("utf-8"))
        if used + size > budget:
            entries.append(Entry(label, "artifact", "budget", size, "",
                                 f"would exceed the {budget}-byte budget"))
            continue
        used += size
        entries.append(Entry(label, "artifact", "included", size,
                             _digest(body)))
        if with_content:
            chunks.append(body)

    for origin, path in candidates:
        if path in seen:
            entries.append(Entry(path, origin, "duplicate"))
            continue
        seen.add(path)

        rule = is_denied(spec, path)
        if rule:
            entries.append(Entry(path, origin, "denied", detail=f"deny rule {rule!r}"))
            continue

        absolute = root / path
        try:
            body = redact(absolute.read_text(encoding="utf-8", errors="replace"))
        except OSError as exc:
            entries.append(Entry(path, origin, "unreadable", detail=str(exc)))
            continue

        size = len(body.encode("utf-8"))
        if used + size > budget:
            entries.append(Entry(path, origin, "budget", size, "",
                                 f"would exceed the {budget}-byte budget"))
            continue
        used += size
        entries.append(Entry(path, origin, "included", size, _digest(body)))
        if with_content:
            chunks.append(body)

    return Bundle(
        agent_id=spec.id,
        entries=tuple(entries),
        budget_bytes=budget,
        used_bytes=used,
        content="\n\n".join(chunks) if with_content else "",
        packs=tuple(f"{p.id}@{p.version}" for p in packs),
    )


def _expand(root: Path, pattern: str) -> list[str]:
    """Repo-relative matches for a glob, refusing anything that escapes."""
    pattern = pattern.replace("\\", "/")
    if pattern.startswith("/") or ".." in PurePosixPath(pattern).parts:
        raise ContextError(
            f"selector {pattern!r} escapes the repository; selectors are "
            "repo-relative and may not traverse upward"
        )
    # `db/**` means "everything under db/", the same as it does in a write
    # scope. Python's glob reads a trailing `**` as directories only, so an
    # author writing the obvious thing would silently match nothing.
    if pattern.endswith("/**"):
        pattern += "/*"
    elif pattern == "**":
        pattern = "**/*"

    return sorted(
        normalize(root, p) for p in root.glob(pattern)
        if p.is_file()
    )


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


# ---------------------------------------------------------------------------
# Staleness
# ---------------------------------------------------------------------------


def is_stale(bundle: Bundle, root: Path) -> list[str]:
    """Paths whose bytes changed since the bundle was assembled.

    Planning and execution can be minutes or days apart. A worker acting on a
    contract that has since changed produces a plausible, wrong result — the
    hardest kind to notice.
    """
    changed: list[str] = []
    for entry in bundle.included:
        if entry.origin in ("pack", "artifact"):
            continue
        path = root / entry.path
        try:
            body = redact(path.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            changed.append(entry.path)
            continue
        if _digest(body) != entry.digest:
            changed.append(entry.path)
    return changed


__all__ = [
    "ALWAYS_DENY", "DEFAULT_BUDGET_BYTES",
    "Bundle", "ContextError", "Entry",
    "assemble", "is_denied", "is_stale", "normalize", "redact",
]
