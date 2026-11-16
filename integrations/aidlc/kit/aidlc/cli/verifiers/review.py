"""Review-record verifier (composed into the reviewable gates).

For each active task in `review` status and each reviewable gate whose
`review` artifact state is not off, checks the review record at
`<reviews_dir>/review-<task>-<gate>.md`:

  - present (missing -> error on required, warning on advisory);
  - required headings present, Verdict is APPROVE
    (REQUEST_CHANGES / BLOCK -> error: gate blocked by review);
  - seal present and body_sha256 recomputes (tamper-evident);
  - fresh: the seal's diff_sha256 matches the task's current diff — its
    own `Task <NN>:` commits, or the merge-base diff when it has none
    (`aidlc.cli.review_scope`; stale -> error; git unavailable -> skipped),
    under the hash scope the seal names in `diff_scope` (absent = 1, the
    pre-Task-94 hash; 2 = bookkeeping excluded; unknown -> error);
  - independent: seal session_id / model differ from the implementer's
    in the task's agent handoff manifest (self-review -> error);
  - human-required: gates in [review].human_required_gates, and the
    design gate for Architectural-scope tasks, need a `mode: human`
    record (machine-only -> error).

A `## Review Waiver:` block in the task short-circuits with a warning.
See standards §14 (REV-14.*), ADR-001, REQ-AIDLC-001..008.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.review_scope import (
    DESIGN_SCOPE_VERSION,
    LEGACY_SCOPE_VERSION,
    SCOPE_VERSION,
    SCOPE_VERSIONS,
    design_check_hash,
    scope_hash,
)
from aidlc.cli.verifiers import design_approval
from aidlc.cli.verifiers.common import Finding, is_git_repo
from aidlc.cli.verifiers.task_schema import (
    extract_sections,
    first_nonblank,
    has_block_fields,
    strip_html_comments,
    task_status_from_text,
    waiver_problem,
)

REVIEWABLE_GATES = ("design", "implementation", "validation", "integration")

_SEAL_RE = re.compile(r"<!--\s*aidlc-seal\s*(.*?)-->", re.DOTALL)
_REQUIRED_HEADINGS = ("## Verdict:", "## Task:", "## Gate:", "## Scope Reviewed",
                      "## Findings", "## Checks Performed", "## Reviewer")


def seal_hmac(key: str, body_sha256: str, diff_sha256: str) -> str:
    """Attestation MAC binding a record's body + reviewed diff to a secret.

    Computed by `aidlc review` when AIDLC_REVIEW_KEY is set (CI), verified
    here when the same key is available. A forged local seal has no valid
    MAC and fails `aidlc check` in keyed CI.
    """
    msg = f"{body_sha256}:{diff_sha256}".encode()
    return hmac.new(key.encode("utf-8"), msg, hashlib.sha256).hexdigest()


_SEAL_OPEN_RE = re.compile(r"<!--\s*aidlc-seal")


def _seal_match(text: str) -> re.Match[str] | None:
    """The record's seal: the LAST seal comment (Task 94 review).

    The CLI appends the seal after the body, so a seal comment earlier in
    the text is body content. Taking the first match let a fake, empty seal
    in the body stand in for the real one and switch off its tamper and
    freshness checks.
    """
    opens = list(_SEAL_OPEN_RE.finditer(text))
    return _SEAL_RE.match(text, opens[-1].start()) if opens else None


def _seal_fields(text: str) -> dict[str, str] | None:
    m = _seal_match(text)
    if not m:
        return None
    fields: dict[str, str] = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            fields[k.strip()] = v.strip()
    return fields


def _body_before_seal(text: str) -> str:
    m = _seal_match(text)
    return text[:m.start()] if m else text


def seal_problem(text: str, seal: dict[str, str]) -> str | None:
    """Why a sealed record cannot be trusted, or None.

    The body must hash to the seal's `body_sha256`, and when
    `AIDLC_REVIEW_KEY` is set (CI) the seal's HMAC must verify. The review
    verifier, the design precondition, and the audit gate all ask this, so
    a record edited after sealing is refused wherever it is read (Task 111).
    """
    body_hash = hashlib.sha256(
        _body_before_seal(text).encode("utf-8", "replace")).hexdigest()
    if seal.get("body_sha256") not in ("", "<filled by the CLI>", None) \
            and seal.get("body_sha256") != body_hash:
        return "review record body does not match its seal (tampered after sealing)"
    # Attestation: when a key is available (CI), the seal's HMAC must be
    # present and valid — a hand-forged local seal fails here.
    key = os.environ.get("AIDLC_REVIEW_KEY")
    if key:
        want = seal_hmac(key, seal.get("body_sha256", ""),
                         seal.get("diff_sha256", ""))
        # Bytes, not str: compare_digest refuses a str with non-ASCII
        # characters, and the seal text is untrusted (a forgery must be
        # reported, not crash the gate).
        if not hmac.compare_digest(str(seal.get("hmac") or "").encode("utf-8"),
                                   want.encode("utf-8")):
            return ("review seal HMAC missing or invalid — record is not "
                    "attested (forged or key mismatch)")
    return None


def attestation_problem(cfg: dict, sections: dict[str, str],
                        seal: dict[str, str]) -> str | None:
    """Why a human record does not count toward a human-required gate on
    this profile, or None (Task 112)."""
    if cfg_mod.require_attested(cfg) and _reviewer_field(sections, "attested") == "false":
        return ("the human record is unattested (a typed identity); this profile "
                "requires a derived one — re-approve with `aidlc review approve`")
    return None


def _reviewer_field(sections: dict[str, str], name: str) -> str | None:
    body = sections.get("## Reviewer", "")
    m = re.search(rf"(?im)^\s*-?\s*{name}\s*:\s*(.+?)\s*$", body)
    return m.group(1).strip() if m else None


def seal_scope_version(seal: dict[str, str]) -> int | None:
    """The hash scope a seal names (Task 94): 1 when it names none — every
    record sealed before Task 94 — else its `diff_scope`; None if unknown."""
    raw = (seal.get("diff_scope") or "").strip()
    if not raw:
        return LEGACY_SCOPE_VERSION
    try:
        version = int(raw)
    except ValueError:
        return None
    return version if version in SCOPE_VERSIONS else None


def _current_diff_sha(root: Path, cfg: dict, task_id: int,
                      version: int = SCOPE_VERSION) -> str | None:
    """The task-scoped diff hash — the function `aidlc review` seals with —
    under the hash scope the record was sealed with."""
    return scope_hash(root, cfg, task_id, version)


def _manifest_identity(root: Path, cfg: dict, task_id: int) -> tuple[str, str] | None:
    """(session_id, model) of the implementer from the handoff manifest."""
    from aidlc.cli.yaml_lite import yaml_loads
    handoff_dir, _team = cfg_mod.swarming_paths(cfg, root)
    for ext in (".yml", ".yaml", ".json"):
        p = handoff_dir / f"task-{task_id}{ext}"
        if p.exists():
            try:
                data = yaml_loads(p.read_text(encoding="utf-8")) \
                    if ext != ".json" else json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                return None
            agent = data.get("agent") or {}
            return str(agent.get("session_id", "")), str(agent.get("model", ""))
    return None


def _task_scope(text: str) -> str:
    return first_nonblank(extract_sections(text).get("## Scope Classification", ""))


def verify_gate(root: Path, cfg: dict, gate: str) -> list[Finding]:
    if gate not in REVIEWABLE_GATES:
        return []
    state = cfg_mod.artifact_state(cfg, "review")
    if state == "off":
        return []

    findings: list[Finding] = []
    aidlc_root = Path(cfg["paths"]["aidlc_root"])
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    tasks_dir = aidlc_root / "tasks"
    if not tasks_dir.exists():
        return findings

    reviews = cfg_mod.reviews_dir(cfg, root)
    human_gates = set(cfg_mod.review_human_gates(cfg))
    git_ok = is_git_repo(root)

    def add(level, msg, loc):
        findings.append(Finding(level=level, gate=gate, message=msg, location=loc))

    for tf in sorted(tasks_dir.glob("task-*.md")):
        m = re.match(r"task-(\d+)-", tf.name)
        if not m:
            continue
        try:
            ttext = tf.read_text(encoding="utf-8")
        except OSError:
            continue
        status = task_status_from_text(ttext)
        # The design record is judged from `in_progress` on (ADR-008 decision
        # 2): design sign-off precedes the code. Every other gate at review.
        in_progress = gate == "design" and status.startswith("in_progress")
        if status != "review" and not in_progress:
            continue
        task_id = int(m.group(1))
        # Only where the precondition applies (its mode, first task, and
        # scope): a grandfathered or Trivial task in progress is judged at
        # review, as it always was.
        if in_progress and not design_approval.precondition_applies(
                cfg, ttext, task_id):
            continue
        tsections = extract_sections(ttext)

        # Review waiver short-circuits — when it carries its four fields. One
        # that does not excuses nothing, and a missing record says why (Task 108).
        waiver = tsections.get("## Review Waiver:", "")
        complete = has_block_fields(waiver, ("Reason", "Approver", "Date", "Sunset"))
        partial = "" if complete or not strip_html_comments(waiver).strip() else (
            " (its " + waiver_problem(waiver, "Review Waiver")
            + ", so it does not excuse the missing record)")
        if waiver.strip() and complete:
            add("warning", f"review of gate '{gate}' waived for task {task_id} "
                "(## Review Waiver:)", tf.name)
            continue

        human_required = gate in human_gates or (
            gate == "design" and _task_scope(ttext) == "Architectural")

        rec = reviews / f"review-{task_id}-{gate}.md"
        rel = str(rec.relative_to(root)).replace("\\", "/") if rec.exists() else \
            f"aidlc/reviews/review-{task_id}-{gate}.md"
        if not rec.exists():
            if in_progress:
                continue  # the planning gate's precondition reports a missing approval
            lvl = "error" if state == "required" else "warning"
            add(lvl, f"task {task_id} is in review but has no {gate} review "
                f"record{partial}", rel)
            continue

        rtext = rec.read_text(encoding="utf-8")
        rsections = extract_sections(rtext)
        if in_progress:
            # Whether a human approved the design is the planning gate's
            # question (G-PLN). Here, while the work is in progress, only a
            # sealed design-scope approval is judged — for drift (a warning)
            # and integrity; a record of an older diff scope waits for review.
            early = _seal_fields(rtext)
            if (early is None or seal_scope_version(early) != DESIGN_SCOPE_VERSION
                    or first_nonblank(rsections.get("## Verdict:", "")).upper()
                    != "APPROVE"):
                continue

        missing = [h for h in _REQUIRED_HEADINGS if h not in rsections]
        if missing:
            add("error", f"review record missing section(s): {', '.join(missing)}", rel)
            continue

        verdict = first_nonblank(rsections.get("## Verdict:", "")).upper()
        if verdict in ("REQUEST_CHANGES", "BLOCK"):
            add("error", f"gate blocked by review: verdict is {verdict}", rel)
            continue
        if verdict != "APPROVE":
            add("error", f"review record has invalid verdict {verdict!r}", rel)
            continue

        seal = _seal_fields(rtext)
        if seal is None:
            add("error", "review record has no aidlc-seal — unsealed records "
                "are not trusted", rel)
            continue
        problem = seal_problem(rtext, seal)
        if problem:
            add("error", problem, rel)
            continue

        # Freshness, against this task's own commits (Task 79): another
        # task's commit on the same branch does not stale this record, and
        # (scope 2, Task 94) neither does a bookkeeping commit. Each record is
        # judged by the hash scope it was sealed with.
        version = seal_scope_version(seal)
        if version is None:
            add("error", f"review seal names an unknown diff_scope "
                f"{seal.get('diff_scope')!r} — re-review required", rel)
            continue
        # The design scope reads files, not history, so it is judged even
        # where git is unavailable (Task 111); diff scopes need git. Past
        # in_progress, only this task's own design changes after the
        # approval count (review_scope.design_judged_rev).
        if version == DESIGN_SCOPE_VERSION:
            diff_sha = design_check_hash(root, cfg, task_id, seal.get("head_sha"))
        else:
            diff_sha = _current_diff_sha(root, cfg, task_id, version) if git_ok else None
        if diff_sha and seal.get("diff_sha256") and \
                seal["diff_sha256"] not in ("<filled by the CLI>",) and \
                seal["diff_sha256"] != diff_sha:
            if version == DESIGN_SCOPE_VERSION:
                # The design changed after approval: a warning while the work
                # is in progress, an error once it asks to be reviewed.
                add("warning" if in_progress else "error",
                    "the design changed after it was approved (a cited design "
                    "document or the task's plan differs from what was sealed) — "
                    "re-approve it before review", rel)
            else:
                add("error", "review is stale: the reviewed diff has changed since "
                    "approval — re-review required", rel)
            continue

        # Independence.
        ident = _manifest_identity(root, cfg, task_id)
        if ident:
            impl_session, impl_model = ident
            rv_session = seal.get("session_id") or _reviewer_field(rsections, "session_id")
            rv_model = seal.get("model") or _reviewer_field(rsections, "model")
            if impl_session and rv_session and impl_session == rv_session:
                add("error", "self-review: reviewer session equals the "
                    "implementer's (see agent manifest)", rel)
                continue
            if impl_model and rv_model and impl_model == rv_model and \
                    _reviewer_field(rsections, "mode") != "human":
                add("error", "reviewer model equals the implementer's model — "
                    "not an independent review", rel)
                continue

        # Human-required policy.
        if human_required and _reviewer_field(rsections, "mode") != "human":
            add("error", f"gate '{gate}' requires a human review record for "
                f"task {task_id} (mode: human, tech-lead) — a machine review "
                "does not satisfy it (ADR-001, REQ-AIDLC-008)", rel)
            continue
        if human_required:
            problem = attestation_problem(cfg, rsections, seal)
            if problem:
                add("error", f"gate '{gate}' for task {task_id}: {problem}", rel)
                continue

    return findings
