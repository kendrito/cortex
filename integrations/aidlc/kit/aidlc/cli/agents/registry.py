"""AgentSpec loading, normalization, and override resolution.

An AgentSpec describes *executable capability*: what a worker can do, what it
may read, what tools it may call. It is deliberately not `team.json`, which
describes *people and authority*. Those have different lifetimes — a roster
changes when staffing changes, a capability changes when the codebase does —
and merging them would mean a new hire edits the record that governs tool
permissions.

Two rules here fail closed rather than open, because their opposites fail
silently:

**A missing tool allowlist is an error, never an implicit grant.** The
alternative convention widens permissions whenever someone deletes a line.

**Overrides replace a whole record, never merge field-by-field.** Deep-merging
permission lists is how a project ends up holding a tool it never granted,
inherited from a default it never read.

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §3

Verifies: REQ-AIDLC-010
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli.config import EFFORT_LEVELS, TIERS
from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

SCHEMA_VERSION = 1

# Where specs live. `defaults/` ships with the kit; the parent directory is
# project-owned and never rewritten by `aidlc upgrade`.
AGENTS_DIRNAME = "agents"
DEFAULTS_DIRNAME = "defaults"

# Closed vocabulary. An open one is untypeable in routing, and "reviewer" vs
# "implementer" is the distinction the review loop's independence rule rests on.
ROLES = frozenset({
    "planner", "implementer", "tester", "reviewer", "integrator", "analyst",
})

# Roles that may hold write permissions at all. A reviewer or tester that can
# write is a reviewer that can fix what it was meant to report.
WRITING_ROLES = frozenset({"planner", "implementer", "integrator"})

# Capability tier by role, when a spec does not name one (Harness LLD §2.2).
# Tiers are capability classes, not model names: config maps each to a model
# per harness, so no vendor model ID is ever written into a spec.
ROLE_DEFAULT_TIER: dict[str, str] = {
    "analyst": "fast",
    "implementer": "balanced",
    "tester": "balanced",
    "integrator": "balanced",
    "planner": "deep",
    "reviewer": "deep",
}

# Default `budgets.max_context_bytes` for a spec that *declares* a tier. The
# point is minimal context by default; a spec raises it explicitly.
TIER_CONTEXT_BYTES: dict[str, int] = {
    "fast": 16_000,
    "balanced": 48_000,
    "deep": 120_000,
}

# The budget a spec gets when it declares neither a budget nor a tier. A spec
# written before tiers existed keeps the budget it was written against:
# changing a default under an unchanged spec is the one schema change the
# version policy calls major (aidlc/schemas/README.md).
LEGACY_CONTEXT_BYTES = 120_000

_ID_RE = re.compile(r"^[a-z][a-z0-9-]*$")


def is_valid_id(value: str) -> bool:
    """True when `value` is a well-formed AgentSpec id (lowercase, digits, hyphens)."""
    return bool(_ID_RE.match(value))


_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")

_CORE_KEYS = frozenset({
    "schema_version", "id", "name", "version", "role", "summary",
    "capabilities", "packs", "permissions", "budgets", "owner", "extensions",
    "model_tier", "effort",
})


class RegistryError(ValueError):
    """Raised when a spec or the registry as a whole cannot be trusted."""


@dataclass(frozen=True)
class Permissions:
    tools: tuple[str, ...]
    write_scope: tuple[str, ...] = ()
    deny: tuple[str, ...] = ()
    # Specs this one is *expected* to share a write scope with. An
    # integrator must touch what it merges, so its overlap with the
    # developers feeding it is intent, not a modelling mistake. Declaring
    # it keeps the validator's warning meaningful for the unintended case
    # — an acknowledgement nobody wrote is the one worth reading.
    shares_scope_with: tuple[str, ...] = ()

    def may_use(self, tool: str) -> bool:
        return tool in self.tools


@dataclass(frozen=True)
class AgentSpec:
    id: str
    name: str
    version: str
    role: str
    summary: str
    capabilities: tuple[str, ...]
    permissions: Permissions
    packs: tuple[str, ...] = ()
    budgets: dict[str, Any] = field(default_factory=dict)
    owner: str = ""
    extensions: dict[str, Any] = field(default_factory=dict)
    schema_version: int = SCHEMA_VERSION
    # As written: "" when the spec does not declare them. `tier` and
    # `context_budget_bytes` resolve the defaults.
    model_tier: str = ""
    effort: str = ""
    # Provenance: which file this record came from, and which layer.
    source: str = ""
    layer: str = ""

    def has_capability(self, capability: str) -> bool:
        return capability in self.capabilities

    @property
    def tier(self) -> str:
        """The declared tier, else the role's default."""
        return self.model_tier or ROLE_DEFAULT_TIER[self.role]

    @property
    def context_budget_bytes(self) -> int:
        """Explicit budget, else the declared tier's default, else legacy."""
        # Falsy falls through, as it always has; validation reports a
        # non-positive budget as an error in its own right.
        explicit = self.budgets.get("max_context_bytes")
        if explicit:
            return int(explicit)
        if self.model_tier:
            return TIER_CONTEXT_BYTES[self.model_tier]
        return LEGACY_CONTEXT_BYTES


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


