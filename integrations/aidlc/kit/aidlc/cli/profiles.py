"""Profile defaults table.

Single source of truth for what each AIDLC profile means. The verifiers,
the resolver, and the docs all derive from this table — change a default
here, every consumer follows.

Four profiles:
  minimal    — new/lean repos. Lifecycle as guidance; nothing fails day 1.
  standard   — repos with traceability needs. Sequential REQ-IDs, basic RTM.
  full       — mature codebases. CSCI numbering, swarming, hard gates.
  maintainer — this kit's own development profile (REQ-AIDLC-009). Standard
               rigor plus the kit's `REQ-AIDLC-NNN` namespace and hard design
               review. Not offered by `aidlc init`; consumers pick from the
               three above.

To add a fifth profile, register it in PROFILES below and document it
in aidlc/profiles.md. The schema is intentionally flat — nested overrides
make profile inheritance hard to reason about.
"""

from __future__ import annotations

from typing import Literal, TypedDict

ProfileName = Literal["minimal", "standard", "full", "maintainer"]

# Profiles a host project may select via `aidlc init` / `aidlc resolve`.
# `maintainer` is deliberately absent: it encodes kit-development policy,
# not a consumer-facing rigor level.
CONSUMER_PROFILES: tuple[str, ...] = ("minimal", "standard", "full")
GateState = Literal["off", "soft", "hard"]
ArtifactState = Literal["off", "optional", "required"]


class Profile(TypedDict):
    # Identifier patterns
    req_id_format: str
    test_id_format: str

    # Gates
    gate_intake: GateState
    gate_design: GateState
    gate_planning: GateState
    gate_implementation: GateState
    gate_validation: GateState
    gate_integration: GateState
    gate_deployment: GateState
    gate_audit: GateState

    # Artifacts
    artifact_hld: ArtifactState
    artifact_lld: ArtifactState
    artifact_adr: ArtifactState
    artifact_runbook: ArtifactState
    artifact_agent_manifest: ArtifactState
    artifact_hotfix: ArtifactState
    artifact_rtm: ArtifactState
    artifact_review: ArtifactState

    # Review loop
    review_human_required_gates: list
    review_design_precondition: Literal["off", "status", "record"]
    review_require_attested: bool     # Task 112: no typed identity on human gates

    # Validation (Task 118): coverage needs a test run, not just a tag
    validation_require_results: bool

    # Components
    components_numbering: Literal["simple", "csci"]

    # Swarming
    swarming_enabled: bool

    # Hooks
    pre_commit_validation: Literal["task_schema_only", "full"]


