"""Capability packs — reusable, versioned instructions for specialists.

A pack is the material several specs would otherwise copy-paste: conventions,
checklists, worked examples. Copy-pasted guidance drifts silently — three
prompts saying almost the same thing is worse than one saying it once, because
nobody knows which one is current.

Two properties matter and are enforced here:

**Deterministic resolution.** The same registry and the same project produce
the same ordered pack list, every time, on every OS. Non-deterministic context
makes a routing regression unreproducible, and an unreproducible regression is
one nobody can fix.

**Explicit selection.** `applies_to` powers *discovery* — it says which
capabilities a pack is relevant to. It does not auto-load anything. Selection
stays in the AgentSpec's `packs` list, because a worker silently reading
material nobody chose is exactly the failure mode context budgets exist to
prevent.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §4

Verifies: REQ-AIDLC-011
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.agents.registry import AgentSpec, RegistryError
from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

SCHEMA_VERSION = 1

PACKS_DIRNAME = "packs"
DEFAULTS_DIRNAME = "defaults"
PACK_METADATA = "pack.yml"
PACK_CONTENT = "content.md"

# `namespace/name` — the namespace keeps `python/idioms` and `core/idioms`
# distinct without a flat naming convention nobody remembers.
_PACK_ID_RE = re.compile(r"^[a-z][a-z0-9-]*/[a-z][a-z0-9-]*$")
_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")

_CORE_KEYS = frozenset({
    "schema_version", "id", "version", "summary", "applies_to",
    "requires_tools", "budget_hint_bytes", "provides", "requires_packs",
})


class PackError(ValueError):
    """Raised when a pack cannot be loaded or resolved."""


@dataclass(frozen=True)
class Pack:
    id: str
    version: str
    summary: str
    applies_to: tuple[str, ...]
    requires_tools: tuple[str, ...] = ()
    requires_packs: tuple[str, ...] = ()
    provides: tuple[str, ...] = ()
    budget_hint_bytes: int = 0
    content: str = ""
    schema_version: int = SCHEMA_VERSION
    source: str = ""
    layer: str = ""
    extras: dict[str, Any] = field(default_factory=dict)

    @property
    def namespace(self) -> str:
        return self.id.split("/", 1)[0]


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def packs_dir(root: Path) -> Path:
    return root / "aidlc" / PACKS_DIRNAME


def defaults_dir(root: Path) -> Path:
    return packs_dir(root) / DEFAULTS_DIRNAME


def load_pack(directory: Path, *, layer: str = "") -> Pack:
    """Load one pack from its directory (`pack.yml` plus `content.md`)."""
    meta_path = directory / PACK_METADATA
    if not meta_path.is_file():
        raise PackError(f"{directory.name}: no {PACK_METADATA}")

    try:
        data = yaml_loads(meta_path.read_text(encoding="utf-8"))
    except YamlLiteError as exc:
        raise PackError(f"{directory.name}/{PACK_METADATA}: not parseable: {exc}") from exc
    except OSError as exc:
        raise PackError(f"{directory.name}/{PACK_METADATA}: unreadable: {exc}") from exc

    source = f"{directory.name}/{PACK_METADATA}"
    version_raw = data.get("schema_version")
    if version_raw is None:
        raise PackError(f"{source}: no schema_version")
    if not isinstance(version_raw, int):
        raise PackError(f"{source}: schema_version must be an integer")
    if version_raw > SCHEMA_VERSION:
        raise PackError(
            f"{source}: unsupported schema_version {version_raw}; this kit "
            f"implements {SCHEMA_VERSION}"
        )

    pack_id = str(data.get("id") or "")
    if not _PACK_ID_RE.match(pack_id):
        raise PackError(
            f"{source}: id {pack_id!r} must be 'namespace/name' in "
            "[a-z][a-z0-9-]*"
        )

    version = str(data.get("version") or "")
    if not _SEMVER_RE.match(version):
        raise PackError(f"{source}: version {version!r} is not semver")

    applies_to = _as_tuple(data.get("applies_to"), source, "applies_to")
    if not applies_to:
        raise PackError(
            f"{source}: applies_to is required — without it a pack can never "
            "be suggested, only hard-coded"
        )

    content_path = directory / PACK_CONTENT
    content = ""
    if content_path.is_file():
        content = content_path.read_text(encoding="utf-8")

    return Pack(
        id=pack_id,
        version=version,
        summary=str(data.get("summary") or ""),
        applies_to=applies_to,
        requires_tools=_as_tuple(data.get("requires_tools"), source, "requires_tools"),
        requires_packs=_as_tuple(data.get("requires_packs"), source, "requires_packs"),
        provides=_as_tuple(data.get("provides"), source, "provides"),
        budget_hint_bytes=int(data.get("budget_hint_bytes") or 0),
        content=content,
        schema_version=version_raw,
        source=source,
        layer=layer,
        extras={k: v for k, v in data.items() if k not in _CORE_KEYS},
    )


def _as_tuple(raw: Any, source: str, key: str) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list):
        raise PackError(f"{source}: {key} must be a list")
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        value = str(item)
        if value not in seen:
            seen.add(value)
            out.append(value)
    return tuple(out)


def load_packs(root: Path) -> dict[str, Pack]:
    """Every pack, defaults first then project, in stable id order.

    A project pack replaces a shipped one with the same id — whole record,
    same rule and same reasoning as the agent registry.
    """
    resolved: dict[str, Pack] = {}
    for directory, layer in ((defaults_dir(root), "default"),
                             (packs_dir(root), "project")):
        if not directory.is_dir():
            continue
        seen: dict[str, str] = {}
        for namespace in sorted(directory.iterdir()):
            if not namespace.is_dir() or namespace.name == DEFAULTS_DIRNAME:
                continue
            for pack_dir in sorted(namespace.iterdir()):
                if not pack_dir.is_dir():
                    continue
                pack = load_pack(pack_dir, layer=layer)
                if pack.id in seen:
                    raise PackError(
                        f"duplicate pack id {pack.id!r} in the {layer} layer: "
                        f"{seen[pack.id]} and {pack.source}"
                    )
                seen[pack.id] = pack.source
                resolved[pack.id] = pack
    return dict(sorted(resolved.items()))


# ---------------------------------------------------------------------------
# Resolution
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Resolution:
    """The ordered packs for one spec, plus why anything was left out."""
    packs: tuple[Pack, ...]
    missing: tuple[str, ...] = ()
    incompatible: tuple[str, ...] = ()

    @property
    def ok(self) -> bool:
        return not self.missing and not self.incompatible


def resolve_for(spec: AgentSpec, available: dict[str, Pack]) -> Resolution:
    """Resolve a spec's declared packs, expanding `requires_packs`.

    Order is: each declared pack's prerequisites (depth first, in declaration
    order), then the pack itself. Deterministic and stable — a pack's
    prerequisites must be in context before the pack that assumes them.

    A pack requiring a tool the spec does not hold is *incompatible*, not
    silently dropped: the guidance would tell the worker to do something it
    cannot, which produces a confusing failure far from the cause.
    """
    ordered: list[Pack] = []
    seen: set[str] = set()
    missing: list[str] = []
    incompatible: list[str] = []

    def visit(pack_id: str, chain: tuple[str, ...]) -> None:
        if pack_id in seen:
            return
        if pack_id in chain:
            raise PackError(
                f"cycle detected in requires_packs: {' -> '.join((*chain, pack_id))}"
            )
        pack = available.get(pack_id)
        if pack is None:
            if pack_id not in missing:
                missing.append(pack_id)
            return
        for prerequisite in pack.requires_packs:
            visit(prerequisite, (*chain, pack_id))
        if pack_id in seen:
            return
        unmet = [t for t in pack.requires_tools
                 if not spec.permissions.may_use(t)]
        if unmet:
            incompatible.append(
                f"{pack_id} requires tool(s) {unmet} that {spec.id} does not hold"
            )
            return
        seen.add(pack_id)
        ordered.append(pack)

    for pack_id in spec.packs:
        visit(pack_id, ())

    return Resolution(tuple(ordered), tuple(missing), tuple(incompatible))


def eligible_for(spec: AgentSpec, available: dict[str, Pack]) -> list[Pack]:
    """Packs whose `applies_to` intersects the spec's capabilities.

    Advisory only — this drives discovery suggestions (Task 49). It never
    selects anything: a worker reading material nobody chose is the failure
    mode context budgets exist to prevent.
    """
    caps = set(spec.capabilities)
    return [p for p in available.values() if caps & set(p.applies_to)]


def validate_packs(available: dict[str, Pack]) -> list[str]:
    """Cross-pack problems a single pack cannot see."""
    problems: list[str] = []
    for pack in available.values():
        for prerequisite in pack.requires_packs:
            if prerequisite not in available:
                problems.append(
                    f"{pack.id}: requires_packs names {prerequisite!r}, which "
                    "no pack provides"
                )
        if pack.budget_hint_bytes and pack.content:
            actual = len(pack.content.encode("utf-8"))
            if actual > pack.budget_hint_bytes * 2:
                problems.append(
                    f"{pack.id}: content is {actual} bytes but budget_hint_bytes "
                    f"is {pack.budget_hint_bytes}; the hint is what assembly "
                    "plans against, so a stale one under-reserves"
                )
    return problems


__all__ = [
    "Pack",
    "PackError",
    "RegistryError",
    "Resolution",
    "defaults_dir",
    "eligible_for",
    "load_pack",
    "load_packs",
    "packs_dir",
    "resolve_for",
    "validate_packs",
]
