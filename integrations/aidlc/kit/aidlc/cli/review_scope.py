"""The diff a review record covers — one definition, two callers (Task 79).

`aidlc review` seals a record against a diff hash, and the review verifier
recomputes that hash to decide whether the record is still fresh (REV-14.4).
Both sides call `scope_hash` here, so the seal and the freshness check can
never disagree about what was reviewed.

What is hashed is the **task diff**, not the branch diff:

  - the commits in `merge-base(main)..HEAD` whose subject carries the task's
    commit prefix (`Task <NN>:` under the default convention), oldest first;
  - concatenated as `git show --format= --patch <sha>` per commit.

A branch that carries several tasks therefore gets one independent record per
task, and a later commit for task B leaves task A's record fresh. When the
branch has no commit for the task, the whole merge-base diff is used, which is
exactly what the review loop hashed before this module existed.

Changes under the review-record directory are excluded from both forms: a
record is not part of the change it reviews, and without the exclusion the
commit that adds a record would make that record stale.

Hash scopes (Task 94, ADR-005 §1). The seal names the scope its hash was
computed with (`diff_scope:`), and the verifier recomputes that same scope:

  - scope 1 (legacy; a seal with no `diff_scope` field): the task diff above.
  - scope 2 (current): the task diff minus bookkeeping — `<aidlc_root>/tasks/`,
    `<aidlc_root>/plans/`, and `<aidlc_root>/task-tracker.md` — so recording
    an approval or ticking a box never makes a record stale.

  - scope 3 (design records, Task 111, ADR-008 decision 2): not a diff at all.
    The content of every design document the task cites — only the cited
    section when the reference has an anchor — plus the task's
    design-bearing sections (Requirements, Design References, Implementation
    Plan, Files to Create, Files to Modify) with checkbox state normalised.
    Implementation commits, status edits, and ticked boxes never stale a
    design record; an edit to a cited design document or to the plan does.

Records sealed before Task 94 therefore stay valid on exactly the terms they
were sealed under. The diff *shown to the reviewer* still includes the
bookkeeping: the task file states what the change is judged against.

Verifies: REQ-AIDLC-004
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers.common import git_run

_DEFAULT_PREFIX = r"Task \d+:"
# The refs a merge base is taken against, in order. Public: G-DEP uses the
# same list so every merge-base caller agrees on the branch point.
BASE_REFS = ("origin/main", "origin/master", "main", "master")

LEGACY_SCOPE_VERSION = 1
SCOPE_VERSION = 2          # what a record sealed today names as `diff_scope`
DESIGN_SCOPE_VERSION = 3   # what a design record sealed today names (Task 111)
SCOPE_VERSIONS = (LEGACY_SCOPE_VERSION, SCOPE_VERSION, DESIGN_SCOPE_VERSION)

DESIGN_SECTIONS = ("## Requirements", "## Design References",
                   "## Implementation Plan", "## Files to Create",
                   "## Files to Modify")
_DESIGN_REF_RE = re.compile(
    r"(?<![A-Za-z0-9_/])(docs/(?:design|architecture|initial)/[A-Za-z0-9_./-]+\.md)"
    r"(?:#([A-Za-z0-9-]+))?")
_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$", re.MULTILINE)
_CHECKBOX_RE = re.compile(r"^(\s*-\s*)\[[xX]\]", re.MULTILINE)


@dataclass(frozen=True)
class ReviewScope:
    """What a review of one task covers at the current HEAD."""

    base: str | None
    commits: tuple[tuple[str, str], ...]   # (sha, subject), oldest first
    diff: str                              # shown to the reviewer
    sha256: str | None                     # scope_hash at SCOPE_VERSION

    @property
    def task_scoped(self) -> bool:
        return bool(self.commits)

    def describe(self, task_id: int) -> str:
        """Markdown lines for a record's `## Scope Reviewed` section."""
        base = (self.base or "?")[:12]
        if not self.commits:
            return (f"- Diff range: {base}..HEAD (merge-base diff; no commit "
                    f"for task {task_id} on this branch)")
        lines = [f"- Diff range: task {task_id} commits in {base}..HEAD "
                 f"({len(self.commits)} commit(s), concatenated patches)",
                 "- Commits:"]
        lines += [f"  - {sha[:12]} {subject}" for sha, subject in self.commits]
        return "\n".join(lines)


