"""What the reviewer is shown of the change — one unit per file, a budget.

The task diff is split into one unit per file (`split_patches`), and whole
files are inlined up to `[review] max_diff_chars` (`fill_budget`): tests
first, each group smallest first, so the most files fit. A file that does
not fit is named for the reviewer to open, never cut (Task 81).

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import re
from dataclasses import dataclass

DEFAULT_MAX_DIFF_CHARS = 120_000
OMITTED_HEADER = "OMITTED — read these with the Read tool before judging:"
MANIFEST_END = "# end of change manifest"

_DIFF_HEADER = "diff --git "
_TEST_PATH = re.compile(
    r"(^|/)(tests?|__tests__|spec)/"      # a test directory
    r"|(^|/)(test_[^/]*|conftest\.py)$"   # test_x.py, conftest.py
    r"|_test\.[^/]+$|\.(test|spec)\.[^/]+$")


def max_diff_chars(cfg: dict) -> int:
    """`[review] max_diff_chars`: the inline-diff budget, in characters."""
    raw = (cfg.get("review") or {}).get("max_diff_chars", DEFAULT_MAX_DIFF_CHARS)
    try:
        n = 0 if isinstance(raw, bool) else int(raw)
    except (TypeError, ValueError):
        n = 0
    return n if n > 0 else DEFAULT_MAX_DIFF_CHARS


@dataclass(frozen=True)
class FilePatch:
    """Every patch section of one file in the task diff, as one unit."""

    path: str
    text: str
    added: int
    removed: int
    binary: bool = False
    deleted: bool = False


def is_test_path(path: str) -> bool:
    return bool(_TEST_PATH.search(path.replace("\\", "/")))


def _unquote(p: str) -> str:
    p = p.rstrip("\t")
    return p[1:-1] if len(p) >= 2 and p[0] == p[-1] == '"' else p


def _section_path(lines: list[str]) -> str:
    plus = minus = moved = None
    for line in (ln.rstrip("\r\n") for ln in lines[1:]):
        if line.startswith("@@"):
            break
        if line.startswith("+++ "):
            plus = line[4:]
        elif line.startswith("--- "):
            minus = line[4:]
        elif line.startswith(("rename to ", "copy to ")):
            moved = line.split(" to ", 1)[1]
    for cand, prefix in ((plus, "b/"), (moved, ""), (minus, "a/")):
        if cand and cand != "/dev/null":
            c = _unquote(cand)
            return c[len(prefix):] if prefix and c.startswith(prefix) else c
    head = lines[0][len(_DIFF_HEADER):].rstrip("\r\n")
    m = re.match(r'"?a/(.*?)"? "?b/(.*?)"?$', head)
    return m.group(2) if m else head


def _section_stats(lines: list[str]) -> tuple[int, int, bool, bool]:
    added = removed = 0
    in_hunk = binary = deleted = False
    for line in lines[1:]:
        if line.startswith("@@"):
            in_hunk = True
        elif in_hunk:
            if line.startswith("+"):
                added += 1
            elif line.startswith("-"):
                removed += 1
        elif line.startswith(("Binary files ", "GIT binary patch")):
            binary = True
        elif line.startswith("deleted file mode"):
            deleted = True
    return added, removed, binary, deleted


def split_patches(diff: str) -> list[FilePatch]:
    """The diff as one unit per file, in first-seen order.

    A task diff concatenates several commits' patches, so one file can have
    several sections; they are grouped (in order) and their counts summed,
    because a reviewer judges a file, not a commit's slice of it.
    """
    sections: list[list[str]] = []
    preamble: list[str] = []
    for line in diff.splitlines(keepends=True):
        if line.startswith(_DIFF_HEADER):
            sections.append([line])
        elif sections:
            sections[-1].append(line)
        else:
            preamble.append(line)
    units: dict[str, dict] = {}
    if "".join(preamble).strip():
        units["(diff preamble)"] = {"text": "".join(preamble), "added": 0,
                                    "removed": 0, "binary": False, "deleted": False}
    for sec in sections:
        path = _section_path(sec)
        added, removed, binary, deleted = _section_stats(sec)
        u = units.setdefault(path, {"text": "", "added": 0, "removed": 0,
                                    "binary": False, "deleted": False})
        u["text"] += "".join(sec)
        u["added"] += added
        u["removed"] += removed
        u["binary"] = u["binary"] or binary
        u["deleted"] = deleted   # the file's state after its last section
    return [FilePatch(path, **u) for path, u in units.items()]


def fill_budget(files: list[FilePatch],
                budget: int) -> tuple[list[FilePatch], list[FilePatch]]:
    """(inlined, omitted), each in manifest order.

    Whole files only — a half-shown file invites a wrong reading. Test files
    are placed before production code (a verdict on tests the reviewer never
    saw is the failure this exists to prevent), each group smallest first so
    the most files fit. A file that does not fit the remaining budget is
    omitted and the fill continues with the next.
    """
    order = sorted(range(len(files)),
                   key=lambda i: (not is_test_path(files[i].path),
                                  len(files[i].text), i))
    used, keep = 0, set()
    for i in order:
        size = len(files[i].text)
        if used + size <= budget:
            keep.add(i)
            used += size
    return ([f for i, f in enumerate(files) if i in keep],
            [f for i, f in enumerate(files) if i not in keep])


def _counts(f: FilePatch) -> str:
    extra = ", binary" if f.binary else ""
    extra += ", deleted" if f.deleted else ""
    return f"+{f.added} -{f.removed}{extra}"
