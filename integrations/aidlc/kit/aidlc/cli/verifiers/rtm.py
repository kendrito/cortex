"""RTM (Requirements Traceability Matrix) verifier.

Active on standard+ profiles (gate: validation / G-VAL).

Walks the project to build a bidirectional REQ ↔ test mapping and
reports orphans against the baseline of accepted orphans in
`paths.rtm_waivers`. The classes of orphans:

  - REQs without tests:    REQ defined in paths.requirements/, but no
                           test file under paths.tests/ contains a
                           `Verifies: <that REQ>` tag.
  - Tests without Verifies: Test file under paths.tests/ that has a
                           TEST-ID but no `Verifies:` tag.
  - Tests verifying unknown REQs: Test cites a REQ-ID that isn't
                                  defined anywhere.

Each class contributes findings. Waivers in
`docs/verification/RTM-waivers.md` (or whatever paths.rtm_waivers points
at) suppress matched orphans — they're known gaps with explicit
acceptance.

`render_matrix` writes the RTM document (`aidlc check --write-rtm <path>`),
and a committed RTM the kit generated must stay current (REQ-AIDLC-042).

Given test results (`verify(..., results=[paths])`, Task 118), a REQ counts
as covered only when a tagged test ran and passed (REQ-AIDLC-033): a failed
tagged test is an error naming the REQ, and a REQ whose tagged tests are
absent from the results or skipped is "not run". Without results the
verifier behaves as it always has; the static-coverage finding belongs to
the gate (`check._validation_verifier`), and `render_matrix` never reads
results, so the committed RTM stays byte-stable.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers import test_results as results_mod
from aidlc.cli.verifiers.common import Finding


@dataclass(frozen=True)
class _ReqDef:
    req_id: str
    file: Path
    line: int


@dataclass(frozen=True)
class _TestEntry:
    file: Path
    test_id: str | None
    verifies: list[str]  # REQ-IDs this test claims to verify


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------


def _discover_reqs(root: Path, cfg: dict) -> list[_ReqDef]:
    """Find every REQ definition under paths.requirements/."""
    req_dir = Path(cfg["paths"]["requirements"])
    if not req_dir.is_absolute():
        req_dir = root / req_dir
    if not req_dir.exists():
        return []

    req_re = re.compile(cfg["identifiers"]["req_id_format"])
    out: list[_ReqDef] = []
    seen_ids: set[str] = set()

    for f in req_dir.rglob("*.md"):
        try:
            body = f.read_text(encoding="utf-8", errors="ignore")
            for i, line in enumerate(body.splitlines(), start=1):
                # A REQ is "defined" when its ID appears in a heading.
                # Otherwise it's just a reference (e.g., a Change History row).
                if not line.lstrip().startswith("#"):
                    continue
                for m in req_re.finditer(line):
                    rid = m.group(0)
                    if rid in seen_ids:
                        continue
                    seen_ids.add(rid)
                    out.append(_ReqDef(rid, f, i))
        except OSError:
            continue
    return out


def _discover_tests(root: Path, cfg: dict) -> list[_TestEntry]:
    """Find every test file under paths.tests/ and pull its tags."""
    test_id_re = re.compile(cfg["identifiers"]["test_id_format"])
    req_re = re.compile(cfg["identifiers"]["req_id_format"])
    # Two-stage match: locate `Verifies:` lines first, then harvest every
    # REQ-ID off each line. A single regex of the form
    # `Verifies:\s*(<req>)` only catches the first ID per line because
    # `finditer` requires the literal `Verifies:` prefix in front of every
    # match — comma-separated lists like `Verifies: REQ-A, REQ-B, REQ-C`
    # would silently drop everything after the first entry. Standards
    # TST-5.5 explicitly permits comma-separated lists, so the verifier
    # has to honor that.
    verifies_line_re = re.compile(r"Verifies:[ \t]*([^\r\n]+)")

    out: list[_TestEntry] = []
    test_roots = cfg["paths"]["tests"]
    if isinstance(test_roots, str):
        test_roots = [test_roots]

    for tr in test_roots:
        tdir = root / tr
        if not tdir.exists():
            continue
        for f in tdir.rglob("*"):
            if not f.is_file():
                continue
            if f.suffix.lower() not in {".py", ".ts", ".tsx", ".js", ".jsx",
                                         ".go", ".rs", ".java", ".kt", ".rb"}:
                continue
            try:
                text = f.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            tid_match = test_id_re.search(text)
            tid = tid_match.group(0) if tid_match else None
            verifies: list[str] = []
            seen: set[str] = set()
            for line_match in verifies_line_re.finditer(text):
                for req_match in req_re.finditer(line_match.group(1)):
                    rid = req_match.group(0)
                    if rid not in seen:
                        seen.add(rid)
                        verifies.append(rid)
            # Only record files that look test-like (have at least an ID or a Verifies tag).
            if tid or verifies:
                out.append(_TestEntry(f, tid, verifies))
            elif _looks_like_test_file(f):
                # File lives under a test root and looks like a test, but has neither.
                out.append(_TestEntry(f, None, []))
    return out


def _looks_like_test_file(path: Path) -> bool:
    """Name-based test classifier for files already under a test root.

    Deliberately narrower than `implementation._looks_like_test_file`, which
    classifies changed files anywhere and counts any code file under a test
    directory: here that would make every test-support module an orphan test
    (Task 108).
    """
    name = path.name.lower()
    return name.startswith("test_") or name.endswith(
        ("_test.py", ".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")
    )


# ---------------------------------------------------------------------------
# Waivers
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _WaiverRow:
    section: str         # "reqs" | "tests" | "refs"
    identifier: str      # REQ-ID, test path, or design ref
    reason: str
    owner: str
    target: str          # YYYY-MM-DD (TBD is refused)


def _parse_waiver_table_row(section: str, line: str) -> _WaiverRow | None:
    """Parse a `| ID | reason | owner | target |` row."""
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) < 4:
        return None
    if not cells[0] or cells[0].startswith("-"):
        return None
    # Skip header rows
    if cells[0].lower() in ("req-id", "test path", "reference"):
        return None
    return _WaiverRow(
        section=section,
        identifier=cells[0].strip("`"),
        reason=cells[1],
        owner=cells[2],
        target=cells[3],
    )


def _parse_waiver_rows(text: str) -> list[_WaiverRow]:
    """Return every row across all known waiver subsections."""
    rows: list[_WaiverRow] = []
    section: str | None = None
    for line in text.splitlines():
        if line.startswith("## "):
            heading = line[3:].strip().lower()
            if "without tests" in heading or "reqs without" in heading:
                section = "reqs"
            elif "without `verifies" in heading or "without verifies" in heading or \
                 "tests without" in heading:
                section = "tests"
            elif "design references" in heading:
                section = "refs"
            elif "unknown req" in heading:
                section = "unknown"
            else:
                section = None
            continue
        if not line.strip().startswith("|") or section is None:
            continue
        row = _parse_waiver_table_row(section, line)
        if row is None:
            continue
        if row.section == "tests":
            row = _WaiverRow(
                section=row.section,
                identifier=row.identifier.replace("\\", "/"),
                reason=row.reason,
                owner=row.owner,
                target=row.target,
            )
        rows.append(row)
    return rows


def _load_waivers(root: Path, cfg: dict) -> dict[str, set[str]]:
    """Parse RTM-waivers.md.

    Returns a dict with four keys:
      "reqs"    — set of REQ-IDs accepted as orphans
      "tests"   — set of test paths (forward-slash, repo-relative) accepted as orphans
      "refs"    — set of design ref paths accepted as broken (not used here)
      "unknown" — set of test paths allowed to cite REQ-IDs this project does
                  not define (a suite that tests RTM tooling carries fixture
                  REQ-IDs in its payloads; they are data, not claims)

    Validation of waiver shape (Reason / Owner / Target / sunset / tracking
    task existence) is performed by `_validate_waivers()` and surfaces as
    findings, separate from the suppression set returned here.
    """
    out: dict[str, set[str]] = {"reqs": set(), "tests": set(), "refs": set(),
                                "unknown": set()}
    waiver_path = Path(cfg["paths"]["rtm_waivers"])
    if not waiver_path.is_absolute():
        waiver_path = root / waiver_path
    if not waiver_path.exists():
        return out
    text = waiver_path.read_text(encoding="utf-8", errors="ignore")
    for row in _parse_waiver_rows(text):
        out[row.section].add(row.identifier)
    return out


_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _validate_waivers(root: Path, cfg: dict) -> list[Finding]:
    """Validate that every waiver row in RTM-waivers.md is well-shaped.

    Per standards.md §10.2, every row SHALL include reason, owner,
    target removal date, and tracking task. We report:

      - error: any field empty or placeholder ("<reason>", "TBD", "tech-lead",
        "<name / role>", etc.)
      - error: target date is in the past (sunset elapsed)
      - error: target date is malformed (not YYYY-MM-DD) or TBD
      - error: REQ-ID waiver references a REQ that no longer exists
    """
    findings: list[Finding] = []
    waiver_path = Path(cfg["paths"]["rtm_waivers"])
    if not waiver_path.is_absolute():
        waiver_path = root / waiver_path
    if not waiver_path.exists():
        return findings
    text = waiver_path.read_text(encoding="utf-8", errors="ignore")
    rel = str(waiver_path.relative_to(root)).replace("\\", "/")

    today = _today_iso()

    # Build REQ index for cross-checking REQ waivers
    req_re = re.compile(cfg["identifiers"].get("req_id_format", r"REQ-\d{3}"))
    req_dir = Path(cfg["paths"].get("requirements", "docs/requirements/"))
    if not req_dir.is_absolute():
        req_dir = root / req_dir
    req_ids: set[str] = set()
    if req_dir.exists():
        for f in req_dir.rglob("*.md"):
            try:
                t = f.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            for m in req_re.finditer(t):
                req_ids.add(m.group(0))

    placeholder_markers = ("<", "tbd", "n/a", "your-", "todo", "fixme")

    for row in _parse_waiver_rows(text):
        loc = f"{rel} ({row.section}: {row.identifier})"
        if not row.reason or any(row.reason.lower().startswith(p) for p in placeholder_markers):
            findings.append(Finding(
                level="error",
                gate="validation",
                message=f"waiver row missing/placeholder Reason: {row.reason!r}",
                location=loc,
            ))
        if not row.owner or any(row.owner.lower().startswith(p) for p in placeholder_markers):
            findings.append(Finding(
                level="error",
                gate="validation",
                message=f"waiver row missing/placeholder Owner: {row.owner!r}",
                location=loc,
            ))
        # Target date
        target = row.target.strip()
        if not target:
            findings.append(Finding(
                level="error",
                gate="validation",
                message="waiver row missing Target removal date",
                location=loc,
            ))
        elif target.upper() == "TBD":
            findings.append(Finding(
                level="error",
                gate="validation",
                message="waiver Target removal is TBD — a waiver needs a date by "
                        "which the gap is closed or the waiver is renewed",
                location=loc,
            ))
        else:
            if not _DATE_RE.match(target):
                findings.append(Finding(
                    level="error",
                    gate="validation",
                    message=f"waiver Target removal date {target!r} is not a YYYY-MM-DD date",
                    location=loc,
                ))
            elif target < today:
                findings.append(Finding(
                    level="error",
                    gate="validation",
                    message=f"waiver Target removal date {target} has passed (today is {today})",
                    location=loc,
                ))

        # REQ-ID waiver: REQ must still be defined
        if (row.section == "reqs" and req_ids
                and row.identifier not in req_ids
                and req_re.fullmatch(row.identifier)):
                findings.append(Finding(
                    level="error",
                    gate="validation",
                    message=f"REQ waiver references undefined REQ-ID {row.identifier}",
                    location=loc,
                ))

    return findings


_RTM_HEADER = (
    "# Requirements Traceability Matrix\n\n"
    "Generated by `python aidlc/cli check --gate validation --write-rtm <path>`.\n"
    "Do not edit by hand: the validation gate fails when this file no longer\n"
    "matches the requirements, tests, and waivers it was generated from.\n"
)


def _req_titles(reqs: list[_ReqDef]) -> dict[str, str]:
    """`### REQ-X: Title` -> {REQ-X: Title} from each REQ's defining line."""
    titles: dict[str, str] = {}
    for r in reqs:
        try:
            line = r.file.read_text(encoding="utf-8", errors="ignore").splitlines()[r.line - 1]
        except (OSError, IndexError):
            continue
        _id, _sep, rest = line.partition(r.req_id)
        titles[r.req_id] = rest.lstrip(":— -").strip().replace("|", "\\|")
    return titles


