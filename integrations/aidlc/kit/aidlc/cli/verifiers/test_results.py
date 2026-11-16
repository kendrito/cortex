"""Test results for the validation gate — Task 118, REQ-AIDLC-033.

G-VAL counts a requirement covered only when a test tagged `Verifies: <REQ>`
ran and passed. This module reads the run: JUnit XML files named by
`aidlc check --results <path>[,<path>]` or `[paths].test_results` (glob
patterns allowed), and groups each `<testcase>` under the test file it came
from, so `rtm.verify` can join the outcomes with the tag index it already
builds from the files.

A testcase names its file one of two ways, and both are supported:

  - the `file` attribute, when the runner writes one (pytest with
    `junit_family = "xunit1"`, which uses the OS separator, so
    `tests\\test_x.py` on Windows; vitest and jest-junit when asked to);
  - the `classname`. pytest's default (`xunit2`) writes no `file`, so this
    is the main route: `tests.test_x` or `tests.test_x.TestClass` is
    matched against the project's test files by its longest dotted prefix.
    vitest writes the file path itself (`src/sum.test.ts`).

When the runner's root differs from the project root (pytest run from a
subdirectory, a path from another machine), a name that matches no file
exactly matches by its unique trailing path; an ambiguous name matches
nothing. A testcase that maps to no test file is ignored.

Outcomes: a `<failure>` or `<error>` child is a failure, a `<skipped>`
child is a skip — not run, never a pass — and anything else passed.
"""

from __future__ import annotations

import glob
import os
import re
import xml.etree.ElementTree as ET
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

Outcome = Literal["passed", "failed", "skipped"]

DEFAULT_RESULTS = "build/junit.xml"


class ResultsError(ValueError):
    """A results file that cannot be read or is not JUnit XML."""


@dataclass(frozen=True)
class Case:
    classname: str
    name: str
    file: str | None    # the `file` attribute, as written
    outcome: Outcome


# ---------------------------------------------------------------------------
# Locating and reading the files
# ---------------------------------------------------------------------------


def patterns(spec: str | Sequence[str] | None) -> list[str]:
    """`--results a,b` / `[paths].test_results` as a list of patterns."""
    if not spec:
        return []
    items = [spec] if isinstance(spec, str) else list(spec)
    out: list[str] = []
    for item in items:
        if isinstance(item, str):
            out.extend(p.strip() for p in item.split(",") if p.strip())
    return out


def resolve(root: Path, spec: str | Sequence[str] | None) -> list[Path]:
    """The existing files `spec` names, relative patterns against `root`."""
    found: dict[str, Path] = {}
    for pattern in patterns(spec):
        base = Path(pattern)
        magic = any(ch in pattern for ch in "*?[")
        if base.is_absolute():
            matches = [Path(m) for m in glob.glob(pattern, recursive=True)] if magic else [base]
        else:
            # Path.glob: the project root is never read as a pattern.
            matches = list(root.glob(pattern)) if magic else [root / base]
        for m in sorted(matches):
            if m.is_file():
                found.setdefault(str(m.resolve()), m)
    return list(found.values())


def describe(root: Path, paths: Iterable[Path]) -> str:
    """The files, repo-relative where they can be, for a finding."""
    shown: list[str] = []
    for p in paths:
        try:
            shown.append(p.resolve().relative_to(root.resolve()).as_posix())
        except ValueError:
            shown.append(str(p))
    return ", ".join(shown)


def _outcome(testcase: ET.Element) -> Outcome:
    tags = {child.tag for child in testcase}
    if tags & {"failure", "error"}:
        return "failed"
    if "skipped" in tags:
        return "skipped"
    return "passed"


def parse(path: Path) -> list[Case]:
    """Every `<testcase>` in one JUnit XML file."""
    try:
        doc = ET.parse(path)
    except (ET.ParseError, OSError) as exc:
        raise ResultsError(f"{path}: {exc}") from exc
    top = doc.getroot()
    if top.tag not in ("testsuites", "testsuite"):
        raise ResultsError(f"{path}: not JUnit XML (root element <{top.tag}>)")
    cases: list[Case] = []
    for tc in top.iter("testcase"):
        cases.append(Case(
            classname=tc.get("classname") or "",
            name=tc.get("name") or "",
            file=tc.get("file") or None,
            outcome=_outcome(tc),
        ))
    return cases


def load(paths: Iterable[Path]) -> list[Case]:
    cases: list[Case] = []
    for p in paths:
        cases.extend(parse(p))
    return cases


