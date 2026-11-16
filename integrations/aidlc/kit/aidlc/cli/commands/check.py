"""`aidlc check` — run all enabled gates.

Walks the gate matrix from the resolved config and runs each verifier
whose gate is `soft` or `hard`. Aggregates findings, prints a report,
and exits:

  0  — no errors (or all errors were on soft gates)
  1  — any finding with level=error on a hard gate
  2  — usage error (bad --gate name, etc.)

Verifier coverage today:
  planning (G-PLN)       — task_schema + plan_schema [implemented]
  intake (G-REQ)         — REQ-ID / waiver validation [implemented]
  design (G-DES)         — design references / waiver validation [implemented]
  implementation (G-IMP) — commit prefix, test tags, agent manifests [implemented]
  validation (G-VAL)     — RTM / waiver validation, and coverage judged
                           from JUnit XML test results (`--results`, else
                           `[paths].test_results`; Task 118) [implemented]
  integration (G-MRG)    — local merge-evidence integrity [implemented];
                           CI green-ness / approval [delegated]
  deployment (G-DEP)     — operational readiness checks [implemented, best-effort]
  audit (G-AUD)          — task closeout and traceability [implemented]

The integration gate is partially in-process: it verifies that each
completed task's recorded merge SHA points at that task's properly-
prefixed commit. CI green-ness and human approval remain delegated to
the host project's CI / branch protection — a local CLI cannot replicate
those. Every other gate is verified in-process by a module under
`aidlc/cli/verifiers/`.
"""

from __future__ import annotations

import argparse
import functools
import sys
from collections import defaultdict
from collections.abc import Callable
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers import (
    audit as audit_v,
)
from aidlc.cli.verifiers import (
    deployment as deployment_v,
)
from aidlc.cli.verifiers import (
    design_approval as design_approval_v,
)
from aidlc.cli.verifiers import (
    design_refs as design_v,
)
from aidlc.cli.verifiers import (
    implementation as implementation_v,
)
from aidlc.cli.verifiers import (
    intake as intake_v,
)
from aidlc.cli.verifiers import (
    integration as integration_v,
)
from aidlc.cli.verifiers import (
    plan_schema as plan_schema_v,
)
from aidlc.cli.verifiers import (
    review as review_v,
)
from aidlc.cli.verifiers import (
    rtm as rtm_v,
)
from aidlc.cli.verifiers import (
    task_schema as task_schema_v,
)
from aidlc.cli.verifiers import (
    test_integrity as test_integrity_v,
)
from aidlc.cli.verifiers import (
    test_results as test_results_v,
)
from aidlc.cli.verifiers.common import Finding


def _planning_verifier(root: Path, cfg: dict) -> list[Finding]:
    """Task and plan schemas, and the design-approval precondition (Task
    111): implementation may not start on an unapproved design."""
    return (task_schema_v.verify(root, cfg) + plan_schema_v.verify(root, cfg)
            + design_approval_v.verify(root, cfg))


def _implementation_verifier(root: Path, cfg: dict) -> list[Finding]:
    """Implementation verifier + test-integrity + review record (G-IMP)."""
    return (implementation_v.verify(root, cfg)
            + test_integrity_v.verify(root, cfg)
            + review_v.verify_gate(root, cfg, "implementation"))


def _design_verifier(root: Path, cfg: dict) -> list[Finding]:
    return design_v.verify(root, cfg) + review_v.verify_gate(root, cfg, "design")


def _static_coverage(cfg: dict, results: str | list[str] | None) -> Finding:
    """No test results were read: every `Verifies:` tag counts as coverage
    without a run (REQ-AIDLC-033). An error where `[validation]
    .require_results` holds (full, maintainer), a warning elsewhere."""
    wanted = test_results_v.patterns(results)
    plain = [p for p in wanted if not any(ch in p for ch in "*?[")]
    target = plain[0] if len(plain) == 1 and len(wanted) == 1 else test_results_v.DEFAULT_RESULTS
    if wanted:
        why = f"no test results at {', '.join(wanted)}"
        fix = f"run `python -m pytest --junitxml={target}` (or your runner's JUnit report) first"
    else:
        why = "no test results were given"
        fix = (f"run `python -m pytest --junitxml={target}` and pass `--results {target}`, "
               "or set [paths].test_results")
    return Finding(
        level="error" if cfg_mod.require_results(cfg) else "warning",
        gate="validation",
        message=f"coverage is static: {why}, so a `Verifies:` tag counts as coverage "
                f"without a test run — {fix}",
        location=", ".join(wanted) or None)


def _validation_verifier(root: Path, cfg: dict,
                         results: str | list[str] | None = None) -> list[Finding]:
    """RTM, coverage from the test results `check.run` binds (Task 118), and
    the review record. Without results, coverage is reported as static."""
    paths = test_results_v.resolve(root, results)
    if paths:
        findings = rtm_v.verify(root, cfg, results=paths)
    else:
        findings = rtm_v.verify(root, cfg)
        if rtm_v.has_coverage_claims(root, cfg):
            findings.append(_static_coverage(cfg, results))
    return findings + review_v.verify_gate(root, cfg, "validation")


def _integration_verifier(root: Path, cfg: dict) -> list[Finding]:
    return integration_v.verify(root, cfg) + review_v.verify_gate(root, cfg, "integration")