def render_matrix(root: Path, cfg: dict) -> str:
    """The RTM as markdown, byte-stable for the same tree (Task 110)."""
    reqs = _discover_reqs(root, cfg)
    tests = _discover_tests(root, cfg)
    waivers = _load_waivers(root, cfg)
    titles = _req_titles(reqs)
    by_req: dict[str, set[str]] = {}
    for t in tests:
        rel = str(t.file.relative_to(root)).replace("\\", "/")
        for v in t.verifies:
            by_req.setdefault(v, set()).add(rel)
    lines = [_RTM_HEADER,
             "| REQ-ID | Title | Verified by | Status |",
             "|--------|-------|-------------|--------|"]
    covered = 0
    for rid in sorted({r.req_id for r in reqs}):
        files = sorted(by_req.get(rid, set()))
        if files:
            covered += 1
            status = "covered"
            shown = ", ".join(f"`{f}`" for f in files[:3])
            if len(files) > 3:
                shown += f" (+{len(files) - 3} more)"
        else:
            status = "waived" if rid in waivers["reqs"] else "ORPHAN"
            shown = "—"
        lines.append(f"| {rid} | {titles.get(rid, '')} | {shown} | {status} |")
    lines.append("")
    lines.append(f"{len({r.req_id for r in reqs})} requirements, {covered} covered by "
                 f"tests, {len(waivers['reqs'])} waived; {len(tests)} test files.")
    return "\n".join(lines) + "\n"


