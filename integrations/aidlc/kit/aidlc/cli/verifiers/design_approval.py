"""Design approval is a planning precondition (G-PLN) — Task 111, ADR-008.

The lifecycle promises that a human approves a design before an agent
implements it. Until this verifier, nothing enforced the promise: G-DES
checks that design references resolve, and review records were judged only
once a task reached `review`, after the code existed.

For every active task of Standard or Architectural scope whose status is
`in_progress` or `review`, and whose id is at least
`[review].design_precondition_from_task`, `[review].design_precondition`
decides what counts as approval:

  * `off`    — nothing is required.
  * `record` — a sealed `mode: human` design review record with verdict
               APPROVE (`aidlc/reviews/review-NN-design.md`).
  * `status` — as `record`, or, for Standard scope only, `Status: Approved`
               on every cited HLD/LLD and `Accepted` on every cited ADR.

Freshness — whether the design changed after the approval — is judged by
the review verifier against the design scope the record was sealed with
(warning while `in_progress`, error at `review`; ADR-008 decision 2).

A finding names the command the human runs to unblock the task.

Verifies: REQ-AIDLC-026
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers._taskwalk import (
    extract_sections,
    first_nonblank,
    iter_task_files,
    task_status_from_text,
)
from aidlc.cli.verifiers.common import Finding

_TASK_ID_RE = re.compile(r"task-(\d+)-")
_REF_RE = re.compile(
    r"(?<![A-Za-z0-9_/])(docs/(?:design|architecture|initial)/[A-Za-z0-9_./-]+\.md)")
_DOC_STATUS_RE = re.compile(
    r"(?im)^\s*(?:[-*]\s*)?\**Status:?\**\s*:?\s*\**\s*([A-Za-z]+)")
_SEAL_RE = re.compile(r"<!--\s*aidlc-seal\b")


def _gate_command(task_id: int) -> str:
    return (f"! python aidlc/cli review init --human --task {task_id} --gate design, "
            f"fill it in, then ! python aidlc/cli review finalize --task {task_id} "
            "--gate design")


def _human_design_record(root: Path, cfg: dict, task_id: int) -> str | None:
    """None when a sealed human APPROVE design record exists; else why not."""
    from aidlc.cli.verifiers.review import _seal_fields, seal_problem

    rec = cfg_mod.reviews_dir(cfg, root) / f"review-{task_id}-design.md"
    if not rec.is_file():
        return "no sealed human design record"
    text = rec.read_text(encoding="utf-8", errors="replace")
    seal = _seal_fields(text) if _SEAL_RE.search(text) else None
    if seal is None:
        return "its design record is not sealed"
    problem = seal_problem(text, seal)
    if problem:
        return f"its design record cannot be trusted: {problem}"
    from aidlc.cli.verifiers.review import attestation_problem

    unattested = attestation_problem(cfg, extract_sections(text), seal)
    if unattested:
        return f"its design record does not count: {unattested}"
    sections = extract_sections(text)
    verdict = first_nonblank(sections.get("## Verdict:", "")).upper()
    mode = re.search(r"(?im)^\s*-\s*mode:\s*(\S+)", sections.get("## Reviewer", ""))
    if not mode or mode.group(1).lower() != "human":
        return "its design record is a machine review, not a human approval"
    if verdict != "APPROVE":
        return f"its human design record says {verdict or 'nothing'}, not APPROVE"
    return None


def _doc_status(root: Path, rel: str) -> str:
    try:
        head = (root / rel).read_text(encoding="utf-8", errors="replace")[:4000]
    except OSError:
        return ""
    m = _DOC_STATUS_RE.search(head)
    return m.group(1).lower() if m else ""


def _documents_approved(root: Path, refs: list[str]) -> str | None:
    """None when every cited design document is Approved / Accepted."""
    if not refs:
        return "no design document is cited"
    pending = []
    for rel in refs:
        want = "accepted" if "/architecture/" in rel else "approved"
        if _doc_status(root, rel) != want:
            pending.append(f"{rel} (needs Status: {want.capitalize()})")
    return None if not pending else "not every cited design is approved: " + "; ".join(pending)


def precondition_applies(cfg: dict, task_text: str, task_id: int) -> bool:
    """Whether the precondition judges this task at all: it is on, the
    task is not grandfathered, and its scope is Standard or Architectural."""
    if cfg_mod.design_precondition(cfg) == "off" \
            or task_id < cfg_mod.design_precondition_from_task(cfg):
        return False
    scope = first_nonblank(extract_sections(task_text).get("## Scope Classification", ""))
    return scope in ("Standard", "Architectural")


def task_problem(root: Path, cfg: dict, task_text: str, task_id: int) -> str | None:
    """Why task `task_id`'s design does not count as approved, or None
    (approved, or not judged: see `precondition_applies`)."""
    if not precondition_applies(cfg, task_text, task_id):
        return None
    problem = _human_design_record(root, cfg, task_id)
    if problem is None:
        return None
    sections = extract_sections(task_text)
    scope = first_nonblank(sections.get("## Scope Classification", ""))
    if cfg_mod.design_precondition(cfg) == "status" and scope == "Standard":
        refs = sorted(set(_REF_RE.findall(sections.get("## Design References", ""))))
        documents = _documents_approved(root, refs)
        if documents is None:
            return None
        problem += "; and " + documents
    return problem


def unblock_command(task_id: int) -> str:
    """What the human runs to approve task `task_id`'s design; `aidlc run
    start` names it when it refuses a writing run (Task 113)."""
    return _gate_command(task_id)


def verify(root: Path, cfg: dict) -> list[Finding]:
    if cfg_mod.design_precondition(cfg) == "off":
        return []
    findings: list[Finding] = []
    for t in iter_task_files(root, cfg, include_done=False):
        m = _TASK_ID_RE.match(Path(t.rel).name)
        if not m:
            continue
        task_id = int(m.group(1))
        status = task_status_from_text(t.text)
        if not (status.startswith("in_progress") or status == "review"):
            continue
        problem = task_problem(root, cfg, t.text, task_id)
        if problem is None:
            continue
        findings.append(Finding(
            level="error", gate="planning",
            message=(f"task {task_id} is {status.split(' ')[0]} but its design is not "
                     f"approved ({problem}) — a human approves it with: "
                     f"{_gate_command(task_id)}"),
            location=t.rel))
    return findings
