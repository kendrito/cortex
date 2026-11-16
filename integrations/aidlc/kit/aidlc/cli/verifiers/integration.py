"""Integration verifier (gate: integration / G-MRG).

G-MRG was historically the only gate with no in-process verifier — merge
approval and CI green-ness are delegated to the host project's CI and
branch protection, which a local CLI cannot replicate. But part of the
gate *is* locally checkable: the merge evidence recorded in each task.

This verifier checks **merge-evidence integrity** — that a completed
task's recorded merge SHA actually points at that task's properly-
prefixed commit:

  1. The recorded SHA's commit subject carries the configured
     `commit_prefix` (default `Task NN:`).
  2. When the default `Task <n>:` scheme is in use, the number in the
     subject matches the task's own id — so a copy-paste of the wrong SHA
     is caught.

Commit-SHA *reachability* and tracker/plan closeout are owned by the
audit verifier (G-AUD); this verifier does not re-report them. CI
green-ness and human approval remain delegated (emitted as info).

If git is unavailable the git-driven checks are skipped with an info
finding. Active on standard+ profiles; off on minimal.
"""

from __future__ import annotations

import re
from pathlib import Path

from aidlc.cli.verifiers._taskwalk import _COMPLETE_RE, iter_task_files, status_line
from aidlc.cli.verifiers.common import Finding, git_run, is_git_repo


def _commit_subject(root: Path, sha: str) -> str | None:
    """Subject line of `sha`, or None if unreachable / git unavailable."""
    res = git_run(root, "log", "-1", "--format=%s", sha)
    if res is None or res[0] != 0:
        return None
    return res[1].strip() or None


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = [Finding(
        level="info",
        gate="integration",
        message="CI green-ness and human approval remain delegated to host CI "
                "/ branch protection",
    )]

    if not is_git_repo(root):
        findings.append(Finding(
            level="info",
            gate="integration",
            message="not a git repo (or git unavailable) — merge-evidence checks skipped",
        ))
        return findings

    commit_prefix = cfg["identifiers"].get("commit_prefix", r"Task \d+:")
    prefix_re = re.compile(commit_prefix)
    # Default speakable scheme: capture the number for an id-match check.
    default_num_re = re.compile(r"^Task (\d+):")

    for t in iter_task_files(root, cfg, include_done=True):
        if not t.in_done:
            continue
        m = _COMPLETE_RE.match(status_line(t.text) or "")
        if not m:
            # Malformed done/ status is the audit gate's error, not ours.
            continue
        sha = m.group("sha")
        subject = _commit_subject(root, sha)
        if subject is None:
            # Unreachable SHA — audit owns the reachability error.
            continue
        if not prefix_re.match(subject):
            findings.append(Finding(
                level="error",
                gate="integration",
                message=f"recorded merge commit {sha} does not carry the "
                        f"{commit_prefix!r} prefix: {subject!r}",
                location=t.rel,
            ))
            continue
        # Optional strict id-match under the default numbering scheme.
        task_num = re.search(r"task-(\d+)-", Path(t.rel).name)
        subj_num = default_num_re.match(subject)
        if task_num and subj_num and task_num.group(1) != subj_num.group(1):
            findings.append(Finding(
                level="error",
                gate="integration",
                message=f"recorded merge commit {sha} is for Task "
                        f"{subj_num.group(1)} but this is task "
                        f"{task_num.group(1)} — wrong SHA recorded",
                location=t.rel,
            ))

    return findings