def _rtm_staleness(root: Path, cfg: dict) -> list[Finding]:
    """A committed RTM the kit generated must match what it would be
    generated as now (REQ-AIDLC-042). A hand-maintained or third-party RTM at
    `paths.rtm` is the project's own and is not judged; neither is any RTM
    when the `rtm` artifact is off."""
    if cfg_mod.artifact_state(cfg, "rtm") == "off":
        return []
    rel = (cfg.get("paths") or {}).get("rtm")
    if not rel:
        return []
    path = Path(rel) if Path(rel).is_absolute() else root / rel
    if not path.is_file():
        return []
    current = path.read_text(encoding="utf-8").replace("\r\n", "\n")
    if not current.startswith(_RTM_HEADER.split("\n", 1)[0] + "\n\nGenerated by "):
        return []
    if current == render_matrix(root, cfg):
        return []
    return [Finding(
        level="error", gate="validation",
        message="the committed RTM is stale — regenerate it with `python aidlc/cli "
                f"check --gate validation --write-rtm {rel}`",
        location=str(rel))]


def _today_iso() -> str:
    from datetime import date
    return date.today().isoformat()


# ---------------------------------------------------------------------------
# Coverage from test results (Task 118, REQ-AIDLC-033)
# ---------------------------------------------------------------------------