PROFILES: dict[ProfileName, Profile] = {
    "minimal": {
        "req_id_format":  r"REQ-\d{3}",
        "test_id_format": r"TEST-\d{4}",
        "gate_intake":         "off",
        "gate_design":         "off",
        "gate_planning":       "soft",
        "gate_implementation": "soft",
        "gate_validation":     "off",
        "gate_integration":    "off",
        "gate_deployment":     "off",
        "gate_audit":          "soft",
        "artifact_hld":            "optional",
        "artifact_lld":            "optional",
        "artifact_adr":            "optional",
        "artifact_runbook":        "optional",
        "artifact_agent_manifest": "off",
        "artifact_hotfix":         "off",
        "artifact_rtm":            "off",
        "artifact_review":         "off",
        "review_human_required_gates": [],
        "review_design_precondition": "off",
        "review_require_attested": False,
        "validation_require_results": False,
        "components_numbering": "simple",
        "swarming_enabled": False,
        "pre_commit_validation": "task_schema_only",
    },
    "standard": {
        "req_id_format":  r"REQ-\d{3}",
        "test_id_format": r"TEST-(UNIT|INT|E2E)-\d{4}",
        "gate_intake":         "hard",
        "gate_design":         "soft",
        "gate_planning":       "hard",
        "gate_implementation": "hard",
        "gate_validation":     "soft",
        "gate_integration":    "hard",
        "gate_deployment":     "soft",
        "gate_audit":          "hard",
        "artifact_hld":            "required",
        "artifact_lld":            "required",
        "artifact_adr":            "required",
        "artifact_runbook":        "optional",
        "artifact_agent_manifest": "optional",
        "artifact_hotfix":         "optional",
        "artifact_rtm":            "required",
        "artifact_review":         "optional",
        "review_human_required_gates": [],
        "review_design_precondition": "status",
        "review_require_attested": False,
        "validation_require_results": False,
        "components_numbering": "simple",
        "swarming_enabled": False,
        "pre_commit_validation": "full",
    },
    "full": {
        "req_id_format":  r"REQ-CSCI-\d{2}-\d{3}",
        "test_id_format": r"TEST-(UNIT|INT|E2E)-(BE|FE)-\d{4}",
        "gate_intake":         "hard",
        "gate_design":         "hard",
        "gate_planning":       "hard",
        "gate_implementation": "hard",
        "gate_validation":     "hard",
        "gate_integration":    "hard",
        "gate_deployment":     "hard",
        "gate_audit":          "hard",
        "artifact_hld":            "required",
        "artifact_lld":            "required",
        "artifact_adr":            "required",
        "artifact_runbook":        "required",
        "artifact_agent_manifest": "required",
        "artifact_hotfix":         "required",
        "artifact_rtm":            "required",
        "artifact_review":         "required",
        "review_human_required_gates": ["design"],
        "review_design_precondition": "record",
        "review_require_attested": True,
        "validation_require_results": True,
        "components_numbering": "csci",
        "swarming_enabled": True,
        "pre_commit_validation": "full",
    },
    # The kit's own profile. Standard rigor is the baseline; the deltas are
    # (docs/development/maintainer-profile.md lists the same, and a test
    # holds the two together):
    #   req_id_format              — the REQ-AIDLC namespace (docs/requirements/REQ-AIDLC.md).
    #   gate_design                — unresolved design references are an error.
    #   gate_validation            — the kit's own suite must be green before a task closes.
    #   artifact_lld               — optional; the HLD and module docstrings carry it.
    #   artifact_review            — every gate's review record, for every task (Task 123).
    #   review_design_precondition — a sealed human design record (Task 111).
    #   review_require_attested    — a typed approver does not count (Task 112).
    #   validation_require_results — coverage from the JUnit run, not tags (Task 118).
    "maintainer": {
        "req_id_format":  r"REQ-(?:\d{3}|AIDLC-\d{3})",
        "test_id_format": r"TEST-(UNIT|INT|E2E)-\d{4}",
        "gate_intake":         "hard",
        "gate_design":         "hard",
        "gate_planning":       "hard",
        "gate_implementation": "hard",
        "gate_validation":     "hard",
        "gate_integration":    "hard",
        "gate_deployment":     "soft",
        "gate_audit":          "hard",
        "artifact_hld":            "required",
        "artifact_lld":            "optional",
        "artifact_adr":            "required",
        "artifact_runbook":        "optional",
        "artifact_agent_manifest": "optional",
        "artifact_hotfix":         "optional",
        "artifact_rtm":            "required",
        "artifact_review":         "required",
        "review_human_required_gates": [],
        "review_design_precondition": "record",
        "review_require_attested": True,
        "validation_require_results": True,
        "components_numbering": "simple",
        # Off until the durable orchestrator (Phase 2) exists; the kit does
        # not run swarms today and an enabled flag with no team roster is
        # a standing doctor warning rather than a control.
        "swarming_enabled": False,
        "pre_commit_validation": "full",
    },
}


# Mapping from config-file paths to profile keys. Used by the resolver to
# expand "auto" values without a giant if/elif chain. The config has a
# nested structure (gates.intake, artifacts.hld) but the profile table is
# flat (gate_intake, artifact_hld) — this map bridges them.
CONFIG_PATH_TO_PROFILE_KEY: dict[str, str] = {
    "identifiers.req_id_format":  "req_id_format",
    "identifiers.test_id_format": "test_id_format",

    "gates.intake":         "gate_intake",
    "gates.design":         "gate_design",
    "gates.planning":       "gate_planning",
    "gates.implementation": "gate_implementation",
    "gates.validation":     "gate_validation",
    "gates.integration":    "gate_integration",
    "gates.deployment":     "gate_deployment",
    "gates.audit":          "gate_audit",

    "artifacts.hld":            "artifact_hld",
    "artifacts.lld":            "artifact_lld",
    "artifacts.adr":            "artifact_adr",
    "artifacts.runbook":        "artifact_runbook",
    "artifacts.agent_manifest": "artifact_agent_manifest",
    "artifacts.hotfix":         "artifact_hotfix",
    "artifacts.rtm":            "artifact_rtm",
    "artifacts.review":         "artifact_review",
    "review.human_required_gates": "review_human_required_gates",
    "review.design_precondition": "review_design_precondition",
    "review.require_attested": "review_require_attested",
    "validation.require_results": "validation_require_results",

    "components.numbering": "components_numbering",
    "swarming.enabled":     "swarming_enabled",

    "hooks.pre_commit_validation": "pre_commit_validation",
}


def resolve_auto(profile: ProfileName, config_path: str, value: object) -> object:
    """Resolve an `auto` value against the profile defaults.

    Non-`auto` values pass through unchanged. Unknown config_path values
    raise KeyError — the caller is responsible for only resolving paths
    that exist in CONFIG_PATH_TO_PROFILE_KEY.
    """
    if value != "auto":
        return value
    profile_key = CONFIG_PATH_TO_PROFILE_KEY[config_path]
    return PROFILES[profile][profile_key]  # type: ignore[literal-required]
