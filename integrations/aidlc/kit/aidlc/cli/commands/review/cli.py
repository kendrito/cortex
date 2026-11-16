"""`aidlc review <action>` — the subcommands, and their dispatch.

  run       spawn a read-only reviewer, then write and seal its record
  init      scaffold a record for a human reviewer (`--human`)
  finalize  validate a human-filled record, derive the identity, seal it
  approve   write and seal a human decision in one command (Task 112)
  status    each reviewable gate's record state, and the reviewer cost

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.commands.review.diffbudget import max_diff_chars
from aidlc.cli.commands.review.guards import (
    _cmd_guard,
    _cmd_push_guard,
    _cmd_stop_guard,
)
from aidlc.cli.commands.review.identity import (
    IdentityError,
    _lead_problem,
    _stamp_reviewer,
    derive_identity,
    tech_leads,
)
from aidlc.cli.commands.review.prompt import (
    VERDICTS,
    ReviewerFailed,
    _finding_line,
    _parse_verdict,
    _spawn,
    _valid_findings,
    build_review_input,
    envelope_cost,
    envelope_session,
    render_prompt,
)
from aidlc.cli.commands.review.rereview import (
    CARRIED_MARK,
    _resolution_lines,
    _valid_resolutions,
    load_prior,
    plan_rereview,
    policy_problem,
    record_cost,
)
from aidlc.cli.commands.review.seal import (
    _SESSION_RE,
    TEXT_LIMITS,
    _body,
    _diff_sha,
    _find_task,
    _head_sha,
    _record_path,
    _seal,
    record_text,
)
from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.review_scope import (
    DESIGN_SCOPE_VERSION,
    design_check_hash,
    scope_for_gate,
    scope_hash,
    task_scope,
)
from aidlc.cli.verifiers.review import (
    REVIEWABLE_GATES,
    _body_before_seal,
    _seal_fields,
    seal_scope_version,
)
from aidlc.cli.verifiers.task_schema import extract_sections, first_nonblank


def _cmd_run(args, root: Path, cfg: dict) -> int:
    gate = args.gate
    if gate not in REVIEWABLE_GATES:
        print(f"aidlc review run: gate must be one of {list(REVIEWABLE_GATES)}",
              file=sys.stderr)
        return 2
    task = _find_task(root, cfg, args.task)
    if task is None:
        print(f"aidlc review run: no task-{args.task}-*.md found", file=sys.stderr)
        return 1
    task_rel = str(task.relative_to(root)).replace("\\", "/")
    deprecated = cfg_mod.reviewer_model_deprecation(cfg)
    if deprecated:
        print(f"aidlc review run: note: {deprecated}", file=sys.stderr)

    prompt_file = root / "aidlc" / "core" / "review-prompts" / f"{gate}.md"
    if not prompt_file.exists():
        print(f"aidlc review run: no prompt for gate {gate}", file=sys.stderr)
        return 1
    scope = task_scope(root, cfg, args.task)
    if not scope.diff:
        print(f"aidlc review run: empty diff for task {args.task}; nothing to review.")
        return 0
    from aidlc.cli.commands import review as package

    # Read from the package when called: that is where a test sets them.
    if package.REVIEWER_RUNNER is None:
        problem = package.reviewer_unavailable(cfg)
        if problem:
            print(f"aidlc review run: {problem}", file=sys.stderr)
            return 2
    # Manifest (every file + the commit list) always; whole files up to the
    # budget; the rest named for the reviewer to Read (Task 81). With a
    # previous sealed record for this gate, only the delta since its head is
    # inlined, with its findings to resolve (Task 94, ADR-005 §2).
    prior = load_prior(root, cfg, args.task, gate)
    rereview, fallback = plan_rereview(root, cfg, scope, prior)
    shown = build_review_input(scope, max_diff_chars(cfg), task_rel,
                               rereview, fallback)
    prompt = render_prompt(prompt_file.read_text(encoding="utf-8"), shown)

    # No usable answer means no record: exit 2, as for an absent reviewer.
    try:
        raw = _spawn(cfg, prompt)
    except ReviewerFailed as exc:
        print(f"aidlc review run: {exc}; no record written.", file=sys.stderr)
        return 2
    verdict = _parse_verdict(raw)
    if verdict is None:
        print("aidlc review run: reviewer returned no parseable verdict; "
              "no record written (fail-closed).", file=sys.stderr)
        return 2
    word = str(verdict.get("verdict", "")).strip().upper()
    if word not in VERDICTS:
        print(f"aidlc review run: reviewer verdict {word!r} is not one of "
              f"{', '.join(VERDICTS)}; no record written (fail-closed).",
              file=sys.stderr)
        return 2

    findings, problem = _valid_findings(verdict.get("findings") or [])
    if problem:
        print(f"aidlc review run: reviewer finding {problem}; no record "
              f"written (fail-closed).", file=sys.stderr)
        return 2
    # A re-review resolves every previous finding, and the verdict must
    # follow the blocking policy (Task 94, ADR-005 §2-3).
    prior_findings = rereview.prior.findings if rereview else ()
    resolutions: dict[int, tuple[bool, str]] = {}
    if prior_findings:
        resolutions, problem = _valid_resolutions(verdict.get("prior"),
                                                  len(prior_findings))
        if problem:
            print(f"aidlc review run: reviewer re-review answer: {problem}; no "
                  "record written (fail-closed).", file=sys.stderr)
            return 2
    problem = policy_problem(word, findings, prior_findings, resolutions)
    if problem:
        print(f"aidlc review run: reviewer {problem}; no record written "
              "(fail-closed).", file=sys.stderr)
        return 2
    # An unresolved previous finding stays on the record, so the next round
    # must resolve it as well and a carried medium stays visible.
    carried = [f"- {pf.text}" + ("" if pf.text.endswith(CARRIED_MARK) else CARRIED_MARK)
               for i, pf in enumerate(prior_findings, 1)
               if not resolutions.get(i, (False, ""))[0]]
    findings_md = "\n".join([*(_finding_line(f) for f in findings), *carried]) \
        or "- None."
    model = cfg_mod.reviewer_model(cfg)
    runner = (cfg.get("review") or {}).get("runner", "claude")
    # The harness's session from the envelope; else what the verdict says;
    # else a stand-in naming the runner and commit. A reviewer-supplied
    # session goes into the body and the seal, so it must be a plain token.
    claimed = envelope_session(raw) or str(verdict.get("session_id") or "")
    if claimed and not _SESSION_RE.fullmatch(claimed):
        print("aidlc review run: reviewer session id is not a plain token "
              "(letters, digits, . _ : @ + / = -); no record written "
              "(fail-closed).", file=sys.stderr)
        return 2
    session = claimed or f"{runner}:{_head_sha(root)[:8]}"
    summary, problem = record_text(verdict.get("summary"), "summary",
                                   TEXT_LIMITS["summary"])
    if problem:
        print(f"aidlc review run: reviewer {problem}; no record written "
              "(fail-closed).", file=sys.stderr)
        return 2
    # Cost (ADR-005 §5): this round's, and the gate's running total across
    # rounds. Inside the body, so the seal covers it like any other field.
    cost = envelope_cost(raw)
    earlier = prior.cost_total if prior is not None and not prior.problem else None
    cost_lines = []
    if cost is not None:
        cost_lines.append(f"- cost_usd: {cost:.4f}")
    if cost is not None or earlier is not None:
        cost_lines.append(f"- cost_usd_total: {(cost or 0.0) + (earlier or 0.0):.4f}")
    scope_md = [scope.describe(args.task), shown.scope_lines()]
    if rereview:
        scope_md += _resolution_lines(rereview, resolutions)
    scope_md.append(f"- summary: {summary}")
    body = _body(task_rel, gate, word, findings_md,
                 mode="headless", harness=runner, model=model, session=session,
                 scope="\n".join(scope_md),
                 checks="- see prompt aidlc/core/review-prompts/" + gate + ".md",
                 reviewer_extra="".join(line + "\n" for line in cost_lines))
    if gate == "design":
        record = _seal(body, root, session, model, _diff_sha(root, cfg, args.task, gate),
                       scope=scope_for_gate(gate))
    else:
        record = _seal(body, root, session, model, scope.sha256)
    out = _record_path(root, cfg, args.task, gate)
    out.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(out, record, encoding="utf-8", newline="\n")
    kind = f"re-review since {shown.since[:12]}" if shown.since else "full review"
    shown_of = len(shown.delta) if shown.since else len(shown.files)
    print(f"aidlc review run: wrote {out.relative_to(root)} "
          f"(verdict {word}; {kind}; {len(shown.omitted)} of {shown_of} "
          "files not inlined"
          + (f"; cost ${cost:.4f}" if cost is not None else "") + ")")
    return 0


def _cmd_init(args, root: Path, cfg: dict) -> int:
    if not getattr(args, "human", False):
        print("aidlc review init: only a human drafts a review record "
              "(--human). An AI review is `aidlc review run --task "
              f"{args.task} --gate {args.gate}`.", file=sys.stderr)
        return 2
    task = _find_task(root, cfg, args.task)
    if task is None:
        print(f"aidlc review init: no task-{args.task}-*.md found", file=sys.stderr)
        return 1
    task_rel = str(task.relative_to(root)).replace("\\", "/")
    who = (", ".join(tech_leads(root, cfg)) or "a tech-lead named in aidlc/team.json"
           if args.gate == "design" else "a human reviewer")
    body = _body(task_rel, args.gate, verdict="<APPROVE | REQUEST_CHANGES | BLOCK>",
                 findings_md="- ", mode="human", harness="human",
                 model="human",
                 session="<written by finalize: your git or CI identity>",
                 scope=task_scope(root, cfg, args.task).describe(args.task)
                       + "\n- Files: ",
                 checks="- ")
    out = _record_path(root, cfg, args.task, args.gate)
    out.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(out, body + f"<!-- To be filled in by {who}, never by an AI "
                   "agent. Then run `aidlc review finalize` to seal it. -->\n",
                   encoding="utf-8", newline="\n")
    print(f"aidlc review init: wrote {out.relative_to(root)} — fill in the "
          "Verdict and Findings, then run `aidlc review finalize "
          f"--task {args.task} --gate {args.gate}`.")
    return 0


def _cmd_finalize(args, root: Path, cfg: dict) -> int:
    rec = _record_path(root, cfg, args.task, args.gate)
    if not rec.exists():
        print(f"aidlc review finalize: no record at {rec.relative_to(root)} "
              "(run `aidlc review init --human` first)", file=sys.stderr)
        return 1
    text = rec.read_text(encoding="utf-8")
    body = _body_before_seal(text)
    sections = extract_sections(body)
    verdict = first_nonblank(sections.get("## Verdict:", "")).upper()
    if verdict not in ("APPROVE", "REQUEST_CHANGES", "BLOCK"):
        print(f"aidlc review finalize: fill in a valid Verdict first "
              f"(got {verdict!r})", file=sys.stderr)
        return 1

    try:
        identity, attested = derive_identity(
            root, getattr(args, "reviewer", None),
            unattested=bool(getattr(args, "unattested", False)))
    except IdentityError as exc:
        print(f"aidlc review finalize: {exc}", file=sys.stderr)
        return 2
    # A design is approved by a tech-lead, whatever its scope (Task 112).
    if args.gate == "design":
        problem = _lead_problem(root, cfg, identity)
        if problem:
            print(f"aidlc review finalize: {problem}", file=sys.stderr)
            return 1

    body = _stamp_reviewer(body, identity, attested)
    diff_sha = _diff_sha(root, cfg, args.task, args.gate)
    sealed = _seal(body, root, session=identity, model="human", diff_sha=diff_sha,
                   scope=scope_for_gate(args.gate))
    atomic_write_text(rec, sealed, encoding="utf-8", newline="\n")
    print(f"aidlc review finalize: sealed {rec.relative_to(root)} "
          f"(verdict {verdict}, reviewer {identity})")
    return 0


def _cmd_approve(args, root: Path, cfg: dict) -> int:
    """Write and seal a human review record in one command (Task 112).

    The approver is derived (`derive_identity`); a design is approved by
    a tech-lead in the roster. The main-session guard keeps this command
    from an AI agent: a human runs it with `!` or in their own terminal.
    """
    task = _find_task(root, cfg, args.task)
    if task is None:
        print(f"aidlc review approve: no task-{args.task}-*.md found", file=sys.stderr)
        return 1
    verdict = str(getattr(args, "verdict", None) or "APPROVE").upper()
    if verdict not in ("APPROVE", "REQUEST_CHANGES", "BLOCK"):
        print(f"aidlc review approve: verdict must be APPROVE, REQUEST_CHANGES, "
              f"or BLOCK; got {verdict!r}", file=sys.stderr)
        return 2
    try:
        identity, attested = derive_identity(
            root, getattr(args, "reviewer", None),
            unattested=bool(getattr(args, "unattested", False)))
    except IdentityError as exc:
        print(f"aidlc review approve: {exc}", file=sys.stderr)
        return 2
    if args.gate == "design":
        problem = _lead_problem(root, cfg, identity)
        if problem:
            print(f"aidlc review approve: {problem}", file=sys.stderr)
            return 1
    note = str(getattr(args, "note", None) or "").strip()
    task_rel = str(task.relative_to(root)).replace("\\", "/")
    scope = ("- Design scope (diff_scope 3): the task's design sections and the "
             "design documents it cites" if args.gate == "design"
             else task_scope(root, cfg, args.task).describe(args.task))
    body = _body(task_rel, args.gate, verdict=verdict,
                 findings_md=f"- {note}" if note and verdict != "APPROVE" else "- none",
                 mode="human", harness="human", model="human", session=identity,
                 scope=scope,
                 checks=f"- Decided with `aidlc review approve` by {identity}"
                        + (f"\n- Note: {note}" if note else ""),
                 reviewer_extra=f"- attested: {'true' if attested else 'false'}\n")
    diff_sha = _diff_sha(root, cfg, args.task, args.gate)
    rec = _record_path(root, cfg, args.task, args.gate)
    rec.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(rec, _seal(body, root, session=identity, model="human",
                                 diff_sha=diff_sha, scope=scope_for_gate(args.gate)),
                      encoding="utf-8", newline="\n")
    print(f"aidlc review approve: sealed {rec.relative_to(root)} "
          f"(verdict {verdict}, reviewer {identity}"
          + ("" if attested else ", unattested") + ")")
    return 0


def _cmd_status(args, root: Path, cfg: dict) -> int:
    # Each record is judged under the hash scope its seal names (Task 94),
    # exactly as the verifier judges it.
    hashes: dict[int, str | None] = {}

    def current(version: int) -> str | None:
        if version not in hashes:
            hashes[version] = scope_hash(root, cfg, args.task, version)
        return hashes[version]

    total, uncosted = 0.0, 0
    print(f"Review status — task {args.task}:")
    for gate in REVIEWABLE_GATES:
        rec = _record_path(root, cfg, args.task, gate)
        cost = None
        if not rec.exists():
            state = "missing"
        else:
            text = rec.read_text(encoding="utf-8")
            sections = extract_sections(_body_before_seal(text))
            verdict = first_nonblank(sections.get("## Verdict:", "")).upper()
            seal = _seal_fields(text)
            cost = record_cost(sections)
            if cost is None:
                uncosted += 1
            else:
                total += cost
            version = seal_scope_version(seal) if seal is not None else None
            if seal is not None and version == DESIGN_SCOPE_VERSION:
                diff_sha = design_check_hash(root, cfg, args.task, seal.get("head_sha"))
            else:
                diff_sha = current(version) if version is not None else None
            if seal is None:
                state = "unsealed"
            elif verdict in ("REQUEST_CHANGES", "BLOCK"):
                state = f"blocked ({verdict})"
            elif version is None:
                state = f"unknown diff_scope {seal.get('diff_scope')!r}"
            elif diff_sha and seal.get("diff_sha256") and seal["diff_sha256"] != diff_sha:
                state = "stale"
            else:
                state = "APPROVE"
        print(f"  {gate:<15} {state}"
              + (f"  (cost ${cost:.4f})" if cost is not None else ""))
    # ADR-005 §5: what the loop has spent on this task, all rounds.
    print(f"  reviewer cost: ${total:.4f} recorded for task {args.task}"
          + (f" ({uncosted} record(s) carry no cost)" if uncosted else ""))
    return 0


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    if args.review_action == "guard":
        return _cmd_guard(args, root)
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc review: {exc}", file=sys.stderr)
        return 2
    action = args.review_action
    if action == "run":
        return _cmd_run(args, root, cfg)
    if action == "init":
        return _cmd_init(args, root, cfg)
    if action == "finalize":
        return _cmd_finalize(args, root, cfg)
    if action == "approve":
        return _cmd_approve(args, root, cfg)
    if action == "status":
        return _cmd_status(args, root, cfg)
    if action == "stop-guard":
        return _cmd_stop_guard(args, root, cfg)
    if action == "push-guard":
        return _cmd_push_guard(args, root, cfg)
    print(f"aidlc review: unknown action {action!r}", file=sys.stderr)
    return 2