def has_coverage_claims(root: Path, cfg: dict) -> bool:
    """True when any test file carries a `Verifies:` tag — the claims that
    stay static until a test run backs them."""
    return any(t.verifies for t in _discover_tests(root, cfg))


def _rel(root: Path, path: Path) -> str:
    return str(path.relative_to(root)).replace("\\", "/")


def _shown_cases(file: str, cases: list[results_mod.Case]) -> str:
    names = [f"{file}::{c.name or c.classname}" for c in cases[:3]]
    more = f" (+{len(cases) - 3} more)" if len(cases) > 3 else ""
    return ", ".join(names) + more


def _judge_results(root: Path, req_ids: set[str], tests: list[_TestEntry],
                   results: Sequence[Path]) -> list[Finding]:
    """Join the run's outcomes with the tag index: covered, failed, not run."""
    shown = results_mod.describe(root, results)
    try:
        cases = results_mod.load(results)
    except results_mod.ResultsError as exc:
        return [Finding(
            level="error", gate="validation",
            message=f"test results could not be read, so no coverage is proven: {exc}",
            location=shown)]

    tagged: dict[str, list[str]] = {}
    for t in tests:
        for v in t.verifies:
            tagged.setdefault(v, []).append(_rel(root, t.file))
    ran = results_mod.by_file(cases, [_rel(root, t.file) for t in tests], root)

    findings: list[Finding] = []
    covered = 0
    for rid in sorted(req_ids):
        files = sorted(tagged.get(rid, []))
        if not files:
            continue        # an orphan: reported above, or waived
        passed = False
        failed: list[tuple[str, list[results_mod.Case]]] = []
        for f in files:
            outcomes = ran.get(f, [])
            passed = passed or any(c.outcome == "passed" for c in outcomes)
            bad = [c for c in outcomes if c.outcome == "failed"]
            if bad:
                failed.append((f, bad))
        if passed:
            covered += 1
        if failed:
            findings.append(Finding(
                level="error", gate="validation",
                message=f"REQ {rid}: a tagged test failed — "
                        + "; ".join(_shown_cases(f, bad) for f, bad in failed),
                location=failed[0][0]))
        elif not passed:
            detail = ", ".join(
                f"{f} ({'skipped' if ran.get(f) else 'absent'})" for f in files)
            findings.append(Finding(
                level="warning", gate="validation",
                message=f"REQ {rid} not run: no tagged test passed in the results — "
                        f"{detail}",
                location=files[0]))

    findings.append(Finding(
        level="info", gate="validation",
        message=f"{covered} REQs covered by passing tests (results: {shown})"))
    return findings