def _parse(path: Path) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise RegistryError(f"{path.name}: not parseable: {exc}") from exc
    try:
        return yaml_loads(text)
    except YamlLiteError as exc:
        raise RegistryError(f"{path.name}: not parseable: {exc}") from exc


def _require_supported_version(data: dict[str, Any], source: str) -> None:
    raw = data.get("schema_version")
    if raw is None:
        raise RegistryError(
            f"{source}: no schema_version. Every spec must pin one so an "
            f"older kit can refuse it rather than half-read it."
        )
    if not isinstance(raw, int):
        raise RegistryError(f"{source}: schema_version must be an integer, got {raw!r}")
    if raw > SCHEMA_VERSION:
        raise RegistryError(
            f"{source}: unsupported schema_version {raw}; this kit implements "
            f"{SCHEMA_VERSION}. Upgrade the kit, or pin the spec to {SCHEMA_VERSION}."
        )


def normalize(data: dict[str, Any], *, source: str = "<spec>",
              layer: str = "") -> AgentSpec:
    """Turn parsed data into a normalized, deterministic AgentSpec.

    Normalization is what makes two specs comparable: lists are ordered as
    written but deduplicated, and every optional block gets a concrete empty
    value rather than `None`, so downstream code never branches on absence.
    """
    _require_supported_version(data, source)

    def need(key: str) -> Any:
        if key not in data:
            raise RegistryError(f"{source}: missing required key {key!r}")
        return data[key]

    spec_id = str(need("id"))
    if not _ID_RE.match(spec_id):
        raise RegistryError(
            f"{source}: id {spec_id!r} must match [a-z][a-z0-9-]* — it is "
            "referenced by workflows, so it is API"
        )

    version = str(need("version"))
    if not _SEMVER_RE.match(version):
        raise RegistryError(f"{source}: version {version!r} is not semver")

    role = str(need("role"))
    if role not in ROLES:
        raise RegistryError(
            f"{source}: unknown role {role!r}; expected one of {sorted(ROLES)}"
        )

    capabilities = tuple(_dedupe(need("capabilities")))
    if not capabilities:
        raise RegistryError(
            f"{source}: at least one capability is required — a spec with none "
            "can never be routed to, so it is dead configuration"
        )

    permissions = _normalize_permissions(data.get("permissions"), source)

    model_tier = _optional_choice(data, "model_tier", TIERS, source)
    effort = _optional_choice(data, "effort", EFFORT_LEVELS, source)

    extensions = data.get("extensions") or {}
    if not isinstance(extensions, dict):
        raise RegistryError(f"{source}: extensions must be a mapping")
    _reject_permissions_in_extensions(extensions, source)

    return AgentSpec(
        id=spec_id,
        name=str(data.get("name") or spec_id),
        version=version,
        role=role,
        summary=str(data.get("summary") or ""),
        capabilities=capabilities,
        permissions=permissions,
        packs=tuple(_dedupe(data.get("packs") or [])),
        budgets=dict(data.get("budgets") or {}),
        owner=str(data.get("owner") or ""),
        extensions=extensions,
        schema_version=int(data["schema_version"]),
        model_tier=model_tier,
        effort=effort,
        source=source,
        layer=layer,
    )


def _optional_choice(data: dict[str, Any], key: str,
                     allowed: tuple[str, ...], source: str) -> str:
    """An optional closed-vocabulary field: absent is "", unknown is an error.

    Unknown is refused rather than ignored: a misspelt tier that silently
    fell back to the role default would change cost and quality with no
    finding anywhere.
    """
    if key not in data or data[key] is None:
        return ""
    value = data[key]
    if not isinstance(value, str) or value not in allowed:
        raise RegistryError(
            f"{source}: unknown {key} {value!r}; expected one of {list(allowed)}")
    return value


