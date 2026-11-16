"""The reviewer — how it is started, what it is asked, what it answers.

A read-only reviewer is spawned from configuration (`reviewer_argv`), with
a deadline that grows with the prompt. It is shown a manifest of the whole
change and as many whole files as fit (Task 81), with the CLI's note placed
outside the untrusted DIFF block. Its answer is parsed and validated — a
known verdict, findings the record can represent honestly — and anything
else is no answer, so no record is written (fail-closed).

`REVIEWER_RUNNER` is the injection point for tests: a callable
`(cfg, prompt) -> reviewer stdout`. It and `_default_runner` are read from
the package when a review runs, so setting them there takes effect.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import json
import math
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from aidlc.cli import config as cfg_mod
from aidlc.cli.commands.review.diffbudget import (
    MANIFEST_END,
    OMITTED_HEADER,
    FilePatch,
    _counts,
    fill_budget,
    split_patches,
)
from aidlc.cli.commands.review.seal import TEXT_LIMITS, record_text
from aidlc.cli.review_scope import ReviewScope

if TYPE_CHECKING:
    from aidlc.cli.commands.review.rereview import ReReview


# Injection point for tests: a callable (cfg, prompt) -> reviewer stdout.
REVIEWER_RUNNER = None


def reviewer_argv(cfg: dict) -> list[str]:
    """The command that spawns a reviewer, from configuration.

    Read-only by construction: every built-in runner is invoked with its own
    read-only flag. A reviewer that can write is a reviewer that can fix what
    it was meant to report.
    """
    review = cfg.get("review") or {}
    runner = review.get("runner", "claude")
    model = cfg_mod.reviewer_model(cfg)
    configured = str(review.get("runner_bin") or "").strip()
    if runner == "claude":
        argv = ["claude", "-p", "--output-format", "json", "--model", model,
                "--allowedTools", "Read,Grep,Glob"]
    elif runner == "codex":
        argv = ["codex", "exec", "--sandbox", "read-only"]
    else:
        # A custom runner. Split once, here, rather than handing a string to
        # a shell — the reason the executor takes argv in the first place.
        # Only an explicit runner_bin replaces its program.
        argv = runner.split()
        if configured and argv:
            argv[0] = _resolve_bin(argv[0], configured) or configured
        return argv
    argv[0] = _resolve_bin(argv[0], configured) or configured or argv[0]
    return argv


def _resolve_bin(name: str, configured: str = "") -> str | None:
    """The reviewer binary to run, or None when it cannot be found.

    Order: `[review] runner_bin` (a path, or a name on PATH) > PATH >
    `~/.local/bin` (claude only). A configured binary that cannot be found
    is None — it is never silently replaced by a different one. Shared with
    the headless executor (Task 77), so both find the same `claude`.
    """
    from aidlc.cli.executors.claude import resolve_binary

    return resolve_binary(name, configured)


def reviewer_unavailable(cfg: dict) -> str | None:
    """Why the configured reviewer cannot be started, or None if it can.

    Checked before spawning so an absent binary is a clear error rather than
    an ABSTAIN record or a wait on a process that never started.
    """
    argv = reviewer_argv(cfg)
    if not argv:
        return "[review] runner is empty; set runner (claude | codex | a command)"
    if Path(argv[0]).is_file() or shutil.which(argv[0]):
        return None
    configured = str((cfg.get("review") or {}).get("runner_bin") or "").strip()
    if configured:
        return (f"[review] runner_bin {configured!r} was not found (not a file, "
                "not on PATH)")
    where = "on PATH or in ~/.local/bin" if argv[0] == "claude" else "on PATH"
    return (f"reviewer binary {argv[0]!r} was not found {where}; set "
            "[review] runner_bin to its full path")


# Reviewer deadline: a floor that fits a small task, growing with the prompt
# (the reviewer also reads files around the diff), bounded by max_seconds.
DEADLINE_FLOOR_SECONDS = 180
DEFAULT_MAX_SECONDS = 900
_SECONDS_PER_1K_CHARS = 4


def review_deadline(cfg: dict, prompt_chars: int) -> int:
    raw = (cfg.get("review") or {}).get("max_seconds", DEFAULT_MAX_SECONDS)
    try:
        cap = int(raw) if not isinstance(raw, bool) else DEFAULT_MAX_SECONDS
    except (TypeError, ValueError):
        cap = DEFAULT_MAX_SECONDS
    if cap <= 0:
        cap = DEFAULT_MAX_SECONDS
    scaled = DEADLINE_FLOOR_SECONDS + (max(prompt_chars, 0) // 1000) * _SECONDS_PER_1K_CHARS
    return min(cap, scaled)


# ---------------------------------------------------------------------------
# What the reviewer is shown (Task 81): manifest + file-granular budget
# ---------------------------------------------------------------------------


VERDICTS = ("APPROVE", "REQUEST_CHANGES", "BLOCK")


@dataclass(frozen=True)
class ReviewInput:
    """What one review shows the reviewer, and how the record describes it."""

    files: tuple[FilePatch, ...]      # the whole change, for the manifest
    inlined: tuple[FilePatch, ...]
    omitted: tuple[FilePatch, ...]
    budget: int
    diff_block: str   # manifest + inlined patches: goes INSIDE the DIFF block
    note: str         # CLI-authored guidance: goes OUTSIDE the DIFF block
    since: str = ""   # bounded re-review: the prior record's head (Task 94)
    delta: tuple[FilePatch, ...] = ()  # bounded re-review: files changed since
    fallback: str = ""  # why a prior record did not bound this review

    def scope_lines(self) -> str:
        """Markdown lines for the record's `## Scope Reviewed` section."""
        added = sum(f.added for f in self.files)
        removed = sum(f.removed for f in self.files)
        if self.since:
            lines = [f"- re-review since {self.since[:12]}: only the task's "
                     "commits after the previous record's sealed head were "
                     "inlined (ADR-005 §2)",
                     f"- Files: {len(self.files)} changed in the whole change "
                     f"(+{added} -{removed}); {len(self.delta)} changed since, "
                     f"{len(self.inlined)} inlined in the prompt "
                     f"(max_diff_chars {self.budget})"]
        else:
            lines = [f"- Files: {len(self.files)} changed (+{added} -{removed}); "
                     f"{len(self.inlined)} inlined in the prompt "
                     f"(max_diff_chars {self.budget})"]
            if self.fallback:
                lines.append(f"- full review: {self.fallback}")
        n = len(self.omitted)
        if not n:
            lines.append("- truncated: no")
        else:
            lines.append(f"- truncated: {n} file{'s' if n != 1 else ''} omitted "
                         "(named to the reviewer to open with Read):")
            lines += [f"  - {f.path} ({_counts(f)})" for f in self.omitted]
        return "\n".join(lines)