# ---------------------------------------------------------------------------
# Verifier entry
# ---------------------------------------------------------------------------


def verify(root: Path, cfg: dict,
           results: Sequence[Path] | None = None) -> list[Finding]:
    """The RTM checks. Given `results` (JUnit XML files), coverage is also
    judged from the run (Task 118); with none, behaviour is unchanged."""
    findings: list[Finding] = []

    reqs = _discover_reqs(root, cfg)
    tests = _discover_tests(root, cfg)
    waivers = _load_waivers(root, cfg)
    findings.extend(_validate_waivers(root, cfg))
    findings.extend(_rtm_staleness(root, cfg))

    if not reqs and not tests:
        findings.append(Finding(
            level="info",
            gate="validation",
            message="no REQs or tests found — RTM check has nothing to verify",
        ))
        return findings

    req_ids = {r.req_id for r in reqs}
    verified_reqs: set[str] = set()
    for t in tests:
        for v in t.verifies:
            verified_reqs.add(v)

    # 1. REQs without any verifying test
    orphan_reqs = sorted(rid for rid in req_ids if rid not in verified_reqs)
    for rid in orphan_reqs:
        if rid in waivers["reqs"]:
            continue
        findings.append(Finding(
            level="error",
            gate="validation",
            message=f"REQ {rid} has no verifying test "
                    "(no test file contains `Verifies: " + rid + "`)",
        ))

    # 2. Tests with no Verifies tag
    for t in tests:
        if t.verifies:
            continue
        rel = str(t.file.relative_to(root)).replace("\\", "/")
        if rel in waivers["tests"]:
            continue
        findings.append(Finding(
            level="error",
            gate="validation",
            message="test file has no 'Verifies:' tag",
            location=rel,
        ))

    # 3. Tests verifying unknown REQs
    for t in tests:
        unknown = [v for v in t.verifies if v not in req_ids]
        if not unknown:
            continue
        rel = str(t.file.relative_to(root)).replace("\\", "/")
        if rel in waivers["unknown"]:
            continue
        findings.append(Finding(
            level="error",
            gate="validation",
            message=f"verifies undefined REQ-ID(s): {', '.join(sorted(set(unknown)))}",
            location=rel,
        ))

    # 4. Waivers whose gap has closed (Task 108). A waiver records an orphan;
    #    once the orphan is gone the row is stale, and leaving it would let a
    #    future regression of the same item pass silently.
    rel_of = {str(t.file.relative_to(root)).replace("\\", "/"): t for t in tests}
    for rid in sorted(waivers["reqs"]):
        if rid in verified_reqs:
            findings.append(Finding(
                level="error",
                gate="validation",
                message=f"RTM waiver for {rid} is stale: a test now verifies it — "
                        "retire the waiver row",
            ))
    for rel in sorted(waivers["tests"] | waivers["unknown"]):
        if not (root / rel).exists():
            findings.append(Finding(
                level="error",
                gate="validation",
                message="RTM waiver names a test file that no longer exists — "
                        "retire the waiver row",
                location=rel,
            ))
    for rel in sorted(waivers["tests"]):
        entry = rel_of.get(rel)
        if entry is not None and entry.verifies:
            findings.append(Finding(
                level="error",
                gate="validation",
                message="RTM waiver for this test is stale: it now carries a "
                        "'Verifies:' tag — retire the waiver row",
                location=rel,
            ))
    for rel in sorted(waivers["unknown"]):
        entry = rel_of.get(rel)
        if entry is not None and not [v for v in entry.verifies if v not in req_ids]:
            findings.append(Finding(
                level="error",
                gate="validation",
                message="RTM waiver for this test is stale: it no longer cites an "
                        "undefined REQ-ID — retire the waiver row",
                location=rel,
            ))

    # Summary line as info
    findings.append(Finding(
        level="info",
        gate="validation",
        message=f"matrix: {len(reqs)} REQs, {len(tests)} test files, "
                f"{len(verified_reqs)} REQs covered by tests, "
                f"{len(waivers['reqs']) + len(waivers['tests']) + len(waivers['unknown'])} "
                "waived orphans",
    ))

    if results is not None:
        findings.extend(_judge_results(root, req_ids, tests, results))

    return findings