# ---------------------------------------------------------------------------
# Joining testcases to test files
# ---------------------------------------------------------------------------


_ABSOLUTE_RE = re.compile(r"^(?:/|[A-Za-z]:/)")


def _norm(path: str) -> str:
    """A path for comparison: the platform's case rule, `/` separators
    (on Windows `normcase` lowercases and turns `/` into a backslash)."""
    return os.path.normcase(path).replace("\\", "/")


def _dotted(rel: str) -> str:
    """`tests/test_x.py` -> `tests.test_x`; `src/a.test.ts` -> `src.a.test`."""
    head, _sep, last = rel.rpartition("/")
    stem = last.rsplit(".", 1)[0] if "." in last else last
    return f"{head}/{stem}".replace("/", ".") if head else stem


class _FileIndex:
    def __init__(self, files: Iterable[str], root: Path | None = None) -> None:
        self.root = root
        self.paths: set[str] = set()
        self.dotted: dict[str, str] = {}
        self.path_suffix: dict[str, set[str]] = {}
        self.dotted_suffix: dict[str, set[str]] = {}
        for rel in files:
            self.paths.add(rel)
            dotted = _dotted(rel)
            self.dotted[dotted] = rel
            segs = rel.split("/")
            for i in range(len(segs)):
                self.path_suffix.setdefault("/".join(segs[i:]), set()).add(rel)
            parts = dotted.split(".")
            for i in range(len(parts)):
                self.dotted_suffix.setdefault(".".join(parts[i:]), set()).add(rel)

    def by_path(self, raw: str) -> str | None:
        """The known test file a reported path names, or None. Never by
        basename alone: another file's result must not count for this one."""
        p = raw.replace("\\", "/")
        while p.startswith("./"):
            p = p[2:]
        if p in self.paths:
            return p
        if _ABSOLUTE_RE.match(p):
            if self.root is not None:
                base = _norm(self.root.resolve().as_posix()).rstrip("/") + "/"
                if _norm(p).startswith(base):
                    # Inside this project: only that exact file.
                    rel = p[len(base):]
                    return rel if rel in self.paths else None
            # A checkout rooted elsewhere: a trailing part of the path must
            # be a known test file, whole.
            segs = [s for s in p.split("/") if s]
            for i in range(len(segs)):
                if "/".join(segs[i:]) in self.paths:
                    return "/".join(segs[i:])
            return None
        # A relative path that names a real file here is that file, and it is
        # not a known test file. One that names nothing here comes from a
        # runner rooted in a subdirectory: the whole path, with at least one
        # directory in it (never a bare filename), must end one file.
        if self.root is None or "/" not in p.strip("/") or (self.root / p).exists():
            return None
        hits = self.path_suffix.get(p)
        return next(iter(hits)) if hits and len(hits) == 1 else None

    def by_dotted(self, classname: str) -> str | None:
        parts = classname.split(".")
        for j in range(len(parts), 0, -1):
            rel = self.dotted.get(".".join(parts[:j]))
            if rel is not None:
                return rel
        # A trailing match needs a package in it (`tests.test_x`, never a
        # bare `test_x`): a module name alone is a basename.
        for j in range(len(parts), 1, -1):
            hits = self.dotted_suffix.get(".".join(parts[:j]))
            if hits:
                return next(iter(hits)) if len(hits) == 1 else None
        return None

    def file_of(self, case: Case) -> str | None:
        if case.file:
            # A case that names its file is judged by that path alone: when
            # the path joins nothing, its classname must not join it instead.
            return self.by_path(case.file)
        # pytest reports a module that failed to import with an empty
        # classname and the dotted module path as the name.
        name = case.classname or case.name
        if not name:
            return None
        if "/" in name or "\\" in name or name.replace("\\", "/") in self.paths:
            return self.by_path(name)
        return self.by_dotted(name)


def by_file(cases: Iterable[Case], test_files: Iterable[str],
            root: Path | None = None) -> dict[str, list[Case]]:
    """Group `cases` under the repo-relative (forward-slash) test file each
    belongs to. Cases that name no file in `test_files` are dropped. With
    `root`, a relative path that names nothing under it may still join by a
    unique trailing path (a runner rooted in a subdirectory)."""
    index = _FileIndex(test_files, root)
    out: dict[str, list[Case]] = {}
    for case in cases:
        rel = index.file_of(case)
        if rel is not None:
            out.setdefault(rel, []).append(case)
    return out
