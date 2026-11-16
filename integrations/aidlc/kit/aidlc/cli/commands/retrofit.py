"""`aidlc retrofit` — onramp for existing repos.

Scans the host project to make sensible suggestions:
  - paths.source / paths.tests: detect actual source and test directories
  - components.list: suggest a component decomposition based on repo layout
  - RTM-waivers.md: seed with a baseline of currently-untagged tests so
                    standard/full RTM gates don't immediately go red

By default the command is a DRY RUN — it prints what it would do without
touching any files. Pass --apply to actually write the changes.

Heuristics are deliberately simple. You should review the output and
hand-edit anything that looks wrong; retrofit is a starting point, not
an authority.

Stdlib only.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.fsutil import atomic_write_text

# Directories we never recurse into.
_PRUNE_DIRS = {
    ".git", ".hg", ".svn", ".idea", ".vscode", ".venv", "venv", "env",
    "node_modules", "__pycache__", ".pytest_cache", ".tox", ".mypy_cache",
    "dist", "build", "target", "out", "bin", "obj",
    ".next", ".nuxt", ".cache", ".gradle", ".m2",
    "aidlc",  # don't suggest the kit itself as a source dir
}

# File extensions that count as "source code" for source-root detection.
_SOURCE_EXTS = {
    ".py", ".pyi",
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".go", ".rs", ".java", ".kt", ".scala", ".clj", ".cljs",
    ".rb", ".php", ".cs", ".fs", ".vb",
    ".swift", ".m", ".mm",
    ".c", ".cc", ".cpp", ".cxx", ".h", ".hpp",
    ".sh", ".bash", ".zsh",
    ".elm", ".ex", ".exs", ".erl",
}

# Common test-root names. Case-insensitive match.
_TEST_DIR_NAMES = {"tests", "test", "__tests__", "spec", "specs", "e2e"}


# ---------------------------------------------------------------------------
# Scans
# ---------------------------------------------------------------------------


def _shallow_iter(root: Path):
    """Yield (relative_path, entry) for entries up to depth 3 from root."""
    stack: list[tuple[Path, int]] = [(root, 0)]
    while stack:
        current, depth = stack.pop()
        try:
            entries = list(current.iterdir())
        except (PermissionError, OSError):
            continue
        for e in entries:
            if e.name in _PRUNE_DIRS or e.name.startswith("."):
                continue
            yield e.relative_to(root), e
            if e.is_dir() and depth < 3:
                stack.append((e, depth + 1))


def _scan_source_roots(root: Path) -> list[str]:
    """Return paths that look like source roots (relative + trailing slash)."""
    counts: dict[str, int] = defaultdict(int)
    for rel, e in _shallow_iter(root):
        if not e.is_file():
            continue
        if e.suffix.lower() not in _SOURCE_EXTS:
            continue
        # Use the top-level directory containing this file as the candidate.
        parts = rel.parts
        if len(parts) < 2:
            continue  # source files in repo root are noise
        top = parts[0]
        if top in _PRUNE_DIRS or top.startswith("."):
            continue
        # Skip test trees from source-root detection.
        if any(p.lower() in _TEST_DIR_NAMES for p in parts):
            continue
        counts[top] += 1

    # Keep dirs with at least 3 source files (avoid one-off scripts).
    return sorted(
        f"{name}/" for name, n in counts.items() if n >= 3
    )


def _scan_test_roots(root: Path) -> list[str]:
    """Return paths that look like test roots."""
    found: set[str] = set()
    for rel, e in _shallow_iter(root):
        if not e.is_dir():
            continue
        if e.name.lower() in _TEST_DIR_NAMES:
            found.add(str(rel).replace("\\", "/") + "/")
    return sorted(found)


def _scan_components(root: Path, source_roots: list[str]) -> list[dict]:
    """Suggest a components list from the repo structure.

    Heuristics:
      1. If we see backend/, frontend/, services/, packages/, apps/ —
         each immediate child is a component.
      2. Else, each source root is a component.
      3. Else (single src/ with packages inside), each subdir of src/
         is a component.
    """
    suggestions: list[dict] = []

    monorepo_dirs = {"backend", "frontend", "services", "packages", "apps", "modules"}
    seen_monorepo = False
    for rel, e in _shallow_iter(root):
        if e.is_dir() and rel.parent == Path(".") and e.name in monorepo_dirs:
            seen_monorepo = True
            for child in sorted(e.iterdir(), key=lambda p: p.name):
                if not child.is_dir() or child.name.startswith("."):
                    continue
                if child.name in _PRUNE_DIRS:
                    continue
                suggestions.append({
                    "name": child.name,
                    "description": f"From {e.name}/{child.name}",
                })
    if seen_monorepo and suggestions:
        return _number_components(suggestions)

    # Fall back to source roots.
    for src in source_roots:
        name = src.rstrip("/").split("/")[-1]
        if name == "src":
            # Single src/ — go one level deeper.
            src_path = root / src
            for child in sorted(src_path.iterdir() if src_path.exists() else [],
                                key=lambda p: p.name):
                if not child.is_dir() or child.name.startswith("."):
                    continue
                suggestions.append({
                    "name": child.name,
                    "description": f"From src/{child.name}",
                })
        else:
            suggestions.append({
                "name": name,
                "description": f"From {src}",
            })

    return _number_components(suggestions)


def _number_components(suggestions: list[dict]) -> list[dict]:
    out = []
    for i, s in enumerate(suggestions, start=1):
        out.append({"id": i, "name": s["name"], "description": s["description"]})
    return out


def _scan_orphan_tests(root: Path, test_roots: list[str], test_id_regex: str,
                      verifies_regex: str) -> list[Path]:
    """Find test files that lack a Verifies: tag.

    Detection is text-based: open every file under test_roots and look for
    `Verifies: <REQ-ID>` somewhere in its contents. Files without a tag
    become orphan baseline entries.
    """
    pattern = re.compile(rf"Verifies:\s*{verifies_regex}")
    orphans: list[Path] = []
    for tr in test_roots:
        tdir = root / tr
        if not tdir.exists():
            continue
        for f in tdir.rglob("*"):
            if not f.is_file():
                continue
            if f.suffix.lower() not in _SOURCE_EXTS:
                continue
            try:
                text = f.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if not pattern.search(text):
                orphans.append(f.relative_to(root))
    return sorted(orphans)


# ---------------------------------------------------------------------------
# Apply: mutations
# ---------------------------------------------------------------------------


def _update_paths(config_text: str, source_roots: list[str],
                  test_roots: list[str]) -> str:
    """Update paths.source and paths.tests in the config text."""
    def fmt_array(items: list[str]) -> str:
        if not items:
            return "[]"
        return "[" + ", ".join(f'"{x}"' for x in items) + "]"

    config_text = re.sub(
        r"^source\s*=\s*\[[^\]]*\]",
        f"source = {fmt_array(source_roots)}",
        config_text,
        count=1,
        flags=re.MULTILINE,
    )
    config_text = re.sub(
        r"^tests\s*=\s*\[[^\]]*\]",
        f"tests = {fmt_array(test_roots)}",
        config_text,
        count=1,
        flags=re.MULTILINE,
    )
    return config_text


def _append_components(config_text: str, components: list[dict]) -> str:
    """Append [[components.list]] entries to the config text."""
    if not components:
        return config_text
    blocks = []
    for c in components:
        blocks.append(
            f"\n[[components.list]]\n"
            f'id          = {c["id"]}\n'
            f'name        = "{c["name"]}"\n'
            f'description = "{c["description"]}"\n'
        )
    return config_text.rstrip() + "\n" + "".join(blocks)


_RTM_WAIVERS_HEADER = """# RTM Waivers Baseline

