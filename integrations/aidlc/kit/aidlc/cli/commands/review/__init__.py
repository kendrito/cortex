"""`aidlc review` — produce independent, sealed review records.

Subcommands:
  run       Spawn a read-only reviewer for a (task, gate), then the CLI
            writes and seals the record (the reviewer never writes it).
  init      Scaffold a record for a HUMAN reviewer to fill (`--human`).
  finalize  Validate a human-filled record, check identity, seal it.
  status    Show each reviewable gate's record state for a task.

The CLI — not the reviewer, not the implementer — computes the seal
(head_sha, diff_sha256, body_sha256, session_id, model), which is what
makes a record tamper-evident and independent (REQ-AIDLC-005). See
ADR-001 and standards §14.

The diff a record covers is the task's own commits (Task 79,
`aidlc.cli.review_scope`), so a branch carrying several tasks gets one
independent, fresh record per task.

What the reviewer is shown (Task 81): a change manifest naming every file
in that diff with its line counts, plus the commit list — always, whatever
the size — and as many whole files as fit `[review] max_diff_chars`. Files
that do not fit are listed under an explicit OMITTED heading for the
reviewer to open with Read; nothing is cut silently. The seal still covers
the whole task diff. A reviewer that fails or answers with no usable
verdict produces no record at all (exit 2).

Convergence (Task 94, ADR-005):
  - the seal's hash excludes bookkeeping (`diff_scope: 2`, see
    `aidlc.cli.review_scope`), so a task-file commit never stales a record;
  - a second review of a (task, gate) with a sealed record is bounded: only
    the task's commits since that record's head are inlined, and the
    reviewer resolves each previous finding by number (`prior`);
  - a verdict must follow the blocking policy (`policy_problem`), or there
    is no record (exit 2);
  - the runner's reported cost goes into the record's Reviewer block, inside
    the sealed body, and `status` totals it per task.

**The package (Task 121).** One module per concern:

    cli.py         the subcommands and their dispatch (`run`)
    seal.py        a record's path, body, and seal; text safe for a body
    diffbudget.py  the diff as one unit per file, and the inline budget
    prompt.py      the reviewer: argv, deadline, prompt, answer
    rereview.py    bounded re-review and the blocking policy (ADR-005)
    identity.py    the derived approver and the tech-lead roster
    guards.py      the stop, push, and human-approval guards

Every name the module `review.py` defined is importable from here, private
ones included, for one release (see CHANGELOG). `REVIEWER_RUNNER`,
`_default_runner`, and `reviewer_unavailable` are read from here when a
review runs, so setting them on this package takes effect.
"""

from __future__ import annotations

import shutil

from aidlc.cli import config as cfg_mod
from aidlc.cli.commands.review.cli import (
    _cmd_approve,
    _cmd_finalize,
    _cmd_init,
    _cmd_run,
    _cmd_status,
    run,
)
from aidlc.cli.commands.review.diffbudget import (
    _DIFF_HEADER,
    _TEST_PATH,
    DEFAULT_MAX_DIFF_CHARS,
    MANIFEST_END,
    OMITTED_HEADER,
    FilePatch,
    _counts,
    _section_path,
    _section_stats,
    _unquote,
    fill_budget,
    is_test_path,
    max_diff_chars,
    split_patches,
)
from aidlc.cli.commands.review.guards import (
    _cmd_guard,
    _cmd_push_guard,
    _cmd_stop_guard,
    _hard_review_errors,
    _read_event,
)
from aidlc.cli.commands.review.identity import (
    _ATTESTED_LINE_RE,
    _SESSION_LINE_RE,
    IdentityError,
    _is_tech_lead,
    _lead_problem,
    _roster,
    _stamp_reviewer,
    derive_identity,
    tech_leads,
)
from aidlc.cli.commands.review.prompt import (
    _SECONDS_PER_1K_CHARS,
    DEADLINE_FLOOR_SECONDS,
    DEFAULT_MAX_SECONDS,
    REVIEWER_RUNNER,
    SEVERITIES,
    VERDICTS,
    ReviewerFailed,
    ReviewInput,
    _default_runner,
    _finding_line,
    _parse_verdict,
    _resolve_bin,
    _spawn,
    _valid_findings,
    build_review_input,
    envelope_cost,
    envelope_session,
    render_prompt,
    review_deadline,
    reviewer_argv,
    reviewer_unavailable,
)
from aidlc.cli.commands.review.rereview import (
    _COMMIT_LINE,
    _FINDING_LINE,
    CARRIED_MARK,
    PriorFinding,
    PriorReview,
    ReReview,
    _cost_field,
    _listed_commits,
    _parse_prior_findings,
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
    _git,
    _head_sha,
    _record_path,
    _seal,
    _sha256,
    neutralize,
    record_text,
)

__all__ = [
    "CARRIED_MARK",
    "DEADLINE_FLOOR_SECONDS",
    "DEFAULT_MAX_DIFF_CHARS",
    "DEFAULT_MAX_SECONDS",
    "MANIFEST_END",
    "OMITTED_HEADER",
    "REVIEWER_RUNNER",
    "SEVERITIES",
    "TEXT_LIMITS",
    "VERDICTS",
    "FilePatch",
    "IdentityError",
    "PriorFinding",
    "PriorReview",
    "ReReview",
    "ReviewInput",
    "ReviewerFailed",
    "build_review_input",
    "derive_identity",
    "envelope_cost",
    "envelope_session",
    "fill_budget",
    "is_test_path",
    "load_prior",
    "max_diff_chars",
    "neutralize",
    "plan_rereview",
    "policy_problem",
    "record_cost",
    "record_text",
    "render_prompt",
    "review_deadline",
    "reviewer_argv",
    "reviewer_unavailable",
    "run",
    "split_patches",
    "tech_leads",
]

# Every other name the module `review.py` defined, kept importable from
# here for one release (Task 121), with the two modules it imported that
# callers reach through it (`cfg_mod`, `shutil`). Not part of `__all__`.
_COMPAT = (
    cfg_mod, shutil,
    _ATTESTED_LINE_RE, _body, _cmd_approve, _cmd_finalize, _cmd_guard,
    _cmd_init, _cmd_push_guard, _cmd_run, _cmd_status, _cmd_stop_guard,
    _COMMIT_LINE, _cost_field, _counts, _default_runner, _DIFF_HEADER,
    _diff_sha, _find_task, _FINDING_LINE, _finding_line, _git,
    _hard_review_errors, _head_sha, _is_tech_lead, _lead_problem,
    _listed_commits, _parse_prior_findings, _parse_verdict, _read_event,
    _record_path, _resolution_lines, _resolve_bin, _roster, _seal,
    _SECONDS_PER_1K_CHARS, _section_path, _section_stats, _SESSION_LINE_RE,
    _SESSION_RE, _sha256, _spawn, _stamp_reviewer, _TEST_PATH, _unquote,
    _valid_findings, _valid_resolutions,
)