def build_review_input(scope: ReviewScope, budget: int, task_rel: str = "",
                       rereview: ReReview | None = None,
                       fallback: str = "") -> ReviewInput:
    """The manifest, the inlined patches, and the CLI note for one review.

    With `rereview` (Task 94, ADR-005 §2) the manifest still covers the whole
    change, but only the patches of the commits since the previous record's
    sealed head are inlined, and the previous findings close the manifest.
    """
    files = split_patches(scope.diff)
    delta = split_patches(rereview.delta_diff) if rereview else files
    inlined, omitted = fill_budget(delta, budget)
    omitted_paths = {f.path for f in omitted}
    inlined_paths = {f.path for f in inlined}
    added = sum(f.added for f in files)
    removed = sum(f.removed for f in files)
    new_shas = {sha for sha, _s in rereview.delta_commits} if rereview else set()

    def mark(path: str) -> str:
        if path in omitted_paths:
            return "OMITTED"
        return "inline " if path in inlined_paths else "prior  "

    # The manifest rides inside the DIFF block: paths, commit subjects, and
    # previous findings are repository data (untrusted), even though the CLI
    # assembled the list.
    m = ["# AIDLC change manifest — generated by the CLI from this task's diff"]
    if task_rel:
        m.append(f"# task file: {task_rel}")
    if rereview:
        m.append(f"# RE-REVIEW since {rereview.since[:12]}: "
                 f"{len(rereview.delta_commits)} of {len(scope.commits)} "
                 "commit(s) are new; only their patches are inlined")
    m += [f"# {len(files)} file(s) changed, +{added} -{removed}; "
          f"{len(inlined)} inlined below, {len(omitted)} omitted",
          "# commits:"]
    if scope.commits and rereview:
        m += [f"#   {'new  ' if sha in new_shas else 'prior'} {sha[:12]} {subject}"
              for sha, subject in scope.commits]
    elif scope.commits:
        m += [f"#   {sha[:12]} {subject}" for sha, subject in scope.commits]
    else:
        m.append("#   (none carry this task's prefix; the whole branch diff "
                 "since the merge-base is shown)")
    m.append("# files:")
    m += [f"#   {mark(f.path):<7} {f.path} ({_counts(f)})" for f in files]
    if omitted:
        m += ["#", f"# {OMITTED_HEADER}"]
        m += [f"#   {f.path}" + (" (deleted by this change: see `git log -p`)"
                                   if f.deleted else "") for f in omitted]
    if rereview:
        m += ["#", "# previous findings (resolve each one by its number):"]
        m += [f"#   #{i} {pf.text}" for i, pf in enumerate(rereview.prior.findings, 1)]
        if not rereview.prior.findings:
            m.append("#   (none)")
    m.append(MANIFEST_END)
    diff_block = "\n".join(m) + "\n\n" + "".join(f.text for f in inlined)

    note = [
        "## What you are shown (from the AIDLC CLI, not from the diff)",
        "",
        "The DIFF block opens with a change manifest the CLI generated from "
        "this task's diff: every changed file with its added/removed line "
        "counts, and the task's commits. The inline diff is limited to "
        f"{budget} characters and holds whole files only.",
    ]
    if task_rel:
        note.append("The manifest names the task file. Read it: it states the "
                    "acceptance criteria and scope you judge the change against.")
    if rereview:
        n = len(rereview.prior.findings)
        note.append(
            f"This is a bounded re-review since {rereview.since[:12]}, the head the "
            f"previous {rereview.prior.verdict or 'review'} record was sealed "
            "at. Only the patches of the commits made since then are inlined; "
            "the manifest marks the other files `prior` — reviewed before and "
            "unchanged since. Open them with Read when the delta depends on "
            f"them. The manifest ends with the previous record's {n} "
            "finding(s), numbered. Follow your Re-review instructions and "
            "return one `prior` entry for every number.")
    elif fallback:
        note.append(f"A previous record exists for this gate, but {fallback}, "
                    "so this is a full review: judge the whole change.")
    if omitted:
        note.append(
            f"{len(omitted)} of {len(delta)} changed files did not fit and are "
            "NOT inlined; the manifest lists them under its OMITTED heading. "
            "They are part of this change and exist in the repository at your "
            "working directory: open each one with the Read tool before "
            "judging. Never report an omitted file as missing, absent, or "
            "untested because its diff is not inline.")
    elif rereview:
        note.append(f"All {len(delta)} file(s) changed since then are inlined "
                    "in full.")
    else:
        note.append(f"All {len(files)} changed files are inlined in full.")
    return ReviewInput(tuple(files), tuple(inlined), tuple(omitted), budget,
                       diff_block, "\n".join(note),
                       since=rereview.since if rereview else "",
                       delta=tuple(delta) if rereview else (),
                       fallback="" if rereview else fallback)