**Document ID:** RTM-WAIV
**Version:** 1.0
**Last Updated:** {date}
**Owner:** Tech-Lead
**Generated by:** `aidlc retrofit`

> Explicit list of pre-existing orphans in the Requirements Traceability Matrix. Every entry below was found by the retrofit scan and is accepted as a known gap. The RTM verifier (`aidlc check --gate validation`) will not fail for orphans listed here, but it WILL fail for any new orphan that appears later.
>
> Goal state: every row below has been resolved (test tagged, REQ added) and the file is empty.

## Waived: Tests without `Verifies:` tags

| Test path | Reason | Owner | Target removal |
|-----------|--------|-------|----------------|
"""


def _seed_rtm_waivers(root: Path, orphan_tests: list[Path]) -> Path:
    """Write a starter RTM-waivers.md from the orphan list."""
    from datetime import date
    out = root / "docs" / "verification" / "RTM-waivers.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    lines = [_RTM_WAIVERS_HEADER.format(date=date.today().isoformat())]
    for p in orphan_tests:
        rel = str(p).replace("\\", "/")
        lines.append(f"| `{rel}` | Pre-existing — no Verifies: tag at retrofit time | tech-lead | TBD |\n")
    if not orphan_tests:
        lines.append("\n_(no orphan tests found — clean baseline)_\n")
    atomic_write_text(out, "".join(lines), encoding="utf-8")
    return out


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def _print_section(title: str, items: list[str]) -> None:
    print(f"\n{title}")
    print("-" * len(title))
    if not items:
        print("  (none)")
        return
    for item in items:
        print(f"  - {item}")


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(args.root)
    cfg_path = cfg_mod.config_path(root)
    if not cfg_path.exists():
        print(f"aidlc retrofit: {cfg_path} not found. Run `aidlc init` first.",
              file=sys.stderr)
        return 1

    raw = cfg_mod.load(root)
    profile = raw.get("profile", "minimal")

    print(f"aidlc retrofit: scanning {root}")
    print(f"  profile = {profile}")

    source_roots = _scan_source_roots(root)
    test_roots = _scan_test_roots(root)
    components = _scan_components(root, source_roots)

    # For orphan-test scan we need the test_id and req_id regexes
    req_id_re = cfg_mod.regex_for(raw, "req_id")
    orphan_tests = _scan_orphan_tests(root, test_roots, "", req_id_re) if test_roots else []

    _print_section("Detected source roots", source_roots)
    _print_section("Detected test roots", test_roots)
    _print_section(
        "Suggested components",
        [f'id={c["id"]}, name={c["name"]}, ({c["description"]})' for c in components],
    )

    print(f"\nOrphan tests (no `Verifies:` tag): {len(orphan_tests)}")
    if orphan_tests and len(orphan_tests) <= 10:
        for p in orphan_tests:
            print(f"  - {p}")
    elif orphan_tests:
        for p in orphan_tests[:10]:
            print(f"  - {p}")
        print(f"  ... and {len(orphan_tests) - 10} more")

    if not args.apply:
        print("\n(dry run — pass --apply to write changes)")
        return 0

    # Apply
    text = cfg_path.read_text(encoding="utf-8")
    text = _update_paths(text, source_roots, test_roots)
    if components and not (raw.get("components", {}).get("list") or []):
        text = _append_components(text, components)
    atomic_write_text(cfg_path, text, encoding="utf-8")
    print(f"\naidlc retrofit: updated {cfg_path}")

    if test_roots:
        rtm_path = _seed_rtm_waivers(root, orphan_tests)
        print(f"aidlc retrofit: seeded {rtm_path} ({len(orphan_tests)} orphans)")

    return 0