# Map gate names to verifier callables. The integration gate verifies
# locally-checkable merge evidence; CI green-ness and human approval stay
# with the host project's CI / branch protection.
Verifier = Callable[[Path, dict], list[Finding]]
VERIFIERS: dict[str, Verifier | None] = {
    "intake":         intake_v.verify,
    "design":         _design_verifier,
    "planning":       _planning_verifier,
    "implementation": _implementation_verifier,
    "validation":     _validation_verifier,
    "integration":    _integration_verifier,  # local merge-evidence + review; CI still delegated
    "deployment":     deployment_v.verify,
    "audit":          audit_v.verify,
}

# Fallback labels — used when the registry can't be loaded. Kept in
# lockstep with aidlc/core/gates.yml.
_GATE_NAME_TO_LABEL = {
    "intake":         "G-REQ (intake)",
    "design":         "G-DES (design)",
    "planning":       "G-PLN (planning)",
    "implementation": "G-IMP (implementation)",
    "validation":     "G-VAL (validation)",
    "integration":    "G-MRG (integration)",
    "deployment":     "G-DEP (deployment)",
    "audit":          "G-AUD (audit)",
}


def _resolve_gate_label(gate: str, root: Path) -> str:
    """Prefer the registry label; fall back to the in-code map."""
    try:
        from aidlc.cli import gates as gates_mod
        registry = gates_mod.load_gates(root)
    except Exception:
        return _GATE_NAME_TO_LABEL.get(gate, gate)
    g = registry.get(gate)
    if g is None:
        return _GATE_NAME_TO_LABEL.get(gate, gate)
    return f"{g.id} ({g.key})"


def _gate_state(cfg: dict, gate: str, strict: bool) -> str:
    state = cfg_mod.gate_state(cfg, gate)
    if strict and state == "soft":
        return "hard"
    return state


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(args.root)
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc check: {exc}", file=sys.stderr)
        return 2

    if args.gate:
        if args.gate not in VERIFIERS:
            print(f"aidlc check: unknown gate {args.gate!r}; "
                  f"valid: {sorted(VERIFIERS)}", file=sys.stderr)
            return 2
        gates_to_run = [args.gate]
    else:
        gates_to_run = list(VERIFIERS.keys())

    write_rtm = getattr(args, "write_rtm", None)
    if write_rtm:
        from aidlc.cli.fsutil import atomic_write_text
        from aidlc.cli.verifiers import rtm as rtm_v
        out = Path(write_rtm) if Path(write_rtm).is_absolute() else root / write_rtm
        atomic_write_text(out, rtm_v.render_matrix(root, cfg), newline="\n")
        print(f"aidlc check: wrote {write_rtm}")

    # The test results G-VAL judges coverage from (Task 118): `--results`,
    # else `[paths].test_results`. Bound for this run only, so the Verifier
    # signature stays (root, cfg); `--write-rtm` above never reads them.
    results = getattr(args, "results", None) or cfg_mod.results_spec(cfg)
    verifiers = dict(VERIFIERS)
    if verifiers.get("validation") is _validation_verifier:
        verifiers["validation"] = functools.partial(_validation_verifier, results=results)

    profile = cfg["profile"]
    fmt = getattr(args, "format", "text")
    text = fmt == "text"
    if text:
        print(f"aidlc check: profile={profile} root={root}\n")

    by_gate: dict[str, list[Finding]] = defaultdict(list)
    skipped: list[tuple[str, str]] = []
    delegated: list[str] = []
    gate_results: list[dict] = []
    fail = False

    for gate in gates_to_run:
        state = _gate_state(cfg, gate, args.strict)
        label = _resolve_gate_label(gate, root)

        if state == "off":
            skipped.append((label, "off (profile default)"))
            gate_results.append({"gate": gate, "state": "off", "status": "SKIP"})
            continue

        verifier = verifiers.get(gate)
        if verifier is None:
            delegated.append(label)
            gate_results.append({"gate": gate, "state": state, "status": "DELEGATED"})
            continue

        try:
            findings = verifier(root, cfg)
        except Exception as exc:
            print(f"{label}: verifier raised {type(exc).__name__}: {exc}",
                  file=sys.stderr)
            fail = True
            gate_results.append({"gate": gate, "state": state, "status": "ERROR",
                                 "message": f"{type(exc).__name__}: {exc}"})
            continue

        by_gate[gate] = findings
        errors = [f for f in findings if f.level == "error"]
        warnings = [f for f in findings if f.level == "warning"]
        infos = [f for f in findings if f.level == "info"]

        status = "PASS"
        if errors:
            status = "FAIL" if state == "hard" else "WARN"
            if state == "hard":
                fail = True
        elif warnings:
            status = "WARN"

        gate_results.append({
            "gate": gate, "state": state, "status": status,
            "errors": len(errors), "warnings": len(warnings), "infos": len(infos),
            "findings": [
                {"level": f.level, "message": f.message, "location": f.location}
                for f in findings
            ],
        })

        if text:
            print(f"{label} [{state}]: {status} "
                  f"({len(errors)} errors, {len(warnings)} warnings, {len(infos)} infos)")
            for f in findings:
                print(f.format())
            print()

    if text:
        if skipped:
            print("Skipped gates:")
            for label, reason in skipped:
                print(f"  {label}: {reason}")
            print()
        if delegated:
            print("Gates delegated outside aidlc check:")
            for label in delegated:
                print(f"  {label} — host CI / branch protection")
            print()

    if fmt == "json":
        import json
        print(json.dumps({
            "schema_version": 1,
            "profile": profile,
            "result": "failed" if fail else "passed",
            "gates": gate_results,
        }, indent=2))
        return 1 if fail else 0

    if fail:
        print("aidlc check: FAILED")
        return 1
    print("aidlc check: passed")
    return 0