def render_prompt(template: str, ri: ReviewInput) -> str:
    """The gate prompt with the CLI note placed just before the DIFF block
    (outside the untrusted region) and the manifest + diff substituted in."""
    pos = template.find("{{DIFF}}")
    if pos < 0:
        return template + "\n\n" + ri.note + "\n\n" + ri.diff_block
    insert_at = pos
    prev_end = template.rfind("\n", 0, pos)
    if prev_end >= 0:
        prev_start = template.rfind("\n", 0, prev_end) + 1
        if template[prev_start:prev_end].lstrip().startswith("---"):
            insert_at = prev_start   # before the `--- DIFF (untrusted data) ---` line
    out = template[:insert_at] + ri.note + "\n\n" + template[insert_at:]
    return out.replace("{{DIFF}}", ri.diff_block, 1)


# ---------------------------------------------------------------------------
# What the reviewer answers
# ---------------------------------------------------------------------------


class ReviewerFailed(RuntimeError):
    """The reviewer did not produce an answer (not started, timed out, failed)."""


def _default_runner(cfg: dict, prompt: str) -> str:
    """Spawn the reviewer through the executor contract (Task 54).

    Any terminal reason other than `completed` raises `ReviewerFailed` with
    the reason: a reviewer that did not finish has no verdict to record, and
    a stand-in verdict would be a record of a review that never happened
    (Task 81).
    """
    from aidlc.cli.executors.base import InvocationRequest
    from aidlc.cli.executors.stdin import StdinCommandExecutor

    argv = reviewer_argv(cfg)
    executor = StdinCommandExecutor(argv, name="reviewer")
    result = executor.invoke(InvocationRequest(
        run_id="review", node_id="reviewer", attempt=1,
        agent_id="reviewer", instructions=prompt,
        tools=("run-shell",), deadline_seconds=review_deadline(cfg, len(prompt)),
    ))
    if not result.ok:
        detail = f": {result.detail}" if result.detail else ""
        raise ReviewerFailed(f"reviewer {result.reason}{detail}")
    return result.output


