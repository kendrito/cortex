"""Agent registry — portable specialist definitions.

`registry.py` loads and normalizes AgentSpecs. `validation.py` enforces the
policy rules that must fail closed. `packs.py` resolves reusable capability
packs. `context.py` assembles an authorized, bounded bundle and the manifest
that explains it. All stdlib-only: this is readable from the gate path, which
may not grow a dependency (REQ-AIDLC-006).

Design: docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md
"""

from __future__ import annotations

from aidlc.cli.agents.context import Bundle, ContextError, assemble
from aidlc.cli.agents.packs import (
    Pack,
    PackError,
    load_packs,
    resolve_for,
)
from aidlc.cli.agents.registry import (
    AgentSpec,
    RegistryError,
    load_registry,
    load_spec,
    normalize,
)
from aidlc.cli.agents.validation import validate_registry, validate_spec

__all__ = [
    "AgentSpec",
    "Bundle",
    "ContextError",
    "Pack",
    "PackError",
    "RegistryError",
    "assemble",
    "load_packs",
    "load_registry",
    "load_spec",
    "normalize",
    "resolve_for",
    "validate_registry",
    "validate_spec",
]
