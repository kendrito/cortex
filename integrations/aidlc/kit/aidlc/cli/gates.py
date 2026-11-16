"""Gate registry loader.

Reads aidlc/core/gates.yml and returns a mapping of gate config-keys to
their canonical metadata (id, label, description, verifier name).

The registry exists so the CLI's user-facing labels (in `aidlc check`
output, `aidlc doctor`, and any generated docs) stay in lockstep with
the lifecycle spec without duplicating the data.

Stdlib only — uses `aidlc.cli.yaml_lite`, the kit's constrained YAML
reader, with a small fallback path for when the file is missing or
malformed.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from aidlc.cli import config as cfg_mod


@dataclass(frozen=True)
class Gate:
    key: str            # config key, e.g. "intake"
    id: str             # canonical ID, e.g. "G-REQ"
    label: str          # human-readable label, e.g. "Requirement Intake"
    description: str
    verifier: str | None  # name of verifier module, or None for the integration gate


# Built-in fallback used when core/gates.yml is missing or unreadable.
# Keep in lockstep with core/gates.yml (single source of truth).
_FALLBACK_GATES: dict[str, Gate] = {
    "intake":         Gate("intake",         "G-REQ", "Requirement Intake",   "REQ-ID exists or waiver approved.",        "intake"),
    "design":         Gate("design",         "G-DES", "Design",               "Design references resolve or waiver.",     "design_refs"),
    "planning":       Gate("planning",       "G-PLN", "Planning",             "Task / plan artifacts validate.",          "task_schema"),
    "implementation": Gate("implementation", "G-IMP", "Implementation",       "Commit prefix, test tags, manifest pass.", "implementation"),
    "validation":     Gate("validation",     "G-VAL", "Validation",           "RTM clean.",                               "rtm"),
    "integration":    Gate("integration",    "G-MRG", "Merge / Integration",  "Merge evidence recorded; CI green delegated.", "integration"),
    "deployment":     Gate("deployment",     "G-DEP", "Deployment Readiness", "Operational artifacts present.",           "deployment"),
    "audit":          Gate("audit",          "G-AUD", "Audit",                "Task closeout and traceability complete.", "audit"),
}


def _gates_yml_path(root: Path | None = None) -> Path:
    if root is None:
        root = cfg_mod.project_root()
    return root / "aidlc" / "core" / "gates.yml"


def _parse_simple_yaml(text: str) -> dict | None:
    """Parse the constrained shape of gates.yml.

    Expected shape:
        gates:
          <key>:
            id: <string>
            label: <string>
            description: <string>
            verifier: <string or null>

    Returns None on parse failure (caller falls back to built-in defaults).
    """
    try:
        from aidlc.cli.yaml_lite import yaml_loads
        return yaml_loads(text)
    except Exception:
        return None


def load_gates(root: Path | None = None) -> dict[str, Gate]:
    """Return {config_key: Gate} for every registered gate.

    Falls back to the built-in defaults if the registry file is missing
    or unparseable. Always returns a non-empty mapping.
    """
    path = _gates_yml_path(root)
    if not path.exists():
        return dict(_FALLBACK_GATES)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return dict(_FALLBACK_GATES)
    parsed = _parse_simple_yaml(text)
    if not isinstance(parsed, dict) or not isinstance(parsed.get("gates"), dict):
        return dict(_FALLBACK_GATES)
    out: dict[str, Gate] = {}
    for key, body in parsed["gates"].items():
        if not isinstance(body, dict):
            continue
        verifier = body.get("verifier")
        if verifier in (None, "", "null"):
            verifier = None
        out[key] = Gate(
            key=key,
            id=str(body.get("id", "")),
            label=str(body.get("label", key)),
            description=str(body.get("description", "")),
            verifier=verifier if isinstance(verifier, str) else None,
        )
    if not out:
        return dict(_FALLBACK_GATES)
    return out


def gate_label(key: str, root: Path | None = None) -> str:
    """Return `<id> (<key>)` formatted label for a gate, or fallback."""
    gates = load_gates(root)
    g = gates.get(key)
    if g is None:
        return key
    return f"{g.id} ({g.key})"