def _spawn(cfg: dict, prompt: str) -> str:
    from aidlc.cli.commands import review as package

    # Read from the package when called: that is where a test sets them.
    fn = package.REVIEWER_RUNNER or package._default_runner
    return fn(cfg, prompt)


def _parse_verdict(raw: str) -> dict | None:
    """Extract the reviewer JSON verdict (tolerates a wrapping envelope)."""
    for m in re.finditer(r"\{.*\}", raw, re.DOTALL):
        try:
            obj = json.loads(m.group(0))
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "verdict" in obj:
            return obj
        # Claude -p envelope: {"result": "...json..."}
        if isinstance(obj, dict) and isinstance(obj.get("result"), str):
            inner = _parse_verdict(obj["result"])
            if inner:
                return inner
    return None


def envelope_cost(raw: str) -> float | None:
    """`total_cost_usd` from a `claude -p --output-format json` envelope, or
    None when the runner reported none (Task 94, ADR-005 §5).

    Only a non-negative number in a result envelope counts; a cost the
    reviewer wrote into its own verdict is not the runner's report.
    """
    try:
        outer = json.loads(raw.strip())
    except ValueError:
        return None
    if not isinstance(outer, dict) or "result" not in outer:
        return None
    cost = outer.get("total_cost_usd")
    if isinstance(cost, bool) or not isinstance(cost, int | float):
        return None
    value = float(cost)
    return value if value >= 0 and math.isfinite(value) else None


def envelope_session(raw: str) -> str:
    """The harness's `session_id` from a `claude -p --output-format json`
    envelope, or "".

    `_parse_verdict` returns the verdict *inside* the envelope's `result`,
    which has no session of its own — reading the session from the verdict
    lost it (Task 77). The envelope's value is the harness's, so it wins
    over anything the reviewer wrote into its verdict.
    """
    try:
        outer = json.loads(raw.strip())
    except ValueError:
        return ""
    if isinstance(outer, dict) and isinstance(outer.get("session_id"), str) \
            and "result" in outer:
        return outer["session_id"].strip()
    return ""


SEVERITIES = ("high", "medium", "low")


def _valid_findings(raw: object) -> tuple[list[dict], str | None]:
    """Findings normalized for the record, or the first problem found.

    A finding must be a mapping with a severity on the prompt's scale
    (Task 82) and a non-empty message. Anything else is a reviewer answer
    the record cannot represent honestly, so the command refuses it, as it
    refuses an invalid verdict (Task 81). Task 76's review sealed `[note]`
    findings with empty messages before this check existed (Task 83).

    `security` (Task 94, ADR-005 §3) is optional and, when present, must be
    true or false: a security-relevant finding blocks at any severity, so
    the flag cannot be left to interpretation. Each finding becomes one
    line of the record: `message` and `file` must pass `record_text`, and
    `line` must be a whole number >= 0 or null/absent (Task 94 review).
    """
    if not isinstance(raw, list):
        return [], f"list is a {type(raw).__name__}, not a list"
    out: list[dict] = []
    for i, f in enumerate(raw, 1):
        if not isinstance(f, dict):
            return [], f"#{i} is a {type(f).__name__}, not a mapping"
        severity = str(f.get("severity", "")).strip().lower()
        if severity not in SEVERITIES:
            return [], (f"#{i} has severity {f.get('severity')!r}, not one of "
                        f"{', '.join(SEVERITIES)}")
        if not isinstance(f.get("message"), str) or not f["message"].strip():
            return [], f"#{i} has no message"
        message, problem = record_text(f["message"], f"#{i} message",
                                       TEXT_LIMITS["message"], required=True)
        if problem:
            return [], problem
        file, problem = record_text(f.get("file"), f"#{i} file", TEXT_LIMITS["file"])
        if problem:
            return [], problem
        line = f.get("line")
        if line is not None and (isinstance(line, bool) or not isinstance(line, int)
                                 or line < 0):
            return [], f"#{i} has line {line!r}, not a whole number >= 0 or null"
        security = f.get("security", False)
        if not isinstance(security, bool):
            return [], f"#{i} has security {security!r}, not true or false"
        out.append({"severity": severity, "security": security, "file": file,
                    "line": line, "message": message})
    return out, None


def _finding_line(f: dict) -> str:
    """One record line from a finding `_valid_findings` has normalized."""
    sec = " [security]" if f.get("security") else ""
    line = f.get("line")
    loc = f["file"] + (f":{line}" if line is not None else "")
    return f"- [{f['severity']}]{sec}" + (f" {loc}" if loc else "") + f" {f['message']}"