def _normalize_permissions(raw: Any, source: str) -> Permissions:
    if raw is None:
        raise RegistryError(
            f"{source}: missing required key 'permissions'"
        )
    if not isinstance(raw, dict):
        raise RegistryError(f"{source}: permissions must be a mapping")
    if "tools" not in raw:
        raise RegistryError(
            f"{source}: permissions.tools is required. An absent allowlist must "
            "never mean 'every tool' — write `tools: []` for a worker that "
            "needs none."
        )
    tools = raw["tools"] or []
    if not isinstance(tools, list):
        raise RegistryError(f"{source}: permissions.tools must be a list")
    return Permissions(
        tools=tuple(_dedupe(tools)),
        write_scope=tuple(_dedupe(raw.get("write_scope") or [])),
        deny=tuple(_dedupe(raw.get("deny") or [])),
        shares_scope_with=tuple(_dedupe(raw.get("shares_scope_with") or [])),
    )


# Keys that would make an adapter namespace a way around the core allowlist.
_PERMISSION_KEYS = frozenset({"tools", "permissions", "write_scope", "deny",
                              "allow", "scopes"})


def _reject_permissions_in_extensions(extensions: dict[str, Any],
                                      source: str) -> None:
    """Extensions carry adapter preferences, never authority.

    Without this, `extensions.some-harness.tools` becomes a second, unaudited
    place permissions can be granted — and the whole point of the core
    `permissions` block is that every adapter enforces the same one.
    """
    for adapter, payload in extensions.items():
        if not isinstance(payload, dict):
            continue
        offending = sorted(set(payload) & _PERMISSION_KEYS)
        if offending:
            raise RegistryError(
                f"{source}: extensions may not carry permissions — "
                f"extensions.{adapter} declares {offending}. Anything "
                "security-relevant belongs in the core `permissions` block "
                "where every adapter enforces it identically."
            )


def _dedupe(items: Any) -> list[str]:
    """Preserve declaration order, drop repeats. Order is significant for packs."""
    if isinstance(items, str):
        items = [items]
    if not isinstance(items, list):
        raise RegistryError(f"expected a list, got {type(items).__name__}")
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        value = str(item)
        if value not in seen:
            seen.add(value)
            out.append(value)
    return out


def unknown_keys(data: dict[str, Any]) -> list[str]:
    """Keys the current schema does not model.

    These are preserved and ignored rather than rejected: a spec authored for
    a newer kit must still load on an older one, or every additive change
    becomes breaking and nobody upgrades.
    """
    return sorted(set(data) - _CORE_KEYS)


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def agents_dir(root: Path) -> Path:
    return root / "aidlc" / AGENTS_DIRNAME


def defaults_dir(root: Path) -> Path:
    return agents_dir(root) / DEFAULTS_DIRNAME


def load_spec(path: Path, *, layer: str = "") -> AgentSpec:
    """Parse, version-check, and normalize one spec file."""
    return normalize(_parse(path), source=path.name, layer=layer)


def _specs_in(directory: Path, layer: str) -> list[AgentSpec]:
    if not directory.is_dir():
        return []
    out: list[AgentSpec] = []
    for path in sorted(directory.iterdir()):
        if path.is_dir() or path.suffix.lower() not in (".yml", ".yaml", ".json"):
            continue
        out.append(load_spec(path, layer=layer))
    return out


def load_registry(root: Path,
                  overrides: list[AgentSpec] | None = None) -> dict[str, AgentSpec]:
    """Load every spec, applying the documented resolution order.

    Later layers replace earlier ones **as whole records**:

        1. kit defaults   aidlc/agents/defaults/
        2. project specs  aidlc/agents/
        3. run overrides  passed in explicitly

    Whole-record replacement is deliberate (LLD §3.3). A field-by-field merge
    would let a permission survive from a default the project never read.

    Duplicates *within* a layer are an error naming both files — silently
    picking one would make the registry depend on directory iteration order.
    """
    resolved: dict[str, AgentSpec] = {}

    for directory, layer in ((defaults_dir(root), "default"),
                             (agents_dir(root), "project")):
        seen: dict[str, str] = {}
        for spec in _specs_in(directory, layer):
            if spec.id in seen:
                raise RegistryError(
                    f"duplicate agent id {spec.id!r} in the {layer} layer: "
                    f"{seen[spec.id]} and {spec.source}"
                )
            seen[spec.id] = spec.source
            resolved[spec.id] = spec

    for spec in overrides or []:
        resolved[spec.id] = spec

    return dict(sorted(resolved.items()))


def by_capability(registry: dict[str, AgentSpec],
                  capability: str) -> list[AgentSpec]:
    """Every spec declaring `capability`, in stable id order."""
    return [s for s in registry.values() if s.has_capability(capability)]