def subject_pattern(cfg: dict, task_id: int) -> re.Pattern[str]:
    """The configured commit prefix, narrowed to one task number.

    `\\d+` in `[identifiers].commit_prefix` becomes the task number followed
    by a not-a-digit guard, so `Task 7:` never matches `Task 70:` even under
    a prefix convention with no delimiter after the number.
    """
    prefix = (cfg.get("identifiers") or {}).get("commit_prefix") or _DEFAULT_PREFIX
    if r"\d+" not in prefix:
        prefix = _DEFAULT_PREFIX
    return re.compile(prefix.replace(r"\d+", rf"{task_id}(?!\d)", 1))


def merge_base(root: Path) -> str | None:
    for ref in BASE_REFS:
        r = git_run(root, "rev-parse", "--verify", "-q", ref)
        if r and r[0] == 0:
            mb = git_run(root, "merge-base", ref, "HEAD")
            if mb and mb[0] == 0 and mb[1].strip():
                return mb[1].strip()
    return None


def _relative(root: Path, path: Path) -> str | None:
    """`path` relative to root in POSIX form; None when outside root or root."""
    try:
        rel = path.resolve().relative_to(root.resolve())
    except ValueError:
        return None
    rel_s = rel.as_posix().strip("/")
    return None if not rel_s or rel_s == "." else rel_s


def bookkeeping_paths(root: Path, cfg: dict) -> tuple[str, ...]:
    """The task files, plans, and tracker, relative to root (ADR-005 §1)."""
    aidlc_root = Path((cfg.get("paths") or {}).get("aidlc_root") or "aidlc/")
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    rels = (_relative(root, aidlc_root / name)
            for name in ("tasks", "plans", "task-tracker.md"))
    return tuple(r for r in rels if r)


def _pathspec(root: Path, cfg: dict, version: int | None = None) -> list[str]:
    """`-- . :(exclude)<path>...`: the reviews dir always and, under hash
    scope 2 and later, the bookkeeping paths. `version=None` is the diff
    shown to the reviewer, which keeps the bookkeeping."""
    excluded = [_relative(root, cfg_mod.reviews_dir(cfg, root))]
    if version is not None and version >= SCOPE_VERSION:
        excluded += bookkeeping_paths(root, cfg)
    spec = [f":(exclude){p}" for p in excluded if p]
    return ["--", ".", *spec] if spec else []


def task_commits(root: Path, cfg: dict, task_id: int,
                 base: str | None = None) -> list[tuple[str, str]]:
    """(sha, subject) of the task's non-merge commits in base..HEAD, oldest first."""
    base = base or merge_base(root)
    if base is None:
        return []
    r = git_run(root, "log", "--reverse", "--no-merges", "--format=%H%x1f%s",
                f"{base}..HEAD")
    if r is None or r[0] != 0:
        return []
    pat = subject_pattern(cfg, task_id)
    out: list[tuple[str, str]] = []
    for line in r[1].splitlines():
        sha, _sep, subject = line.partition("\x1f")
        if sha and pat.match(subject):
            out.append((sha, subject))
    return out


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()


def _concatenated(root: Path, shas: Iterable[str], spec: list[str]) -> str | None:
    """`git show --patch` of each commit, in order; None on a git error."""
    parts: list[str] = []
    for sha in shas:
        s = git_run(root, "show", "--format=", "--patch", sha, *spec)
        if s is None or s[0] != 0:
            return None
        parts.append(s[1])
    return "".join(parts)


def _scope_diff(root: Path, base: str, commits: list[tuple[str, str]],
                spec: list[str]) -> str | None:
    if not commits:
        d = git_run(root, "diff", f"{base}..HEAD", *spec)
        return d[1] if d is not None and d[0] == 0 else None
    return _concatenated(root, (sha for sha, _subject in commits), spec)


def scope_for_gate(gate: str) -> int:
    """The hash scope a record for `gate` is sealed with today."""
    return DESIGN_SCOPE_VERSION if gate == "design" else SCOPE_VERSION


def _task_file_name(root: Path, cfg: dict, task_id: int) -> tuple[str, Path] | None:
    """(file name, absolute path) of task NN, active or done."""
    aidlc_root = Path((cfg.get("paths") or {}).get("aidlc_root") or "aidlc/")
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    for d in (aidlc_root / "tasks", aidlc_root / "tasks" / "done"):
        for f in sorted(d.glob(f"task-{task_id}-*.md")) if d.is_dir() else []:
            return f.name, f
    return None


def _read(root: Path, rel: str, rev: str | None) -> str | None:
    """A repository file's text, now (rev None) or at commit `rev`."""
    if rev is None:
        try:
            return (root / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
    r = git_run(root, "show", f"{rev}:{rel}")
    return r[1] if r is not None and r[0] == 0 else None


def _normalise(text: str) -> str:
    lines = [ln.rstrip() for ln in text.replace("\r\n", "\n").split("\n")]
    return _CHECKBOX_RE.sub(r"\1[ ]", "\n".join(lines)).strip() + "\n"


def design_scope_text(root: Path, cfg: dict, task_id: int,
                      rev: str | None = None) -> str | None:
    """What a design record approves: the cited design documents and the
    task's design-bearing sections (ADR-008 decision 2). At commit `rev`
    when given — the audit gate judges a design record at completion."""
    from aidlc.cli.verifiers._taskwalk import extract_sections

    found = _task_file_name(root, cfg, task_id)
    if found is None:
        return None
    name, current = found
    rel_task = _relative(root, current)
    task_text = _read(root, rel_task, rev) if rel_task else None
    if task_text is None and rev is not None:
        aidlc = (rel_task or "").rsplit("/tasks/", 1)[0]
        for alt in (f"{aidlc}/tasks/{name}", f"{aidlc}/tasks/done/{name}"):
            task_text = _read(root, alt, rev)
            if task_text is not None:
                break
    if task_text is None:
        return None
    sections = extract_sections(task_text)
    parts = [f"task {task_id}\n"]
    for heading in DESIGN_SECTIONS:
        parts.append(f"{heading}\n{_normalise(sections.get(heading, ''))}")
    refs = sorted(set(_DESIGN_REF_RE.findall(sections.get("## Design References", ""))))
    for ref, anchor in refs:
        body = _read(root, ref, rev)
        if body is not None and anchor:
            body = _section(body, anchor)
        label = f"{ref}#{anchor}" if anchor else ref
        parts.append(f"=== {label}\n" + (_normalise(body) if body is not None
                                           else "MISSING\n"))
    return "".join(parts)


def _section(text: str, anchor: str) -> str | None:
    """The section a `#anchor` names — its heading through the next heading of
    the same or a higher level — so a task that cites one section of a shared
    document is not re-approved when another task edits a different one."""
    from aidlc.cli.verifiers.design_refs import _slugify_heading

    headings = list(_MD_HEADING_RE.finditer(text))
    for i, m in enumerate(headings):
        if anchor.lower() not in _slugify_heading(m.group(2)):
            continue
        level = len(m.group(1))
        end = len(text)
        for nxt in headings[i + 1:]:
            if len(nxt.group(1)) <= level:
                end = nxt.start()
                break
        return text[m.start():end]
    return None


def last_task_commit(root: Path, cfg: dict, task_id: int) -> str | None:
    """The newest commit reachable from HEAD whose subject carries the task's
    prefix — the design a task in review was implemented against."""
    r = git_run(root, "log", "--no-merges", "--format=%H%x1f%s", "HEAD")
    if r is None or r[0] != 0:
        return None
    pat = subject_pattern(cfg, task_id)
    for line in r[1].splitlines():
        sha, _sep, subject = line.partition("\x1f")
        if pat.match(subject):
            return sha
    return None


def _is_commit(root: Path, rev: str) -> bool:
    r = git_run(root, "rev-parse", "--verify", "-q", f"{rev}^{{commit}}")
    return r is not None and r[0] == 0


def _task_status(root: Path, cfg: dict, task_id: int) -> str | None:
    from aidlc.cli.verifiers._taskwalk import task_status_from_text

    found = _task_file_name(root, cfg, task_id)
    if found is None:
        return None
    try:
        return task_status_from_text(found[1].read_text(encoding="utf-8"))
    except OSError:
        return None


def design_rev(root: Path, cfg: dict, task_id: int) -> str | None:
    """The revision a design record is sealed at; None for the working tree.

    While the task is pending or in progress the human approves what is in
    front of them, committed or not. From review on the design is committed,
    so the seal reads HEAD, the same commit as the seal's `head_sha`.
    """
    status = _task_status(root, cfg, task_id)
    if status is None or status.startswith(("pending", "in_progress")):
        return None
    return "HEAD" if _is_commit(root, "HEAD") else None


def _changes_design(root: Path, cfg: dict, task_id: int, sha: str) -> bool:
    return (design_scope_text(root, cfg, task_id, sha)
            != design_scope_text(root, cfg, task_id, f"{sha}^"))


def design_judged_rev(root: Path, cfg: dict, task_id: int, head_sha: str | None,
                      upto: str = "HEAD") -> str | None:
    """The commit a design record is judged at once its task left
    `in_progress`; None when there is none to name.

    Later edits by other tasks are theirs (Task 111): only this task's own
    commits after the approval's sealed `head_sha`, up to `upto`, can change
    the design it approved. The newest of them that changed the design scope
    (a cited section or a design-bearing section of the task file) is the
    one; with none, the sealed head itself, which is what the human approved.
    A seal without a usable head is judged at the task's newest
    design-changing commit.
    """
    from aidlc.cli.verifiers._taskwalk import extract_sections

    found = _task_file_name(root, cfg, task_id)
    if found is None:
        return None
    name, path = found
    try:
        task_text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        task_text = ""
    refs = {ref for ref, _anchor in _DESIGN_REF_RE.findall(
        extract_sections(task_text).get("## Design References", ""))}
    head = (head_sha or "").strip()
    head_ok = bool(head) and _is_commit(root, head)
    span = f"{head}..{upto}" if head_ok else upto
    r = git_run(root, "log", "--no-merges", "--name-only",
                "--format=%x1e%H%x1f%s", span)
    if r is None or r[0] != 0:
        return head if head_ok else None
    pat = subject_pattern(cfg, task_id)
    for block in r[1].split("\x1e"):
        lines = [line for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        sha, _sep, subject = lines[0].partition("\x1f")
        if not pat.match(subject):
            continue
        touched = any(p.rsplit("/", 1)[-1] == name or p in refs for p in lines[1:])
        if touched and _changes_design(root, cfg, task_id, sha):
            return sha
    return head if head_ok else None


def design_check_hash(root: Path, cfg: dict, task_id: int,
                      head_sha: str | None) -> str | None:
    """What a sealed design record is compared with now: the working tree
    while the task is pending or in progress, else the design at
    `design_judged_rev`. The review verifier and `review status` both use it."""
    if design_rev(root, cfg, task_id) is None:
        return design_scope_hash(root, cfg, task_id)
    return design_scope_hash(root, cfg, task_id,
                             rev=design_judged_rev(root, cfg, task_id, head_sha))


def design_scope_hash(root: Path, cfg: dict, task_id: int,
                      rev: str | None = None) -> str | None:
    text = design_scope_text(root, cfg, task_id, rev)
    return None if text is None else _sha256(text)


def scope_hash(root: Path, cfg: dict, task_id: int,
               version: int = SCOPE_VERSION) -> str | None:
    """The staleness hash of `task_id` under hash scope `version`.

    The one function both the sealing command and the freshness verifier
    use. None when git or the merge-base is unavailable — callers treat that
    as "freshness cannot be judged", never as fresh-by-default.
    """
    if version not in SCOPE_VERSIONS:
        raise ValueError(f"unknown review diff scope {version!r}")
    if version == DESIGN_SCOPE_VERSION:
        return design_scope_hash(root, cfg, task_id,
                                 rev=design_rev(root, cfg, task_id))
    base = merge_base(root)
    if base is None:
        return None
    commits = task_commits(root, cfg, task_id, base)
    diff = _scope_diff(root, base, commits, _pathspec(root, cfg, version))
    return None if diff is None else _sha256(diff)


def task_scope(root: Path, cfg: dict, task_id: int) -> ReviewScope:
    """The diff the reviewer is shown, its commits, and the seal's hash.

    `diff` excludes only the reviews dir; `sha256` equals `scope_hash` at
    `SCOPE_VERSION`, which also excludes bookkeeping. `sha256` is None when
    git or the merge-base is unavailable.
    """
    base = merge_base(root)
    if base is None:
        return ReviewScope(None, (), "", None)
    commits = task_commits(root, cfg, task_id, base)
    diff = _scope_diff(root, base, commits, _pathspec(root, cfg))
    if diff is None:
        return ReviewScope(base, tuple(commits), "", None)
    hashed = _scope_diff(root, base, commits, _pathspec(root, cfg, SCOPE_VERSION))
    return ReviewScope(base, tuple(commits), diff,
                       None if hashed is None else _sha256(hashed))


def is_ancestor(root: Path, sha: str) -> bool:
    """True when `sha` names a commit that is an ancestor of HEAD."""
    if not re.fullmatch(r"[0-9a-fA-F]{7,64}", sha or ""):
        return False
    r = git_run(root, "merge-base", "--is-ancestor", sha, "HEAD")
    return r is not None and r[0] == 0


def commits_since(root: Path, scope: ReviewScope,
                  since: str) -> list[tuple[str, str]] | None:
    """The scope's commits made after `since`, oldest first; None when
    `since` is not an ancestor of HEAD (the history was rewritten)."""
    if not is_ancestor(root, since):
        return None
    r = git_run(root, "rev-list", f"{since}..HEAD")
    if r is None or r[0] != 0:
        return None
    newer = set(r[1].split())
    return [(sha, subject) for sha, subject in scope.commits if sha in newer]


def commits_diff(root: Path, cfg: dict,
                 commits: list[tuple[str, str]]) -> str | None:
    """The concatenated patches of `commits` (reviews dir excluded) — the
    delta a bounded re-review inlines."""
    return _concatenated(root, (sha for sha, _subject in commits),
                         _pathspec(root, cfg))


__all__ = [
    "BASE_REFS",
    "DESIGN_SCOPE_VERSION",
    "LEGACY_SCOPE_VERSION",
    "SCOPE_VERSION",
    "SCOPE_VERSIONS",
    "ReviewScope",
    "bookkeeping_paths",
    "commits_diff",
    "commits_since",
    "design_check_hash",
    "design_judged_rev",
    "design_rev",
    "design_scope_hash",
    "design_scope_text",
    "is_ancestor",
    "last_task_commit",
    "merge_base",
    "scope_for_gate",
    "scope_hash",
    "subject_pattern",
    "task_commits",
    "task_scope",
]
